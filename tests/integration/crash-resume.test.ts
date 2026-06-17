import { describe, it, expect, vi } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Engine } from "../../src/engine/engine";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("crash resume", () => {
  it("re-pushes unsynced files on restart", async () => {
    const dir = mkdtempSync(join(tmpdir(), "synctool-resume-"));
    const dbDir = mkdtempSync(join(tmpdir(), "synctool-resume-db-"));
    writeFileSync(join(dir, "a.txt"), "v1");
    let uploads: string[] = [];
    const drive = {
      listChanges: vi.fn(async () => ({ changes: [], newPageToken: "T" })),
      uploadFile: vi.fn(async (input: any) => {
        uploads.push(input.name);
        return { id: "ID1", modifiedTimeMs: Date.now() };
      }),
      downloadFile: vi.fn(),
      deleteFile: vi.fn(),
      createFolder: vi.fn(),
      getStartPageToken: vi.fn(),
      listFolderRecursive: vi.fn(),
    };

    const repoPath = join(dbDir, "state.db");

    const e1 = new Engine({ drive: drive as any, syncRoot: dir, repoPath, pollIntervalMs: 60_000 });
    (e1 as any).repo.setMeta("sync_root_drive_id", "ROOT");
    (e1 as any).repo.setMeta("drive_page_token", "T0");
    await e1.start();
    await sleep(100);
    await e1.stop();
    expect(uploads).toEqual(["a.txt"]);

    writeFileSync(join(dir, "a.txt"), "v2-bigger");
    uploads = [];
    const e2 = new Engine({ drive: drive as any, syncRoot: dir, repoPath, pollIntervalMs: 60_000 });
    await e2.start();
    await sleep(100);
    await e2.stop();
    expect(uploads).toEqual(["a.txt"]);
  }, 15_000);
});
