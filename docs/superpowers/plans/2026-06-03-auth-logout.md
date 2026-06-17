# Auth — Sign out / Sign in — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add tray-menu Sign out / Sign in actions plus the lifecycle plumbing for the app to run while signed out and to auto-sign-out on revoked tokens.

**Architecture:** A new `SessionController` owns the auth lifecycle (token in keychain ↔ engine running ↔ tray state). Engine gains `stopImmediate()` and an `onAuthInvalid` callback. Tray menu rebuilds per auth state. `main.ts` becomes thin wiring.

**Tech Stack:** TypeScript, Electron, `keytar`, `googleapis`, Vitest.

**Spec:** `docs/superpowers/specs/2026-06-03-auth-logout-design.md`

---

## File structure

**New:**
- `src/drive/errors.ts` — `isAuthError(err)` helper
- `src/shell/session.ts` — `SessionController` class
- `tests/unit/errors.test.ts`
- `tests/unit/session.test.ts`
- `tests/integration/sign-out-sign-in.test.ts`
- `tests/integration/auth-revoked.test.ts`

**Modified:**
- `src/drive/factory.ts` — split into `loadOAuthCredentials`, `runConsentFlow`, `buildDriveClient`; keep `createDriveClient` as a wrapper.
- `src/engine/op-queue.ts` — add `clear()`; bail retry loop early when handler throws an auth error.
- `src/engine/pull-worker.ts` — add `onError` option, invoked when `pollOnce` throws.
- `src/engine/engine.ts` — add `stopImmediate()`, `onAuthInvalid` constructor option, wire `OpQueue.onError` + `PullWorker.onError` to call it on auth errors.
- `src/shell/tray.ts` — extend `TrayHooks` with `onSignOut`, `onSignIn`; rebuild menu per status.
- `src/main.ts` — replace inline lifecycle with `SessionController.start()`.

**Note about TokenStore:** the existing `clear()` method in `src/drive/token-store.ts` already does what the spec called `clearRefreshToken()`. Use `clear()` everywhere — no change needed to that file.

---

## Task 1: `isAuthError` helper

**Files:**
- Create: `src/drive/errors.ts`
- Test: `tests/unit/errors.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// tests/unit/errors.test.ts
import { describe, it, expect } from "vitest";
import { isAuthError } from "../../src/drive/errors";

describe("isAuthError", () => {
  it("returns true for googleapis 401 GaxiosError shape", () => {
    expect(isAuthError({ code: 401 })).toBe(true);
    expect(isAuthError({ status: 401 })).toBe(true);
    expect(isAuthError({ response: { status: 401 } })).toBe(true);
  });

  it("returns true for OAuth invalid_grant", () => {
    expect(isAuthError({ message: "invalid_grant: Token has been expired or revoked." })).toBe(true);
    expect(isAuthError({ response: { data: { error: "invalid_grant" } } })).toBe(true);
  });

  it("returns false for other errors", () => {
    expect(isAuthError({ code: 500 })).toBe(false);
    expect(isAuthError(new Error("ENOENT"))).toBe(false);
    expect(isAuthError(null)).toBe(false);
    expect(isAuthError(undefined)).toBe(false);
    expect(isAuthError("string error")).toBe(false);
  });
});
```

- [ ] **Step 2: Run the test, verify it fails**

Run: `npx vitest run tests/unit/errors.test.ts`
Expected: FAIL — `Cannot find module '../../src/drive/errors'`

- [ ] **Step 3: Implement**

```ts
// src/drive/errors.ts
export function isAuthError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: unknown; status?: unknown; message?: unknown; response?: { status?: unknown; data?: { error?: unknown } } };
  if (e.code === 401 || e.status === 401) return true;
  if (e.response?.status === 401) return true;
  if (e.response?.data?.error === "invalid_grant") return true;
  if (typeof e.message === "string" && e.message.includes("invalid_grant")) return true;
  return false;
}
```

- [ ] **Step 4: Run the test, verify it passes**

Run: `npx vitest run tests/unit/errors.test.ts`
Expected: PASS, 3/3.

- [ ] **Step 5: Commit**

```bash
git add src/drive/errors.ts tests/unit/errors.test.ts
git commit -m "feat(drive): add isAuthError helper for 401/invalid_grant detection"
```

---

## Task 2: `OpQueue.clear()` + early bail on auth errors

**Files:**
- Modify: `src/engine/op-queue.ts`
- Test: `tests/unit/op-queue.test.ts` (extend)

- [ ] **Step 1: Write the failing tests**

Append to `tests/unit/op-queue.test.ts` (read the file first to see its existing structure; add inside the existing `describe` block):

