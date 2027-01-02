import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SUPPORTED_ACROFORM_YEARS } from "../../src/export/acroform-years.js";

export type FormFetchMode = "tax_year" | "next_year" | "continuous";
export type FormCategory = "core" | "supporting" | "payment_voucher" | "amendment_irs" | "state_official" | "state_amendment";

export interface StateFormLabels {
  fullYear: string;
  partYear: string;
  nonresident: string;
  residentOnly?: boolean;
}

export interface FormDownloadEntry {
  file: string;
  jurisdiction: string;
  category: FormCategory;
  fetchMode?: FormFetchMode;
  url?: string;
  sha256: string;
}

export interface FormManifest {
  taxYear: number;
  states: Record<string, StateFormLabels>;
  federal: {
    core: Record<string, boolean>;
    supporting: Record<string, boolean>;
    paymentVoucher: Record<string, boolean>;
    amendment: Record<string, boolean>;
  };
  stateTemplates: { official: Record<string, string>; creditSchedules: Record<string, string>; amendment: Record<string, string> };
  downloads: Record<string, FormDownloadEntry>;
}

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseStringRecord(value: unknown, label: string): Record<string, string> {
  if (!isRecord(value)) throw new Error(`Invalid manifest section: ${label}`);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value)) {
    if (typeof v !== "string") throw new Error(`Invalid string entry ${label}.${k}`);
    out[k] = v;
  }
  return out;
}

function parseBoolRecord(value: unknown, label: string): Record<string, boolean> {
  if (!isRecord(value)) throw new Error(`Invalid manifest section: ${label}`);
  const out: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(value)) {
    if (typeof v !== "boolean") throw new Error(`Invalid boolean entry ${label}.${k}`);
    out[k] = v;
  }
  return out;
}

function parseCategory(value: unknown, key: string): FormCategory {
  if (
    value === "core" ||
    value === "supporting" ||
    value === "payment_voucher" ||
    value === "amendment_irs" ||
    value === "state_official" ||
    value === "state_amendment"
  ) {
    return value;
  }
  throw new Error(`Invalid category for ${key}`);
}

function parseFetchMode(value: unknown, key: string): FormFetchMode | undefined {
  if (value === undefined) return undefined;
  if (value === "tax_year" || value === "next_year" || value === "continuous") return value;
  throw new Error(`Invalid fetchMode for ${key}`);
}

export function manifestPathForYear(year: number, rootDir = ROOT_DIR): string {
  return resolve(rootDir, "config", `forms-${year}.manifest.json`);
}

export function listManifestYears(rootDir = ROOT_DIR): number[] {
  const years = new Set<number>(SUPPORTED_ACROFORM_YEARS);
  const configDir = resolve(rootDir, "config");
  if (existsSync(configDir)) {
    for (const entry of readdirSync(configDir)) {
      const match = /^forms-(\d{4})\.manifest\.json$/.exec(entry);
      if (match?.[1]) years.add(Number(match[1]));
    }
  }
  return [...years].sort((a, b) => a - b);
}

export function checksumsPathForYear(year: number, rootDir = ROOT_DIR): string {
  return resolve(rootDir, "scripts", "dev", `forms-${year}.sha256`);
}

