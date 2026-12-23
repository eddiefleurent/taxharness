import { chmodSync, copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SUPPORTED_ACROFORM_YEARS } from "../../src/export/acroform-years.js";
import { checksumsPathForYear, listManifestYears, loadFormManifest } from "./form-manifest.js";

function parseYearArg(argv: readonly string[]): number | "all" {
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--year") {
      const next = argv[i + 1];
      if (next === "all") return "all";
      if (!next || !/^\d{4}$/.test(next)) throw new Error("Expected 4-digit year or 'all' after --year");
      return Number(next);
    }
    if (token?.startsWith("--year=")) {
      const value = token.slice("--year=".length);
      if (value === "all") return "all";
      if (!/^\d{4}$/.test(value)) throw new Error("Expected 4-digit year or 'all' after --year=");
      return Number(value);
    }
  }
  return "all";
}

function parseRootArg(argv: readonly string[], fallbackRoot: string): string {
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--root") {
      const next = argv[i + 1];
      if (!next) throw new Error("Expected directory path after --root");
      return resolve(next);
    }
    if (token?.startsWith("--root=")) {
      const value = token.slice("--root=".length);
      if (!value) throw new Error("Expected directory path after --root=");
      return resolve(value);
    }
  }
  return fallbackRoot;
}

const requireAll = process.argv.includes("--require") || process.env.TAXHARNESS_REQUIRE_ACROFORM_TEMPLATES === "1";
const requestedYear = parseYearArg(process.argv.slice(2));
const defaultRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const root = parseRootArg(process.argv.slice(2), defaultRoot);
const supportedYears = new Set<number>(SUPPORTED_ACROFORM_YEARS);
const targetYears = requestedYear === "all" ? listManifestYears(root) : [requestedYear];
const missing: string[] = [];

for (const year of targetYears) {
  const manifest = loadFormManifest(year, root);
  const yearRequired = requireAll && (requestedYear !== "all" || supportedYears.has(year));
  const srcDir = resolve(root, "assets", "forms", String(year));
  const dstDir = resolve(root, "dist", "forms", String(year));
  const requiredIrsKeys = [...Object.keys(manifest.federal.core), ...Object.keys(manifest.federal.supporting)];
  const optionalIrsKeys = [...Object.keys(manifest.federal.paymentVoucher), ...Object.keys(manifest.federal.amendment)];
  const requiredStateKeys = [
    ...Object.keys(manifest.stateTemplates.official),
    ...Object.keys(manifest.stateTemplates.creditSchedules),
    ...Object.keys(manifest.stateTemplates.amendment),
  ];

  for (const key of requiredIrsKeys) {
    const src = join(srcDir, `${key}.pdf`);
    if (!existsSync(src)) {
      if (yearRequired) missing.push(`${year}/${key}.pdf`);
      continue;
    }
    mkdirSync(dstDir, { recursive: true });
    const dst = join(dstDir, `${key}.pdf`);
    copyFileSync(src, dst);
    chmodSync(dst, 0o644);
  }
  for (const key of optionalIrsKeys) {
    const src = join(srcDir, `${key}.pdf`);
    if (!existsSync(src)) continue;
    mkdirSync(dstDir, { recursive: true });
    const dst = join(dstDir, `${key}.pdf`);
    copyFileSync(src, dst);
    chmodSync(dst, 0o644);
  }
  for (const key of requiredStateKeys) {
    const src = join(srcDir, "states", `${key}.pdf`);
    if (!existsSync(src)) {
      if (yearRequired) missing.push(`${year}/states/${key}.pdf`);
      continue;
    }
    const dst = join(dstDir, "states", `${key}.pdf`);
    mkdirSync(dirname(dst), { recursive: true });
    copyFileSync(src, dst);
    chmodSync(dst, 0o644);
  }
  const checksumsSrc = checksumsPathForYear(year, root);
  if (!existsSync(checksumsSrc)) {
    if (yearRequired) missing.push(`forms-${year}.sha256`);
  } else {
    const checksumsDst = resolve(root, "dist", "forms", `forms-${year}.sha256`);
    mkdirSync(dirname(checksumsDst), { recursive: true });
    copyFileSync(checksumsSrc, checksumsDst);
    chmodSync(checksumsDst, 0o644);
  }
}

if (missing.length > 0) {
  console.error(`Missing required form templates in assets/forms: ${missing.join(", ")}`);
  process.exit(1);
}
