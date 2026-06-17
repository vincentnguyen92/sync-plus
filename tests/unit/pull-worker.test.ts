import { describe, it, expect, vi } from "vitest";
import { PullWorker } from "../../src/engine/pull-worker";

describe("PullWorker", () => {
  it("invokes onError when pollOnce throws", async () => {
    const onError = vi.fn();
    const w = new PullWorker({
      drive: {
        listChanges: async () => {
          const err = new Error("401") as Error & { code: number };
          err.code = 401;
          throw err;
        },
      } as any,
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

  it("calls listChanges with current token and emits change events", async () => {
    const fakeDrive = {
      listChanges: vi.fn(async (_token: string) => ({
        changes: [
          {
            fileId: "F1",
            removed: false,
            file: {
              id: "F1",
              path: "a.txt",
              parentDriveId: "ROOT",
              modifiedTimeMs: 12345,
              size: 5,
              mimeType: "text/plain",
            },
          },
        ],
        newPageToken: "TOKEN2",
      })),
    };
    const events: any[] = [];
    let savedToken = "TOKEN1";
    const worker = new PullWorker({
      drive: fakeDrive as any,
      getPageToken: () => savedToken,
      setPageToken: (t) => { savedToken = t; },
      onChange: (ch) => { events.push(ch); },
      pollIntervalMs: 1000,
    });
    await worker.pollOnce();
    expect(fakeDrive.listChanges).toHaveBeenCalledWith("TOKEN1");
    expect(savedToken).toBe("TOKEN2");
    expect(events).toHaveLength(1);
    expect(events[0].fileId).toBe("F1");
  });
});
