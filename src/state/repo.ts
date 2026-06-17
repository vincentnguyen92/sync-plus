import Database from "better-sqlite3";
import { openDb } from "./db";
import { FileRow, FolderRow, MetaKey } from "./types";

export class StateRepo {
  private db: Database.Database;

  constructor(dbPath: string) {
    this.db = openDb(dbPath);
  }

  close(): void {
    this.db.close();
  }

  upsertFile(row: FileRow): void {
    this.db
      .prepare(
        `INSERT INTO files (path, drive_file_id, local_mtime, local_size, local_hash, drive_mtime, last_synced_at)
         VALUES (@path, @drive_file_id, @local_mtime, @local_size, @local_hash, @drive_mtime, @last_synced_at)
         ON CONFLICT(path) DO UPDATE SET
           drive_file_id  = excluded.drive_file_id,
           local_mtime    = excluded.local_mtime,
           local_size     = excluded.local_size,
           local_hash     = excluded.local_hash,
           drive_mtime    = excluded.drive_mtime,
           last_synced_at = excluded.last_synced_at`
      )
      .run(row);
  }

  getFile(path: string): FileRow | undefined {
    return this.db.prepare("SELECT * FROM files WHERE path = ?").get(path) as FileRow | undefined;
  }

  getFileByDriveId(driveFileId: string): FileRow | undefined {
    return this.db
      .prepare("SELECT * FROM files WHERE drive_file_id = ?")
      .get(driveFileId) as FileRow | undefined;
  }

  deleteFile(path: string): void {
    this.db.prepare("DELETE FROM files WHERE path = ?").run(path);
  }

  listFiles(): FileRow[] {
    return this.db.prepare("SELECT * FROM files").all() as FileRow[];
  }

  upsertFolder(row: FolderRow): void {
    this.db
      .prepare(
        `INSERT INTO folders (path, drive_folder_id) VALUES (@path, @drive_folder_id)
         ON CONFLICT(path) DO UPDATE SET drive_folder_id = excluded.drive_folder_id`
      )
      .run(row);
  }

  getFolder(path: string): FolderRow | undefined {
    return this.db.prepare("SELECT * FROM folders WHERE path = ?").get(path) as FolderRow | undefined;
  }

  listFolders(): FolderRow[] {
    return this.db.prepare("SELECT * FROM folders").all() as FolderRow[];
  }

  setMeta(key: MetaKey, value: string): void {
    this.db
      .prepare(
        `INSERT INTO meta (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`
      )
      .run(key, value);
  }

  getMeta(key: MetaKey): string | undefined {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as
      | { value: string }
      | undefined;
    return row?.value;
  }
}
