import { createHash } from "node:crypto";
import { rollForward } from "../../tax/carryover-ledger.js";
import { type TaxReturnInput, TaxReturnInputSchema } from "../../tax/core/schemas.js";
import { calculateReturn } from "../../tax/engine.js";
import { buildCalculationReceipts, buildReturnProvenance, filingReadiness } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { evaluateExportReadiness } from "../export-readiness.js";
import { buildFilingTransferSheet, formatTransferSheetText } from "../transfer-sheet.js";
import { exportTxf } from "../txf/txf-export.js";
import { type RedactionSummary, redactReturnInput } from "./workpaper-redact.js";
import { type WorkpaperZipEntry, writeCanonicalZip } from "./workpaper-zip.js";

type WorkpaperMode = "full" | "redacted";
export const WORKPAPER_BUNDLE_KIND = "taxharness-workpaper-bundle";
export const WORKPAPER_SNAPSHOT_FORMAT = "taxharness-workpaper-return";
export const WORKPAPER_SCHEMA_VERSION = 3;
type WorkpaperSchemaVersion = 1 | 2 | 3;
export const MANIFEST_PATH = "manifest.json";
export const SNAPSHOT_PATH = "return-snapshot.taxharness.json";
export const RESULT_PATH = "calculation-result.json";
export const PDF_PATH = "filing-packet.pdf";

interface WorkpaperManifest {
  kind: typeof WORKPAPER_BUNDLE_KIND;
  schemaVersion: typeof WORKPAPER_SCHEMA_VERSION;
  mode: WorkpaperMode;
  taxYear: number;
  filingStatus: string;
  roundingMode: string;
  engine: { name: "taxharness"; calculation: "calculateReturn" };
  snapshotFormat: string;
  entries: { path: string; sha256: string; bytes: number }[];
  omitted: { path: string; reason: string }[];
  redaction?: RedactionSummary;
}

type WorkpaperBuildResult =
  | { ok: true; zip: Uint8Array; manifest: WorkpaperManifest }
  | {
      ok: false;
      error: "invalid_return" | "calculation_invariants" | "redaction_changes_calculation" | "pdf_not_allowed_in_redacted_mode";
    };

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const child = Reflect.get(value, key);
      if (child !== undefined) out[key] = canonicalize(child);
    }
    return out;
  }
  if (typeof value === "number" && !Number.isFinite(value)) throw new RangeError("Non-finite number in workpaper.");
  return value;
}

function canonicalJson(value: unknown): string {
  return `${JSON.stringify(canonicalize(value), null, 2)}\n`;
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function numericLeaves(value: unknown, path = "", out = new Map<string, number>()): Map<string, number> {
  if (typeof value === "number") out.set(path, value);
  else if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) numericLeaves(item, `${path}[${index}]`, out);
  } else if (typeof value === "object" && value !== null) {
    for (const key of Object.keys(value).sort()) numericLeaves(Reflect.get(value, key), path ? `${path}.${key}` : key, out);
  }
  return out;
}

function sameNumbers(a: Map<string, number>, b: Map<string, number>): boolean {
  if (a.size !== b.size) return false;
  for (const [path, value] of a) if (!Object.is(b.get(path), value)) return false;
  return true;
}

export function snapshotDocument(
  input: TaxReturnInput,
  mode: WorkpaperMode,
  version: WorkpaperSchemaVersion = WORKPAPER_SCHEMA_VERSION,
): string {
  return canonicalJson({ format: WORKPAPER_SNAPSHOT_FORMAT, version, mode, taxInput: input });
}

