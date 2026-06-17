# Auth — Sign out / Sign in — Design Spec

**Date:** 2026-06-03
**Status:** Approved (brainstorming complete)
**Scope:** Add explicit sign-out and sign-in actions to the tray menu, plus the lifecycle plumbing to support running the app while signed out.

---

## 1. Goal

Today the only way to log out of SyncTool is to manually delete the macOS keychain entry; there is no UI affordance. Users who want to switch Google accounts, hand the machine off, or recover from a revoked token have to quit the app and run shell commands.

Add:

- A **Sign out** menu item that clears the refresh token and stops sync (without quitting the app).
- A **Sign in** menu item, shown while the app is in a signed-out state, that runs the OAuth flow on demand.
- A signed-out tray state with its own icon and menu.
- Automatic transition into the signed-out state when the Drive API rejects the token (revoked externally).

**Non-goals:**

- Hard logout / wipe-state. Soft logout only — refresh token is removed but `~/.synctool/state.db` and the Drive folder mapping are preserved.
- Multi-account support. Only one signed-in account at a time.
- A confirmation dialog before sign-out. The action is reversible (re-login) and quick; pending ops are dropped intentionally (see §5).

---

## 2. UX

### 2.1 Tray menu by state

| State | Status line | Actions |
|---|---|---|
| `idle` / `syncing` | `Status: idle` / `Status: syncing (N pending)` | Pause • Open sync folder • **Sign out** • Quit & flush |
| `paused` | `Status: paused` | Resume • Open sync folder • **Sign out** • Quit & flush |
| `auth-required` | `Status: signed out` | **Sign in** • Quit |
| `error` | `Status: error` | (existing behavior; sign-out still available) |

Tray icon assets are reused: `auth-required` uses `assets/tray-error.png` (already mapped in `tray.ts`).

### 2.2 Sign out flow

User clicks **Sign out** → no confirmation dialog → app immediately:

1. Stops the engine: cancel chokidar watcher, stop pull worker, **drop the queue without flushing**.
2. Deletes the refresh token from keychain (`keytar.deletePassword`).
3. Releases the `DriveClient` reference.
4. Sets tray status to `auth-required` and rebuilds the menu.

The app process keeps running. No browser opens. No data is lost — see §5.

### 2.3 Sign in flow

User clicks **Sign in** → app immediately:

1. Runs the OAuth consent flow (browser opens, localhost listener spawns) — same code path as first run.
2. On success: stores the refresh token, creates a new `DriveClient`.
3. **Validates folder access** by calling `drive.files.get(syncRootDriveId)`:
   - **OK** → calls `engine.start()`, tray returns to `idle`.
   - **404 / 403** → shows a dialog: *"The previously synced Drive folder is no longer accessible (maybe you signed in with a different account). Wipe local sync state and start over?"* → **Yes**: closes the DB, deletes `~/.synctool/`, runs the first-run bootstrap with a fresh folder. **No**: stays in `auth-required`.
4. On OAuth cancel/error: stays in `auth-required`, no state changes. Surface the error via `dialog.showErrorBox` if it's not a user cancel.

### 2.4 Token revoked externally

When any Drive API call returns 401 (token revoked at `myaccount.google.com/permissions`):

1. The Drive client's error path bubbles up to the engine.
2. Engine catches the 401 once, calls back into the SessionController via an `onAuthInvalid` callback.
3. SessionController runs the same teardown as sign out (stop engine, clear keychain, tray → `auth-required`), but also shows a non-blocking notification: *"Signed out: Drive access was revoked. Click Sign in to reconnect."*

---

## 3. Architecture

### 3.1 New component

**`src/shell/session.ts` — `SessionController`**

Owns the authenticated lifecycle. The only entity that knows about both the engine and the tray's auth state.

```ts
class SessionController {
  constructor(deps: {
    tokenStore: TokenStore;
    openBrowser: (url: string) => void;
    syncRoot: string;
    rootFolderName: string;
    tray: TrayController;
    onFatal: (err: Error) => void;
  });

  // Called once on app start. Reads keychain, transitions into the
  // correct initial state (signed-in → start engine, signed-out → idle tray).
  async start(): Promise<void>;

  // Wired to the tray menu hooks.
  async signOut(): Promise<void>;
  async signIn(): Promise<void>;

  // Called when the engine reports a 401.
  async handleAuthInvalid(): Promise<void>;

  // Forwarded to the engine for tray hooks.
  pause(): void;
  resume(): void;
  pendingCount(): number;
  isPaused(): boolean;
  async quit(): Promise<void>;
}
```

