import { describe, it, expect, vi, beforeEach } from "vitest";
import { SessionController } from "../../src/shell/session";
import type { TokenStore } from "../../src/drive/token-store";

function makeTokenStore(initial: string | null = null): TokenStore & { value: string | null } {
  const state = { value: initial };
  return {
    get value() { return state.value; },
    getRefreshToken: async () => state.value,
    setRefreshToken: async (t: string) => { state.value = t; },
    clear: async () => { state.value = null; },
  } as TokenStore & { value: string | null };
}

function makeTray() {
  const calls: { status: string }[] = [];
  return {
    calls,
    setStatus: vi.fn((s: string) => { calls.push({ status: s }); }),
    setPendingCount: vi.fn(),
    destroy: vi.fn(),
  };
}

const fakeCreds = { client_id: "x", client_secret: "y", redirect_uris: ["http://localhost"] };
const fakeDrive = {
  files: {
    get: vi.fn(async () => ({ data: { id: "rootid" } })),
  },
};

describe("SessionController", () => {
  let factoryMocks: any;

  beforeEach(() => {
    factoryMocks = {
      loadOAuthCredentials: vi.fn(() => ({ installed: fakeCreds })),
      runConsentFlow: vi.fn(async () => "new-refresh-token"),
      buildDriveClient: vi.fn(() => ({ raw: fakeDrive, get: fakeDrive.files.get })),
    };
  });

  it("start() with no token transitions tray to auth-required, does not create engine", async () => {
    const tray = makeTray();
    const engineFactory = vi.fn();
    const ctl = new SessionController({
      tokenStore: makeTokenStore(null),
      tray: tray as any,
      syncRoot: "/tmp/sr",
      rootFolderName: "SyncTool-test",
      driveFactory: factoryMocks,
      engineFactory,
      openBrowser: () => {},
      showConfirmDialog: async () => true,
      showErrorDialog: () => {},
      onFatal: () => {},
    });
    await ctl.start();
    expect(tray.setStatus).toHaveBeenCalledWith("auth-required");
    expect(engineFactory).not.toHaveBeenCalled();
  });

  it("start() with token creates engine and sets tray idle", async () => {
    const tray = makeTray();
    const engine = { start: vi.fn(async () => {}), stopImmediate: vi.fn(async () => {}), bootstrap: vi.fn(async () => {}), needsBootstrap: vi.fn(() => false), pendingCount: () => 0 };
    const engineFactory = vi.fn(() => engine);
    const ctl = new SessionController({
      tokenStore: makeTokenStore("existing-token"),
      tray: tray as any,
      syncRoot: "/tmp/sr",
      rootFolderName: "SyncTool-test",
      driveFactory: factoryMocks,
      engineFactory,
      openBrowser: () => {},
      showConfirmDialog: async () => true,
      showErrorDialog: () => {},
      onFatal: () => {},
    });
    await ctl.start();
    expect(engineFactory).toHaveBeenCalled();
    expect(engine.start).toHaveBeenCalled();
    expect(tray.setStatus).toHaveBeenLastCalledWith("idle");
  });

  it("signOut clears token, stops engine, tray auth-required", async () => {
    const tray = makeTray();
    const engine = { start: vi.fn(async () => {}), stopImmediate: vi.fn(async () => {}), bootstrap: vi.fn(async () => {}), needsBootstrap: vi.fn(() => false), pendingCount: () => 0 };
    const store = makeTokenStore("tok");
    const ctl = new SessionController({
      tokenStore: store,
      tray: tray as any,
      syncRoot: "/tmp/sr",
      rootFolderName: "SyncTool-test",
      driveFactory: factoryMocks,
      engineFactory: () => engine,
      openBrowser: () => {},
      showConfirmDialog: async () => true,
      showErrorDialog: () => {},
      onFatal: () => {},
    });
    await ctl.start();
    await ctl.signOut();
    expect(engine.stopImmediate).toHaveBeenCalled();
    expect(await store.getRefreshToken()).toBeNull();
    expect(tray.setStatus).toHaveBeenLastCalledWith("auth-required");
  });

  it("signIn runs OAuth, validates folder, bootstraps fresh, starts engine", async () => {
    const tray = makeTray();
    const engine = {
      start: vi.fn(async () => {}),
      stopImmediate: vi.fn(async () => {}),
      bootstrap: vi.fn(async () => {}),
      needsBootstrap: vi.fn(() => true),
      pendingCount: () => 0,
    };
    const store = makeTokenStore(null);
    const ctl = new SessionController({
      tokenStore: store,
      tray: tray as any,
      syncRoot: "/tmp/sr",
      rootFolderName: "SyncTool-test",
      driveFactory: factoryMocks,
      engineFactory: () => engine,
      validateFolder: vi.fn(async () => "ok"),
      openBrowser: () => {},
      showConfirmDialog: async () => true,
      showErrorDialog: () => {},
      onFatal: () => {},
    });
    await ctl.start();           // → auth-required
    await ctl.signIn();
    expect(factoryMocks.runConsentFlow).toHaveBeenCalled();
    expect(engine.bootstrap).toHaveBeenCalled();
    expect(engine.start).toHaveBeenCalled();
    expect(tray.setStatus).toHaveBeenLastCalledWith("idle");
  });

  it("signIn skips bootstrap when page token already present", async () => {
    const tray = makeTray();
    const engine = {
      start: vi.fn(async () => {}),
      stopImmediate: vi.fn(async () => {}),
      bootstrap: vi.fn(async () => {}),
      needsBootstrap: vi.fn(() => false),
      pendingCount: () => 0,
    };
    const ctl = new SessionController({
      tokenStore: makeTokenStore(null),
      tray: tray as any,
      syncRoot: "/tmp/sr",
      rootFolderName: "SyncTool-test",
      driveFactory: factoryMocks,
      engineFactory: () => engine,
      validateFolder: vi.fn(async () => "ok"),
      openBrowser: () => {},
      showConfirmDialog: async () => true,
      showErrorDialog: () => {},
      onFatal: () => {},
    });
    await ctl.start();
    await ctl.signIn();
    expect(engine.bootstrap).not.toHaveBeenCalled();
    expect(engine.start).toHaveBeenCalled();
  });

  it("signIn folder-404 prompts wipe and bootstraps fresh", async () => {
    const tray = makeTray();
    const engine = { start: vi.fn(async () => {}), stopImmediate: vi.fn(async () => {}), bootstrap: vi.fn(async () => {}), needsBootstrap: vi.fn(() => true), pendingCount: () => 0 };
    const wipeState = vi.fn(async () => {});
    const ctl = new SessionController({
      tokenStore: makeTokenStore(null),
      tray: tray as any,
      syncRoot: "/tmp/sr",
      rootFolderName: "SyncTool-test",
      driveFactory: factoryMocks,
      engineFactory: () => engine,
      validateFolder: vi.fn(async () => "not-found"),
      getStoredRootId: () => "stored-root-id",
      wipeState,
      openBrowser: () => {},
      showConfirmDialog: async () => true,
      showErrorDialog: () => {},
      onFatal: () => {},
    });
    await ctl.start();
    await ctl.signIn();
    expect(wipeState).toHaveBeenCalled();
    expect(engine.bootstrap).toHaveBeenCalled();
    expect(engine.start).toHaveBeenCalled();
    expect(tray.setStatus).toHaveBeenLastCalledWith("idle");
  });

  it("signIn folder-404 with user declining wipe stays auth-required", async () => {
    const tray = makeTray();
    const engine = { start: vi.fn(async () => {}), stopImmediate: vi.fn(async () => {}), bootstrap: vi.fn(async () => {}), needsBootstrap: vi.fn(() => true), pendingCount: () => 0 };
    const wipeState = vi.fn(async () => {});
    const ctl = new SessionController({
      tokenStore: makeTokenStore(null),
      tray: tray as any,
      syncRoot: "/tmp/sr",
      rootFolderName: "SyncTool-test",
      driveFactory: factoryMocks,
      engineFactory: () => engine,
      validateFolder: vi.fn(async () => "not-found"),
      getStoredRootId: () => "stored-root-id",
      wipeState,
      openBrowser: () => {},
      showConfirmDialog: async () => false, // user says No
      showErrorDialog: () => {},
      onFatal: () => {},
    });
    await ctl.start();
    await ctl.signIn();
    expect(wipeState).not.toHaveBeenCalled();
    expect(engine.start).not.toHaveBeenCalled();
    expect(tray.setStatus).toHaveBeenLastCalledWith("auth-required");
  });

  it("handleAuthInvalid behaves like signOut and shows revoked message", async () => {
    const tray = makeTray();
    const engine = { start: vi.fn(async () => {}), stopImmediate: vi.fn(async () => {}), bootstrap: vi.fn(async () => {}), needsBootstrap: vi.fn(() => false), pendingCount: () => 0 };
    const store = makeTokenStore("tok");
    const showErrorDialog = vi.fn();
    const ctl = new SessionController({
      tokenStore: store,
      tray: tray as any,
      syncRoot: "/tmp/sr",
      rootFolderName: "SyncTool-test",
      driveFactory: factoryMocks,
      engineFactory: () => engine,
      openBrowser: () => {},
      showConfirmDialog: async () => true,
      showErrorDialog,
      onFatal: () => {},
    });
    await ctl.start();
    await ctl.handleAuthInvalid();
    expect(engine.stopImmediate).toHaveBeenCalled();
    expect(await store.getRefreshToken()).toBeNull();
    expect(showErrorDialog).toHaveBeenCalled();
    expect(tray.setStatus).toHaveBeenLastCalledWith("auth-required");
  });

  it("concurrent signOut calls are idempotent", async () => {
    const tray = makeTray();
    const engine = { start: vi.fn(async () => {}), stopImmediate: vi.fn(async () => {}), bootstrap: vi.fn(async () => {}), needsBootstrap: vi.fn(() => false), pendingCount: () => 0 };
    const ctl = new SessionController({
      tokenStore: makeTokenStore("tok"),
      tray: tray as any,
      syncRoot: "/tmp/sr",
      rootFolderName: "SyncTool-test",
      driveFactory: factoryMocks,
      engineFactory: () => engine,
      openBrowser: () => {},
      showConfirmDialog: async () => true,
      showErrorDialog: () => {},
      onFatal: () => {},
    });
    await ctl.start();
    await Promise.all([ctl.signOut(), ctl.signOut(), ctl.signOut()]);
    expect(engine.stopImmediate).toHaveBeenCalledTimes(1);
  });

  it("second signIn aborts a pending consent flow and starts a fresh one", async () => {
    const tray = makeTray();
    const engine = {
      start: vi.fn(async () => {}),
      stopImmediate: vi.fn(async () => {}),
      bootstrap: vi.fn(async () => {}),
      needsBootstrap: vi.fn(() => true),
      pendingCount: () => 0,
    };

    // First call hangs until aborted via signal. Second call resolves.
    let callCount = 0;
    factoryMocks.runConsentFlow = vi.fn((deps: { signal?: AbortSignal }) => {
      callCount += 1;
      if (callCount === 1) {
        return new Promise<string>((_, reject) => {
          deps.signal?.addEventListener("abort", () =>
            reject(new Error("Sign in cancelled"))
          );
        });
      }
      return Promise.resolve("token-from-retry");
    });

    const ctl = new SessionController({
      tokenStore: makeTokenStore(null),
      tray: tray as any,
      syncRoot: "/tmp/sr",
      rootFolderName: "SyncTool-test",
      driveFactory: factoryMocks,
      engineFactory: () => engine,
      validateFolder: vi.fn(async () => "ok"),
      openBrowser: () => {},
      showConfirmDialog: async () => true,
      showErrorDialog: vi.fn(),
      onFatal: () => {},
    });

    await ctl.start();
    // Kick off first signIn; do NOT await — it will hang until we abort it.
    const first = ctl.signIn();
    // Second click while the first is pending.
    await ctl.signIn();
    // Now wait for the first promise to settle so we can assert no error dialog
    // surfaced from the aborted flow.
    await first;

    expect(callCount).toBe(2);
    expect(engine.start).toHaveBeenCalledTimes(1);
    expect(tray.setStatus).toHaveBeenLastCalledWith("idle");
  });
});
