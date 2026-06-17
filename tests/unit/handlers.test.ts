import { describe, it, expect, vi } from "vitest";
import { mkdtempSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { makeOpHandler, HandlerDeps } from "../../src/engine/handlers";
import { StateRepo } from "../../src/state/repo";

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "synctool-handler-"));
  const repo = new StateRepo(join(dir, "state.db"));
  repo.setMeta("sync_root_local", dir);
  repo.setMeta("sync_root_drive_id", "ROOT");
  return { dir, repo };
}

describe("op handlers", () => {
  it("push uploads a new file and records a row", async () => {
    const { dir, repo } = setup();
    writeFileSync(join(dir, "a.txt"), "hi");
    const drive = {
      uploadFile: vi.fn(async () => ({ id: "ID1", modifiedTimeMs: 9999 })),
      downloadFile: vi.fn(),
      deleteFile: vi.fn(),
      createFolder: vi.fn(),
    };
    const handler = makeOpHandler({ drive: drive as any, repo, syncRoot: dir });
    await handler({ kind: "push", path: "a.txt" });
    const row = repo.getFile("a.txt");
    expect(row?.drive_file_id).toBe("ID1");
    expect(drive.uploadFile).toHaveBeenCalled();
  });

  it("pull writes a file to disk and records a row", async () => {
    const { dir, repo } = setup();
    const drive = {
      uploadFile: vi.fn(),
      downloadFile: vi.fn(async () => Readable.from("payload")),
      deleteFile: vi.fn(),
      createFolder: vi.fn(),
    };
    const handler = makeOpHandler({
      drive: drive as any,
      repo,
      syncRoot: dir,
      pendingDownload: { "a.txt": { driveFileId: "ID1", modifiedTimeMs: 9999, size: 7 } },
    });
    await handler({ kind: "pull", path: "a.txt" });
    expect(existsSync(join(dir, "a.txt"))).toBe(true);
    const row = repo.getFile("a.txt");
    expect(row?.drive_file_id).toBe("ID1");
  });

  it("delete-local removes the local file via trash and clears row", async () => {
    const { dir, repo } = setup();
    writeFileSync(join(dir, "a.txt"), "hi");
    repo.upsertFile({
      path: "a.txt", drive_file_id: "ID1",
      local_mtime: 1, local_size: 1, local_hash: null,
      drive_mtime: 1, last_synced_at: 1,
    });
    const drive = {
      uploadFile: vi.fn(), downloadFile: vi.fn(), deleteFile: vi.fn(), createFolder: vi.fn(),
    };
    const fakeTrash = vi.fn(async () => {});
    const handler = makeOpHandler({
      drive: drive as any, repo, syncRoot: dir, trash: fakeTrash,
    });
    await handler({ kind: "delete-local", path: "a.txt" });
    expect(fakeTrash).toHaveBeenCalled();
    expect(repo.getFile("a.txt")).toBeUndefined();
  });

  it("delete-remote calls drive.deleteFile and clears row", async () => {
    const { dir, repo } = setup();
    repo.upsertFile({
      path: "a.txt", drive_file_id: "ID1",
      local_mtime: 1, local_size: 1, local_hash: null,
      drive_mtime: 1, last_synced_at: 1,
    });
    const drive = {
      uploadFile: vi.fn(), downloadFile: vi.fn(),
      deleteFile: vi.fn(async () => {}), createFolder: vi.fn(),
    };
    const handler = makeOpHandler({ drive: drive as any, repo, syncRoot: dir });
    await handler({ kind: "delete-remote", path: "a.txt" });
    expect(drive.deleteFile).toHaveBeenCalledWith("ID1");
    expect(repo.getFile("a.txt")).toBeUndefined();
  });

  it("push creates remote folders for nested path", async () => {
    const { dir, repo } = setup();
    mkdirSync(join(dir, "a/b"), { recursive: true });
    writeFileSync(join(dir, "a/b/c.txt"), "hi");
    const created: string[] = [];
    const drive = {
      uploadFile: vi.fn(async () => ({ id: "FID", modifiedTimeMs: 1 })),
      downloadFile: vi.fn(),
      deleteFile: vi.fn(),
      createFolder: vi.fn(async (name: string) => {
        const id = `FOLDER_${name}`;
        created.push(id);
        return id;
      }),
    };
    const handler = makeOpHandler({ drive: drive as any, repo, syncRoot: dir });
    await handler({ kind: "push", path: "a/b/c.txt" });
    expect(created).toEqual(["FOLDER_a", "FOLDER_b"]);
    expect(repo.getFolder("a")?.drive_folder_id).toBe("FOLDER_a");
    expect(repo.getFolder("a/b")?.drive_folder_id).toBe("FOLDER_b");
  });
});
