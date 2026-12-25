import { createHash } from "node:crypto";
import { z } from "zod";
import { isRecord } from "./fs-safe.js";

export const MAX_SUBMITTED_PROVENANCE_ENTRIES = 10_000;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;
const EPHEMERAL_HASH_KEYS = new Set(["id", "documentIndex", "pageIndex"]);

const SubmittedFormKindSchema = z.enum(["form1098", "form1095A"]);
export type SubmittedFormKind = z.infer<typeof SubmittedFormKindSchema>;

const SubmittedProvenanceEntrySchema = z.strictObject({
  pathDigest: z.string().regex(SHA256_HEX_PATTERN),
  formKind: SubmittedFormKindSchema,
  contentHash: z.string().regex(SHA256_HEX_PATTERN),
});
export type SubmittedProvenanceEntry = z.infer<typeof SubmittedProvenanceEntrySchema>;

const SubmittedProvenanceListSchema = z.array(SubmittedProvenanceEntrySchema).max(MAX_SUBMITTED_PROVENANCE_ENTRIES);

export interface PriorSubmissionProvenance {
  entries: readonly SubmittedProvenanceEntry[];
  legacyPathDigests: ReadonlySet<string>;
}

type SubmissionProvenanceStatus = "new" | "replay" | "conflict";

export const FORM_1098_CONFLICT_FINDING = {
  code: "form_1098_resubmission_conflict",
  message:
    "A different Form 1098 payload was submitted for an already-imported document while Schedule A is populated, so it was not added on top of it. Clear scheduleA via taxharness_workspace_patch or revert with taxharness_workspace_undo before resubmitting.",
} as const;

export const FORM_1095A_CONFLICT_FINDING = {
  code: "form_1095a_resubmission_conflict",
  message:
    "A different Form 1095-A payload was submitted for an already-imported document while Form 8962 is populated, so it was not merged on top of it. Clear form8962 via taxharness_workspace_patch or revert with taxharness_workspace_undo before resubmitting.",
} as const;

export function emptyPriorProvenance(): PriorSubmissionProvenance {
  return { entries: [], legacyPathDigests: new Set<string>() };
}

