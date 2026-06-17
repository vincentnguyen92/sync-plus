# SyncTool v1 — Design Spec

**Date:** 2026-05-03
**Status:** Approved (brainstorming complete)
**Scope:** v1 / MVP only. Multi-folder, encryption, scheduled sync, and other items in original `plan.md` are explicitly out of scope.

---

## 1. Goal

A macOS menu-bar app that syncs one local folder to Google Drive with `.syncignore` support, used to keep a home machine and a work machine in sync. Replaces Google Drive desktop client for users who need ignore patterns and a lighter footprint.

**Non-goals for v1:**

- Dropbox or other cloud providers
- Multiple sync folders
- 2-way conflict resolution beyond last-write-wins
- Encryption, compression, scheduled sync
- Cross-platform (Windows / Linux)
- GUI window beyond a menu-bar dropdown

---

## 2. User & usage model

- **User profile:** developer who knows Node.js / TypeScript, uses macOS on both machines, prefers a small status icon over a CLI.
- **Usage pattern (Case A — sequential):** uses one machine at a time (work during day, home in evening). Concurrent edits on the same file are rare; conflict handling is therefore minimal.
- **Lifecycle:** user explicitly opens the app when starting work, leaves it running while editing, and quits it when leaving the machine. Quit triggers a flush of pending uploads.

---

## 3. High-level decisions

| Decision | Choice | Rationale |
|---|---|---|
| Cloud provider | Google Drive only | User explicitly excluded Dropbox; removing the adapter abstraction simplifies v1. |
| Form factor | Menu-bar app (Electron + `menubar` npm) | Lighter friction than CLI; user accepted Electron's RAM trade-off (~100–150 MB) given Node-only skill set. |
| Sync direction | 2-way, but driven by explicit open/close events | Matches sequential usage pattern; pull-on-open + flush-on-close gives natural sync points. |
| Conflict resolution | Last-write-wins (mtime) | User accepted silent overwrite risk for simplicity; conflict frequency is near-zero in Case A. |
| Initial sync | Auto-merge with confirm dialog | Local-only files push, remote-only files pull, mtime decides on overlaps. Dialog prevents pointing at the wrong folder by accident. |
| Folder scope | Exactly one fixed folder per machine | Sufficient for the home/work workspace use case. |
| OAuth scope | `drive.file` (app-created files only) | Easier Google verification, safer; trade-off is the sync folder must be created by the app, not pre-existing on Drive. |
| Delete propagation | Move to Trash on both sides (Drive trash + macOS Trash via `trash` npm) | Recoverable accidental deletes. |
| `.syncignore` syntax | gitignore-compatible (`ignore` npm) | Familiar to user, well-tested implementation. |

---

## 4. Architecture

### 4.1 Component diagram

```
┌─────────────────────────────────────────────────────┐
│  Menu Bar Shell (Electron + menubar pkg)            │
│  Status icon (idle / syncing / error / paused)      │
│  Dropdown: Pause | Open folder | Quit & flush       │
└────────────────┬────────────────────────────────────┘
                 │ IPC
┌────────────────▼────────────────────────────────────┐
│  Sync Engine (Node main process)                    │
│  ┌──────────────┐  ┌──────────────┐  ┌───────────┐  │
│  │ File Watcher │  │ Pull Worker  │  │ State DB  │  │
│  │ (chokidar)   │  │ (poll 30s)   │  │ (sqlite)  │  │
│  └──────┬───────┘  └──────┬───────┘  └─────┬─────┘  │
│         ▼                 ▼                ▼         │
│  ┌───────────────────────────────────────────────┐  │
│  │  Op Queue (push / pull / delete, retry)       │  │
│  └──────────────────────┬────────────────────────┘  │
│                         ▼                            │
│  ┌───────────────────────────────────────────────┐  │
│  │  Ignore Filter (`ignore` npm + .syncignore)   │  │
│  └──────────────────────┬────────────────────────┘  │
│                         ▼                            │
│  ┌───────────────────────────────────────────────┐  │
│  │  Drive Client (googleapis SDK + OAuth token)  │  │
│  └───────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────┘
```

