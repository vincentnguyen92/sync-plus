import type { DriveClient, DriveChange } from "../drive/client";
import { StateRepo } from "../state/repo";
import { IgnoreFilter } from "../ignore/filter";
import { OpQueue } from "./op-queue";
import { startWatcher } from "./watcher";
import { PullWorker } from "./pull-worker";
import { makeOpHandler, PendingDownload } from "./handlers";
import { scanAndEnqueue } from "./local-scan";
import { computeFirstRunDiff, FirstRunDiff } from "./first-run";
import { isAuthError } from "../drive/errors";
import {
  PULL_POLL_INTERVAL_MS,
  QUIT_FLUSH_TIMEOUT_MS,
  STATE_DB_PATH,
} from "../config";

export interface EngineDeps {
  drive: DriveClient;
  syncRoot: string;
  repoPath?: string;
  pollIntervalMs?: number;
  trash?: (p: string) => Promise<void>;
  onAuthInvalid?: () => void;
}

export class Engine {
  private repo: StateRepo;
  private ignore: IgnoreFilter;
  private queue: OpQueue;
  private pendingDownload: Record<string, PendingDownload> = {};
  private stopWatcher: (() => Promise<void>) | null = null;
  private pullWorker: PullWorker;
  private syncRoot: string;
  private drive: DriveClient;
  private paused = false;
  private authInvalidFired = false;
  private deps: EngineDeps;

  constructor(deps: EngineDeps) {
    this.drive = deps.drive;
    this.deps = deps;
    this.syncRoot = deps.syncRoot;
    this.repo = new StateRepo(deps.repoPath ?? STATE_DB_PATH);
    this.ignore = IgnoreFilter.fromFolder(deps.syncRoot);

    const handler = makeOpHandler({
      drive: deps.drive,
      repo: this.repo,
      syncRoot: deps.syncRoot,
      pendingDownload: this.pendingDownload,
      trash: deps.trash,
    });
    this.queue = new OpQueue(handler, {
      onError: (op, err) => {
        if (isAuthError(err)) this.fireAuthInvalid();
        else console.error(`[op-queue] ${op.kind} ${op.path} failed:`, err);
      },
    });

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
  }

  needsBootstrap(): boolean {
    return !this.repo.getMeta("drive_page_token");
  }

  async start(): Promise<void> {
    await this.pullWorker.pollOnce();
    scanAndEnqueue({
      syncRoot: this.syncRoot,
      repo: this.repo,
      queue: this.queue,
      ignore: this.ignore,
    });
    await this.queue.drain();
    this.stopWatcher = await startWatcher(this.syncRoot, (kind, rel) => {
      if (this.paused) return;
      if (rel === ".syncignore") {
        this.ignore = IgnoreFilter.fromFolder(this.syncRoot);
        if (kind === "unlink") this.queue.enqueue({ kind: "delete-remote", path: rel });
        else this.queue.enqueue({ kind: "push", path: rel });
        return;
      }
      if (this.ignore.isIgnored(rel)) return;
      if (kind === "unlink") this.queue.enqueue({ kind: "delete-remote", path: rel });
      else this.queue.enqueue({ kind: "push", path: rel });
    });
    this.pullWorker.start();
  }

  async stop(): Promise<void> {
    this.pullWorker.stop();
    if (this.stopWatcher) await this.stopWatcher();
    const deadline = Date.now() + QUIT_FLUSH_TIMEOUT_MS;
    while (this.queue.size() > 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 100));
    }
    this.repo.close();
  }

  pendingCount(): number {
    return this.queue.size();
  }

  pause(): void {
    this.paused = true;
    this.pullWorker.stop();
  }

  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    this.pullWorker.start();
  }

  isPaused(): boolean {
    return this.paused;
  }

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
    setImmediate(() => this.deps.onAuthInvalid?.());
  }

  async bootstrap(opts: {
    rootFolderName: string;
    confirm: (diff: FirstRunDiff) => Promise<boolean>;
  }): Promise<void> {
    if (this.repo.getMeta("drive_page_token")) {
      throw new Error("bootstrap called but drive_page_token already exists");
    }

    let rootId = this.repo.getMeta("sync_root_drive_id");
    if (!rootId) {
      rootId = await this.drive.createFolder(opts.rootFolderName, "root");
      this.repo.setMeta("sync_root_drive_id", rootId);
      this.repo.setMeta("sync_root_local", this.syncRoot);
    }

    const diff = await computeFirstRunDiff({
      syncRoot: this.syncRoot,
      drive: this.drive,
      rootDriveId: rootId,
    });

    const ok = await opts.confirm(diff);
    if (!ok) throw new Error("first-run cancelled by user");

    for (const f of diff.folders) {
      this.repo.upsertFolder({ path: f.path, drive_folder_id: f.id });
    }

    for (const e of diff.localOnly) this.queue.enqueue({ kind: "push", path: e.path });
    for (const e of diff.remoteOnly) {
      if (!e.remote) continue;
      this.pendingDownload[e.path] = {
        driveFileId: e.remote.id,
        modifiedTimeMs: e.remote.modifiedTimeMs,
        size: e.remote.size,
      };
      this.queue.enqueue({ kind: "pull", path: e.path });
    }
    for (const e of diff.both) {
      if (!e.remote) continue;
      if ((e.localMtimeMs ?? 0) > e.remote.modifiedTimeMs) {
        this.queue.enqueue({ kind: "push", path: e.path });
      } else if ((e.localMtimeMs ?? 0) < e.remote.modifiedTimeMs) {
        this.pendingDownload[e.path] = {
          driveFileId: e.remote.id,
          modifiedTimeMs: e.remote.modifiedTimeMs,
          size: e.remote.size,
        };
        this.queue.enqueue({ kind: "pull", path: e.path });
      }
    }

    await this.queue.drain();

    const startToken = await this.drive.getStartPageToken();
    this.repo.setMeta("drive_page_token", startToken);
  }

  private handleRemoteChange(ch: DriveChange): void {
    if (ch.removed || !ch.file) {
      const match = this.repo.getFileByDriveId(ch.fileId);
      if (match) this.queue.enqueue({ kind: "delete-local", path: match.path });
      return;
    }
    const f = ch.file;
    const known = this.repo.getFileByDriveId(f.id);
    if (known && f.modifiedTimeMs <= known.drive_mtime) {
      // Echo of a change we already processed (our own push, or a prior pull).
      // listChanges replays our own writes; without this guard, we'd loop or
      // race against a concurrent local delete.
      return;
    }
    const parentFolder = this.findFolderPathByDriveId(f.parentDriveId);
    if (parentFolder === null) return;
    const fullPath = parentFolder ? `${parentFolder}/${f.path}` : f.path;
    if (this.ignore.isIgnored(fullPath)) return;
    this.pendingDownload[fullPath] = {
      driveFileId: f.id,
      modifiedTimeMs: f.modifiedTimeMs,
      size: f.size,
    };
    this.queue.enqueue({ kind: "pull", path: fullPath });
  }

  private findFolderPathByDriveId(driveId: string): string | null {
    if (driveId === this.repo.getMeta("sync_root_drive_id")) return "";
    for (const f of this.repo.listFolders()) {
      if (f.drive_folder_id === driveId) return f.path;
    }
    return null;
  }
}
