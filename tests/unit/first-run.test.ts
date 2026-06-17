import { describe, it, expect, vi } from "vitest";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { computeFirstRunDiff } from "../../src/engine/first-run";

describe("computeFirstRunDiff", () => {
  it("buckets local-only, remote-only, both", async () => {
    const dir = mkdtempSync(join(tmpdir(), "synctool-fr-"));
    writeFileSync(join(dir, "local.txt"), "hi");
    mkdirSync(join(dir, "shared"));
    writeFileSync(join(dir, "shared/both.txt"), "v1");

    const drive = {
      listFolderRecursive: vi.fn(async () => ({
        files: [
          { id: "ID_REMOTE", path: "remote.txt", parentDriveId: "ROOT", modifiedTimeMs: 100, size: 5, mimeType: "text/plain" },
          { id: "ID_BOTH", path: "shared/both.txt", parentDriveId: "SUB", modifiedTimeMs: 200, size: 5, mimeType: "text/plain" },
        ],
        folders: [
          { id: "SUB", path: "shared", parentDriveId: "ROOT" },
        ],
      })),
    };

    const diff = await computeFirstRunDiff({
      syncRoot: dir,
      drive: drive as any,
      rootDriveId: "ROOT",
    });

    expect(diff.localOnly.map((p) => p.path).sort()).toEqual(["local.txt"]);
    expect(diff.remoteOnly.map((p) => p.path).sort()).toEqual(["remote.txt"]);
    expect(diff.both.map((p) => p.path).sort()).toEqual(["shared/both.txt"]);
  });
});
