import { describe, it, expect, beforeEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../../src/state/db";
import { StateRepo } from "../../src/state/repo";

describe("state/db", () => {
  let tmp: string;
  let dbPath: string;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "synctool-"));
    dbPath = join(tmp, "state.db");
  });

  it("creates schema and is queryable", () => {
    const db = openDb(dbPath);
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table'")
      .all() as Array<{ name: string }>;
    const names = tables.map((t) => t.name).sort();
    expect(names).toEqual(["files", "folders", "meta"]);
    db.close();
    rmSync(tmp, { recursive: true });
  });

  it("stores schema_version=1 in meta", () => {
    const db = openDb(dbPath);
    const row = db
      .prepare("SELECT value FROM meta WHERE key=?")
      .get("schema_version") as { value: string } | undefined;
    expect(row?.value).toBe("1");
    db.close();
    rmSync(tmp, { recursive: true });
  });
});

describe("state/repo", () => {
  let tmp: string;
  let repo: StateRepo;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "synctool-"));
    repo = new StateRepo(join(tmp, "state.db"));
  });

  it("upserts and reads a file row", () => {
    repo.upsertFile({
      path: "a/b.txt",
      drive_file_id: "ID1",
      local_mtime: 100,
      local_size: 10,
      local_hash: null,
      drive_mtime: 100,
      last_synced_at: 200,
    });
    const row = repo.getFile("a/b.txt");
    expect(row?.drive_file_id).toBe("ID1");
    expect(row?.local_size).toBe(10);
  });

  it("deletes a file row", () => {
    repo.upsertFile({
      path: "a/b.txt",
      drive_file_id: "ID1",
      local_mtime: 100, local_size: 10, local_hash: null,
      drive_mtime: 100, last_synced_at: 200,
    });
    repo.deleteFile("a/b.txt");
    expect(repo.getFile("a/b.txt")).toBeUndefined();
  });

  it("lists all files", () => {
    repo.upsertFile({ path: "x", drive_file_id: "1", local_mtime: 1, local_size: 1, local_hash: null, drive_mtime: 1, last_synced_at: 1 });
    repo.upsertFile({ path: "y", drive_file_id: "2", local_mtime: 1, local_size: 1, local_hash: null, drive_mtime: 1, last_synced_at: 1 });
    expect(repo.listFiles().map((r) => r.path).sort()).toEqual(["x", "y"]);
  });

  it("get/set meta values", () => {
    repo.setMeta("drive_page_token", "TOKEN123");
    expect(repo.getMeta("drive_page_token")).toBe("TOKEN123");
    expect(repo.getMeta("sync_root_local")).toBeUndefined();
  });

  it("upserts and lists folders", () => {
    repo.upsertFolder({ path: "code", drive_folder_id: "F1" });
    expect(repo.getFolder("code")?.drive_folder_id).toBe("F1");
  });
});
