import { createReadStream, createWriteStream, statSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import type { DriveClient } from "../drive/client";
import type { StateRepo } from "../state/repo";
import type { Op } from "./op-queue";

export interface PendingDownload {
  driveFileId: string;
  modifiedTimeMs: number;
  size: number;
}

export interface HandlerDeps {
  drive: Pick<DriveClient, "uploadFile" | "downloadFile" | "deleteFile" | "createFolder">;
  repo: StateRepo;
  syncRoot: string;
  pendingDownload?: Record<string, PendingDownload>;
  trash?: (path: string) => Promise<void>;
}

export function makeOpHandler(deps: HandlerDeps): (op: Op) => Promise<void> {
  const trash = deps.trash ?? (async (p: string) => {
    const trashFn = (await import("trash")).default;
    await trashFn([p]);
  });

  return async (op: Op): Promise<void> => {
    switch (op.kind) {
      case "push":
        return push(op.path, deps);
      case "pull":
        return pull(op.path, deps);
      case "delete-local":
        return deleteLocal(op.path, deps, trash);
      case "delete-remote":
        return deleteRemote(op.path, deps);
    }
  };
}

async function push(relPath: string, deps: HandlerDeps): Promise<void> {
  const abs = join(deps.syncRoot, relPath);
  const stat = statSync(abs);
  const existing = deps.repo.getFile(relPath);
  const parentDriveId = await ensureRemoteFolderForPath(relPath, deps);
  const result = await deps.drive.uploadFile({
    name: basename(relPath),
    parentId: parentDriveId,
    fileId: existing?.drive_file_id ?? null,
    body: createReadStream(abs),
    mimeType: guessMime(relPath),
  });
  deps.repo.upsertFile({
    path: relPath,
    drive_file_id: result.id,
    local_mtime: stat.mtimeMs,
    local_size: stat.size,
    local_hash: null,
    drive_mtime: result.modifiedTimeMs,
    last_synced_at: Date.now(),
  });
}

async function pull(relPath: string, deps: HandlerDeps): Promise<void> {
  const meta = deps.pendingDownload?.[relPath];
  if (!meta) throw new Error(`pull: no pending download for ${relPath}`);
  const abs = join(deps.syncRoot, relPath);
  mkdirSync(dirname(abs), { recursive: true });
  const stream = await deps.drive.downloadFile(meta.driveFileId);
  await pipeline(stream, createWriteStream(abs));
  const stat = statSync(abs);
  deps.repo.upsertFile({
    path: relPath,
    drive_file_id: meta.driveFileId,
    local_mtime: stat.mtimeMs,
    local_size: stat.size,
    local_hash: null,
    drive_mtime: meta.modifiedTimeMs,
    last_synced_at: Date.now(),
  });
}

async function deleteLocal(
  relPath: string,
  deps: HandlerDeps,
  trash: (p: string) => Promise<void>
): Promise<void> {
  const abs = join(deps.syncRoot, relPath);
  await trash(abs);
  deps.repo.deleteFile(relPath);
}

async function deleteRemote(relPath: string, deps: HandlerDeps): Promise<void> {
  const row = deps.repo.getFile(relPath);
  if (!row) return;
  await deps.drive.deleteFile(row.drive_file_id);
  deps.repo.deleteFile(relPath);
}

function basename(p: string): string {
  const i = p.lastIndexOf("/");
  return i === -1 ? p : p.slice(i + 1);
}

function guessMime(p: string): string {
  const ext = p.slice(p.lastIndexOf(".") + 1).toLowerCase();
  const map: Record<string, string> = {
    txt: "text/plain", md: "text/markdown", json: "application/json",
    js: "text/javascript", ts: "text/typescript", pdf: "application/pdf",
    png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg",
  };
  return map[ext] ?? "application/octet-stream";
}

async function ensureRemoteFolderForPath(relPath: string, deps: HandlerDeps): Promise<string> {
  const dir = relPath.includes("/") ? relPath.slice(0, relPath.lastIndexOf("/")) : "";
  const root = deps.repo.getMeta("sync_root_drive_id");
  if (!root) throw new Error("sync_root_drive_id not set in meta");
  if (!dir) return root;

  let parent = root;
  let acc = "";
  for (const part of dir.split("/")) {
    acc = acc ? `${acc}/${part}` : part;
    const found = deps.repo.getFolder(acc);
    if (found) {
      parent = found.drive_folder_id;
      continue;
    }
    const newId = await deps.drive.createFolder(part, parent);
    deps.repo.upsertFolder({ path: acc, drive_folder_id: newId });
    parent = newId;
  }
  return parent;
}
