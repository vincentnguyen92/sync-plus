import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { TokenStore } from "../../src/drive/token-store";
import { SessionController } from "../../src/shell/session";
import { Engine } from "../../src/engine/engine";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function authErr() {
  const e = new Error("401") as Error & { code: number };
  e.code = 401;
  return e;
}

function makeFakeDrive() {
  const uploads: { name: string; parent: string }[] = [];
  const flags = { return401: false };
  return {
    uploads,
    flags,
    listChanges: vi.fn(async () => {
      if (flags.return401) throw authErr();
      return { changes: [], newPageToken: "T" };
    }),
    uploadFile: vi.fn(async (input: any) => {
      if (flags.return401) throw authErr();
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

describe("token revoked externally", () => {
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

  it("auto-signs-out when pull worker hits 401", async () => {
    const drive = makeFakeDrive();
    const tokenStore = makeMemoryTokenStore("initial-token");
    const tray = makeTray();
    const showErrorDialog = vi.fn();

    const ctl = new SessionController({
      tokenStore,
      tray: tray as any,
      syncRoot,
      rootFolderName: "SyncTool-test",
      driveFactory: {
        loadOAuthCredentials: () => ({
          installed: { client_id: "x", client_secret: "y", redirect_uris: ["http://localhost"] },
        }),
        runConsentFlow: vi.fn(async () => "new-refresh-token"),
        buildDriveClient: () => drive as any,
      },
      engineFactory: ({ drive, syncRoot, onAuthInvalid }) => {
        const e = new Engine({
          drive,
          syncRoot,
          repoPath: join(dbDir, "state.db"),
          pollIntervalMs: 30, // poll often so 401 surfaces fast
          onAuthInvalid,
        });
        (e as any).repo.setMeta("sync_root_drive_id", "ROOT");
        (e as any).repo.setMeta("drive_page_token", "T0");
        return e;
      },
      openBrowser: () => {},
      showConfirmDialog: async () => true,
      showErrorDialog,
      onFatal: (err) => {
        throw err;
      },
    });

    await ctl.start();
    expect(tray.statusHistory[tray.statusHistory.length - 1]).toBe("idle");

    // Normal upload works
    writeFileSync(join(syncRoot, "a.txt"), "hi");
    await sleep(800);
    expect(drive.uploads.map((u) => u.name)).toContain("a.txt");

    // Flip the flag: now Drive returns 401 for every call
    drive.flags.return401 = true;

    // Wait for the next pull-poll interval + a margin for the setImmediate fireAuthInvalid + signOut to complete
    await sleep(500);

    // Tray should have transitioned to auth-required
    expect(tray.statusHistory).toContain("auth-required");
    // Token store should be empty
    expect(await tokenStore.getRefreshToken()).toBeNull();
    // Revoked dialog should have been shown
    expect(showErrorDialog).toHaveBeenCalled();

    // Write another file → should NOT upload (engine is gone)
    const uploadsAtRevoke = drive.uploads.length;
    writeFileSync(join(syncRoot, "b.txt"), "hi2");
    await sleep(800);
    expect(drive.uploads.length).toBe(uploadsAtRevoke);
  }, 10_000);
});
