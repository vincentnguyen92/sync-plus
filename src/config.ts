import { homedir } from "node:os";
import { join } from "node:path";

export const APP_DATA_DIR = join(homedir(), ".synctool");
export const STATE_DB_PATH = join(APP_DATA_DIR, "state.db");
export const KEYCHAIN_SERVICE = "com.synctool.app";
export const KEYCHAIN_ACCOUNT_REFRESH_TOKEN = "google_refresh_token";
export const PULL_POLL_INTERVAL_MS = 30_000;
export const QUIT_FLUSH_TIMEOUT_MS = 30_000;
export const WATCH_AWAIT_WRITE_FINISH_MS = 500;
export const DRIVE_OAUTH_SCOPES = ["https://www.googleapis.com/auth/drive.file"];
