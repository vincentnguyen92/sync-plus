import ignore, { Ignore } from "ignore";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const DEFAULTS = [".DS_Store", ".git/"];

export class IgnoreFilter {
  private ig: Ignore;

  private constructor(rules: string[]) {
    this.ig = ignore().add(rules);
  }

  static fromString(content: string): IgnoreFilter {
    return new IgnoreFilter(content.split("\n").filter((l) => l.trim() !== ""));
  }

  static withDefaults(content: string): IgnoreFilter {
    const lines = content.split("\n").filter((l) => l.trim() !== "");
    return new IgnoreFilter([...DEFAULTS, ...lines]);
  }

  static fromFolder(folder: string): IgnoreFilter {
    const path = join(folder, ".syncignore");
    const content = existsSync(path) ? readFileSync(path, "utf8") : "";
    return IgnoreFilter.withDefaults(content);
  }

  isIgnored(relativePath: string): boolean {
    return this.ig.ignores(relativePath);
  }
}
