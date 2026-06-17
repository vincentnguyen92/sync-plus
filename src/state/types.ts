export interface FileRow {
  path: string;
  drive_file_id: string;
  local_mtime: number;
  local_size: number;
  local_hash: string | null;
  drive_mtime: number;
  last_synced_at: number;
}

export interface FolderRow {
  path: string;
  drive_folder_id: string;
}

export type MetaKey =
  | "drive_page_token"
  | "sync_root_local"
  | "sync_root_drive_id"
  | "schema_version";
