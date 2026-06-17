import { describe, it, expect, vi } from "vitest";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { Engine } from "../../src/engine/engine";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("conflict (last-write-wins)", () => {
  it("remote newer than local → pull overwrites local", async () => {
    const dir = mkdtempSync(join(tmpdir(), "synctool-conflict-"));
    const dbDir = mkdtempSync(join(tmpdir(), "synctool-conflict-db-"));
    writeFileSync(join(dir, "doc.txt"), "local-version");

    const drive = {
      listChanges: vi.fn(async () => ({
        changes: [
          {
            fileId: "F1",
            removed: false,
            file: {
              id: "F1",
              path: "doc.txt",
              parentDriveId: "ROOT",
              modifiedTimeMs: Date.now() + 60_000,
              size: 14,
              mimeType: "text/plain",
            },
          },
        ],
        newPageToken: "T1",
      })),
      downloadFile: vi.fn(async () => Readable.from("remote-version")),
      uploadFile: vi.fn(async () => ({ id: "F1", modifiedTimeMs: Date.now() })),
      deleteFile: vi.fn(),
      createFolder: vi.fn(),
      getStartPageToken: vi.fn(),
      listFolderRecursive: vi.fn(),
    };

    const engine = new Engine({
      drive: drive as any,
      syncRoot: dir,
      repoPath: join(dbDir, "state.db"),
      pollIntervalMs: 60_000,
    });
    (engine as any).repo.setMeta("sync_root_drive_id", "ROOT");
    (engine as any).repo.setMeta("drive_page_token", "T0");
    (engine as any).repo.upsertFile({
      path: "doc.txt",
      drive_file_id: "F1",
      local_mtime: Date.now() - 1000,
      local_size: 13,
      local_hash: null,
      drive_mtime: Date.now() - 1000,
      last_synced_at: Date.now() - 1000,
    });

    await engine.start();
    await sleep(300);
    await engine.stop();

    expect(readFileSync(join(dir, "doc.txt"), "utf8")).toBe("remote-version");
  }, 10_000);
});
