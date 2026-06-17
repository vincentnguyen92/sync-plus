import { describe, it, expect, vi } from "vitest";
import { mkdtempSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { makeOpHandler } from "../../src/engine/handlers";
import { StateRepo } from "../../src/state/repo";

describe("pull debug", () => {
  it("direct pull handler works", async () => {
    const dir = mkdtempSync(join(tmpdir(), "synctool-pull-debug-"));
    const repo = new StateRepo(join(dir, "state.db"));
    repo.setMeta("sync_root_drive_id", "ROOT");
    
    const pendingDownload = {
      "remote.txt": { driveFileId: "F1", modifiedTimeMs: 12345, size: 5 }
    };
    
    const drive = {
      uploadFile: vi.fn(),
      downloadFile: vi.fn(async () => Readable.from("hello")),
      deleteFile: vi.fn(),
      createFolder: vi.fn(),
    };
    
    const handler = makeOpHandler({
      drive: drive as any,
      repo,
      syncRoot: dir,
      pendingDownload,
    });
    
    await handler({ kind: "pull", path: "remote.txt" });
    expect(existsSync(join(dir, "remote.txt"))).toBe(true);
  });
});
