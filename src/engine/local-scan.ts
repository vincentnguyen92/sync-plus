import { readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import type { StateRepo } from "../state/repo";
import type { OpQueue } from "./op-queue";
import type { IgnoreFilter } from "../ignore/filter";
import { detectLocalChange } from "./change-detect";

export function scanAndEnqueue(opts: {
  syncRoot: string;
  repo: StateRepo;
  queue: OpQueue;
  ignore: IgnoreFilter;
}): void {
  const seen = new Set<string>();

  const walk = (abs: string): void => {
    for (const entry of readdirSync(abs, { withFileTypes: true })) {
      const childAbs = join(abs, entry.name);
      const rel = relative(opts.syncRoot, childAbs);
      if (opts.ignore.isIgnored(rel)) continue;
      if (entry.isDirectory()) {
        walk(childAbs);
      } else if (entry.isFile()) {
        seen.add(rel);
        const row = opts.repo.getFile(rel);
        const change = detectLocalChange(childAbs, rel, row);
        if (change !== "unchanged") {
          opts.queue.enqueue({ kind: "push", path: rel });
        }
      }
    }
  };

  walk(opts.syncRoot);

  for (const row of opts.repo.listFiles()) {
    if (!seen.has(row.path)) {
      opts.queue.enqueue({ kind: "delete-remote", path: row.path });
    }
  }
}