### 4.2 Module responsibilities

| Module | Responsibility | External deps |
|---|---|---|
| Menu Bar Shell | Renders status icon, exposes Pause / Open folder / Quit commands. Does no sync logic itself. | `electron`, `menubar` |
| File Watcher | Watches the sync folder, debounces via `awaitWriteFinish`, emits `add` / `change` / `unlink` events. | `chokidar` |
| Pull Worker | Polls Drive Changes API every 30s with the saved `pageToken`, emits remote-change events. | Drive Client |
| State DB | Single source of truth for "what we believe is currently synced." See §6 for schema. | `better-sqlite3` |
| Op Queue | Serializes push / pull / delete ops, dedups consecutive ops on the same path, retries with exponential backoff. | none |
| Ignore Filter | Single API: `isIgnored(path) → bool`. Reloads when `.syncignore` changes. | `ignore` |
| Drive Client | Wraps googleapis SDK, handles token refresh, exposes high-level `uploadFile`, `downloadFile`, `deleteFile`, `listChanges`. | `googleapis`, `keytar` |

Boundaries are strict: the Watcher knows nothing about Drive; the Drive Client knows nothing about the State DB; the Op Queue knows nothing about file content. Each module is independently mockable.

---

## 5. Data flow

### 5.1 Startup (subsequent runs — `pageToken` already exists)

1. Load OAuth refresh token from macOS Keychain (`keytar`).
   - If absent: open browser, run OAuth flow (see §7.2), save token.
2. Open `~/.synctool/state.db`.
3. Load `.syncignore` from sync folder root (if absent, use defaults: `.DS_Store`, `.git/`).
4. **Pull phase** (UI shows "Syncing down…"):
   - Call `changes.list` with the saved `pageToken`.
   - For each remote change: download new/modified files, delete local files removed remotely.
   - Save the new `pageToken` returned by the API.
5. **Local scan phase** (catches changes that happened while the app was off):
   - Walk the local folder, compare each file's `mtime + size` against the State DB.
   - Enqueue PUSH for new / modified files; enqueue DELETE for files in DB but missing on disk.
6. Drain the queue, then enter steady state.
7. Status icon → green (idle).

### 5.2 First-ever run on a machine

The first run cannot use the Changes API directly because no `pageToken` exists yet. Flow:

1. Run OAuth (§7.2) and create the sync folder on Drive (e.g. `SyncTool-MyMac/`) if it does not exist. Persist its Drive folder ID in `meta`.
2. Compute a **dry-run diff**:
   - List remote folder contents recursively (`files.list` with the folder ID).
   - Walk the local folder.
   - Bucket every path into `local_only` (push), `remote_only` (pull), or `both` (pull-or-push by mtime per §3 conflict rule).
3. Show confirm dialog:

   > "X files will be uploaded, Y files will be downloaded, Z conflicts will be resolved by mtime. Continue?"

   This guards against pointing the app at the wrong folder (e.g., `~/Documents` instead of `~/Sync`).
4. On confirm: enqueue all the planned ops, drain the queue.
5. After the queue drains, call `changes.getStartPageToken` and store it in `meta` as `drive_page_token`. From this point on the app uses the §5.1 flow.

### 5.3 Steady state

- chokidar emits `add` / `change` / `unlink` → Ignore Filter → Op Queue (PUSH or DELETE).
- Pull Worker polls every 30s → enqueues remote changes.
- Status icon: blue spinner when queue non-empty, green when idle.

### 5.4 Quit

Triggered by user choosing "Quit & flush":

