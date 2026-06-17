import { describe, it, expect, vi } from "vitest";
import { mkdtempSync, writeFileSync, utimesSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { Engine } from "../../src/engine/engine";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("echo skip", () => {
  it("skips listChanges entries whose modifiedTime <= our recorded drive_mtime", async () => {
    const dir = mkdtempSync(join(tmpdir(), "synctool-echo-"));
    const dbDir = mkdtempSync(join(tmpdir(), "synctool-echo-db-"));

    const drive = {
      listChanges: vi.fn(async () => ({
        changes: [
          // Echo: modifiedTimeMs equals what we already stored.
          {
            fileId: "F-ECHO",
            removed: false,
            file: {
              id: "F-ECHO",
              path: "echo.txt",
              parentDriveId: "ROOT",
              modifiedTimeMs: 1000,
              size: 5,
              mimeType: "text/plain",
            },
          },
          // Real external change: modifiedTimeMs newer than recorded.
          {
            fileId: "F-NEW",
            removed: false,
            file: {
              id: "F-NEW",
              path: "new.txt",
              parentDriveId: "ROOT",
              modifiedTimeMs: 2000,
              size: 5,
              mimeType: "text/plain",
            },
          },
        ],
        newPageToken: "T1",
      })),
      downloadFile: vi.fn(async () => Readable.from("data!")),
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
    const repo = (engine as any).repo;
    repo.setMeta("sync_root_drive_id", "ROOT");
    repo.setMeta("drive_page_token", "T0");
    // Write the existing file to disk and align DB row with its on-disk stats
    // so scanAndEnqueue treats it as unchanged. drive_mtime=1000 marks the
    // last point we synced this file from Drive.
    const echoAbs = join(dir, "echo.txt");
    writeFileSync(echoAbs, "data!");
    utimesSync(echoAbs, 1, 1);
    const stat = statSync(echoAbs);
    repo.upsertFile({
      path: "echo.txt",
      drive_file_id: "F-ECHO",
      local_mtime: stat.mtimeMs,
      local_size: stat.size,
      local_hash: null,
      drive_mtime: 1000,
      last_synced_at: 1000,
    });

    await engine.start();
    await sleep(200);
    await engine.stop();

    // Only F-NEW should have been downloaded; F-ECHO is suppressed as an echo.
    const downloaded = drive.downloadFile.mock.calls.map((c) => c[0]);
    expect(downloaded).toEqual(["F-NEW"]);
  }, 10_000);
});
