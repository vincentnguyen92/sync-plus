import { statSync } from "node:fs";
import type { FileRow } from "../state/types";

export type ChangeKind = "new" | "modified" | "unchanged";

export function detectLocalChange(
  absPath: string,
  _relPath: string,
  row: FileRow | undefined
): ChangeKind {
  const s = statSync(absPath);
  if (!row) return "new";
  if (s.mtimeMs > row.local_mtime) return "modified";
  if (s.size !== row.local_size) return "modified";
  return "unchanged";
}
