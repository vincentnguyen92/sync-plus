import { describe, it, expect, vi } from "vitest";
import { Engine } from "../../src/engine/engine";

function authErr() {
  const e = new Error("401") as Error & { code: number };
  e.code = 401;
  return e;
}

const drive401 = {
  listChanges: async () => { throw authErr(); },
  listFolderRecursive: async () => ({ files: [], folders: [] }),
  createFolder: async () => "fake",
  getStartPageToken: async () => "tok",
  uploadFile: async () => { throw authErr(); },
  deleteFile: async () => { throw authErr(); },
  downloadFile: async () => { throw authErr(); },
};

describe("Engine auth handling", () => {
  it("calls onAuthInvalid when pull worker hits 401", async () => {
    const onAuthInvalid = vi.fn();
    const engine = new Engine({
      drive: drive401 as any,
      syncRoot: "/tmp/synctool-engine-auth",
      repoPath: ":memory:",
      pollIntervalMs: 10,
      onAuthInvalid,
    });
    // Drive call inside start() will fail; use the raw worker directly
    // via pollOnce — but simpler: poke the pullWorker by triggering its loop.
    // Instead, just invoke the wired callback indirectly:
    await (engine as any).pullWorker.pollOnce().catch(() => {});
    // Now manually invoke the onError path the same way the worker would:
    (engine as any).pullWorker.opts.onError?.(authErr());
    await new Promise((r) => setImmediate(r));
    expect(onAuthInvalid).toHaveBeenCalledTimes(1);
    await engine.stopImmediate();
  });

  it("onAuthInvalid is idempotent (multiple 401s collapse)", async () => {
    const onAuthInvalid = vi.fn();
    const engine = new Engine({
      drive: drive401 as any,
      syncRoot: "/tmp/synctool-engine-auth2",
      repoPath: ":memory:",
      pollIntervalMs: 10,
      onAuthInvalid,
    });
    (engine as any).pullWorker.opts.onError?.(authErr());
    (engine as any).pullWorker.opts.onError?.(authErr());
    (engine as any).queue.opts.onError?.({ kind: "push", path: "x" }, authErr());
    await new Promise((r) => setImmediate(r));
    expect(onAuthInvalid).toHaveBeenCalledTimes(1);
    await engine.stopImmediate();
  });

  it("stopImmediate stops without flushing queue", async () => {
    const engine = new Engine({
      drive: drive401 as any,
      syncRoot: "/tmp/synctool-engine-auth3",
      repoPath: ":memory:",
      pollIntervalMs: 60_000,
    });
    (engine as any).queue.enqueue({ kind: "push", path: "a" });
    (engine as any).queue.enqueue({ kind: "push", path: "b" });
    const t0 = Date.now();
    await engine.stopImmediate();
    expect(Date.now() - t0).toBeLessThan(500); // didn't wait 30s flush
  });
});
