import { describe, it, expect } from "vitest";
import { mkdtempSync, writeFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startWatcher } from "../../src/engine/watcher";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("startWatcher", () => {
  it("emits add/change/unlink events for files", async () => {
    const dir = mkdtempSync(join(tmpdir(), "synctool-watch-"));
    const events: { kind: string; path: string }[] = [];

    const stop = await startWatcher(dir, (kind, path) => {
      events.push({ kind, path });
    });

    writeFileSync(join(dir, "a.txt"), "hi");
    await sleep(800);
    writeFileSync(join(dir, "a.txt"), "modified");
    await sleep(800);
    unlinkSync(join(dir, "a.txt"));
    await sleep(800);

    await stop();
    const kinds = events.filter((e) => e.path === "a.txt").map((e) => e.kind);
    expect(kinds).toContain("add");
    expect(kinds).toContain("change");
    expect(kinds).toContain("unlink");
  }, 10_000);

  it("emits events for .syncignore but ignores other dotfiles", async () => {
    const dir = mkdtempSync(join(tmpdir(), "synctool-watch-"));
    const events: { kind: string; path: string }[] = [];

    const stop = await startWatcher(dir, (kind, path) => {
      events.push({ kind, path });
    });

    writeFileSync(join(dir, ".syncignore"), "*.log\n");
    writeFileSync(join(dir, ".DS_Store"), "junk");
    await sleep(800);

    await stop();
    const paths = events.map((e) => e.path);
    expect(paths).toContain(".syncignore");
    expect(paths).not.toContain(".DS_Store");
  }, 10_000);
});
