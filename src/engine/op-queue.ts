import { isAuthError } from "../drive/errors";

export type OpKind = "push" | "pull" | "delete-local" | "delete-remote";

export interface Op {
  kind: OpKind;
  path: string;
}

export interface OpQueueOptions {
  initialBackoffMs?: number;
  maxBackoffMs?: number;
  maxAttempts?: number;
  onError?: (op: Op, err: Error) => void;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class OpQueue {
  private queue: Op[] = [];
  private inflight = false;
  private opts: Required<Omit<OpQueueOptions, "onError">> & Pick<OpQueueOptions, "onError">;

  constructor(
    private handler: (op: Op) => Promise<void>,
    opts: OpQueueOptions = {}
  ) {
    this.opts = {
      initialBackoffMs: opts.initialBackoffMs ?? 1000,
      maxBackoffMs: opts.maxBackoffMs ?? 60_000,
      maxAttempts: opts.maxAttempts ?? 8,
      onError: opts.onError,
    };
  }

  enqueue(op: Op): void {
    const last = this.queue[this.queue.length - 1];
    if (last && last.kind === op.kind && last.path === op.path) return;
    this.queue.push(op);
    void this.tick();
  }

  size(): number {
    return this.queue.length;
  }

  async drain(): Promise<void> {
    while (this.queue.length > 0 || this.inflight) {
      await sleep(5);
    }
  }

  clear(): void {
    this.queue = [];
  }

  private async tick(): Promise<void> {
    if (this.inflight) return;
    const op = this.queue[0];
    if (!op) return;
    this.inflight = true;
    try {
      await this.runWithRetry(op);
    } finally {
      this.queue.shift();
      this.inflight = false;
      if (this.queue.length > 0) void this.tick();
    }
  }

  private async runWithRetry(op: Op): Promise<void> {
    let attempt = 0;
    let backoff = this.opts.initialBackoffMs;
    while (attempt < this.opts.maxAttempts) {
      attempt++;
      try {
        await this.handler(op);
        return;
      } catch (err) {
        if (isAuthError(err) || attempt >= this.opts.maxAttempts) {
          this.opts.onError?.(op, err as Error);
          return;
        }
        await sleep(backoff);
        backoff = Math.min(backoff * 2, this.opts.maxBackoffMs);
      }
    }
  }
}
