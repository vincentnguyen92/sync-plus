import chokidar, { FSWatcher } from "chokidar";
import { relative } from "node:path";
import { WATCH_AWAIT_WRITE_FINISH_MS } from "../config";

export type WatchEventKind = "add" | "change" | "unlink";
export type WatchHandler = (kind: WatchEventKind, relPath: string) => void;

export async function startWatcher(
  rootDir: string,
  handler: WatchHandler
): Promise<() => Promise<void>> {
  const watcher: FSWatcher = chokidar.watch(rootDir, {
    persistent: true,
    ignoreInitial: true,
    awaitWriteFinish: {
      stabilityThreshold: WATCH_AWAIT_WRITE_FINISH_MS,
      pollInterval: 100,
    },
    ignored: /(^|[\\/])\.(?!syncignore(?:$|[\\/]))/,
  });

  watcher.on("add", (p) => handler("add", relative(rootDir, p)));
  watcher.on("change", (p) => handler("change", relative(rootDir, p)));
  watcher.on("unlink", (p) => handler("unlink", relative(rootDir, p)));

  await new Promise<void>((resolve) => watcher.once("ready", () => resolve()));
  return async () => {
    await watcher.close();
  };
}
