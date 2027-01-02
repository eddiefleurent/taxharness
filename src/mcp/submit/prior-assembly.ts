import { mergePriorReturnSummaries, priorReturnConflictWarnings } from "../../pipeline/prior-return.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import { applyPriorReturnSummaryToInput, type PriorYearReturnSummary } from "../../tax/prior-return-summary.js";
import type { RevisionRecord } from "../../workspace/revisions.js";
import type { WorkspaceRef } from "../../workspace/store.js";
import { MAX_SUBMITTED_PROVENANCE_ENTRIES, type PriorSubmissionProvenance } from "../../workspace/submitted-provenance.js";
import { readWorkspaceSidecar, type WorkspaceSidecar } from "../workspace/sidecar.js";
import type { Finding } from "./records.js";

export function loadPriorProvenance(
  ref: WorkspaceRef,
  record: RevisionRecord,
): { ok: true; provenance: PriorSubmissionProvenance } | { ok: false; error: string } {
  const sidecar = readWorkspaceSidecar(ref);
  if (!sidecar.ok) return sidecar;
  return {
    ok: true,
    provenance: {
      priorYearsByDigest: sidecar.value.priorYearsByDigest,
      entries: record.submittedProvenance ?? [],
      legacyPathDigests: new Set(sidecar.value.submittedPathDigests ?? []),
    },
  };
}

export function mergeSubmittedPathDigests(current: WorkspaceSidecar, digests: readonly string[]): WorkspaceSidecar {
  if (digests.length === 0) return current;
  const merged = [...(current.submittedPathDigests ?? [])];
  const seen = new Set(merged);
  for (const digest of digests) {
    if (seen.has(digest) || merged.length >= MAX_SUBMITTED_PROVENANCE_ENTRIES) continue;
    seen.add(digest);
    merged.push(digest);
  }
  return { ...current, submittedPathDigests: merged };
}

export function applyMergedPriors(
  draft: TaxReturnInputDraft,
  priors: readonly PriorYearReturnSummary[],
  taxYear: number,
  allFindings: Finding[],
  warningsList: Finding[],
): { draft: TaxReturnInputDraft; priorReturnSummary?: PriorYearReturnSummary } {
  const matchingPriors: PriorYearReturnSummary[] = [];
  for (const prior of priors) {
    if (prior.priorTaxYear === taxYear - 1) matchingPriors.push(prior);
    else
      allFindings.push({
        code: "prior_year_mismatch",
        message: "A prior-year Form 1040 does not match the filing tax year and was not applied.",
        pathDigest: null,
      });
  }
  const mergedPrior = mergePriorReturnSummaries(matchingPriors);
  const next = mergedPrior ? applyPriorReturnSummaryToInput(draft, mergedPrior.summary) : draft;
  for (const warning of priorReturnConflictWarnings(mergedPrior))
    warningsList.push({ code: "prior_return_conflict", message: warning.message });
  return mergedPrior ? { draft: next, priorReturnSummary: mergedPrior.summary } : { draft: next };
}