```ts
import { isAuthError } from "../../src/drive/errors";

it("clear() drops pending ops without running them", async () => {
  const ran: string[] = [];
  const q = new OpQueue(async (op) => {
    ran.push(op.path);
    await new Promise((r) => setTimeout(r, 50));
  });
  q.enqueue({ kind: "push", path: "a" });
  q.enqueue({ kind: "push", path: "b" });
  q.enqueue({ kind: "push", path: "c" });
  await new Promise((r) => setTimeout(r, 10)); // let "a" start
  q.clear();
  await q.drain();
  expect(ran).toEqual(["a"]); // only the in-flight one finishes
});

it("bails retry loop immediately on auth errors", async () => {
  let attempts = 0;
  const onErr = vi.fn();
  const q = new OpQueue(
    async () => { attempts++; throw { code: 401 }; },
    { initialBackoffMs: 1, maxAttempts: 8, onError: onErr }
  );
  q.enqueue({ kind: "push", path: "x" });
  await q.drain();
  expect(attempts).toBe(1); // not retried
  expect(onErr).toHaveBeenCalledTimes(1);
});
```

Make sure the file imports `vi` from vitest. If it doesn't, change the existing import line:
- From: `import { describe, it, expect } from "vitest";`
- To: `import { describe, it, expect, vi } from "vitest";`

- [ ] **Step 2: Run the tests, verify they fail**

Run: `npx vitest run tests/unit/op-queue.test.ts`
Expected: 2 new tests fail — `clear` is not a function; the auth-error test fails because the queue retries 8 times.

- [ ] **Step 3: Implement `clear()` and the auth-error bail**

Edit `src/engine/op-queue.ts`. Add the `isAuthError` import at the top:

```ts
import { isAuthError } from "../drive/errors";
```

Add the `clear` method inside the class (after `drain`):

```ts
clear(): void {
  this.queue = [];
}
```

Replace the catch block in `runWithRetry` (currently lines 73-80) with:

```ts
} catch (err) {
  if (isAuthError(err) || attempt >= this.opts.maxAttempts) {
    this.opts.onError?.(op, err as Error);
    return;
  }
  await sleep(backoff);
  backoff = Math.min(backoff * 2, this.opts.maxBackoffMs);
}
```

- [ ] **Step 4: Run all op-queue tests, verify they pass**

Run: `npx vitest run tests/unit/op-queue.test.ts`
Expected: PASS — all tests including the 2 new ones.

- [ ] **Step 5: Commit**

```bash
git add src/engine/op-queue.ts tests/unit/op-queue.test.ts
git commit -m "feat(op-queue): add clear() and bail retry on auth errors"
```

---

## Task 3: `PullWorker.onError` callback

**Files:**
- Modify: `src/engine/pull-worker.ts`
- Test: `tests/unit/pull-worker.test.ts` (extend)

- [ ] **Step 1: Write the failing test**

