import Database from "better-sqlite3";
import { dirname } from "node:path";
import { mkdirSync } from "node:fs";

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS files (
  path           TEXT PRIMARY KEY,
  drive_file_id  TEXT NOT NULL,
  local_mtime    INTEGER NOT NULL,
  local_size     INTEGER NOT NULL,
  local_hash     TEXT,
  drive_mtime    INTEGER NOT NULL,
  last_synced_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_drive_id ON files(drive_file_id);

CREATE TABLE IF NOT EXISTS folders (
  path            TEXT PRIMARY KEY,
  drive_folder_id TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

INSERT OR IGNORE INTO meta (key, value) VALUES ('schema_version', '1');
`;

export function openDb(path: string): Database.Database {
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.exec(SCHEMA_SQL);
  return db;
}
