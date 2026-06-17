import { describe, it, expect, vi, beforeEach } from "vitest";

// We test menu structure by capturing what Menu.buildFromTemplate receives.
// Stub the electron module before importing tray.ts.
const capturedTemplates: any[] = [];
vi.mock("electron", () => ({
  Menu: { buildFromTemplate: (tpl: any) => { capturedTemplates.push(tpl); return tpl; } },
  Tray: class { setContextMenu() {} setImage() {} destroy() {} },
  app: { quit: () => {} },
  nativeImage: { createFromPath: () => ({ setTemplateImage: () => {} }) },
}));

import { createTray } from "../../src/shell/tray";

const noopHooks = {
  onPause: () => {},
  onResume: () => {},
  onOpenFolder: () => {},
  onEditIgnore: () => {},
  onQuit: async () => {},
  onSignOut: async () => {},
  onSignIn: async () => {},
};

describe("tray menu", () => {
  beforeEach(() => { capturedTemplates.length = 0; });

  it("idle state shows Pause + Sign out + Quit && flush", () => {
    createTray(noopHooks);
    const tpl = capturedTemplates[capturedTemplates.length - 1];
    const labels = tpl.map((i: any) => i.label).filter(Boolean);
    expect(labels).toContain("Pause");
    expect(labels).toContain("Sign out");
    // "&&" renders as a literal "&" in Electron menu labels (single "&" is
    // the accelerator/mnemonic indicator and gets stripped on macOS).
    expect(labels).toContain("Quit && flush");
    expect(labels).not.toContain("Sign in");
  });

  it("auth-required state shows Sign in + Quit only", () => {
    const ctl = createTray(noopHooks);
    ctl.setStatus("auth-required");
    const tpl = capturedTemplates[capturedTemplates.length - 1];
    const labels = tpl.map((i: any) => i.label).filter(Boolean);
    expect(labels).toContain("Sign in");
    expect(labels).toContain("Quit");
    expect(labels).not.toContain("Pause");
    expect(labels).not.toContain("Sign out");
  });

  it("Sign out hook fires when clicked", async () => {
    const onSignOut = vi.fn();
    createTray({ ...noopHooks, onSignOut });
    const tpl = capturedTemplates[capturedTemplates.length - 1];
    const item = tpl.find((i: any) => i.label === "Sign out");
    await item.click();
    expect(onSignOut).toHaveBeenCalled();
  });

  it("Edit .syncignore hook fires when clicked", () => {
    const onEditIgnore = vi.fn();
    createTray({ ...noopHooks, onEditIgnore });
    const tpl = capturedTemplates[capturedTemplates.length - 1];
    const item = tpl.find((i: any) => i.label === "Edit .syncignore");
    item.click();
    expect(onEditIgnore).toHaveBeenCalled();
  });
});
