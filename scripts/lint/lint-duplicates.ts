import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

export interface NormalizedLine {
  line: number;
  text: string;
}

export interface DuplicateBlock {
  pair: string;
  fileA: string;
  startLineA: number;
  endLineA: number;
  fileB: string;
  startLineB: number;
  endLineB: number;
  lineCount: number;
  charCount: number;
  hash: string;
}

export interface DuplicateRatchet {
  pairs: Record<string, number>;
}

export interface DuplicateRatchetViolation {
  pair: string;
  count: number;
  ceiling: number;
  blocks: DuplicateBlock[];
}

export const MIN_DUPLICATE_LINES = 10;
export const MIN_DUPLICATE_CHARS = 200;
const RATCHET_PATH = "config/.duplicates-ratchet.json";
const SKIP_DIRS = new Set(["node_modules", "dist", "private", ".venv", "reports", "__pycache__"]);
const BRACE_ONLY = /^[{}()[\];,:]+$/;
const IMPORT_START = /^import(?:\s+type)?(?:\s|\{)/;
const REEXPORT_SINGLE = /^export(?:\s+type)?\s+(?:\*|\{[^}]*\})\s+from\s+/;

export function listSourceFiles(root: string): string[] {
  const files: string[] = [];
  function walk(dir: string): void {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(path);
      } else if (/\.tsx?$/.test(entry.name) && !entry.name.endsWith(".d.ts")) {
        files.push(relative(root, path).split(sep).join("/"));
      }
    }
  }
  walk(join(root, "src"));
  return files.sort();
}

export function normalizeLines(text: string): NormalizedLine[] {
  const rawLines = text.split(/\r\n|\r|\n/);
  const result: NormalizedLine[] = [];
  let inImport = false;
  for (let i = 0; i < rawLines.length; i++) {
    const trimmed = (rawLines[i] ?? "").trim();
    if (trimmed.length === 0) continue;
    if (inImport) {
      if (trimmed.endsWith(";") || /\bfrom\s+["'][^"']+["']/.test(trimmed)) inImport = false;
      continue;
    }
    if (IMPORT_START.test(trimmed)) {
      if (!trimmed.endsWith(";") && !/\bfrom\s+["'][^"']+["']/.test(trimmed)) inImport = true;
      continue;
    }
    if (REEXPORT_SINGLE.test(trimmed)) continue;
    const collapsed = trimmed.replace(/\s+/g, " ");
    if (BRACE_ONLY.test(collapsed)) continue;
    result.push({ line: i + 1, text: collapsed });
  }
  return result;
}

