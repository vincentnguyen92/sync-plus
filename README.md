# SyncTool v1

macOS menu-bar app that syncs one local folder to Google Drive with `.syncignore` support. No Dock icon — the tray icon at the top of the screen is the only UI.

## Setup

1. Use Node 22 (a `.nvmrc` is provided; `nvm use` picks it up).
2. Create a Google Cloud project, enable Drive API, create an OAuth 2.0 Client ID (Desktop app), download `credentials.json` to the repo root.
3. `npm install`
4. `npx @electron/rebuild -f -w better-sqlite3` — rebuild the native module against Electron's ABI. Run this again after switching between `npm test` (Node ABI) and `npm start` (Electron ABI).
5. `npm run build`
6. `npm start`

## Using the app

The menu-bar icon opens a small menu:

- **Signed-out state** (no token in Keychain): `Sign in` runs OAuth in your browser, then bootstraps the sync folder.
- **Signed-in state**: `Pause` / `Resume` toggles syncing without losing the session; `Open sync folder` opens Finder; `Edit .syncignore` opens the rules file in your default text editor (creates an empty one if missing); `Sign out` wipes the local DB and Keychain token; `Quit && flush` drains the pending queue before exiting.

The token lives in macOS Keychain (`com.synctool.app` / `google_refresh_token`). The local DB lives at `~/.synctool/state.db`.

## Configuration

Default sync folder: `~/Sync`. To change it, edit `src/main.ts` and rebuild.

`.syncignore` lives at the root of your sync folder and uses gitignore syntax. Default ignores: `.DS_Store`, `.git/`. The watcher reloads the filter when you edit `.syncignore` at runtime.

Example `.syncignore`:

```
node_modules/
build/
dist/
*.log
.env
```

## Architecture

- v1 design: `docs/superpowers/specs/2026-05-03-synctool-v1-design.md`
- Auth lifecycle (sign-in/sign-out): `docs/superpowers/specs/2026-06-03-auth-logout-design.md`

## Testing

```bash
npm test                  # all unit + integration tests
SYNCTOOL_E2E=1 npm test   # include E2E (requires service account, see tests/e2e/README.md)
```

`better-sqlite3` is compiled against the running Node ABI. If tests fail with `ERR_DLOPEN_FAILED`, rebuild for Node: `npm rebuild better-sqlite3` (you may need `SDKROOT=$(xcrun --show-sdk-path)`).
