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