function canonicalizeValue(value: unknown, stripEphemeral: boolean): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeValue(item === undefined ? null : item, stripEphemeral)).join(",")}]`;
  }
  if (isRecord(value)) {
    const entries = Object.entries(value)
      .filter(([key, item]) => item !== undefined && (!stripEphemeral || !EPHEMERAL_HASH_KEYS.has(key)))
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalizeValue(item, false)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function computeContentHash(formKind: SubmittedFormKind, payload: unknown): string {
  const canonical = Array.isArray(payload)
    ? `[${payload
        .map((item) => canonicalizeValue(item, true))
        .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
        .join(",")}]`
    : canonicalizeValue(payload, true);
  return createHash("sha256").update(`taxharness-content\0${formKind}\0${canonical}`).digest("hex");
}

export function parseRevisionProvenance(raw: unknown): { ok: true; value: SubmittedProvenanceEntry[] | undefined } | { ok: false } {
  if (raw === undefined) return { ok: true, value: undefined };
  const parsed = SubmittedProvenanceListSchema.safeParse(raw);
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false };
}

export function isScheduleAPopulated(input: Record<string, unknown>): boolean {
  const scheduleA = isRecord(input.scheduleA) ? input.scheduleA : undefined;
  if (!scheduleA) return false;
  return (
    (typeof scheduleA.mortgageInterestCents === "number" && scheduleA.mortgageInterestCents > 0) ||
    (typeof scheduleA.realEstateTaxesCents === "number" && scheduleA.realEstateTaxesCents > 0) ||
    (typeof scheduleA.mortgageAverageBalanceCents === "number" && scheduleA.mortgageAverageBalanceCents > 0) ||
    (typeof scheduleA.mortgageInsurancePremiumsCents === "number" && scheduleA.mortgageInsurancePremiumsCents > 0)
  );
}

function isForm8962MonthPopulated(month: unknown): boolean {
  if (!isRecord(month)) return false;
  return (
    (typeof month.enrollmentPremiumsCents === "number" && month.enrollmentPremiumsCents > 0) ||
    (typeof month.slcspCents === "number" && month.slcspCents > 0) ||
    (typeof month.aptcCents === "number" && month.aptcCents > 0)
  );
}

export function isForm8962Populated(input: Record<string, unknown>): boolean {
  const form8962 = isRecord(input.form8962) ? input.form8962 : undefined;
  if (!form8962) return false;
  if (isForm8962MonthPopulated(form8962.annual)) return true;
  return Array.isArray(form8962.months) && form8962.months.some(isForm8962MonthPopulated);
}

export function carryForwardProvenance(
  existing: readonly SubmittedProvenanceEntry[] | undefined,
  nextInput: Record<string, unknown>,
): SubmittedProvenanceEntry[] | undefined {
  if (!existing || existing.length === 0) return undefined;
  const keep1098 = isScheduleAPopulated(nextInput);
  const keep1095A = isForm8962Populated(nextInput);
  const kept = existing.filter((entry) => (entry.formKind === "form1098" ? keep1098 : keep1095A));
  return kept.length > 0 ? kept.slice(0, MAX_SUBMITTED_PROVENANCE_ENTRIES) : undefined;
}

function provenanceKey(entry: SubmittedProvenanceEntry): string {
  return `${entry.formKind}\0${entry.pathDigest}\0${entry.contentHash}`;
}

export function mergeSubmittedProvenance(
  existing: readonly SubmittedProvenanceEntry[] | undefined,
  incoming: readonly SubmittedProvenanceEntry[],
): SubmittedProvenanceEntry[] | undefined {
  const merged: SubmittedProvenanceEntry[] = [];
  const seen = new Set<string>();
  for (const list of [existing ?? [], incoming]) {
    for (const entry of list) {
      const key = provenanceKey(entry);
      if (seen.has(key) || merged.length >= MAX_SUBMITTED_PROVENANCE_ENTRIES) continue;
      seen.add(key);
      merged.push(entry);
    }
  }
  return merged.length > 0 ? merged : undefined;
}

export function classifySubmissionProvenance(
  prior: PriorSubmissionProvenance,
  pathDigest: string | null,
  formKind: SubmittedFormKind,
  contentHash: string | undefined,
  aggregatePopulated: boolean,
): SubmissionProvenanceStatus {
  if (pathDigest === null || !aggregatePopulated) return "new";
  const matchingPath = prior.entries.filter((entry) => entry.formKind === formKind && entry.pathDigest === pathDigest);
  if (matchingPath.length > 0) {
    if (contentHash !== undefined && matchingPath.some((entry) => entry.contentHash === contentHash)) {
      return "replay";
    }
    return "conflict";
  }
  return prior.legacyPathDigests.has(pathDigest) ? "replay" : "new";
}

export function trackDocProvenanceHashes(
  state: { pathDigest: string | null; contentHashes?: Partial<Record<SubmittedFormKind, string>> },
  form1098s: readonly unknown[],
  form1095As: readonly object[] | undefined,
  prior: PriorSubmissionProvenance,
  form8962Populated: boolean,
  skippedForm1095As: Set<object>,
  allowCorrected1095AConflict = false,
): void {
  if (form1098s.length > 0) {
    state.contentHashes = { ...state.contentHashes, form1098: computeContentHash("form1098", form1098s) };
  }
  if (form1095As && form1095As.length > 0) {
    const hash = computeContentHash("form1095A", form1095As);
    state.contentHashes = { ...state.contentHashes, form1095A: hash };
    const status = classifySubmissionProvenance(prior, state.pathDigest, "form1095A", hash, form8962Populated);
    const hasCorrected = form1095As.some((row) => isRecord(row) && row.corrected === true);
    if (status !== "new" && !(status === "conflict" && allowCorrected1095AConflict && hasCorrected)) {
      for (const row of form1095As) skippedForm1095As.add(row);
    }
  }
}

export function collectAppliedProvenance(
  docStates: readonly { pathDigest: string | null; contentHashes?: Partial<Record<SubmittedFormKind, string>> }[],
  form1098StatusByDoc: readonly (SubmissionProvenanceStatus | null)[],
  form1095AStatusByDoc: readonly (SubmissionProvenanceStatus | null)[],
  scheduleAApplied: boolean,
  apply8962: boolean,
  apply8863: boolean,
  eduContrib: readonly { form1098T: boolean; form1095A: boolean }[],
) {
  const appliedProvenance: SubmittedProvenanceEntry[] = [];
  const provenanceTrackedDocs = new Set<number>();
  const replayedDocByIndex = docStates.map(
    (_, index) => form1098StatusByDoc[index] === "replay" || form1095AStatusByDoc[index] === "replay",
  );
  const assemblyAppliedByDoc = docStates.map((state, index) => {
    const applied1098 = scheduleAApplied && form1098StatusByDoc[index] === "new";
    const applied1095A = apply8962 && form1095AStatusByDoc[index] === "new";
    if (form1098StatusByDoc[index] !== null || form1095AStatusByDoc[index] !== null) provenanceTrackedDocs.add(index);
    if (applied1098 && state.pathDigest !== null && state.contentHashes?.form1098) {
      appliedProvenance.push({ pathDigest: state.pathDigest, formKind: "form1098", contentHash: state.contentHashes.form1098 });
    }
    if (applied1095A && state.pathDigest !== null && state.contentHashes?.form1095A) {
      appliedProvenance.push({ pathDigest: state.pathDigest, formKind: "form1095A", contentHash: state.contentHashes.form1095A });
    }
    return Boolean((eduContrib[index]?.form1098T && apply8863) || applied1095A || applied1098);
  });
  return { appliedProvenance, provenanceTrackedDocs, replayedDocByIndex, assemblyAppliedByDoc };
}

export function reconcileSidecarSubmittedPathDigests(
  digests: readonly string[] | undefined,
  targetRecord: { input: Record<string, unknown>; submittedProvenance?: readonly SubmittedProvenanceEntry[] },
): { next: string[] | undefined; changed: boolean } {
  if (!digests || digests.length === 0) return { next: digests ? [...digests] : undefined, changed: false };
  const scheduleAPopulated = isScheduleAPopulated(targetRecord.input);
  const form8962Populated = isForm8962Populated(targetRecord.input);
  if (!scheduleAPopulated && !form8962Populated) {
    return { next: undefined, changed: true };
  }
  if (!targetRecord.submittedProvenance || targetRecord.submittedProvenance.length === 0) {
    return { next: [...digests], changed: false };
  }
  const tracked = new Set(targetRecord.submittedProvenance.map((entry) => entry.pathDigest));
  const remaining = digests.filter((digest) => !tracked.has(digest));
  if (remaining.length === digests.length) return { next: [...digests], changed: false };
  return { next: remaining.length > 0 ? remaining : undefined, changed: true };
}