export function derivedArtifacts(
  input: TaxReturnInput,
  result: TaxCalculationResult,
  version: WorkpaperSchemaVersion = WORKPAPER_SCHEMA_VERSION,
): { entries: WorkpaperZipEntry[]; omitted: WorkpaperManifest["omitted"] } {
  const encoder = new TextEncoder();
  const entries: WorkpaperZipEntry[] = [];
  const omitted: WorkpaperManifest["omitted"] = [];
  const add = (path: string, text: string) => entries.push({ path, bytes: encoder.encode(text) });
  add(RESULT_PATH, canonicalJson(result));
  add("receipts.json", canonicalJson(buildCalculationReceipts(input, result)));
  add("line-provenance.json", canonicalJson(buildReturnProvenance(input, result)));
  const readiness =
    version === 1 ? filingReadiness(input, result) : evaluateExportReadiness(input, result, { parsedInput: input }).readiness;
  add("readiness.json", canonicalJson(readiness));
  const legacyExportArtifacts = version < 3;
  const lines = buildFilingTransferSheet(result, { federalLineOrder: legacyExportArtifacts ? "legacy" : "form" });
  add("transfer-sheet.txt", formatTransferSheetText(lines));
  try {
    add("carryover-ledger.json", canonicalJson(rollForward(result, input).carryoverLedger));
  } catch {
    omitted.push({ path: "carryover-ledger.json", reason: "not_rollable" });
  }
  try {
    add("export.txf", exportTxf(input, result, { includeW2Employer: !legacyExportArtifacts }));
  } catch {
    omitted.push({ path: "export.txf", reason: "txf_reconciliation_failed" });
  }
  return { entries, omitted };
}

export function buildWorkpaperBundle(
  rawInput: unknown,
  options: { mode: WorkpaperMode; filingPacketPdf?: Uint8Array },
): WorkpaperBuildResult {
  if (options.mode === "redacted" && options.filingPacketPdf) return { ok: false, error: "pdf_not_allowed_in_redacted_mode" };
  const parsed = TaxReturnInputSchema.safeParse(rawInput);
  if (!parsed.success) return { ok: false, error: "invalid_return" };
  const fullResult = calculateReturn(parsed.data);
  if (fullResult.invariants.length > 0) return { ok: false, error: "calculation_invariants" };
  let input = parsed.data;
  let redaction: RedactionSummary | undefined;
  if (options.mode === "redacted") {
    const redacted = redactReturnInput(parsed.data);
    const reparsed = TaxReturnInputSchema.safeParse(redacted.value);
    if (!reparsed.success) return { ok: false, error: "redaction_changes_calculation" };
    input = reparsed.data;
    redaction = redacted.summary;
  }
  const result = options.mode === "redacted" ? calculateReturn(input) : fullResult;
  if (!sameNumbers(numericLeaves(fullResult), numericLeaves(result))) return { ok: false, error: "redaction_changes_calculation" };
  const derived = derivedArtifacts(input, result);
  const entries: WorkpaperZipEntry[] = [
    { path: SNAPSHOT_PATH, bytes: new TextEncoder().encode(snapshotDocument(input, options.mode)) },
    ...derived.entries,
  ];
  if (options.filingPacketPdf) entries.push({ path: PDF_PATH, bytes: options.filingPacketPdf });
  entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const manifest: WorkpaperManifest = {
    kind: WORKPAPER_BUNDLE_KIND,
    schemaVersion: WORKPAPER_SCHEMA_VERSION,
    mode: options.mode,
    taxYear: input.taxYear,
    filingStatus: input.filingStatus,
    roundingMode: input.roundingMode,
    engine: { name: "taxharness", calculation: "calculateReturn" },
    snapshotFormat: `${WORKPAPER_SNAPSHOT_FORMAT}/${WORKPAPER_SCHEMA_VERSION}`,
    entries: entries.map((entry) => ({ path: entry.path, sha256: sha256Hex(entry.bytes), bytes: entry.bytes.length })),
    omitted: derived.omitted,
  };
  if (redaction) manifest.redaction = redaction;
  const zip = writeCanonicalZip([...entries, { path: MANIFEST_PATH, bytes: new TextEncoder().encode(canonicalJson(manifest)) }]);
  return { ok: true, zip, manifest };
}