export function loadFormManifest(year: number, rootDir = ROOT_DIR): FormManifest {
  const raw: unknown = JSON.parse(readFileSync(manifestPathForYear(year, rootDir), "utf8"));
  if (!isRecord(raw) || typeof raw.taxYear !== "number") throw new Error("Invalid form manifest root");
  if (!isRecord(raw.states) || !isRecord(raw.federal) || !isRecord(raw.stateTemplates) || !isRecord(raw.downloads)) {
    throw new Error("Missing required manifest sections");
  }

  const states: Record<string, StateFormLabels> = {};
  for (const [code, entry] of Object.entries(raw.states)) {
    if (
      !isRecord(entry) ||
      typeof entry.fullYear !== "string" ||
      typeof entry.partYear !== "string" ||
      typeof entry.nonresident !== "string"
    ) {
      throw new Error(`Invalid state entry: ${code}`);
    }
    states[code] = {
      fullYear: entry.fullYear,
      partYear: entry.partYear,
      nonresident: entry.nonresident,
      ...(typeof entry.residentOnly === "boolean" ? { residentOnly: entry.residentOnly } : {}),
    };
  }

  const downloads: Record<string, FormDownloadEntry> = {};
  for (const [key, entry] of Object.entries(raw.downloads)) {
    if (!isRecord(entry) || typeof entry.file !== "string" || typeof entry.jurisdiction !== "string" || typeof entry.sha256 !== "string") {
      throw new Error(`Invalid download entry: ${key}`);
    }
    const fetchMode = parseFetchMode(entry.fetchMode, key);
    const url = typeof entry.url === "string" ? entry.url : undefined;
    downloads[key] = {
      file: entry.file,
      jurisdiction: entry.jurisdiction,
      category: parseCategory(entry.category, key),
      ...(fetchMode !== undefined ? { fetchMode } : {}),
      ...(url !== undefined ? { url } : {}),
      sha256: entry.sha256,
    };
  }

  return {
    taxYear: raw.taxYear,
    states,
    federal: {
      core: parseBoolRecord(raw.federal.core, "federal.core"),
      supporting: parseBoolRecord(raw.federal.supporting, "federal.supporting"),
      paymentVoucher: parseBoolRecord(raw.federal.paymentVoucher, "federal.paymentVoucher"),
      amendment: parseBoolRecord(raw.federal.amendment, "federal.amendment"),
    },
    stateTemplates: {
      official: parseStringRecord(raw.stateTemplates.official, "stateTemplates.official"),
      creditSchedules: parseStringRecord(raw.stateTemplates.creditSchedules, "stateTemplates.creditSchedules"),
      amendment: parseStringRecord(raw.stateTemplates.amendment, "stateTemplates.amendment"),
    },
    downloads,
  };
}

export function formatManifestSha256Lines(manifest: FormManifest): string[] {
  return Object.values(manifest.downloads)
    .filter((entry) => entry.sha256.length > 0)
    .map((entry) => `${entry.sha256}  ${entry.file}`);
}

export function parseSha256File(content: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const line of content.trim().split(/\r?\n/)) {
    if (line.length === 0) continue;
    const match = /^([0-9a-f]{64}) {2}((?:states\/)?[a-z0-9_]+\.pdf)$/.exec(line);
    if (!match?.[1] || !match[2]) throw new Error(`Invalid sha256 line: ${line}`);
    if (map.has(match[2])) throw new Error(`Duplicate sha256 entry: ${match[2]}`);
    map.set(match[2], match[1]);
  }
  return map;
}

function irsFetchList(manifest: FormManifest): string[] {
  const keys = [
    ...Object.keys(manifest.federal.core),
    ...Object.keys(manifest.federal.amendment),
    ...Object.keys(manifest.federal.supporting),
    ...Object.keys(manifest.federal.paymentVoucher),
  ];
  return keys.map((key) => {
    const entry = manifest.downloads[key];
    if (!entry?.fetchMode) throw new Error(`Missing IRS download metadata for ${key}`);
    const mode = entry.fetchMode === "next_year" && entry.sha256.length === 0 ? "next_year_optional" : entry.fetchMode;
    return `${mode} ${entry.file}`;
  });
}

export type StateFilter = "all" | "none" | ReadonlySet<string>;

export function parseStateFilter(raw: string): StateFilter {
  const trimmed = raw.trim();
  const lower = trimmed.toLowerCase();
  if (lower === "all" || lower === "none") return lower;
  const codes = trimmed.split(",").map((part) => part.trim().toUpperCase());
  if (codes.length === 0 || !codes.every((code) => /^[A-Z]{2}$/.test(code))) {
    throw new Error("Expected all, none, or comma-separated 2-letter state codes after --state");
  }
  return new Set(codes);
}

