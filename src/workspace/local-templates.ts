import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, sep } from "node:path";
import { SUPPORTED_ACROFORM_YEARS } from "../export/acroform-years.js";

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d] as const;
const SHA256_ENTRY = /^([0-9a-f]{64}) {2}((?:states\/)?[A-Za-z0-9._-]+\.pdf)$/;
const DEFAULT_ACROFORM_YEAR = SUPPORTED_ACROFORM_YEARS.at(-1) ?? 2025;

interface ResolvedLocalTemplate {
  path: string;
  taxYear: number;
  entryName: string;
}

function isErrno(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}

function isRegularFile(candidate: string): boolean {
  try {
    const stat = lstatSync(candidate);
    return stat.isFile() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

function hasPdfMagicBytes(bytes: Uint8Array): boolean {
  if (bytes.byteLength < PDF_MAGIC.length) return false;
  return PDF_MAGIC.every((byte, index) => bytes[index] === byte);
}

function readSha256Manifest(manifestPath: string): Map<string, string> | null {
  try {
    const stat = lstatSync(manifestPath);
    if (!stat.isFile()) throw new Error("Invalid SHA-256 manifest file.");
    const entries = new Map<string, string>();
    const raw = readFileSync(manifestPath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const match = SHA256_ENTRY.exec(line);
      if (!match?.[1] || !match[2] || entries.has(match[2])) throw new Error("Invalid SHA-256 manifest entry.");
      entries.set(match[2], match[1]);
    }
    return entries;
  } catch (error) {
    if (!isErrno(error, "ENOENT")) throw error;
    return null;
  }
}

function normalizeFormsYear(taxYear: number): number {
  return Number.isInteger(taxYear) && taxYear >= 2000 && taxYear <= 2100 ? taxYear : DEFAULT_ACROFORM_YEAR;
}

export function findLocalFormsDir(rootDir: string, taxYear: number): string | null {
  const year = normalizeFormsYear(taxYear);
  for (const candidate of [join(rootDir, "assets", "forms", String(year)), join(rootDir, "dist", "forms", String(year))]) {
    if (isRegularFile(join(candidate, "f1040.pdf"))) return candidate;
  }
  return null;
}

export function resolveLocalFormsDir(rootDir: string, taxYear: number): string {
  const year = normalizeFormsYear(taxYear);
  return findLocalFormsDir(rootDir, year) ?? join(rootDir, "assets", "forms", String(year));
}

export function resolveLocalTemplate(rootDir: string, taxYear: number, key: string, state = false): ResolvedLocalTemplate {
  const safeKey = key.replace(/[^A-Za-z0-9_-]/g, "");
  const requestedYear = normalizeFormsYear(taxYear);
  const relSegments = state ? ["states", `${safeKey}.pdf`] : [`${safeKey}.pdf`];
  const entryName = relSegments.join("/");
  if (!state && safeKey === "f1040x") {
    const years = requestedYear === DEFAULT_ACROFORM_YEAR ? [DEFAULT_ACROFORM_YEAR] : [requestedYear, DEFAULT_ACROFORM_YEAR];
    for (const year of years) {
      for (const base of ["assets", "dist"]) {
        const candidate = join(rootDir, base, "forms", String(year), "f1040x.pdf");
        if (isRegularFile(candidate)) return { path: candidate, taxYear: year, entryName };
      }
    }
    return {
      path: join(rootDir, "assets", "forms", String(DEFAULT_ACROFORM_YEAR), "f1040x.pdf"),
      taxYear: DEFAULT_ACROFORM_YEAR,
      entryName,
    };
  }
  for (const base of ["assets", "dist"]) {
    const candidate = join(rootDir, base, "forms", String(requestedYear), ...relSegments);
    if (isRegularFile(candidate)) return { path: candidate, taxYear: requestedYear, entryName };
  }
  const dir = resolveLocalFormsDir(rootDir, requestedYear);
  return { path: join(dir, ...relSegments), taxYear: requestedYear, entryName };
}

export function localTemplatePath(rootDir: string, taxYear: number, key: string, state = false): string {
  return resolveLocalTemplate(rootDir, taxYear, key, state).path;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isUnpinnedNextYearTemplate(rootDir: string, taxYear: number, entryName: string): boolean {
  const manifestPath = join(rootDir, "config", `forms-${normalizeFormsYear(taxYear)}.manifest.json`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch {
    return false;
  }
  if (!isRecord(parsed) || !isRecord(parsed.downloads)) return false;
  return Object.values(parsed.downloads).some(
    (entry) => isRecord(entry) && entry.file === entryName && entry.fetchMode === "next_year" && entry.sha256 === "",
  );
}

export async function readLocalPdfTemplate(
  path: string,
  options?: { rootDir?: string; taxYear?: number; entryName?: string },
): Promise<Uint8Array | undefined> {
  if (!isRegularFile(path)) return undefined;
  let buffer: Buffer;
  try {
    buffer = await readFile(path);
  } catch (error) {
    if (isErrno(error, "ENOENT")) return undefined;
    throw error;
  }
  const bytes = new Uint8Array(buffer);
  if (!hasPdfMagicBytes(bytes)) {
    throw new Error(`Invalid PDF template: missing %PDF- header (${options?.entryName ?? path}).`);
  }
  if (!buffer.subarray(-1024).toString("latin1").trimEnd().endsWith("%%EOF")) throw new Error("Truncated PDF template: missing %%EOF.");
  if (options?.rootDir && options.taxYear !== undefined && options.entryName) {
    const name = `forms-${normalizeFormsYear(options.taxYear)}.sha256`;
    const packaged = join(options.rootDir, "dist", "forms", name);
    const source = join(options.rootDir, "scripts", "dev", name);
    const paths = path.startsWith(join(options.rootDir, "dist", "forms") + sep) ? [packaged, source] : [source, packaged];
    for (const candidate of paths) {
      const manifest = readSha256Manifest(candidate);
      if (!manifest) continue;
      const expected = manifest.get(options.entryName);
      if (!expected) {
        if (isUnpinnedNextYearTemplate(options.rootDir, options.taxYear, options.entryName)) return undefined;
        throw new Error(`Missing SHA-256 entry for PDF template ${options.entryName}.`);
      }
      const actual = createHash("sha256").update(bytes).digest("hex");
      if (actual !== expected) {
        throw new Error(`SHA-256 mismatch for PDF template ${options.entryName}.`);
      }
      break;
    }
  }
  return bytes;
}

export function loadLocalTemplate(rootDir: string, taxYear: number, key: string, state = false) {
  const target = resolveLocalTemplate(rootDir, taxYear, key, state);
  return readLocalPdfTemplate(target.path, { rootDir, taxYear: target.taxYear, entryName: target.entryName });
}
