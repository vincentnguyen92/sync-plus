import { Menu, Tray, app, nativeImage } from "electron";

export type TrayStatus = "idle" | "syncing" | "offline" | "error" | "auth-required";

export interface TrayController {
  setStatus(status: TrayStatus, detail?: string): void;
  setPendingCount(n: number): void;
  destroy(): void;
}

export interface TrayHooks {
  onPause: () => void;
  onResume: () => void;
  onOpenFolder: () => void;
  onEditIgnore: () => void;
  onQuit: () => Promise<void>;
  onSignOut: () => Promise<void>;
  onSignIn: () => Promise<void>;
}

const ICON_PATH: Record<TrayStatus, string> = {
  idle: "assets/tray-idle.png",
  syncing: "assets/tray-syncing.png",
  offline: "assets/tray-offline.png",
  error: "assets/tray-error.png",
  "auth-required": "assets/tray-error.png",
};

function loadTemplateIcon(path: string) {
  const img = nativeImage.createFromPath(path);
  img.setTemplateImage(true);
  return img;
}

export function createTray(hooks: TrayHooks): TrayController {
  const tray = new Tray(loadTemplateIcon(ICON_PATH.idle));
  let paused = false;
  let pending = 0;
  let status: TrayStatus = "idle";

  const rebuild = () => {
    let template;
    if (status === "auth-required") {
      template = [
        { label: "Status: signed out", enabled: false },
        { type: "separator" as const },
        { label: "Sign in", click: async () => { await hooks.onSignIn(); } },
        { type: "separator" as const },
        { label: "Quit", click: () => app.quit() },
      ];
    } else {
      template = [
        { label: `Status: ${status}${pending ? ` (${pending} pending)` : ""}`, enabled: false },
        { type: "separator" as const },
        paused
          ? { label: "Resume", click: () => { paused = false; hooks.onResume(); rebuild(); } }
          : { label: "Pause",  click: () => { paused = true;  hooks.onPause();  rebuild(); } },
        { label: "Open sync folder", click: () => hooks.onOpenFolder() },
        { label: "Edit .syncignore", click: () => hooks.onEditIgnore() },
        { type: "separator" as const },
        { label: "Sign out", click: async () => { await hooks.onSignOut(); } },
        { label: "Quit && flush", click: async () => { await hooks.onQuit(); app.quit(); } },
      ];
    }
    const menu = Menu.buildFromTemplate(template as any);
    tray.setContextMenu(menu);
    tray.setImage(loadTemplateIcon(ICON_PATH[status]));
  };

  rebuild();

  return {
    setStatus(s, _detail) {
      status = s;
      if (s === "auth-required") paused = false;
      rebuild();
    },
    setPendingCount(n) { pending = n; rebuild(); },
    destroy() { tray.destroy(); },
  };
}
