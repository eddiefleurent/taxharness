import { mergeReconciledWithDraft } from "../../src/mcp/submit/assembly.js";
import { mergeSubmittedLots } from "../../src/mcp/submit/capital.js";
import { createNativeRecordSinks } from "../../src/pipeline/ingest-records.js";
import { assemblePostExtractionRecords, createNativeAssemblyMeta } from "../../src/pipeline/post-extract-assembly.js";
import { RECORD_KINDS, type RecordKind } from "../../src/pipeline/return-merge.js";
import { type TaxReturnInput, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { makeObs } from "../conservation/conservation-multibatch-assert.js";
import { actualCounts, engineRecord, expectedCounts } from "../conservation/conservation-oracle.js";
import { CONSERVATION_REGISTRY } from "../conservation/conservation-registry.js";
import { fmt, PARTY_A, PARTY_B, same, SOURCE_A, SOURCE_B, TAX_YEAR, type EngineRecord, type Observation } from "../conservation/conservation-types.js";

type RecordLists = Partial<Record<RecordKind, readonly EngineRecord[]>>;

const { reconciled } = assemblePostExtractionRecords({
  sinks: createNativeRecordSinks(),
  capitalLots: [],
  educationHealth: [],
  specialForms: [],
  scheduleCOwner: "primary",
  meta: createNativeAssemblyMeta(),
});

export function submitRecordMerge(
  draft: TaxReturnInput,
  incoming: Record<string, readonly unknown[]>,
  documentDigest = "submit-merge",
): ReturnType<typeof mergeReconciledWithDraft>["records"] & Pick<TaxReturnInput, "capitalLots"> {
  const batch = { ...reconciled, ...incoming };
  const states = [{ pathDigest: documentDigest, pageNumber: 1, extracted: batch.capitalLots }];
  return {
    ...mergeReconciledWithDraft(draft, batch, "primary").records,
    capitalLots: mergeSubmittedLots(draft.capitalLots, batch.capitalLots, states).lots,
  };
}

export function verifySubmitRecordMerge(
  merge: (draft: TaxReturnInput, incoming: Record<string, readonly unknown[]>) => RecordLists = submitRecordMerge,
): number {
  const covered = new Set<RecordKind>();
  for (const spec of Object.values(CONSERVATION_REGISTRY)) {
    const { kind, recordKind } = spec;
    if (!recordKind) continue;
    covered.add(recordKind);
    const obsA = makeObs(`merge-${kind}-a`, kind, SOURCE_A, PARTY_A, spec.defaultAmountCents);
    const obsB = makeObs(`merge-${kind}-b`, kind, SOURCE_B, PARTY_B, spec.altAmountCents);
    const obsC = makeObs(`merge-${kind}-c`, kind, SOURCE_A, PARTY_A, spec.altAmountCents, "corrected");
    const recordOf = (observation: Observation) => ({
      ...engineRecord(observation),
      ...(recordKind === "capitalLots" ? { accountId: observation.sourceId === SOURCE_A ? "ZX-9041111" : "ZX-9042222" } : {}),
      ...(observation.lifecycle === "corrected" ? { corrected: true } : {}),
    });
    const draft = TaxReturnInputSchema.parse({ taxYear: TAX_YEAR, filingStatus: "mfj", state: "NC", [recordKind]: [recordOf(obsA)] });
    for (const [step, incoming, survivors] of [
      ["empty", [], [obsA]],
      ["distinct", [obsB], [obsA, obsB]],
      ["replay-plus-distinct", [obsA, obsB], [obsA, obsB]],
      ["corrected", [obsC], [obsC]],
    ] as const) {
      const merged = merge(draft, { [recordKind]: incoming.map(recordOf) })[recordKind];
      if (!merged) throw new Error(`submit merge omits record kind ${recordKind}`);
      const expected = expectedCounts(kind, [...survivors], engineRecord);
      const actual = actualCounts(kind, merged);
      if (!same(actual, expected)) {
        throw new Error(`submit merge ${step} lost or doubled ${recordKind}\nexpected: ${fmt(expected)}\nactual: ${fmt(actual)}`);
      }
    }
  }
  const missing = RECORD_KINDS.filter((kind) => !covered.has(kind));
  if (missing.length > 0) throw new Error(`submit merge has no scenarios for record kinds: ${missing.join(", ")}`);
  return covered.size;
}