Append to `tests/unit/pull-worker.test.ts` inside the existing `describe` block (read the file first if you're unsure of its structure):

```ts
it("invokes onError when pollOnce throws", async () => {
  const onError = vi.fn();
  const w = new PullWorker({
    drive: { listChanges: async () => { throw { code: 401 }; } } as any,
    getPageToken: () => "tok",
    setPageToken: () => {},
    onChange: () => {},
    pollIntervalMs: 10,
    onError,
  });
  w.start();
  await new Promise((r) => setTimeout(r, 40));
  w.stop();
  expect(onError).toHaveBeenCalled();
  expect((onError.mock.calls[0][0] as { code: number }).code).toBe(401);
});
```

Make sure `vi` is imported; if needed:
- From: `import { describe, it, expect } from "vitest";`
- To: `import { describe, it, expect, vi } from "vitest";`

- [ ] **Step 2: Run the test, verify it fails**

Run: `npx vitest run tests/unit/pull-worker.test.ts`
Expected: FAIL — `onError` is not in `PullWorkerOptions`, so the type-check fails or the callback is never called.

- [ ] **Step 3: Implement**

Replace `src/engine/pull-worker.ts` entirely with:

```ts
import type { DriveClient, DriveChange } from "../drive/client";

export interface PullWorkerOptions {
  drive: Pick<DriveClient, "listChanges">;
  getPageToken: () => string;
  setPageToken: (token: string) => void;
  onChange: (change: DriveChange) => void;
  pollIntervalMs: number;
  onError?: (err: unknown) => void;
}

export class PullWorker {
  private timer: NodeJS.Timeout | null = null;

  constructor(private opts: PullWorkerOptions) {}

  async pollOnce(): Promise<void> {
    const token = this.opts.getPageToken();
    const result = await this.opts.drive.listChanges(token);
    for (const ch of result.changes) this.opts.onChange(ch);
    this.opts.setPageToken(result.newPageToken);
  }

  start(): void {
    if (this.timer) return;
    const loop = async () => {
      try {
        await this.pollOnce();
      } catch (err) {
        this.opts.onError?.(err);
      }
      this.timer = setTimeout(loop, this.opts.pollIntervalMs);
    };
    this.timer = setTimeout(loop, this.opts.pollIntervalMs);
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
```

- [ ] **Step 4: Run the test, verify it passes**

Run: `npx vitest run tests/unit/pull-worker.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/engine/pull-worker.ts tests/unit/pull-worker.test.ts
git commit -m "feat(pull-worker): surface poll errors via onError callback"
```

---

## Task 4: `Engine.stopImmediate()` + `onAuthInvalid`

**Files:**
- Modify: `src/engine/engine.ts`
- Test: `tests/unit/engine-pause.test.ts` (extend) and a new `tests/unit/engine-auth.test.ts`

- [ ] **Step 1: Write the failing tests**

Create `tests/unit/engine-auth.test.ts`:

```ts
import { describe, it, expect, vi } from "vitest";
import { Engine } from "../../src/engine/engine";

const drive401 = {
  listChanges: async () => { throw { code: 401 }; },
  listFolderRecursive: async () => ({ files: [], folders: [] }),
  createFolder: async () => "fake",
  getStartPageToken: async () => "tok",
  uploadFile: async () => { throw { code: 401 }; },
  deleteFile: async () => { throw { code: 401 }; },
  downloadFile: async () => { throw { code: 401 }; },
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
    (engine as any).pullWorker.opts.onError?.({ code: 401 });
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
    (engine as any).pullWorker.opts.onError?.({ code: 401 });
    (engine as any).pullWorker.opts.onError?.({ code: 401 });
    (engine as any).queue.opts.onError?.({ kind: "push", path: "x" }, { code: 401 } as any);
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
```

- [ ] **Step 2: Run the tests, verify they fail**

Run: `npx vitest run tests/unit/engine-auth.test.ts`
Expected: FAIL — `onAuthInvalid` not in `EngineDeps`; `stopImmediate` is not a function.

- [ ] **Step 3: Implement**

Edit `src/engine/engine.ts`. Add to imports:

```ts
import { isAuthError } from "../drive/errors";
```

Update the `EngineDeps` interface (lines 16-22) to:

```ts
export interface EngineDeps {
  drive: DriveClient;
  syncRoot: string;
  repoPath?: string;
  pollIntervalMs?: number;
  trash?: (p: string) => Promise<void>;
  onAuthInvalid?: () => void;
}
```

Add a private field after `private paused = false;` (line 33):

```ts
private authInvalidFired = false;
```

Inside the constructor, after the existing `this.queue = new OpQueue(handler);` line, replace it with this expanded version that wires onError:

```ts
this.queue = new OpQueue(handler, {
  onError: (op, err) => {
    if (isAuthError(err)) this.fireAuthInvalid();
    else console.error(`[op-queue] ${op.kind} ${op.path} failed:`, err);
  },
});
```

In the `pullWorker = new PullWorker({...})` block, add `onError`:

```ts
this.pullWorker = new PullWorker({
  drive: deps.drive,
  getPageToken: () => this.repo.getMeta("drive_page_token") ?? "",
  setPageToken: (t) => this.repo.setMeta("drive_page_token", t),
  onChange: (ch) => this.handleRemoteChange(ch),
  pollIntervalMs: deps.pollIntervalMs ?? PULL_POLL_INTERVAL_MS,
  onError: (err) => {
    if (isAuthError(err)) this.fireAuthInvalid();
  },
});
```

Add these methods after `isPaused()` (around line 110):

```ts
async stopImmediate(): Promise<void> {
  this.pullWorker.stop();
  if (this.stopWatcher) await this.stopWatcher();
  this.stopWatcher = null;
  this.queue.clear();
  this.repo.close();
}

private fireAuthInvalid(): void {
  if (this.authInvalidFired) return;
  this.authInvalidFired = true;
  // Defer so callback can call stopImmediate without re-entering.
  setImmediate(() => {
    const deps = (this as any).deps as EngineDeps | undefined;
    deps?.onAuthInvalid?.();
  });
}
```

Wait — `deps` isn't stored as a field. Store it. Add to the constructor body (right after `this.drive = deps.drive;` line 36):

```ts
private deps: EngineDeps;
```

Actually that needs to go in the field declarations. Add this field declaration after `private drive: DriveClient;` (line 32):

```ts
private deps: EngineDeps;
```

And in the constructor body, after `this.drive = deps.drive;`:

```ts
this.deps = deps;
```

Then `fireAuthInvalid` becomes:

```ts
private fireAuthInvalid(): void {
  if (this.authInvalidFired) return;
  this.authInvalidFired = true;
  setImmediate(() => this.deps.onAuthInvalid?.());
}
```

- [ ] **Step 4: Run the tests, verify they pass**

Run: `npx vitest run tests/unit/engine-auth.test.ts tests/unit/engine-pause.test.ts`
Expected: all PASS.

- [ ] **Step 5: Run the full test suite to catch regressions**

Run: `npm test`
Expected: all PASS. If any existing engine integration test fails because the constructor now stores `deps`, update those tests to pass through (likely no change needed).

- [ ] **Step 6: Commit**

```bash
git add src/engine/engine.ts tests/unit/engine-auth.test.ts
git commit -m "feat(engine): add stopImmediate and onAuthInvalid callback"
```

---

## Task 5: Split `drive/factory.ts` into granular exports

**Files:**
- Modify: `src/drive/factory.ts`
- Test: `tests/unit/factory.test.ts` (new)

- [ ] **Step 1: Write the failing test**

Create `tests/unit/factory.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { buildDriveClient } from "../../src/drive/factory";

describe("buildDriveClient", () => {
  it("constructs a DriveClient from creds + refresh token", () => {
    const client = buildDriveClient(
      {
        client_id: "x",
        client_secret: "y",
        redirect_uris: ["http://localhost"],
      },
      "fake-refresh-token"
    );
    // DriveClient is a class; we don't make any network calls here.
    expect(client).toBeDefined();
    expect(typeof (client as any).uploadFile).toBe("function");
  });
});
```

- [ ] **Step 2: Run the test, verify it fails**

Run: `npx vitest run tests/unit/factory.test.ts`
Expected: FAIL — `buildDriveClient` is not exported.

- [ ] **Step 3: Implement**

Replace `src/drive/factory.ts` entirely with:

```ts
import { google } from "googleapis";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DriveClient } from "./client";
import { TokenStore, keychainTokenStore } from "./token-store";
import { runOAuthFlow } from "./oauth";
import { DRIVE_OAUTH_SCOPES } from "../config";

export interface OAuthCredentials {
  installed: { client_id: string; client_secret: string; redirect_uris: string[] };
}

export function loadOAuthCredentials(): OAuthCredentials {
  const path = join(process.cwd(), "credentials.json");
  return JSON.parse(readFileSync(path, "utf8")) as OAuthCredentials;
}

export interface ConsentFlowDeps {
  creds: OAuthCredentials["installed"];
  tokenStore: TokenStore;
  openBrowser: (url: string) => void;
}

export async function runConsentFlow(deps: ConsentFlowDeps): Promise<string> {
  let listeningPort = 0;
  return runOAuthFlow({
    tokenStore: deps.tokenStore,
    buildConsentUrl: (port) => {
      listeningPort = port;
      const oauth2 = new google.auth.OAuth2(
        deps.creds.client_id,
        deps.creds.client_secret,
        `http://localhost:${port}`
      );
      return oauth2.generateAuthUrl({
        access_type: "offline",
        prompt: "consent",
        scope: DRIVE_OAUTH_SCOPES,
      });
    },
    openBrowser: deps.openBrowser,
    exchangeCodeForRefreshToken: async (code) => {
      const oauth2 = new google.auth.OAuth2(
        deps.creds.client_id,
        deps.creds.client_secret,
        `http://localhost:${listeningPort}`
      );
      const { tokens } = await oauth2.getToken(code);
      if (!tokens.refresh_token) {
        throw new Error(
          "Google did not return a refresh_token. Revoke the app at https://myaccount.google.com/permissions and retry."
        );
      }
      return tokens.refresh_token;
    },
  });
}

