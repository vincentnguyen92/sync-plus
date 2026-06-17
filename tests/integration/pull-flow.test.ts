import { describe, it, expect, vi } from "vitest";
import { mkdtempSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { Engine } from "../../src/engine/engine";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("pull flow", () => {
  it("downloads remote-only files into local folder on start", async () => {
    const dir = mkdtempSync(join(tmpdir(), "synctool-pull-"));
    const dbDir = mkdtempSync(join(tmpdir(), "synctool-pull-db-"));
    const drive = {
      listChanges: vi.fn(async () => ({
        changes: [
          {
            fileId: "F1",
            removed: false,
            file: {
              id: "F1",
              path: "remote.txt",
              parentDriveId: "ROOT",
              modifiedTimeMs: 12345,
              size: 5,
              mimeType: "text/plain",
            },
          },
        ],
        newPageToken: "T1",
      })),
      downloadFile: vi.fn(async () => Readable.from("hello")),
      uploadFile: vi.fn(),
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

    await engine.start();
    await sleep(200);
    await engine.stop();

    expect(existsSync(join(dir, "remote.txt"))).toBe(true);
  }, 10_000);
});