State machine, internal:

```
                      start() / signIn() success
        ┌────────────────────────────────────────┐
        │                                        ▼
   signed-out ─── signIn() ───▶ authenticating ──┐
        ▲                                        │
        │                                        ▼
        └──── signOut() / 401 ◀─────────── signed-in (engine running)
```

### 3.2 Modified components

**`src/main.ts`** — slim down to wiring only. Constructs `TokenStore`, `Tray`, `SessionController`; calls `controller.start()`; wires `controller.signOut/signIn/pause/resume/quit` to tray hooks. No engine, no bootstrap logic, no `isFirstRun` check — all of that moves into `SessionController`.

**`src/drive/factory.ts`** — split into smaller pieces:

```ts
// New exports
export function loadOAuthCredentials(): OAuthCredentials;
export async function runConsentFlow(args: {
  creds: OAuthCredentials["installed"];
  openBrowser: (url: string) => void;
}): Promise<string>;  // returns refresh_token
export function buildDriveClient(
  creds: OAuthCredentials["installed"],
  refreshToken: string
): DriveClient;

// Kept for backwards compat (used by tests)
export async function createDriveClient(opts?: ...): Promise<DriveClient>;
```

`SessionController` uses the granular functions; the old `createDriveClient` becomes a thin wrapper.

**`src/drive/token-store.ts`** — add `clearRefreshToken()`:

```ts
interface TokenStore {
  getRefreshToken(): Promise<string | null>;
  setRefreshToken(token: string): Promise<void>;
  clearRefreshToken(): Promise<void>;  // NEW
}
```

`keychainTokenStore` implements with `keytar.deletePassword(SERVICE, ACCOUNT)`.

**`src/engine/engine.ts`** — add `stopImmediate()`:

```ts
// Like stop(), but skips queue.drain(). Cancels in-flight handlers
// cooperatively and closes the StateRepo (so the next Engine instance
// opens a fresh DB connection).
async stopImmediate(): Promise<void>;
```

The existing `stop()` is kept for "Quit & flush". Both call `pullWorker.stop()` + `stopWatcher()` + `repo.close()`; only `stop()` drains the queue first. (Note: `stop()` today does not close the repo because the app exits immediately after; we add `repo.close()` to both for symmetry now that the engine has a lifecycle beyond app exit.)

Also add an optional `onAuthInvalid` callback in the constructor opts. When the queue or pull worker catches a 401 from the Drive client, it invokes the callback exactly once and tears down. The callback is fire-and-forget from the engine's perspective.

**`src/shell/tray.ts`** — extend `TrayHooks` with `onSignOut` and `onSignIn`; extend `TrayStatus` already covers `auth-required`. `rebuild()` becomes auth-state-aware: when `status === "auth-required"`, render the signed-out menu (Sign in + Quit only). Otherwise render the existing menu plus a **Sign out** entry above **Quit & flush**.

### 3.3 Data flow — sign out

```
Tray click "Sign out"
   → hooks.onSignOut()
     → SessionController.signOut()
       → engine.stopImmediate()        // cancel watcher, drop queue
       → tokenStore.clearRefreshToken()
       → tray.setStatus("auth-required")
       → (engine reference dropped, GC'd)
```

### 3.4 Data flow — sign in

```
Tray click "Sign in"
   → hooks.onSignIn()
     → SessionController.signIn()
       → runConsentFlow() → refresh_token
       → tokenStore.setRefreshToken(token)
       → drive = buildDriveClient(creds, token)
       → drive.files.get(syncRootDriveId)   // validate
           ├─ OK    → engine = new Engine(...); await engine.start();
           │          tray.setStatus("idle")
           └─ 404/403 → dialog → (yes) rm ~/.synctool; engine.bootstrap();
                                 (no)  tray stays "auth-required"
```

---

## 4. Error handling

