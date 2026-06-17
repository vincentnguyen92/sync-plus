import { describe, it, expect } from "vitest";
import { mkdtempSync, writeFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { detectLocalChange } from "../../src/engine/change-detect";
import type { FileRow } from "../../src/state/types";

function mkFile(dir: string, name: string, content: string) {
  const p = join(dir, name);
  writeFileSync(p, content);
  return p;
}

function rowFor(absPath: string, relPath: string): FileRow {
  const s = statSync(absPath);
  return {
    path: relPath,
    drive_file_id: "ID",
    local_mtime: s.mtimeMs,
    local_size: s.size,
    local_hash: null,
    drive_mtime: s.mtimeMs,
    last_synced_at: Date.now(),
  };
}

describe("detectLocalChange", () => {
  it("returns 'new' when no row exists", () => {
    const dir = mkdtempSync(join(tmpdir(), "synctool-"));
    const abs = mkFile(dir, "a.txt", "hi");
    expect(detectLocalChange(abs, "a.txt", undefined)).toBe("new");
  });

  it("returns 'unchanged' when mtime+size match the row", () => {
    const dir = mkdtempSync(join(tmpdir(), "synctool-"));
    const abs = mkFile(dir, "a.txt", "hi");
    const row = rowFor(abs, "a.txt");
    expect(detectLocalChange(abs, "a.txt", row)).toBe("unchanged");
  });

  it("returns 'modified' when size differs", () => {
    const dir = mkdtempSync(join(tmpdir(), "synctool-"));
    const abs = mkFile(dir, "a.txt", "hi");
    const row = rowFor(abs, "a.txt");
    writeFileSync(abs, "hi there");
    expect(detectLocalChange(abs, "a.txt", row)).toBe("modified");
  });
});
