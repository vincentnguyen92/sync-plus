import { readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import type { DriveClient, RemoteFile, RemoteFolder } from "../drive/client";

export interface DiffEntry {
  path: string;
  remote?: RemoteFile;
  localMtimeMs?: number;
  localSize?: number;
}

export interface FirstRunDiff {
  localOnly: DiffEntry[];
  remoteOnly: DiffEntry[];
  both: DiffEntry[];
  folders: RemoteFolder[];
}

export async function computeFirstRunDiff(opts: {
  syncRoot: string;
  drive: Pick<DriveClient, "listFolderRecursive">;
  rootDriveId: string;
}): Promise<FirstRunDiff> {
  const remote = await opts.drive.listFolderRecursive(opts.rootDriveId);
  const remoteByPath = new Map(remote.files.map((f) => [f.path, f]));

  const localPaths: { path: string; mtime: number; size: number }[] = [];
  const walk = (abs: string): void => {
    for (const e of readdirSync(abs, { withFileTypes: true })) {
      const child = join(abs, e.name);
      if (e.isDirectory()) walk(child);
      else if (e.isFile()) {
        const s = statSync(child);
        localPaths.push({
          path: relative(opts.syncRoot, child),
          mtime: s.mtimeMs,
          size: s.size,
        });
      }
    }
  };
  walk(opts.syncRoot);

  const localOnly: DiffEntry[] = [];
  const both: DiffEntry[] = [];
  for (const l of localPaths) {
    const r = remoteByPath.get(l.path);
    if (r) {
      both.push({ path: l.path, remote: r, localMtimeMs: l.mtime, localSize: l.size });
      remoteByPath.delete(l.path);
    } else {
      localOnly.push({ path: l.path, localMtimeMs: l.mtime, localSize: l.size });
    }
  }
  const remoteOnly: DiffEntry[] = [...remoteByPath.values()].map((r) => ({
    path: r.path,
    remote: r,
  }));

  return { localOnly, remoteOnly, both, folders: remote.folders };
}