| Failure | Behavior |
|---|---|
| `signOut` while engine teardown raises | Log to stderr, still clear token and update tray (don't leave user in a half-signed-out state). |
| `signIn` user cancels OAuth (closes browser) | Localhost listener times out → throw caught → stay in `auth-required`, no dialog. |
| `signIn` OAuth fails (network, invalid credentials.json) | `dialog.showErrorBox("Sign in failed", err.message)`, stay in `auth-required`. |
| `signIn` folder validation throws non-404 (network) | Treat as transient — `dialog.showErrorBox`, stay in `auth-required`, leave token in keychain so next attempt skips OAuth. |
| Drive 401 during normal sync | `onAuthInvalid` callback fires; same teardown as `signOut` + notification "Drive access was revoked". Idempotent — multiple 401s in flight collapse into one. |
| `clearRefreshToken` keytar error | Log, still drop the in-memory client and update tray. User can manually clear keychain. |

---

## 5. Pending ops on sign out

Sign out **drops** the queue. No flush, no warning. The user picked this trade-off explicitly.

Recovery on next sign-in: `engine.start()` calls `scanAndEnqueue()` which walks `~/Sync` and compares against the `files` table. Any local file whose mtime is newer than the DB record (or that isn't in the DB at all) gets re-queued as a `push`. Deletions are recovered via the watcher on next run if the file is missing from disk but present in DB — see `engine.ts:scanAndEnqueue` for the existing logic, which already handles this for the normal restart case.

This means signing out and back in is functionally equivalent to a quit/restart from a sync perspective, with one difference: in-flight remote-side changes that arrived during the brief signed-out window will be picked up by `pullWorker.pollOnce()` at sign-in time via the persisted `drive_page_token`.

---

## 6. Testing

### Unit tests

- `tests/unit/session.test.ts` — `SessionController` with mock `TokenStore`, mock `Engine`, mock `Tray`. Covers:
  - `start()` with no token → tray `auth-required`, no engine
  - `start()` with token → engine started, tray `idle`
  - `signOut()` from signed-in → engine `stopImmediate` called, token cleared, tray `auth-required`
  - `signIn()` success path → engine constructed, tray `idle`
  - `signIn()` folder validation 404 → confirm dialog, wipe + bootstrap
  - `signIn()` OAuth cancel → stays `auth-required`
  - `handleAuthInvalid()` → same teardown as signOut, notification shown
  - Idempotency: two concurrent `signOut()` calls don't double-stop
- `tests/unit/tray-menu.test.ts` (extend if exists) — menu items per state, hook wiring.
- `tests/unit/token-store.test.ts` (extend) — `clearRefreshToken` calls `keytar.deletePassword`.

### Integration tests

- `tests/integration/sign-out-sign-in.test.ts` with `FakeDriveClient`:
  - Push a file, sign out, push another file locally, sign in → second file reaches Drive after re-bootstrap.
  - Sign in with a folder ID that returns 404 → wipe prompt → fresh bootstrap creates a new folder.
- `tests/integration/auth-revoked.test.ts`:
  - Engine running, `FakeDriveClient` starts returning 401 → tray transitions to `auth-required`, token cleared, engine stopped.

### Manual

1. Sign out while a 500MB file is uploading → upload aborts, tray flips to `auth-required`, partial Drive upload is abandoned.
2. Sign in with the same account → sync resumes, the 500MB file re-uploads.
3. Sign in with a different account → folder validation fails → wipe prompt → bootstrap creates `SyncTool-{hostname}` under the new account.
4. Revoke at `myaccount.google.com/permissions` while app is running → within one pull-poll interval the tray flips to `auth-required` with the revoked notification.

---

## 7. Files

**New**
- `src/shell/session.ts`
- `tests/unit/session.test.ts`
- `tests/integration/sign-out-sign-in.test.ts`
- `tests/integration/auth-revoked.test.ts`

**Modified**
- `src/main.ts` — slim to wiring
- `src/drive/factory.ts` — split into granular exports
- `src/drive/token-store.ts` — add `clearRefreshToken()`
- `src/engine/engine.ts` — add `stopImmediate()` + `onAuthInvalid` callback
- `src/shell/tray.ts` — auth-aware menu, `onSignOut` / `onSignIn` hooks

**Out of scope (deferred)**
- A "Switch account" shortcut (= signOut + signIn in one click) — easy follow-up once both pieces exist.
- An optional confirmation dialog before sign-out gated by a `.synctoolrc` preference — wait until someone asks.
- Localizing the tray strings — the rest of the app is English-only too.