export function findCrossFileDuplicates(
  files: ReadonlyArray<{ file: string; lines: readonly NormalizedLine[] }>,
  minLines = MIN_DUPLICATE_LINES,
  minChars = MIN_DUPLICATE_CHARS,
): DuplicateBlock[] {
  const lineToId = new Map<string, number>();
  let nextId = 1;
  const fileLineIds: Array<Int32Array | null> = new Array(files.length).fill(null);
  const hashBase = 1000003;
  let powBase = 1;
  for (let k = 1; k < minLines; k++) {
    powBase = Math.imul(powBase, hashBase);
  }
  const windows = new Map<number, Array<{ fileIndex: number; startIndex: number }>>();
  for (let fileIndex = 0; fileIndex < files.length; fileIndex++) {
    const entry = files[fileIndex];
    if (!entry || entry.lines.length < minLines) continue;
    const ids = new Int32Array(entry.lines.length);
    for (let i = 0; i < entry.lines.length; i++) {
      const text = entry.lines[i]?.text ?? "";
      let id = lineToId.get(text);
      if (id === undefined) {
        id = nextId++;
        lineToId.set(text, id);
      }
      ids[i] = id;
    }
    fileLineIds[fileIndex] = ids;
    let hash = 0;
    for (let k = 0; k < minLines; k++) {
      hash = (Math.imul(hash, hashBase) + (ids[k] ?? 0)) | 0;
    }
    const firstList = windows.get(hash);
    if (firstList) firstList.push({ fileIndex, startIndex: 0 });
    else windows.set(hash, [{ fileIndex, startIndex: 0 }]);
    for (let i = 1; i <= ids.length - minLines; i++) {
      hash = (Math.imul(hash - Math.imul(ids[i - 1] ?? 0, powBase), hashBase) + (ids[i + minLines - 1] ?? 0)) | 0;
      const list = windows.get(hash);
      if (list) list.push({ fileIndex, startIndex: i });
      else windows.set(hash, [{ fileIndex, startIndex: i }]);
    }
  }

  const seen = new Set<string>();
  const blocks: DuplicateBlock[] = [];
  for (const occurrences of windows.values()) {
    if (occurrences.length < 2) continue;
    for (let a = 0; a < occurrences.length; a++) {
      const occA = occurrences[a];
      if (!occA) continue;
      for (let b = a + 1; b < occurrences.length; b++) {
        const occB = occurrences[b];
        if (!occB || occA.fileIndex === occB.fileIndex) continue;
        const left = occA.fileIndex < occB.fileIndex ? occA : occB;
        const right = occA.fileIndex < occB.fileIndex ? occB : occA;
        const fileEntryA = files[left.fileIndex];
        const fileEntryB = files[right.fileIndex];
        const idsA = fileLineIds[left.fileIndex];
        const idsB = fileLineIds[right.fileIndex];
        if (!fileEntryA || !fileEntryB || !idsA || !idsB) continue;
        let exact = true;
        for (let k = 0; k < minLines; k++) {
          if (idsA[left.startIndex + k] !== idsB[right.startIndex + k]) {
            exact = false;
            break;
          }
        }
        if (!exact) continue;
        const linesA = fileEntryA.lines;
        const linesB = fileEntryB.lines;
        if (left.startIndex > 0 && right.startIndex > 0 && idsA[left.startIndex - 1] === idsB[right.startIndex - 1]) {
          continue;
        }
        let len = minLines;
        while (
          left.startIndex + len < idsA.length &&
          right.startIndex + len < idsB.length &&
          idsA[left.startIndex + len] === idsB[right.startIndex + len]
        ) {
          len++;
        }
        const normalizedText = linesA
          .slice(left.startIndex, left.startIndex + len)
          .map((l) => l.text)
          .join("\n");
        if (normalizedText.length < minChars) continue;
        const startLineA = linesA[left.startIndex]?.line ?? 0;
        const endLineA = linesA[left.startIndex + len - 1]?.line ?? 0;
        const startLineB = linesB[right.startIndex]?.line ?? 0;
        const endLineB = linesB[right.startIndex + len - 1]?.line ?? 0;
        const key = `${fileEntryA.file}:${startLineA}:${fileEntryB.file}:${startLineB}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const hash = createHash("sha256").update(normalizedText).digest("hex").slice(0, 12);
        blocks.push({
          pair: `${fileEntryA.file} <-> ${fileEntryB.file}`,
          fileA: fileEntryA.file,
          startLineA,
          endLineA,
          fileB: fileEntryB.file,
          startLineB,
          endLineB,
          lineCount: len,
          charCount: normalizedText.length,
          hash,
        });
      }
    }
  }

  return blocks.sort((a, b) => a.pair.localeCompare(b.pair) || a.startLineA - b.startLineA || a.startLineB - b.startLineB);
}

export function scanDirectory(root: string, minLines = MIN_DUPLICATE_LINES, minChars = MIN_DUPLICATE_CHARS): DuplicateBlock[] {
  const filePaths = listSourceFiles(root);
  const parsed = filePaths.map((file) => ({ file, lines: normalizeLines(readFileSync(join(root, file), "utf8")) }));
  return findCrossFileDuplicates(parsed, minLines, minChars);
}

export function countByPair(blocks: readonly DuplicateBlock[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const block of blocks) {
    counts[block.pair] = (counts[block.pair] ?? 0) + 1;
  }
  return counts;
}

export function parseDuplicateRatchet(path: string): DuplicateRatchet {
  const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (typeof raw !== "object" || raw === null || !("pairs" in raw)) {
    throw new Error(`Invalid duplicate ratchet at ${path}`);
  }
  const rawPairs = raw.pairs;
  if (typeof rawPairs !== "object" || rawPairs === null || Array.isArray(rawPairs)) {
    throw new Error(`Invalid duplicate ratchet pairs at ${path}`);
  }
  const pairs: Record<string, number> = {};
  for (const [key, value] of Object.entries(rawPairs)) {
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
      throw new Error(`Invalid duplicate ratchet count for ${key} at ${path}`);
    }
    pairs[key] = value;
  }
  return { pairs };
}

export function checkRatchet(blocks: readonly DuplicateBlock[], ratchet: DuplicateRatchet): DuplicateRatchetViolation[] {
  const grouped = new Map<string, DuplicateBlock[]>();
  for (const block of blocks) {
    const list = grouped.get(block.pair);
    if (list) list.push(block);
    else grouped.set(block.pair, [block]);
  }
  const violations: DuplicateRatchetViolation[] = [];
  for (const pair of [...grouped.keys()].sort()) {
    const pairBlocks = grouped.get(pair) ?? [];
    const ceiling = ratchet.pairs[pair] ?? 0;
    if (pairBlocks.length > ceiling) {
      violations.push({ pair, count: pairBlocks.length, ceiling, blocks: pairBlocks });
    }
  }
  return violations;
}

export function updateRatchet(counts: Record<string, number>, ratchet: DuplicateRatchet, allowIncrease = false): DuplicateRatchet {
  const pairs: Record<string, number> = {};
  for (const pair of Object.keys(counts).sort()) {
    const count = counts[pair] ?? 0;
    const ceiling = ratchet.pairs[pair] ?? 0;
    const next = allowIncrease ? count : Math.min(count, ceiling);
    if (next > 0) pairs[pair] = next;
  }
  return { pairs };
}

export function runDuplicateLint(root: string, argv: readonly string[] = []): number {
  const ratchetPath = join(root, RATCHET_PATH);
  let ratchet: DuplicateRatchet = existsSync(ratchetPath) ? parseDuplicateRatchet(ratchetPath) : { pairs: {} };
  const blocks = scanDirectory(root);
  const counts = countByPair(blocks);

  if (argv.includes("--report")) {
    for (const b of blocks) {
      console.log(
        `${b.fileA}:${b.startLineA}-${b.endLineA} <-> ${b.fileB}:${b.startLineB}-${b.endLineB} (${b.lineCount} lines, ${b.charCount} chars, ${b.hash})`,
      );
    }
    console.log(`total: ${blocks.length} cross-file duplicate blocks across ${Object.keys(counts).length} file pairs`);
    return 0;
  }

  if (argv.includes("--update")) {
    ratchet = updateRatchet(counts, ratchet, argv.includes("--allow-increase"));
    writeFileSync(ratchetPath, `${JSON.stringify(ratchet, null, 2)}\n`);
    console.log(`lint:duplicates ratchet updated: ${Object.keys(ratchet.pairs).length} file pairs allowlisted`);
  }

  const violations = checkRatchet(blocks, ratchet);
  for (const v of violations) {
    console.error(`lint:duplicates ${v.pair}: ${v.count} duplicate block(s) exceeds ceiling of ${v.ceiling}`);
    for (const b of v.blocks) {
      console.error(`  ${b.fileA}:${b.startLineA}-${b.endLineA} <-> ${b.fileB}:${b.startLineB}-${b.endLineB} (${b.lineCount} lines)`);
    }
  }
  if (violations.length > 0) return 1;
  console.log(`lint:duplicates ok: ${blocks.length} cross-file duplicate blocks within ratchet ceilings`);
  return 0;
}

if (import.meta.main) process.exit(runDuplicateLint(process.cwd(), process.argv.slice(2)));
