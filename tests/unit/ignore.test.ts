import { describe, it, expect } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IgnoreFilter } from "../../src/ignore/filter";

describe("IgnoreFilter", () => {
  it("returns false for paths not in ignore", () => {
    const f = IgnoreFilter.fromString("");
    expect(f.isIgnored("foo.txt")).toBe(false);
  });

  it("matches gitignore-style globs", () => {
    const f = IgnoreFilter.fromString("*.log\nnode_modules/\n");
    expect(f.isIgnored("debug.log")).toBe(true);
    expect(f.isIgnored("node_modules/foo/bar.js")).toBe(true);
    expect(f.isIgnored("src/app.js")).toBe(false);
  });

  it("ignores .DS_Store and .git by default", () => {
    const f = IgnoreFilter.withDefaults("");
    expect(f.isIgnored(".DS_Store")).toBe(true);
    expect(f.isIgnored(".git/HEAD")).toBe(true);
  });

  it("loads from disk when .syncignore exists", () => {
    const tmp = mkdtempSync(join(tmpdir(), "synctool-"));
    writeFileSync(join(tmp, ".syncignore"), "*.tmp\n");
    const f = IgnoreFilter.fromFolder(tmp);
    expect(f.isIgnored("scratch.tmp")).toBe(true);
  });

  it("falls back to defaults when .syncignore is missing", () => {
    const tmp = mkdtempSync(join(tmpdir(), "synctool-"));
    const f = IgnoreFilter.fromFolder(tmp);
    expect(f.isIgnored(".DS_Store")).toBe(true);
  });
});