function filterStateKeys(manifest: FormManifest, keys: readonly string[], stateFilter: StateFilter): string[] {
  if (stateFilter === "all") return [...keys];
  if (stateFilter === "none") return [];
  return keys.filter((key) => {
    const code = manifest.downloads[key]?.jurisdiction;
    return code !== undefined && stateFilter.has(code);
  });
}

export function listBySection(manifest: FormManifest, section: string, stateFilter: StateFilter = "all"): string[] {
  switch (section) {
    case "core":
      return Object.keys(manifest.federal.core);
    case "supporting":
      return Object.keys(manifest.federal.supporting);
    case "payment-voucher":
      return Object.keys(manifest.federal.paymentVoucher);
    case "amendment-irs":
      return Object.keys(manifest.federal.amendment);
    case "state-official":
      return filterStateKeys(
        manifest,
        [...Object.keys(manifest.stateTemplates.official), ...Object.keys(manifest.stateTemplates.creditSchedules)],
        stateFilter,
      );
    case "state-amendment":
      return filterStateKeys(manifest, Object.keys(manifest.stateTemplates.amendment), stateFilter);
    default:
      throw new Error(`Unknown list section: ${section}`);
  }
}

function runCli(argv: readonly string[]): number {
  let year: number = SUPPORTED_ACROFORM_YEARS.at(-1) ?? 2025;
  let stateFilter: StateFilter = "all";
  let action: string | undefined;
  let arg: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--year") {
      const next = argv[i + 1];
      if (!next || !/^\d{4}$/.test(next)) throw new Error("Expected 4-digit year after --year");
      year = Number(next);
      i += 1;
    } else if (token === "--state") {
      const next = argv[i + 1];
      if (!next) throw new Error("Expected value after --state");
      stateFilter = parseStateFilter(next);
      i += 1;
    } else if (token?.startsWith("--state=")) {
      stateFilter = parseStateFilter(token.slice("--state=".length));
    } else if (token === "--list" || token === "--state-url") {
      const next = argv[i + 1];
      if (!next) throw new Error(`Expected value after ${token}`);
      action = token;
      arg = next;
      i += 1;
    } else if (token === "--years" || token === "--irs-list" || token === "--write-sha256" || token === "--check-sha256") {
      action = token;
    } else {
      throw new Error(`Unknown argument: ${token ?? ""}`);
    }
  }

  if (action === "--years") {
    console.log(listManifestYears().join("\n"));
    return 0;
  }

  const manifest = loadFormManifest(year);
  if (action === "--irs-list") {
    console.log(irsFetchList(manifest).join("\n"));
    return 0;
  }
  if (action === "--list" && arg) {
    const lines = listBySection(manifest, arg, stateFilter);
    if (lines.length > 0) console.log(lines.join("\n"));
    return 0;
  }
  if (action === "--state-url" && arg) {
    const entry = manifest.downloads[arg];
    if (!entry?.url) return 1;
    console.log(entry.url);
    return 0;
  }
  if (action === "--write-sha256") {
    writeFileSync(checksumsPathForYear(year), `${formatManifestSha256Lines(manifest).join("\n")}\n`);
    return 0;
  }
  if (action === "--check-sha256") {
    const actual = parseSha256File(readFileSync(checksumsPathForYear(year), "utf8"));
    const expected = new Map(
      Object.values(manifest.downloads)
        .filter((e) => e.sha256.length > 0)
        .map((e) => [e.file, e.sha256]),
    );
    if (actual.size !== expected.size) {
      console.error(`Checksum count mismatch: sha256 has ${actual.size}, manifest has ${expected.size}`);
      return 1;
    }
    for (const [file, sha] of expected) {
      if (actual.get(file) !== sha) {
        console.error(`Checksum mismatch for ${file}`);
        return 1;
      }
    }
    return 0;
  }
  throw new Error(
    "Usage: form-manifest.ts [--year YYYY] [--state all|none|CODE[,CODE...]] (--years | --irs-list | --list <section> | --state-url <key> | --write-sha256 | --check-sha256)",
  );
}

if (import.meta.main) {
  process.exit(runCli(process.argv.slice(2)));
}
