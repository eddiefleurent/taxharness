import { z } from "zod";
import { containsUnmaskedTin } from "../../redaction/tax-ids.js";
import { parseReturnJson } from "../../security/json-guard.js";
import { TaxReturnInputSchema } from "../../tax/core/schemas.js";
import { calculateReturn } from "../../tax/engine.js";
import {
  derivedArtifacts,
  MANIFEST_PATH,
  numericLeaves,
  PDF_PATH,
  RESULT_PATH,
  SNAPSHOT_PATH,
  sha256Hex,
  snapshotDocument,
  WORKPAPER_BUNDLE_KIND,
  WORKPAPER_SCHEMA_VERSION,
  WORKPAPER_SNAPSHOT_FORMAT,
} from "./workpaper-bundle.js";
import { isReturnInputRedacted, redactReturnInput } from "./workpaper-redact.js";
import { isSafeEntryPath, readCanonicalZip } from "./workpaper-zip.js";

const ManifestSchema = z
  .object({
    kind: z.literal(WORKPAPER_BUNDLE_KIND),
    schemaVersion: z.union([z.literal(1), z.literal(2), z.literal(WORKPAPER_SCHEMA_VERSION)]),
    mode: z.enum(["full", "redacted"]),
    taxYear: z.number().int(),
    filingStatus: z.string(),
    roundingMode: z.string(),
    engine: z.object({ name: z.literal("taxharness"), calculation: z.literal("calculateReturn") }).strict(),
    snapshotFormat: z.union([
      z.literal(`${WORKPAPER_SNAPSHOT_FORMAT}/1`),
      z.literal(`${WORKPAPER_SNAPSHOT_FORMAT}/2`),
      z.literal(`${WORKPAPER_SNAPSHOT_FORMAT}/${WORKPAPER_SCHEMA_VERSION}`),
    ]),
    entries: z
      .array(
        z
          .object({ path: z.string().refine(isSafeEntryPath), sha256: z.string().regex(/^[0-9a-f]{64}$/), bytes: z.number().int().min(0) })
          .strict(),
      )
      .max(63),
    omitted: z.array(z.object({ path: z.string().refine(isSafeEntryPath), reason: z.string().max(64) }).strict()).max(16),
    redaction: z
      .object({
        person: z.number().int(),
        organization: z.number().int(),
        address: z.number().int(),
        identifier: z.number().int(),
        freeText: z.number().int(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .refine((data) => data.snapshotFormat === `${WORKPAPER_SNAPSHOT_FORMAT}/${data.schemaVersion}`);

type ArtifactStatus = "ok" | "hash_mismatch" | "missing" | "unexpected";
interface WorkpaperArtifactCheck {
  path: string;
  status: ArtifactStatus;
  expectedSha256?: string;
  actualSha256?: string;
  bytes?: number;
}
interface WorkpaperVerification {
  ok: boolean;
  error?: string;
  mode?: "full" | "redacted";
  taxYear?: number;
  artifacts: WorkpaperArtifactCheck[];
  recomputation: {
    status: "match" | "drift" | "skipped";
    driftCents: number;
    mismatches: { path: string; recorded?: number; recomputed?: number }[];
  };
}

const SKIPPED: WorkpaperVerification["recomputation"] = { status: "skipped", driftCents: 0, mismatches: [] };
const fail = (error: string, artifacts: WorkpaperArtifactCheck[] = []): WorkpaperVerification => ({
  ok: false,
  error,
  artifacts,
  recomputation: SKIPPED,
});

const REDACTED_FREE_TEXT_CODE = /^\[redacted [1-9]\d*(?:: (?:opportunity fund|gift annuity))?\]$/i;

function collapsedFreeTextRedactionCount(value: unknown, path: readonly string[] = []): number {
  if (typeof value === "string") {
    const key = path[path.length - 1];
    const parent = path[path.length - 2];
    const isCodeField =
      key === "box7DistributionCode" ||
      (key === "code" && (parent === "box12" || parent === "box14Items" || path.includes("opportunityZones")));
    if (!isCodeField) return 0;
    if (key === "code" && parent === "box14Items" && value.toLowerCase() === "414h") return 1;
    return REDACTED_FREE_TEXT_CODE.test(value) ? 1 : 0;
  }
  if (Array.isArray(value)) return value.reduce((sum, item) => sum + collapsedFreeTextRedactionCount(item, path), 0);
  if (typeof value === "object" && value !== null) {
    let count = 0;
    for (const key of Object.keys(value)) count += collapsedFreeTextRedactionCount(Reflect.get(value, key), [...path, key]);
    return count;
  }
  return 0;
}

function parseJsonEntry(bytes: Uint8Array): unknown {
  try {
    return parseReturnJson(new TextDecoder("utf-8", { fatal: true }).decode(bytes), bytes.length + 1);
  } catch {
    return undefined;
  }
}

function containsTinInJson(value: unknown): boolean {
  if (typeof value === "string") return containsUnmaskedTin(value);
  if (Array.isArray(value)) return value.some(containsTinInJson);
  if (typeof value === "object" && value !== null) {
    return Object.entries(value).some(([k, v]) => containsUnmaskedTin(k) || containsTinInJson(v));
  }
  return false;
}

function entryContainsUnmaskedTin(bytes: Uint8Array): boolean {
  const parsed = parseJsonEntry(bytes);
  return parsed !== undefined ? containsTinInJson(parsed) : containsUnmaskedTin(new TextDecoder().decode(bytes));
}

function recompute(recorded: unknown, recomputed: unknown): WorkpaperVerification["recomputation"] {
  const before = numericLeaves(recorded);
  const after = numericLeaves(recomputed);
  const mismatches: WorkpaperVerification["recomputation"]["mismatches"] = [];
  let driftCents = 0;
  for (const path of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const a = before.get(path);
    const b = after.get(path);
    if (a !== undefined && b !== undefined && Object.is(a, b)) continue;
    if (path.endsWith("Cents")) driftCents += a !== undefined && b !== undefined ? Math.abs(b - a) : Math.abs(a ?? b ?? 0) || 1;
    if (mismatches.length < 25)
      mismatches.push({ path, ...(a !== undefined && { recorded: a }), ...(b !== undefined && { recomputed: b }) });
  }
  return { status: mismatches.length === 0 ? "match" : "drift", driftCents, mismatches };
}

export function verifyWorkpaperBundle(zipBytes: Uint8Array): WorkpaperVerification {
  const zip = readCanonicalZip(zipBytes);
  if (!zip.ok) return fail(zip.error);
  const files = new Map(zip.entries.map((entry) => [entry.path, entry.bytes]));
  const manifestBytes = files.get(MANIFEST_PATH);
  const manifest = ManifestSchema.safeParse(manifestBytes ? parseJsonEntry(manifestBytes) : undefined);
  if (!manifest.success) return fail("invalid_manifest");
  const listed = new Map(manifest.data.entries.map((entry) => [entry.path, entry]));
  if (listed.size !== manifest.data.entries.length || listed.has(MANIFEST_PATH)) return fail("invalid_manifest");
  const artifacts: WorkpaperArtifactCheck[] = [];
  for (const path of [...new Set([...listed.keys(), ...files.keys()])].sort()) {
    if (path === MANIFEST_PATH) continue;
    const expected = listed.get(path);
    const bytes = files.get(path);
    if (!expected)
      artifacts.push({ path, status: "unexpected", actualSha256: sha256Hex(bytes ?? new Uint8Array()), bytes: bytes?.length ?? 0 });
    else if (!bytes) artifacts.push({ path, status: "missing", expectedSha256: expected.sha256 });
    else {
      const actual = sha256Hex(bytes);
      const status = actual === expected.sha256 && bytes.length === expected.bytes ? "ok" : "hash_mismatch";
      artifacts.push({ path, status, expectedSha256: expected.sha256, actualSha256: actual, bytes: bytes.length });
    }
  }
  const base = { mode: manifest.data.mode, taxYear: manifest.data.taxYear };
  if (artifacts.some((artifact) => artifact.status !== "ok")) return { ...fail("artifact_hash_mismatch", artifacts), ...base };
  const snapshot = parseJsonEntry(files.get(SNAPSHOT_PATH) ?? new Uint8Array());
  const envelope = z
    .object({
      format: z.literal(WORKPAPER_SNAPSHOT_FORMAT),
      version: z.literal(manifest.data.schemaVersion),
      mode: z.enum(["full", "redacted"]),
      taxInput: z.unknown(),
    })
    .strict()
    .safeParse(snapshot);
  const input = envelope.success ? TaxReturnInputSchema.safeParse(envelope.data.taxInput) : undefined;
  if (
    !envelope.success ||
    !input?.success ||
    envelope.data.mode !== manifest.data.mode ||
    input.data.taxYear !== manifest.data.taxYear ||
    input.data.filingStatus !== manifest.data.filingStatus ||
    input.data.roundingMode !== manifest.data.roundingMode
  ) {
    return { ...fail("invalid_snapshot", artifacts), ...base };
  }
  if (
    snapshotDocument(input.data, manifest.data.mode, manifest.data.schemaVersion) !== new TextDecoder().decode(files.get(SNAPSHOT_PATH))
  ) {
    return { ...fail("non_canonical_snapshot", artifacts), ...base };
  }
  if (manifest.data.mode === "redacted") {
    const manifestWithoutHashes = {
      ...manifest.data,
      entries: manifest.data.entries.map((entry) => ({ path: entry.path, bytes: entry.bytes })),
    };
    const hasTin =
      containsTinInJson(manifestWithoutHashes) ||
      [...files.entries()].some(([path, bytes]) => path !== MANIFEST_PATH && entryContainsUnmaskedTin(bytes));
    if (files.has(PDF_PATH) || hasTin || !isReturnInputRedacted(input.data)) {
      return { ...fail("redaction_incomplete", artifacts), ...base };
    }
  }
  const result = calculateReturn(input.data);
  const recomputation = recompute(parseJsonEntry(files.get(RESULT_PATH) ?? new Uint8Array()), result);
  if (recomputation.status !== "match") return { ok: false, error: "calculation_drift", artifacts, recomputation, ...base };
  const derived = derivedArtifacts(input.data, result, manifest.data.schemaVersion);
  const allowedPaths = new Set<string>([SNAPSHOT_PATH, ...derived.entries.map((entry) => entry.path)]);
  if (manifest.data.mode === "full") allowedPaths.add(PDF_PATH);
  let hasUnexpected = false;
  for (const artifact of artifacts) {
    if (!allowedPaths.has(artifact.path)) {
      artifact.status = "unexpected";
      hasUnexpected = true;
    }
  }
  if (hasUnexpected) return { ok: false, error: "derived_artifact_drift", artifacts, recomputation, ...base };
  for (const entry of derived.entries) {
    if (sha256Hex(entry.bytes) !== listed.get(entry.path)?.sha256)
      return { ok: false, error: "derived_artifact_drift", artifacts, recomputation, ...base };
  }
  const omittedMatches =
    derived.omitted.length === manifest.data.omitted.length &&
    derived.omitted.every((entry, index) => {
      const recorded = manifest.data.omitted[index];
      return recorded?.path === entry.path && recorded.reason === entry.reason;
    });
  if (!omittedMatches) {
    return { ok: false, error: "derived_artifact_drift", artifacts, recomputation, ...base };
  }
  const recomputedRedaction = redactReturnInput(input.data).summary;
  const recordedRedaction = manifest.data.redaction;
  if (manifest.data.mode === "redacted") {
    const allowedCollapsedFreeText = collapsedFreeTextRedactionCount(input.data);
    const freeTextDelta = (recordedRedaction?.freeText ?? 0) - recomputedRedaction.freeText;
    if (
      !recordedRedaction ||
      recordedRedaction.person !== recomputedRedaction.person ||
      recordedRedaction.organization !== recomputedRedaction.organization ||
      recordedRedaction.address !== recomputedRedaction.address ||
      recordedRedaction.identifier !== recomputedRedaction.identifier ||
      freeTextDelta < 0 ||
      freeTextDelta > allowedCollapsedFreeText
    ) {
      return { ok: false, error: "derived_artifact_drift", artifacts, recomputation, ...base };
    }
  } else if (recordedRedaction !== undefined) {
    return { ok: false, error: "derived_artifact_drift", artifacts, recomputation, ...base };
  }
  return { ok: true, artifacts, recomputation, ...base };
}
