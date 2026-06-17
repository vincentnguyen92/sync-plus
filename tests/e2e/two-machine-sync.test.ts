import { describe, it, expect } from "vitest";
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { google } from "googleapis";
import { DriveClient } from "../../src/drive/client";
import { Engine } from "../../src/engine/engine";

const RUN = process.env.SYNCTOOL_E2E === "1";
const SA_KEY = process.env.GOOGLE_SERVICE_ACCOUNT_KEY_PATH;
const FOLDER = process.env.GOOGLE_SHARED_FOLDER_ID;

(RUN ? describe : describe.skip)("E2E two-machine sync", () => {
  it("syncs files between two machines via real Drive", async () => {
    if (!SA_KEY || !FOLDER) throw new Error("missing GOOGLE_SERVICE_ACCOUNT_KEY_PATH or GOOGLE_SHARED_FOLDER_ID env vars");

    const auth = new google.auth.GoogleAuth({
      keyFile: SA_KEY,
      scopes: ["https://www.googleapis.com/auth/drive"],
    });
    const driveApi = google.drive({ version: "v3", auth: await auth.getClient() as any });
    const drive = new DriveClient(driveApi);

    const machineA = mkdtempSync(join(tmpdir(), "synctool-A-"));
    const machineB = mkdtempSync(join(tmpdir(), "synctool-B-"));
    const dbA = mkdtempSync(join(tmpdir(), "synctool-A-db-"));
    const dbB = mkdtempSync(join(tmpdir(), "synctool-B-db-"));

    writeFileSync(join(machineA, "hello.txt"), "from A");

    const engineA = new Engine({ drive, syncRoot: machineA, repoPath: join(dbA, "state.db"), pollIntervalMs: 60_000 });
    await engineA.bootstrap({ rootFolderName: `SyncTool-E2E-${Date.now()}`, confirm: async () => true });
    await engineA.stop();

    const rootIdA = (engineA as any).repo.getMeta("sync_root_drive_id");

    const engineB = new Engine({ drive, syncRoot: machineB, repoPath: join(dbB, "state.db"), pollIntervalMs: 60_000 });
    (engineB as any).repo.setMeta("sync_root_drive_id", rootIdA);
    await engineB.bootstrap({ rootFolderName: "ignored-root-already-set", confirm: async () => true });
    await engineB.stop();

    expect(readFileSync(join(machineB, "hello.txt"), "utf8")).toBe("from A");

    await drive.deleteFile(rootIdA);
    rmSync(machineA, { recursive: true, force: true });
    rmSync(machineB, { recursive: true, force: true });
  }, 60_000);
});