1. Status → "Flushing…"; disable Pause.
2. Stop chokidar (no new events accepted).
3. Wait for queue to drain, with a 30s timeout.
   - On timeout: surface a dialog "N ops still pending. Quit anyway?" with options *Wait another 30s* / *Quit now*. "Quit now" discards in-flight queued ops (the queue is in-memory). This is safe because the next startup's local scan will re-detect any unsynced local file by `mtime + size` mismatch and re-enqueue.
4. Close the DB and exit.

If the user force-quits (Cmd+Q) mid-flush, every queue op was committed atomically as it completed, so the next startup's local scan will find unsynced changes and push them.

---

## 6. State storage

File: `~/.synctool/state.db` (SQLite via `better-sqlite3`).

```sql
CREATE TABLE files (
  path           TEXT PRIMARY KEY,    -- relative to sync root, e.g. "code/app.js"
  drive_file_id  TEXT NOT NULL,       -- Google Drive file ID
  local_mtime    INTEGER NOT NULL,    -- ms since epoch, from fs.stat
  local_size     INTEGER NOT NULL,    -- bytes
  local_hash     TEXT,                -- MD5, computed only when mtime+size are ambiguous
  drive_mtime    INTEGER NOT NULL,    -- ms since epoch, from Drive modifiedTime
  last_synced_at INTEGER NOT NULL     -- ms since epoch
);

CREATE INDEX idx_drive_id ON files(drive_file_id);

CREATE TABLE folders (
  path            TEXT PRIMARY KEY,   -- relative to sync root
  drive_folder_id TEXT NOT NULL
);

CREATE TABLE meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
-- expected rows:
--   ('drive_page_token',   '...')
--   ('sync_root_local',    '/Users/.../Sync')
--   ('sync_root_drive_id', '1xYz...')
--   ('schema_version',     '1')
```

**Change-detection rule:**

```
isLocallyModified(file):
  stat = fs.stat(file)
  row  = db.get(file.path)
  if !row                          → "new"
  if stat.mtime > row.local_mtime  → "modified"
  if stat.size  != row.local_size  → "modified"  // mtime is sometimes unreliable
  → "unchanged"
```

MD5 is computed only when mtime and size both match but something else (e.g., hash recorded on the previous sync) is suspicious. Hashing every file on every scan is too slow.

**OAuth tokens are NOT stored in this DB.** They live in macOS Keychain via `keytar`, so a leaked `state.db` does not leak credentials.

---

## 7. Cross-cutting concerns

### 7.1 `.syncignore`

- Lives at the root of the sync folder.
- Syntax: gitignore-compatible (`ignore` npm).
- Reloaded automatically when the file changes.
- The `.syncignore` file itself is synced to Drive so both machines share the rule set.
- Adding a rule that ignores a previously-synced folder does **not** retroactively delete remote copies; the State DB rows are kept and updates simply stop. Manual cleanup on Drive is required if desired.

### 7.2 OAuth (Google Drive)

**One-time project setup (manual, by the developer):**

1. Create a project in Google Cloud Console.
2. Enable the Google Drive API.
3. Create an OAuth 2.0 Client ID of type "Desktop app".
4. Download `credentials.json` and bundle it into the app.

**First user launch:**

1. Spawn a local HTTP server on a random free port (e.g. `localhost:53682`).
2. Open the system browser to Google's consent screen with `redirect_uri = http://localhost:<port>` and `scope = drive.file`.
3. User signs in and grants permission.
4. Google redirects back to the local server with an auth code.
5. Exchange the code for `access_token` + `refresh_token`.
6. Store `refresh_token` in macOS Keychain.

**Subsequent launches:** read `refresh_token` from Keychain, exchange for a fresh `access_token` (~1h TTL).

**Scope = `drive.file`:** the app sees only files it created. Trade-off accepted: the sync folder on Drive must be created by the app (e.g. `SyncTool-MyMac/`) and cannot be a pre-existing Drive folder.

### 7.3 Delete propagation

