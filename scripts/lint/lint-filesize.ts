import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { parseRatchet as readRatchet } from "./ratchet.js";

export interface Ratchet {
  files: Record<string, number>;
}

interface RatchetViolation {
  file: string;
  count: number;
  ceiling: number;
}

const DEFAULT_CEILINGS = { src: 400, scripts: 350, tests: 600, formal: 600 } as const;
const CSS_CEILING = 600;
const RATCHET_PATH = "config/.filesize-ratchet.json";
const SKIP_DIRS = new Set(["node_modules", "dist", "private", ".venv", "reports", "__pycache__"]);

export function countLines(text: string): number {
  if (text.length === 0) return 0;
  const lines = text.split(/\r\n|\r|\n/);
  return lines.length - Number(lines.at(-1) === "");
}

export function listSourceFiles(root: string): string[] {
  const files: string[] = [];
  function walk(dir: string): void {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory() && !SKIP_DIRS.has(entry.name)) walk(path);
      if (!entry.isFile()) continue;
      const rel = relative(root, path).split(sep).join("/");
      const isPython = entry.name.endsWith(".py") && (rel.startsWith("scripts/") || rel.startsWith("formal/"));
      const isCss = entry.name.endsWith(".css") && rel.startsWith("src/");
      const isJavaScript = entry.name.endsWith(".js");
      if (isPython || isCss || isJavaScript || /\.tsx?$/.test(entry.name)) {
        files.push(rel);
      }
    }
  }
  for (const directory of Object.keys(DEFAULT_CEILINGS)) walk(join(root, directory));
  return files.sort();
}

function defaultCeiling(file: string): number {
  if (file.endsWith(".py")) return 400;
  if (file.endsWith(".css")) return CSS_CEILING;
  const directory = file.split("/")[0];
  if (directory !== "src" && directory !== "scripts" && directory !== "tests" && directory !== "formal") {
    throw new Error("Unknown source directory");
  }
  return DEFAULT_CEILINGS[directory];
}

export function checkRatchet(counts: Record<string, number>, ratchet: Ratchet): RatchetViolation[] {
  const violations: RatchetViolation[] = [];
  for (const file of Object.keys(counts).sort()) {
    const count = counts[file] ?? 0;
    const ceiling = file.endsWith(".py") ? 400 : (ratchet.files[file] ?? defaultCeiling(file));
    if (count > ceiling) violations.push({ file, count, ceiling });
  }
  return violations;
}

export function updateRatchet(counts: Record<string, number>, ratchet: Ratchet, allowIncrease = false): Ratchet {
  const files: Record<string, number> = {};
  for (const file of Object.keys(counts).sort()) {
    if (file.endsWith(".py")) continue;
    const count = counts[file] ?? 0;
    const floor = defaultCeiling(file);
    const ceiling = ratchet.files[file] ?? floor;
    const next = allowIncrease ? count : Math.min(count, ceiling);
    if (next > floor) files[file] = next;
  }
  return { files };
}

function main(argv: string[]): number {
  const root = process.cwd();
  const ratchetPath = join(root, RATCHET_PATH);
  let ratchet: Ratchet = existsSync(ratchetPath) ? readRatchet(ratchetPath) : { files: {} };
  const files = listSourceFiles(root);
  const counts = Object.fromEntries(files.map((file) => [file, countLines(readFileSync(join(root, file), "utf8"))]));

  if (argv.includes("--update")) {
    ratchet = updateRatchet(counts, ratchet, argv.includes("--allow-increase"));
    writeFileSync(ratchetPath, `${JSON.stringify(ratchet, null, 2)}\n`);
    console.log(`lint:filesize ratchet updated: ${Object.keys(ratchet.files).length} files above default ceilings`);
  }

  const violations = checkRatchet(counts, ratchet);
  for (const { file, count, ceiling } of violations) {
    console.error(`lint:filesize ${file}: ${count} lines exceeds ceiling of ${ceiling} lines`);
  }
  if (violations.length > 0) return 1;
  console.log(`lint:filesize ok: ${files.length} files within their line ceilings`);
  return 0;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
