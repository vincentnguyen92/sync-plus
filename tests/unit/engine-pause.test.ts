import { describe, it, expect } from "vitest";
import { Engine } from "../../src/engine/engine";

describe("Engine pause/resume", () => {
  it("toggles paused state", () => {
    const engine = new Engine({
      drive: {} as any,
      syncRoot: "/tmp/synctool-pause-test",
      repoPath: ":memory:",
      pollIntervalMs: 60_000,
    });
    expect(engine.isPaused()).toBe(false);
    engine.pause();
    expect(engine.isPaused()).toBe(true);
    engine.resume();
    expect(engine.isPaused()).toBe(false);
  });
});
