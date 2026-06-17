import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { TokenStore } from "../../src/drive/token-store";
import { SessionController } from "../../src/shell/session";
import { Engine } from "../../src/engine/engine";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function makeFakeDrive() {
  const uploads: { name: string; parent: string }[] = [];
  return {
    uploads,
    listChanges: vi.fn(async () => ({ changes: [], newPageToken: "T" })),
    uploadFile: vi.fn(async (input: any) => {
      uploads.push({ name: input.name, parent: input.parentId });
      return { id: `ID_${input.name}_${uploads.length}`, modifiedTimeMs: Date.now() };
    }),
    downloadFile: vi.fn(),
    deleteFile: vi.fn(),
    createFolder: vi.fn(async (name: string) => `FOLDER_${name}`),
    getStartPageToken: vi.fn(async () => "T0"),
    listFolderRecursive: vi.fn(async () => ({ files: [], folders: [] })),
  };
}

function makeMemoryTokenStore(initial: string | null = null): TokenStore {
  let v = initial;
  return {
    getRefreshToken: async () => v,
    setRefreshToken: async (t: string) => {
      v = t;
    },
    clear: async () => {
      v = null;
    },
  };
}

function makeTray() {
  const statusHistory: string[] = [];
  return {
    statusHistory,
    setStatus: vi.fn((s: string) => {
      statusHistory.push(s);
    }),
    setPendingCount: vi.fn(),
    destroy: vi.fn(),
  };
}

describe("sign out + sign in cycle", () => {
  let syncRoot: string;
  let dbDir: string;

  beforeEach(() => {
    syncRoot = mkdtempSync(join(tmpdir(), "synctool-sync-"));
    dbDir = mkdtempSync(join(tmpdir(), "synctool-db-"));
  });

  afterEach(() => {
    rmSync(syncRoot, { recursive: true, force: true });
    rmSync(dbDir, { recursive: true, force: true });
  });

  it("re-syncs files written while signed out", async () => {
    const drive = makeFakeDrive();
    const tokenStore = makeMemoryTokenStore("initial-token");
    const tray = makeTray();
    const repoPath = join(dbDir, "state.db");
    let firstEngine = true;

    const ctl = new SessionController({
      tokenStore,
      tray: tray as any,
      syncRoot,
      rootFolderName: "SyncTool-test",
      driveFactory: {
        loadOAuthCredentials: () => ({
          installed: {
            client_id: "x",
            client_secret: "y",
            redirect_uris: ["http://localhost"],
          },
        }),
        runConsentFlow: vi.fn(async () => "new-refresh-token"),
        buildDriveClient: () => drive as any,
      },
      engineFactory: ({ drive, syncRoot, onAuthInvalid }) => {
        const e = new Engine({
          drive,
          syncRoot,
          repoPath,
          pollIntervalMs: 60_000,
          onAuthInvalid,
        });
        // Only seed meta on the first engine; subsequent engines reuse the persisted DB.
        if (firstEngine) {
          firstEngine = false;
          (e as any).repo.setMeta("sync_root_drive_id", "ROOT");
          (e as any).repo.setMeta("drive_page_token", "T0");
        }
        return e;
      },
      openBrowser: () => {},
      showConfirmDialog: async () => true,
      showErrorDialog: () => {},
      onFatal: (err) => {
        throw err;
      },
    });

    // --- Phase 1: start with existing token → activate → idle ---
    await ctl.start();
    expect(tray.statusHistory[tray.statusHistory.length - 1]).toBe("idle");

    // Write first file → should upload (awaitWriteFinish stabilityThreshold=500ms, so wait > 700ms)
    writeFileSync(join(syncRoot, "a.txt"), "hi");
    await sleep(800);
    expect(drive.uploads.map((u) => u.name)).toContain("a.txt");

    // --- Phase 2: sign out ---
    const uploadCountBefore = drive.uploads.length;
    await ctl.signOut();
    expect(tray.statusHistory[tray.statusHistory.length - 1]).toBe("auth-required");

    // Write 2nd file while signed out → should NOT be uploaded yet
    writeFileSync(join(syncRoot, "b.txt"), "hi2");
    await sleep(700);
    expect(drive.uploads.length).toBe(uploadCountBefore);

    // --- Phase 3: sign in again ---
    await ctl.signIn();
    // scanAndEnqueue runs synchronously during start(), then queue.drain() resolves it.
    // Allow time for the queue to drain and the upload to complete.
    await sleep(800);

    // b.txt should now be picked up by scanAndEnqueue on re-start
    expect(drive.uploads.map((u) => u.name)).toContain("b.txt");

    // Cleanup: stop the engine to release watchers
    await ctl.signOut();
  }, 15_000);
});
