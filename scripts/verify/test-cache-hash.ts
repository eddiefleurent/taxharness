import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import path from "node:path";

const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mts", ".js", ".mjs", ".jsx", ".json"] as const;

export type Hasher = (abs: string) => string;

interface Transpiler {
  scanImports(code: string): Array<{ path: string }>;
}

declare const Bun: { version?: string; Transpiler: new (options: { loader: string }) => Transpiler } | undefined;

export function bunVersion(): string {
  return typeof Bun === "undefined" ? "none" : (Bun.version ?? "none");
}

function transpilerFor(loader: "ts" | "tsx"): Transpiler | null {
  const bun = typeof Bun === "undefined" ? undefined : Bun;
  return bun ? new bun.Transpiler({ loader }) : null;
}

const STATIC_IMPORT_RE =
  /(?:^|[\s;])(?:import|export)\s+(?:type\s+)?(?:[^;'"]*?\s+from\s+)?["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)/g;

export function scanSpecifiers(file: string, source: string): string[] {
  const transpiler = /\.[cm]?[jt]sx?$/.test(file) ? transpilerFor(file.endsWith("x") ? "tsx" : "ts") : null;
  const found = new Set<string>();
  if (transpiler) {
    try {
      for (const entry of transpiler.scanImports(source)) found.add(entry.path);
    } catch {
      found.add("\0unparsed");
    }
  }
  for (const match of source.matchAll(STATIC_IMPORT_RE)) {
    const specifier = match[1] ?? match[2];
    if (specifier) found.add(specifier);
  }
  return [...found];
}

export function resolveRelative(fromFile: string, specifier: string): string | null {
  const clean = specifier.replace(/\?.*$/, "");
  if (!clean.startsWith(".")) return null;
  const raw = path.resolve(path.dirname(fromFile), clean);
  const stripped = raw.replace(/\.(?:js|mjs|cjs|jsx|ts|tsx|mts)$/, "");
  const candidates = [
    raw,
    ...SOURCE_EXTENSIONS.map((ext) => `${stripped}${ext}`),
    ...SOURCE_EXTENSIONS.map((ext) => path.join(stripped, `index${ext}`)),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

export function label(cwd: string, abs: string): string {
  const rel = path.relative(cwd, abs);
  return (rel.startsWith("..") || path.isAbsolute(rel) ? abs : rel).split(path.sep).join("/");
}

export function digestFiles(cwd: string, files: Iterable<string>, hashFile: Hasher): string {
  const hash = createHash("sha256");
  const labelled = [...new Set(files)].map((abs) => [label(cwd, abs), abs] as const).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  for (const [name, abs] of labelled) hash.update(`${name}\0${hashFile(abs)}\0`);
  return hash.digest("hex");
}

export function trackedPathsDigest(cwd: string): string {
  const listing = spawnSync("git", ["ls-files", "-z"], { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return listing.status === 0 ? createHash("sha256").update(listing.stdout).digest("hex") : "untracked";
}
