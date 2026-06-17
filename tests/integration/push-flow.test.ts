import { describe, it, expect, vi } from "vitest";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Engine } from "../../src/engine/engine";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function makeFakeDrive() {
  const uploads: any[] = [];
  return {
    uploads,
    listChanges: vi.fn(async () => ({ changes: [], newPageToken: "T" })),
    uploadFile: vi.fn(async (input: any) => {
      uploads.push({ name: input.name, parent: input.parentId });
      return { id: `ID_${input.name}`, modifiedTimeMs: Date.now() };
    }),
    downloadFile: vi.fn(),
    deleteFile: vi.fn(),
    createFolder: vi.fn(async (name: string) => `FOLDER_${name}`),
    getStartPageToken: vi.fn(async () => "T0"),
    listFolderRecursive: vi.fn(),
  };
}

describe("push flow", () => {
  it("scans local files and pushes them to Drive on start", async () => {
    const dir = mkdtempSync(join(tmpdir(), "synctool-engine-"));
    const dbDir = mkdtempSync(join(tmpdir(), "synctool-engine-db-"));
    writeFileSync(join(dir, "a.txt"), "hi");
    mkdirSync(join(dir, "sub"));
    writeFileSync(join(dir, "sub/b.txt"), "hi2");
    const drive = makeFakeDrive();

    const engine = new Engine({
      drive: drive as any,
      syncRoot: dir,
      repoPath: join(dbDir, "state.db"),
      pollIntervalMs: 60_000,
    });
    (engine as any).repo.setMeta("sync_root_drive_id", "ROOT");
    (engine as any).repo.setMeta("drive_page_token", "T0");

    await engine.start();
    await sleep(200);
    await engine.stop();

    expect(drive.uploadFile).toHaveBeenCalledTimes(2);
    expect(drive.uploads.map((u: any) => u.name).sort()).toEqual(["a.txt", "b.txt"]);
  }, 10_000);
});
