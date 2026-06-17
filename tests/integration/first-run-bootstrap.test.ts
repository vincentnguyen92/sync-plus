import { describe, it, expect, vi } from "vitest";
import { mkdtempSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { Engine } from "../../src/engine/engine";

describe("Engine.bootstrap", () => {
  it("creates root folder, runs initial sync, sets page token", async () => {
    const dir = mkdtempSync(join(tmpdir(), "synctool-boot-"));
    const dbDir = mkdtempSync(join(tmpdir(), "synctool-boot-db-"));
    writeFileSync(join(dir, "local.txt"), "hi");

    const drive = {
      createFolder: vi.fn(async (name: string) => `ID_${name}`),
      listFolderRecursive: vi.fn(async () => ({
        files: [
          { id: "REMOTE_ID", path: "remote.txt", parentDriveId: "ID_root", modifiedTimeMs: 1, size: 5, mimeType: "text/plain" },
        ],
        folders: [],
      })),
      uploadFile: vi.fn(async () => ({ id: "ID_local", modifiedTimeMs: 1 })),
      downloadFile: vi.fn(async () => Readable.from("hello")),
      deleteFile: vi.fn(),
      listChanges: vi.fn(),
      getStartPageToken: vi.fn(async () => "PTK_START"),
    };

    const engine = new Engine({
      drive: drive as any,
      syncRoot: dir,
      repoPath: join(dbDir, "state.db"),
      pollIntervalMs: 60_000,
    });

    await engine.bootstrap({
      rootFolderName: "SyncTool-TestMachine",
      confirm: async () => true,
    });

    expect(drive.createFolder).toHaveBeenCalledWith("SyncTool-TestMachine", "root");
    expect(drive.uploadFile).toHaveBeenCalled();
    expect(existsSync(join(dir, "remote.txt"))).toBe(true);
    expect((engine as any).repo.getMeta("drive_page_token")).toBe("PTK_START");
    await engine.stop();
  }, 10_000);
});
