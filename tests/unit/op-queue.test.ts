import { describe, it, expect, vi } from "vitest";
import { OpQueue, Op } from "../../src/engine/op-queue";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("OpQueue", () => {
  it("processes ops in FIFO order", async () => {
    const order: string[] = [];
    const q = new OpQueue(async (op: Op) => {
      order.push(op.path);
    });
    q.enqueue({ kind: "push", path: "a" });
    q.enqueue({ kind: "push", path: "b" });
    await q.drain();
    expect(order).toEqual(["a", "b"]);
  });

  it("dedups consecutive ops on the same path", async () => {
    const handled: Op[] = [];
    const q = new OpQueue(async (op) => {
      handled.push(op);
    });
    q.enqueue({ kind: "push", path: "a" });
    q.enqueue({ kind: "push", path: "a" });
    q.enqueue({ kind: "push", path: "a" });
    await q.drain();
    expect(handled).toHaveLength(1);
  });

  it("retries with exponential backoff and eventually succeeds", async () => {
    let attempts = 0;
    const q = new OpQueue(async () => {
      attempts++;
      if (attempts < 3) throw new Error("transient");
    }, { initialBackoffMs: 1, maxBackoffMs: 10 });
    q.enqueue({ kind: "push", path: "a" });
    await q.drain();
    expect(attempts).toBe(3);
  });

  it("gives up after maxAttempts and emits onError", async () => {
    const errors: { op: Op; err: Error }[] = [];
    const q = new OpQueue(async () => {
      throw new Error("permanent");
    }, { initialBackoffMs: 1, maxBackoffMs: 2, maxAttempts: 2, onError: (op, err) => errors.push({ op, err }) });
    q.enqueue({ kind: "push", path: "a" });
    await q.drain();
    expect(errors).toHaveLength(1);
    expect(errors[0].op.path).toBe("a");
  });

  it("size reflects pending ops", async () => {
    const q = new OpQueue(async () => { await sleep(10); });
    q.enqueue({ kind: "push", path: "a" });
    q.enqueue({ kind: "push", path: "b" });
    expect(q.size()).toBeGreaterThan(0);
    await q.drain();
    expect(q.size()).toBe(0);
  });

  it("clear() drops pending ops without running them", async () => {
    const ran: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });

    const q = new OpQueue(async (op) => {
      ran.push(op.path);
      await gate; // blocks until the test releases
    });

    q.enqueue({ kind: "push", path: "a" });
    q.enqueue({ kind: "push", path: "b" });
    q.enqueue({ kind: "push", path: "c" });

    await Promise.resolve(); // let tick() pick up "a" synchronously
    q.clear();
    release();               // allow "a" to finish
    await q.drain();

    expect(ran).toEqual(["a"]);
  });

  it("bails retry loop immediately on auth errors", async () => {
    let attempts = 0;
    const onErr = vi.fn();
    const q = new OpQueue(
      async () => {
        attempts++;
        const err = new Error("401") as Error & { code: number };
        err.code = 401;
        throw err;
      },
      { initialBackoffMs: 1, maxAttempts: 8, onError: onErr }
    );
    q.enqueue({ kind: "push", path: "x" });
    await q.drain();
    expect(attempts).toBe(1); // not retried
    expect(onErr).toHaveBeenCalledTimes(1);
  });
});
