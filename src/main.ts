import { app, dialog, shell } from "electron";
import { join } from "node:path";
import { hostname } from "node:os";
import { mkdirSync, rmSync, closeSync, openSync } from "node:fs";
import { Engine } from "./engine/engine";
import { createTray } from "./shell/tray";
import { SessionController } from "./shell/session";
import { StateRepo } from "./state/repo";
import {
  loadOAuthCredentials,
  runConsentFlow,
  buildDriveClient,
} from "./drive/factory";
import { keychainTokenStore } from "./drive/token-store";
import { APP_DATA_DIR, STATE_DB_PATH } from "./config";
import type { DriveClient } from "./drive/client";

async function main(): Promise<void> {
  await app.whenReady();

  // Menu-bar-only app: no Dock icon, no app-switcher entry.
  if (process.platform === "darwin") app.dock?.hide();

  const syncRoot = join(app.getPath("home"), "Sync");
  mkdirSync(syncRoot, { recursive: true });

  let controller: SessionController;
  const tray = createTray({
    onPause: () => controller.pause(),
    onResume: () => controller.resume(),
    onOpenFolder: () => shell.openPath(syncRoot),
    onEditIgnore: () => {
      const path = join(syncRoot, ".syncignore");
      // touch the file so the editor opens an empty buffer instead of erroring
      closeSync(openSync(path, "a"));
      shell.openPath(path);
    },
    onQuit: async () => { await controller.quit(); },
    onSignOut: async () => { await controller.signOut(); },
    onSignIn: async () => { await controller.signIn(); },
  });

  controller = new SessionController({
    tokenStore: keychainTokenStore,
    tray,
    syncRoot,
    rootFolderName: `SyncTool-${hostname()}`,
    driveFactory: { loadOAuthCredentials, runConsentFlow, buildDriveClient },
    engineFactory: ({ drive, syncRoot, onAuthInvalid }) =>
      new Engine({ drive, syncRoot, onAuthInvalid }),
    openBrowser: (url) => {
      const { exec } = require("node:child_process") as typeof import("node:child_process");
      exec(`open "${url}"`);
    },
    showConfirmDialog: async (message, detail) => {
      const result = await dialog.showMessageBox({
        type: "question",
        buttons: ["Yes", "No"],
        defaultId: 1,
        cancelId: 1,
        message,
        detail,
      });
      return result.response === 0;
    },
    showErrorDialog: (title, message) => dialog.showErrorBox(title, message),
    validateFolder: async (drive: DriveClient, folderId: string) => {
      try {
        // Minimal accessibility check: list 0 files in the folder.
        await (drive as any).listFolderRecursive(folderId);
        return "ok" as const;
      } catch (err) {
        const status = (err as { code?: number; status?: number; response?: { status?: number } })?.code
          ?? (err as { status?: number }).status
          ?? (err as { response?: { status?: number } }).response?.status;
        if (status === 404) return "not-found" as const;
        if (status === 403) return "forbidden" as const;
        throw err;
      }
    },
    wipeState: async () => {
      rmSync(APP_DATA_DIR, { recursive: true, force: true });
    },
    getStoredRootId: () => {
      try {
        const repo = new StateRepo(STATE_DB_PATH);
        const id = repo.getMeta("sync_root_drive_id");
        repo.close();
        return id ?? null;
      } catch { return null; }
    },
    onFatal: (err) => {
      console.error(err);
      dialog.showErrorBox("SyncTool failed to start", String(err.message ?? err));
      app.exit(1);
    },
  });

  setInterval(() => {
    tray.setPendingCount(controller.pendingCount());
    if (controller.isSignedIn() && !controller.isPaused()) {
      tray.setStatus(controller.pendingCount() > 0 ? "syncing" : "idle");
    }
  }, 1000);

  await controller.start();
}

main().catch((err) => {
  console.error(err);
  dialog.showErrorBox("SyncTool failed to start", String(err));
  app.exit(1);
});
