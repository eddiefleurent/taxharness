import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function versionParts(version: string): number[] {
  return version.trim().split("-")[0]?.split(".").map(Number) ?? [];
}

export function isOlderVersion(actual: string, pinned: string): boolean {
  const have = versionParts(actual);
  const need = versionParts(pinned);
  const at = need.findIndex((part, index) => part !== (have[index] ?? 0));
  return at >= 0 && (have[at] ?? 0) < (need[at] ?? 0);
}

export function assertSupportedBun(actual: string | undefined = process.versions.bun, root: string = ROOT): void {
  const pinned = readFileSync(path.join(root, ".bun-version"), "utf8").trim();
  if (actual === undefined || isOlderVersion(actual, pinned)) {
    throw new Error(`mutation verdicts need Bun ${pinned} or later, but this is ${actual ?? "not Bun"}; upgrade Bun and run again`);
  }
}
