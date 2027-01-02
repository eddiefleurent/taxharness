import type { LineMath } from "../core/line-math.js";
import { type Rational, sumSafeCents } from "../core/money.js";
import { RATIO_ABOVE_ONE_STATES, type TaxReturnInput } from "../core/schemas.js";
import { clampUnit, divR, ONE, ZERO } from "./apportionment-ratio.js";
import { runPostOstcAdjustment } from "./apportionment-summary.js";
import { computeStatePtetSummary } from "./ptet-settlement.js";

type SettledDraft = Parameters<typeof runPostOstcAdjustment>[0] & {
  worldwideIncomeCents?: number;
  reciprocity?: { readonly exempt: boolean };
};

interface PreExclusionOstcFields {
  ostcPtetExclusionCents: number;
  ostcPreExclusionRatio: Rational;
  ostcPreExclusionSourceIncomeCents: number;
}

function preExclusionOstcFields(row: SettledDraft, input: TaxReturnInput, math: LineMath): PreExclusionOstcFields | undefined {
  if (
    row.entry.residency === "full_year" ||
    row.entry.apportionmentRatio !== undefined ||
    row.reciprocity?.exempt === true ||
    row.entry.stateSourceIncomeCents === undefined ||
    row.worldwideIncomeCents === undefined
  ) {
    return undefined;
  }
  const summary = computeStatePtetSummary(input, row.entry.state, math);
  if (summary.exclusionCents <= 0 || summary.entityPtetPaidCents <= 0) {
    return undefined;
  }
  const preExclusionSourceCents = sumSafeCents([row.entry.stateSourceIncomeCents, summary.exclusionCents]);
  const preExclusionWorldwideCents = sumSafeCents([row.worldwideIncomeCents, summary.exclusionCents]);
  const ostcPreExclusionRatio =
    preExclusionSourceCents <= 0
      ? ZERO
      : preExclusionWorldwideCents <= 0
        ? ONE
        : RATIO_ABOVE_ONE_STATES.has(row.entry.state)
          ? divR({ num: BigInt(preExclusionSourceCents), den: 1n }, { num: BigInt(preExclusionWorldwideCents), den: 1n })
          : clampUnit({ num: BigInt(preExclusionSourceCents), den: BigInt(preExclusionWorldwideCents) });
  return {
    ostcPtetExclusionCents: summary.exclusionCents,
    ostcPreExclusionRatio,
    ostcPreExclusionSourceIncomeCents: Math.max(0, preExclusionSourceCents),
  };
}

export function ostcDraftRows<T extends SettledDraft>(drafts: readonly T[], input: TaxReturnInput, math: LineMath) {
  return drafts.map((row) => {
    const { deltaCents } = runPostOstcAdjustment(row, input, row.ostcEligibleTaxCents, math);
    const preExclusion = preExclusionOstcFields(row, input, math);
    return {
      ...row,
      ...preExclusion,
      apportionedTaxBeforeCreditsCents: row.ostcEligibleTaxCents,
      taxPaidCents: Math.max(0, sumSafeCents([row.ostcEligibleTaxCents, Math.min(0, deltaCents)])),
    };
  });
}
