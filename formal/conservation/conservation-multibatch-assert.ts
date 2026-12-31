import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { assertSupplementalConservation, recordCache, sectionsFromTaxInput } from "./conservation-harness.js";
import {
  actualCounts,
  canonicalTaxSignature,
  expectedCounts,
  nonAdvisoryWarnings,
  slots,
  supplementalTaxInput,
  taxOf,
} from "./conservation-oracle.js";
import type { ConservationKindSpec } from "./conservation-registry.js";
import { ConservationFailure, SOURCE_A, fmt, same, type Kind, type Observation } from "./conservation-types.js";

export function makeObs(
  id: string,
  kind: Kind,
  sourceId: string,
  party: string,
  amountCents: number,
  lifecycle?: "normal" | "corrected",
): Observation {
  return {
    obsId: id,
    sourceId,
    kind,
    channel: "pdf",
    party,
    amountCents,
    ...(lifecycle && lifecycle !== "normal" ? { lifecycle } : {}),
  };
}

export function parseRecordJson(text: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new ConservationFailure(1, `expected JSON object payload, got ${text}`);
  }
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(parsed)) out[key] = value;
  return out;
}

export function assertMergedConserved(
  label: string,
  kind: Kind,
  mergedTaxInput: unknown,
  expectedObs: Observation[],
  recordFor: (o: Observation) => ReturnType<ReturnType<typeof recordCache>>,
  protos: Map<string, ReturnType<ReturnType<typeof recordCache>>>,
): void {
  const parsed = TaxReturnInputSchema.parse(mergedTaxInput);
  const pipeline = calculateReturn(parsed);
  const blocking = nonAdvisoryWarnings(pipeline.warnings);
  if (pipeline.invariants.length > 0 || blocking.length > 0) {
    throw new ConservationFailure(
      1,
      `${label} tax calculation is not clean: ${JSON.stringify({ invariants: pipeline.invariants, warnings: blocking })}`,
    );
  }
  const expected = expectedCounts(kind, expectedObs, recordFor);
  const expectedRecords = slots(expected, protos);
  if (kind !== "form_3922") {
    const sections = sectionsFromTaxInput(parsed);
    const actual = actualCounts(kind, sections[kind]);
    if (!same(actual, expected)) {
      throw new ConservationFailure(1, `${label} record mismatch\nexpected: ${fmt(expected)}\nactual: ${fmt(actual)}`);
    }
  }
  assertSupplementalConservation(label, parsed, supplementalTaxInput(kind, expectedRecords));
  const oracle = taxOf(kind, expectedRecords);
  const actualSig = canonicalTaxSignature(pipeline);
  if (actualSig !== oracle.signature) {
    throw new ConservationFailure(
      1,
      `${label} tax signature mismatch: actual agi=${pipeline.federal.agiCents} tax=${pipeline.federal.totalTaxCents}, oracle agi=${oracle.agiCents} tax=${oracle.totalTaxCents}`,
    );
  }
}

export function assertCorrectedOutcome(args: {
  label: string;
  kind: Kind;
  spec: ConservationKindSpec;
  taxInput: unknown;
  importWarnings: readonly { message: string }[];
  obsA: Observation;
  obsACorrected: Observation;
  supersedesObs?: Observation[];
  recordFor: (o: Observation) => ReturnType<ReturnType<typeof recordCache>>;
  protos: Map<string, ReturnType<ReturnType<typeof recordCache>>>;
}): void {
  const { label, kind, spec, taxInput, importWarnings, obsA, obsACorrected, supersedesObs, recordFor, protos } = args;
  if (spec.crossBatchSupersession === "supersedes") {
    assertMergedConserved(label, kind, taxInput, supersedesObs ?? [obsACorrected], recordFor, protos);
    return;
  }
  if (spec.crossBatchSupersession === "conflict_keeps_existing") {
    assertMergedConserved(label, kind, taxInput, [obsA], recordFor, protos);
    if (!importWarnings.some((w) => w.message.includes("conflicting Form 1098-T"))) {
      throw new ConservationFailure(1, `${label} missing expected conflict warning`);
    }
    return;
  }
  if (spec.crossBatchSupersession === "overlap_adds") {
    const parsedOverlap = TaxReturnInputSchema.parse(taxInput);
    const month1 = parsedOverlap.form8962?.months?.[0];
    const expectedPremium = obsA.amountCents + obsACorrected.amountCents;
    const expectedAptc = Math.trunc(obsA.amountCents / 2) + Math.trunc(obsACorrected.amountCents / 2);
    const expectedSlcsp = obsA.amountCents + 10_000;
    if (
      !month1 ||
      month1.enrollmentPremiumsCents !== expectedPremium ||
      month1.aptcCents !== expectedAptc ||
      month1.slcspCents !== expectedSlcsp
    ) {
      throw new ConservationFailure(1, `${label} did not conserve overlapping Form 1095-A month totals`);
    }
    if (!importWarnings.some((w) => w.message.includes("Form 1095-A policies overlap in month(s) 1."))) {
      throw new ConservationFailure(1, `${label} missing expected Form 1095-A overlap warning`);
    }
    const pipeline = calculateReturn(parsedOverlap);
    const blocking = nonAdvisoryWarnings(pipeline.warnings);
    if (pipeline.invariants.length > 0 || blocking.length > 0) {
      throw new ConservationFailure(1, `${label} tax calculation is not clean`);
    }
    const oracle = taxOf(kind, [recordFor(obsA), recordFor(obsACorrected)]);
    if (canonicalTaxSignature(pipeline) !== oracle.signature) {
      throw new ConservationFailure(1, `${label} overlapping Form 1095-A tax signature mismatch`);
    }
    return;
  }
  if (spec.crossBatchSupersession === "distinct_append") {
    const appendedObs = { ...obsACorrected, sourceId: `${SOURCE_A}-append`, lifecycle: undefined };
    assertMergedConserved(label, kind, taxInput, [obsA, appendedObs], recordFor, protos);
    return;
  }
  assertMergedConserved(label, kind, taxInput, [obsA], recordFor, protos);
}
