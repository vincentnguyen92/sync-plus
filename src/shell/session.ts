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
  validateFolder?: (drive: DriveClient, folderId: string) => Promise<FolderValidationResult>;
  wipeState?: () => Promise<void>;
  getStoredRootId?: () => string | null;
  onFatal: (err: Error) => void;
}

type State = "starting" | "signed-in" | "signed-out" | "transitioning";

export class SessionController {
  private state: State = "starting";
  private engine: Engine | null = null;
  private creds: OAuthCredentials["installed"] | null = null;
  private consentAbort: AbortController | null = null;

  constructor(private deps: SessionDeps) {}

  pendingCount(): number {
    return this.engine?.pendingCount() ?? 0;
  }

  isPaused(): boolean {
    return this.engine?.isPaused() ?? false;
  }

  isSignedIn(): boolean {
    return this.state === "signed-in";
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
    let token: string | null;
    try {
      token = await this.deps.tokenStore.getRefreshToken();
    } catch (err) {
      this.deps.onFatal(err as Error);
      return;
    }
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
    if (!this.creds) return;
    // Re-entrant: if a previous consent flow is still pending (user closed the
    // browser tab without finishing), cancel it so this click can start fresh.
    if (this.state === "transitioning" && this.consentAbort) {
      this.consentAbort.abort();
    } else if (this.state !== "signed-out") {
      return;
    }
    this.state = "transitioning";

    const abort = new AbortController();
    this.consentAbort = abort;

    let refresh: string;
    try {
      refresh = await this.deps.driveFactory.runConsentFlow({
        creds: this.creds,
        tokenStore: this.deps.tokenStore,
        openBrowser: this.deps.openBrowser,
        signal: abort.signal,
      });
    } catch (err) {
      // If this flow was aborted because the user clicked Sign in again, a new
      // signIn() is already running and owns the new abort controller. Stay
      // out of its way — only the active flow updates UI state.
      if (this.consentAbort !== abort) return;
      this.consentAbort = null;
      this.deps.showErrorDialog("Sign in failed", String((err as Error).message ?? err));
      this.toSignedOut();
      return;
    }
    if (this.consentAbort !== abort) return;
    this.consentAbort = null;

    const drive = this.deps.driveFactory.buildDriveClient(this.creds, refresh);

    const storedRootId = this.deps.getStoredRootId?.() ?? null;
    let validation: FolderValidationResult = "ok";
    if (storedRootId && this.deps.validateFolder) {
      try {
        validation = await this.deps.validateFolder(drive, storedRootId);
      } catch (err) {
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
        this.toSignedOut();
        return;
      }
      await (this.deps.wipeState?.() ?? Promise.resolve());
      let engine: Engine;
      try {
        engine = this.deps.engineFactory({
          drive,
          syncRoot: this.deps.syncRoot,
          onAuthInvalid: () => { void this.handleAuthInvalid(); },
        });
      } catch (err) {
        this.deps.onFatal(err as Error);
        return;
      }
      try {
        await engine.bootstrap({
          rootFolderName: this.deps.rootFolderName,
          confirm: async () => true,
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
    let engine: Engine;
    try {
      engine = this.deps.engineFactory({
        drive,
        syncRoot: this.deps.syncRoot,
        onAuthInvalid: () => { void this.handleAuthInvalid(); },
      });
    } catch (err) {
      this.deps.onFatal(err as Error);
      return;
    }
    try {
      if (engine.needsBootstrap()) {
        await engine.bootstrap({
          rootFolderName: this.deps.rootFolderName,
          confirm: async () => true,
        });
      }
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