export function buildDriveClient(
  creds: OAuthCredentials["installed"],
  refreshToken: string
): DriveClient {
  const oauth2 = new google.auth.OAuth2(creds.client_id, creds.client_secret);
  oauth2.setCredentials({ refresh_token: refreshToken });
  const drive = google.drive({ version: "v3", auth: oauth2 });
  return new DriveClient(drive);
}

export async function createDriveClient(opts?: {
  tokenStore?: TokenStore;
  openBrowser?: (url: string) => void;
}): Promise<DriveClient> {
  const tokenStore = opts?.tokenStore ?? keychainTokenStore;
  const creds = loadOAuthCredentials().installed;
  let refresh = await tokenStore.getRefreshToken();
  if (!refresh) {
    refresh = await runConsentFlow({
      creds,
      tokenStore,
      openBrowser: opts?.openBrowser ?? defaultOpenBrowser,
    });
  }
  return buildDriveClient(creds, refresh);
}

function defaultOpenBrowser(url: string): void {
  const { exec } = require("node:child_process") as typeof import("node:child_process");
  exec(`open "${url}"`);
}
```

- [ ] **Step 4: Run the new test plus any existing factory consumers**

Run: `npm test`
Expected: PASS. The existing `createDriveClient` wrapper preserves the original behaviour.

- [ ] **Step 5: Commit**

```bash
git add src/drive/factory.ts tests/unit/factory.test.ts
git commit -m "refactor(drive): split factory into loadCredentials/runConsent/buildClient"
```

---

## Task 6: Tray — auth-aware menu + new hooks

**Files:**
- Modify: `src/shell/tray.ts`
- Test: `tests/unit/tray.test.ts` (new — there isn't one yet)

- [ ] **Step 1: Write the failing test**

Create `tests/unit/tray.test.ts`:

```ts
import { describe, it, expect, vi, beforeEach } from "vitest";

// We test menu structure by capturing what Menu.buildFromTemplate receives.
// Stub the electron module before importing tray.ts.
const capturedTemplates: any[] = [];
vi.mock("electron", () => ({
  Menu: { buildFromTemplate: (tpl: any) => { capturedTemplates.push(tpl); return tpl; } },
  Tray: class { setContextMenu() {} setImage() {} destroy() {} },
  app: { quit: () => {} },
  nativeImage: { createFromPath: () => ({}) },
}));

import { createTray } from "../../src/shell/tray";