- Local file deleted → move the Drive file to Drive Trash (recoverable for 30 days).
- Remote file deleted → move the local file to macOS Trash via the `trash` npm package.

Hard delete is intentionally not used; Trash on both sides protects against accidental deletion.

---

## 8. Failure handling

| Failure | Response |
|---|---|
| Network down | Op stays in queue. Exponential backoff (1s, 2s, 4s, 8s, max 60s). Status → orange "offline". Queue resumes when network returns. |
| Drive API 429 (rate limit) | Respect `Retry-After` header; rely on googleapis SDK's built-in retry, configured. |
| Auth token revoked (401) | Status → red "auth required". Clicking the icon re-runs the OAuth flow. |
| Disk full during pull | Op fails, error logged, that file skipped, others continue. Status → yellow with skipped-count. |
| Partial upload (network drop mid-transfer) | googleapis SDK supports resumable uploads for files > 5 MB. Smaller files restart from scratch. |
| State DB corrupt | Rename to `state.db.bak`, recreate, treat as first-run (full scan). User notified. |
| `.syncignore` syntax error | Log error, keep using the previously-loaded rules in memory, status → yellow warning. Do not crash. |
| File locked / mid-write | chokidar's `awaitWriteFinish` (500 ms) prevents enqueuing before the write settles. |

---

## 9. Testing strategy

**Unit tests** (Vitest):

- Ignore Filter: feed paths + `.syncignore` content, assert match results.
- State DB: CRUD, change-detection logic.
- Op Queue: ordering, retry, dedup of consecutive ops on the same path.
- Drive Client: mock googleapis, assert request shapes and response handling.

**Integration tests:**

- Pull flow with stubbed Drive Changes API responses.
- Push flow driven by simulated chokidar events.
- Conflict (last-write-wins) with seeded local + remote mtimes.
- Resume after crash: kill mid-queue, restart, assert State DB consistency.

**End-to-end (one scenario, real Drive):**

- A dedicated Google service account.
- Setup → push 10 files → modify 5 → delete 2 → "switch machines" (different `state.db`, same Drive folder) → assert local matches Drive.
- Cleanup deletes test files from Drive.

**Explicitly out of scope for v1:** performance benchmarks, stress tests with 100k+ files, multi-account scenarios.

---

## 10. Project layout

```
sync-tool/
├── src/
│   ├── main.ts                    # Electron main entry, menubar setup
│   ├── shell/
│   │   ├── tray.ts                # icon, dropdown menu, status updates
│   │   └── confirm-dialog.ts      # first-run preview dialog
│   ├── engine/
│   │   ├── watcher.ts             # chokidar wrapper
│   │   ├── pull-worker.ts         # Drive Changes API poller
│   │   ├── op-queue.ts            # serialize, retry, dedup
│   │   └── change-detect.ts       # isLocallyModified, hash-on-demand
│   ├── drive/
│   │   ├── client.ts              # googleapis wrapper
│   │   ├── oauth.ts               # local-server OAuth flow
│   │   └── token-store.ts         # keytar wrapper
│   ├── state/
│   │   ├── db.ts                  # better-sqlite3 init, migrations
│   │   └── repo.ts                # typed CRUD over files/folders/meta
│   └── ignore/
│       └── filter.ts              # ignore npm wrapper, .syncignore loader
├── tests/
│   ├── unit/
│   ├── integration/
│   └── e2e/
├── credentials.json               # bundled OAuth client (gitignored in dev)
├── package.json
└── tsconfig.json
```

---

## 11. Out of scope (deferred)

- Dropbox / OneDrive / S3 adapters
- Multiple sync folders per machine
- True 2-way merge (3-way diff, conflict copies)
- Encryption at rest, compression
- Scheduled sync ("sync every N hours")
- Cross-platform support (Windows, Linux)
- GUI window beyond the menu-bar dropdown
- Native rewrite (Swift / Tauri) for lower RAM footprint