const noopHooks = {
  onPause: () => {},
  onResume: () => {},
  onOpenFolder: () => {},
  onQuit: async () => {},
  onSignOut: async () => {},
  onSignIn: async () => {},
};

describe("tray menu", () => {
  beforeEach(() => { capturedTemplates.length = 0; });

  it("idle state shows Pause + Sign out + Quit & flush", () => {
    createTray(noopHooks);
    const tpl = capturedTemplates[capturedTemplates.length - 1];
    const labels = tpl.map((i: any) => i.label).filter(Boolean);
    expect(labels).toContain("Pause");
    expect(labels).toContain("Sign out");
    expect(labels).toContain("Quit & flush");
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
});
```

- [ ] **Step 2: Run the test, verify it fails**

Run: `npx vitest run tests/unit/tray.test.ts`
Expected: FAIL — `onSignOut`/`onSignIn` not in `TrayHooks` type; menu has no Sign out/Sign in items.

- [ ] **Step 3: Implement**

Replace `src/shell/tray.ts` entirely with:

```ts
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

export function createTray(hooks: TrayHooks): TrayController {
  const tray = new Tray(nativeImage.createFromPath(ICON_PATH.idle));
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
        { type: "separator" as const },
        { label: "Sign out", click: async () => { await hooks.onSignOut(); } },
        { label: "Quit & flush", click: async () => { await hooks.onQuit(); app.quit(); } },
      ];
    }
    const menu = Menu.buildFromTemplate(template as any);
    tray.setContextMenu(menu);
    tray.setImage(nativeImage.createFromPath(ICON_PATH[status]));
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
```

- [ ] **Step 4: Run the tests, verify they pass**

Run: `npx vitest run tests/unit/tray.test.ts`
Expected: PASS, 3/3.

- [ ] **Step 5: Commit**

```bash
git add src/shell/tray.ts tests/unit/tray.test.ts
git commit -m "feat(shell): auth-aware tray menu with Sign in/Sign out items"
```

---

## Task 7: `SessionController`

**Files:**
- Create: `src/shell/session.ts`
- Test: `tests/unit/session.test.ts`

- [ ] **Step 1: Write the failing tests**

Create `tests/unit/session.test.ts`:

```ts
import { describe, it, expect, vi, beforeEach } from "vitest";
import { SessionController } from "../../src/shell/session";
import type { TokenStore } from "../../src/drive/token-store";

function makeTokenStore(initial: string | null = null): TokenStore & { value: string | null } {
  let v = initial;
  return {
    value: initial,
    getRefreshToken: async () => v,
    setRefreshToken: async (t) => { v = t; (this as any).value = t; },
    clear: async () => { v = null; (this as any).value = null; },
  } as any;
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
    const engine = { start: vi.fn(async () => {}), stopImmediate: vi.fn(async () => {}), pendingCount: () => 0 };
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
    const engine = { start: vi.fn(async () => {}), stopImmediate: vi.fn(async () => {}), pendingCount: () => 0 };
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

  it("signIn runs OAuth, validates folder, starts engine", async () => {
    const tray = makeTray();
    const engine = { start: vi.fn(async () => {}), stopImmediate: vi.fn(async () => {}), pendingCount: () => 0 };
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
    expect(engine.start).toHaveBeenCalled();
    expect(tray.setStatus).toHaveBeenLastCalledWith("idle");
  });

  it("signIn folder-404 prompts wipe and bootstraps fresh", async () => {
    const tray = makeTray();
    const engine = { start: vi.fn(async () => {}), stopImmediate: vi.fn(async () => {}), bootstrap: vi.fn(async () => {}), pendingCount: () => 0 };
    const wipeState = vi.fn(async () => {});
    const ctl = new SessionController({
      tokenStore: makeTokenStore(null),
      tray: tray as any,
      syncRoot: "/tmp/sr",
      rootFolderName: "SyncTool-test",
      driveFactory: factoryMocks,
      engineFactory: () => engine,
      validateFolder: vi.fn(async () => "not-found"),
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
    const engine = { start: vi.fn(async () => {}), stopImmediate: vi.fn(async () => {}), bootstrap: vi.fn(async () => {}), pendingCount: () => 0 };
    const wipeState = vi.fn(async () => {});
    const ctl = new SessionController({
      tokenStore: makeTokenStore(null),
      tray: tray as any,
      syncRoot: "/tmp/sr",
      rootFolderName: "SyncTool-test",
      driveFactory: factoryMocks,
      engineFactory: () => engine,
      validateFolder: vi.fn(async () => "not-found"),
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
    const engine = { start: vi.fn(async () => {}), stopImmediate: vi.fn(async () => {}), pendingCount: () => 0 };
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
    const engine = { start: vi.fn(async () => {}), stopImmediate: vi.fn(async () => {}), pendingCount: () => 0 };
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
});
```

- [ ] **Step 2: Run the tests, verify they fail**

Run: `npx vitest run tests/unit/session.test.ts`
Expected: FAIL — `SessionController` does not exist.

- [ ] **Step 3: Implement**

Create `src/shell/session.ts`:

```ts
import type { TrayController } from "./tray";
import type { TokenStore } from "../drive/token-store";
import type { DriveClient } from "../drive/client";
import type { Engine } from "../engine/engine";
import type {
  OAuthCredentials,
  loadOAuthCredentials,
  runConsentFlow,
  buildDriveClient,
} from "../drive/factory";

export type FolderValidationResult = "ok" | "not-found" | "forbidden";

export interface DriveFactory {
  loadOAuthCredentials: typeof loadOAuthCredentials;
  runConsentFlow: typeof runConsentFlow;
  buildDriveClient: typeof buildDriveClient;
}

export interface EngineFactoryDeps {
  drive: DriveClient;
  syncRoot: string;
  onAuthInvalid: () => void;
}

export type EngineFactory = (deps: EngineFactoryDeps) => Engine;

export interface SessionDeps {
  tokenStore: TokenStore;
  tray: TrayController;
  syncRoot: string;
  rootFolderName: string;
  driveFactory: DriveFactory;
  engineFactory: EngineFactory;
  openBrowser: (url: string) => void;
  showConfirmDialog: (message: string, detail: string) => Promise<boolean>;
  showErrorDialog: (title: string, message: string) => void;
  // Validates that syncRootDriveId is accessible. Default impl uses driveClient.
  validateFolder?: (drive: DriveClient, folderId: string) => Promise<FolderValidationResult>;
  // Wipes ~/.synctool. Default impl uses fs.rm.
  wipeState?: () => Promise<void>;
  // Optional: read sync_root_drive_id from existing DB. If not provided, sign-in
  // skips folder validation (treated as "ok").
  getStoredRootId?: () => string | null;
  onFatal: (err: Error) => void;
}

type State = "starting" | "signed-in" | "signed-out" | "transitioning";

export class SessionController {
  private state: State = "starting";
  private engine: Engine | null = null;
  private creds: OAuthCredentials["installed"] | null = null;

  constructor(private deps: SessionDeps) {}

  pendingCount(): number {
    return this.engine?.pendingCount() ?? 0;
  }

  isPaused(): boolean {
    return this.engine?.isPaused() ?? false;
  }

  pause(): void {
    this.engine?.pause();
  }

  resume(): void {
    this.engine?.resume();
  }

  async quit(): Promise<void> {
    if (this.engine) await this.engine.stop();
  }

  async start(): Promise<void> {
    try {
      this.creds = this.deps.driveFactory.loadOAuthCredentials().installed;
    } catch (err) {
      this.deps.onFatal(err as Error);
      return;
    }
    const token = await this.deps.tokenStore.getRefreshToken();
    if (!token) {
      this.toSignedOut();
      return;
    }
    await this.activate(token);
  }

  async signOut(): Promise<void> {
    if (this.state === "signed-out" || this.state === "transitioning") return;
    this.state = "transitioning";
    try {
      if (this.engine) {
        try { await this.engine.stopImmediate(); } catch (err) {
          console.error("[session] engine.stopImmediate threw:", err);
        }
        this.engine = null;
      }
      try { await this.deps.tokenStore.clear(); } catch (err) {
        console.error("[session] tokenStore.clear threw:", err);
      }
    } finally {
      this.toSignedOut();
    }
  }

  async signIn(): Promise<void> {
    if (this.state !== "signed-out" || !this.creds) return;
    this.state = "transitioning";

    let refresh: string;
    try {
      refresh = await this.deps.driveFactory.runConsentFlow({
        creds: this.creds,
        tokenStore: this.deps.tokenStore,
        openBrowser: this.deps.openBrowser,
      });
    } catch (err) {
      // User cancelled or OAuth failed.
      if (!isUserCancel(err)) {
        this.deps.showErrorDialog("Sign in failed", String((err as Error).message ?? err));
      }
      this.toSignedOut();
      return;
    }

    const drive = this.deps.driveFactory.buildDriveClient(this.creds, refresh);

    const storedRootId = this.deps.getStoredRootId?.() ?? null;
    let validation: FolderValidationResult = "ok";
    if (storedRootId && this.deps.validateFolder) {
      try {
        validation = await this.deps.validateFolder(drive, storedRootId);
      } catch (err) {
        // Transient validation error (e.g. network). Surface to user and
        // stay signed out so they can retry. Token is preserved.
        this.deps.showErrorDialog(
          "Sign in failed",
          String((err as Error).message ?? err)
        );
        this.toSignedOut();
        return;
      }
    }

    if (validation === "not-found" || validation === "forbidden") {
      const wipe = await this.deps.showConfirmDialog(
        "Drive folder not accessible",
        "The previously synced Drive folder is no longer accessible (you may have signed in with a different account). Wipe local sync state and start over?"
      );
      if (!wipe) {
        // Stay signed out. Token is already stored — next signIn skips OAuth.
        this.toSignedOut();
        return;
      }
      await (this.deps.wipeState?.() ?? Promise.resolve());
      // Fall through to fresh bootstrap path:
      const engine = this.deps.engineFactory({
        drive,
        syncRoot: this.deps.syncRoot,
        onAuthInvalid: () => { void this.handleAuthInvalid(); },
      });
      try {
        await engine.bootstrap({
          rootFolderName: this.deps.rootFolderName,
          confirm: async () => true, // already confirmed via wipe prompt
        });
        await engine.start();
      } catch (err) {
        this.deps.showErrorDialog("Sign in failed", String((err as Error).message ?? err));
        try { await engine.stopImmediate(); } catch {}
        this.toSignedOut();
        return;
      }
      this.engine = engine;
      this.state = "signed-in";
      this.deps.tray.setStatus("idle");
      return;
    }

    // Normal sign-in: state already exists.
    await this.activate(refresh, drive);
  }

  async handleAuthInvalid(): Promise<void> {
    await this.signOut();
    this.deps.showErrorDialog(
      "Signed out",
      "Google Drive access was revoked. Click Sign in to reconnect."
    );
  }

  private async activate(refreshToken: string, preBuiltDrive?: DriveClient): Promise<void> {
    if (!this.creds) {
      this.deps.onFatal(new Error("activate called without OAuth credentials"));
      return;
    }
    const drive = preBuiltDrive ?? this.deps.driveFactory.buildDriveClient(this.creds, refreshToken);
    const engine = this.deps.engineFactory({
      drive,
      syncRoot: this.deps.syncRoot,
      onAuthInvalid: () => { void this.handleAuthInvalid(); },
    });
    try {
      await engine.start();
    } catch (err) {
      this.deps.onFatal(err as Error);
      return;
    }
    this.engine = engine;
    this.state = "signed-in";
    this.deps.tray.setStatus("idle");
  }

  private toSignedOut(): void {
    this.state = "signed-out";
    this.deps.tray.setStatus("auth-required");
  }
}

function isUserCancel(err: unknown): boolean {
  // The current oauth.ts has no explicit cancel signal. Treat all errors as
  // real errors; this hook exists for future expansion if we add a timeout.
  return false;
}
```

- [ ] **Step 4: Run the tests, verify they pass**

Run: `npx vitest run tests/unit/session.test.ts`
Expected: PASS, 8/8.

If a test fails because the engine factory signature in `SessionController.activate` differs from what the test mock returns: read the failing test, align signatures. Common fix: in tests that don't pass `validateFolder`, the code path skips validation — verify each test sets/omits `validateFolder` consistently with its assertion.

- [ ] **Step 5: Commit**

```bash
git add src/shell/session.ts tests/unit/session.test.ts
git commit -m "feat(shell): add SessionController for sign-out/sign-in lifecycle"
```

---

## Task 8: Rewire `main.ts`

**Files:**
- Modify: `src/main.ts`

- [ ] **Step 1: Read the current main.ts to confirm baseline**

Run: `cat src/main.ts`
Expected: matches the version that imports `createDriveClient`, `Engine`, `StateRepo`, `createTray` and inlines first-run bootstrap.

- [ ] **Step 2: Replace `src/main.ts` entirely with the wiring version**

```ts
import { app, dialog, shell } from "electron";
import { join } from "node:path";
import { hostname } from "node:os";
import { mkdirSync, rmSync } from "node:fs";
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

  const syncRoot = join(app.getPath("home"), "Sync");
  mkdirSync(syncRoot, { recursive: true });

  let controller: SessionController;
  const tray = createTray({
    onPause: () => controller.pause(),
    onResume: () => controller.resume(),
    onOpenFolder: () => shell.openPath(syncRoot),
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
        return id;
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
    if (!controller.isPaused()) {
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
```

- [ ] **Step 3: Type-check the project**

Run: `npm run build`
Expected: no TypeScript errors. If errors complain about the `setInterval` block calling `tray.setStatus("idle")` while the session is signed out, that's a bug — the `setInterval` callback should bail when the controller is signed out. Fix by adding a public `SessionController.isSignedIn(): boolean` method and gate the call:

```ts
// In SessionController:
isSignedIn(): boolean { return this.state === "signed-in"; }
```

```ts
// In main.ts setInterval:
if (controller.isSignedIn() && !controller.isPaused()) {
  tray.setStatus(controller.pendingCount() > 0 ? "syncing" : "idle");
}
```

- [ ] **Step 4: Run the full test suite**

Run: `npm test`
Expected: PASS. Any failure is either a pre-existing test that imports something we removed (fix the import) or a new bug we introduced.

- [ ] **Step 5: Commit**

```bash
git add src/main.ts src/shell/session.ts
git commit -m "feat(main): wire SessionController; add SessionController.isSignedIn"
```

---

## Task 9: Integration test — sign out / sign in cycle

**Files:**
- Create: `tests/integration/sign-out-sign-in.test.ts`

- [ ] **Step 1: Read an existing integration test to learn the fake-drive pattern**

Run: `cat tests/integration/push-flow.test.ts`
Note: identify the `FakeDriveClient` import / construction pattern used. Reuse it.

- [ ] **Step 2: Write the integration test**

Create `tests/integration/sign-out-sign-in.test.ts`. Use the same fake-drive pattern as `push-flow.test.ts`. The test should:

1. Construct a `SessionController` with a real `Engine` factory, real in-memory `TokenStore`, and the fake drive.
2. Call `start()` (no token → auth-required).
3. Call `signIn()` (stubbed `runConsentFlow` returns a token; `validateFolder` returns `"ok"`).
4. Write a file to syncRoot, wait for upload.
5. Call `signOut()` → assert engine stopped, token cleared, tray auth-required.
6. Write another file to syncRoot.
7. Call `signIn()` again → assert the new file gets uploaded after re-start.

Skeleton:

```ts
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { SessionController } from "../../src/shell/session";
import { Engine } from "../../src/engine/engine";
// Use the same FakeDriveClient import as push-flow.test.ts uses.
// e.g. import { FakeDriveClient } from "./helpers/fake-drive";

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
    // (1) Build fake drive + in-memory token store
    // (2) Construct SessionController with engineFactory creating
    //     new Engine({ drive, syncRoot, repoPath: join(dbDir, "state.db"), pollIntervalMs: 50, onAuthInvalid })
    // (3) start → signIn → write file → expect Drive has file
    // (4) signOut → write second file → signIn → expect Drive has second file
  });
});
```

Fill in the skeleton. The point is to exercise the full controller with a real engine.

- [ ] **Step 3: Run the integration test**

Run: `npx vitest run tests/integration/sign-out-sign-in.test.ts`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add tests/integration/sign-out-sign-in.test.ts
git commit -m "test(integration): sign-out then sign-in re-syncs new local files"
```

---

## Task 10: Integration test — token revoked externally

**Files:**
- Create: `tests/integration/auth-revoked.test.ts`

- [ ] **Step 1: Write the test**

Create `tests/integration/auth-revoked.test.ts`. The test should:

1. Build a fake-drive whose `listChanges` returns normal results initially, then starts throwing `{ code: 401 }` after a flag is flipped.
2. Construct controller + engine, start with a token, write a file, wait for it to upload.
3. Flip the flag, wait for the next pull-poll interval.
4. Assert: tray was called with `setStatus("auth-required")`; token store is now empty; engine is stopped (no further uploads succeed).

Use the same `FakeDriveClient` pattern. Add a method/flag like `setReturn401(true)` to the fake.

- [ ] **Step 2: Run the test**

Run: `npx vitest run tests/integration/auth-revoked.test.ts`
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add tests/integration/auth-revoked.test.ts
git commit -m "test(integration): revoked token transitions to auth-required"
```

---

## Task 11: Manual smoke test

**Files:** none

- [ ] **Step 1: Build and start the app**

```bash
npm run build && npm start
```

- [ ] **Step 2: Sign-out smoke**

In the macOS menu bar:
1. Click the SyncTool tray icon → confirm the menu shows **Sign out** above **Quit & flush**.
2. Click **Sign out**.
3. Confirm: tray icon switches to the error icon (auth-required); menu now shows **Sign in** and **Quit** only; no other options.

Verify state via shell:
```bash
security find-generic-password -s "com.synctool.app" -a "google_refresh_token" 2>&1 | tail -2
```
Expected: `The specified item could not be found in the keychain.`

```bash
ls ~/.synctool/state.db
```
Expected: file still exists (soft logout preserves DB).

- [ ] **Step 3: Sign-in smoke (same account)**

1. Click **Sign in** in the tray menu.
2. Browser opens → complete OAuth.
3. Tray returns to idle within a few seconds; menu shows the normal items again.
4. Drop a file into `~/Sync` → it appears in Google Drive within ~30s.

- [ ] **Step 4: Sign-in with a different account (folder validation)**

1. Sign out.
2. Sign in with a Google account that does **not** have access to the existing `SyncTool-{hostname}` Drive folder. (You may need to add a second test user to the OAuth consent screen first.)
3. Expect a dialog: *"Drive folder not accessible … Wipe local sync state and start over?"*
4. Click **Yes** → app wipes `~/.synctool/`, creates a new `SyncTool-{hostname}` folder under the new account, returns to idle.

Verify:
```bash
ls ~/.synctool/state.db
```
Expected: file exists (recreated by bootstrap).

- [ ] **Step 5: Token-revoked smoke**

1. App is running and signed in.
2. Open https://myaccount.google.com/permissions → find the OAuth app → Remove access.
3. Wait up to one pull-poll interval (default 30s).
4. Tray flips to auth-required; an error dialog appears: *"Signed out: Google Drive access was revoked. Click Sign in to reconnect."*

- [ ] **Step 6: Quit the app**

Tray → Quit (in auth-required) or Quit & flush (in idle).

- [ ] **Step 7: Document anything surprising in the spec**

If you found a step that didn't match the spec, update `docs/superpowers/specs/2026-06-03-auth-logout-design.md` with the actual behaviour. Commit the spec update separately:

```bash
git add docs/superpowers/specs/2026-06-03-auth-logout-design.md
git commit -m "docs: update auth-logout spec to match shipped behavior"
```

---

## Done

All 11 tasks complete. The app has Sign out / Sign in in the tray, recovers from external token revocation, and validates folder access after switching accounts.
