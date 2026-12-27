import type { EngineWarning } from "../../core/engine-warning.js";
import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxReturnInput, TaxYear } from "../../core/schemas.js";
import { stateMuniAmtOverlapCents } from "../muni-interest.js";
import type { StateFederalContext } from "../types.js";

interface MnAmtBand {
  exemptionCents: number;
  thresholdCents: number;
}

const band = (exemption: number, threshold: number): MnAmtBand => ({ exemptionCents: d(exemption), thresholdCents: d(threshold) });

const MN_AMT_BANDS: Record<TaxYear, Record<FilingStatus, MnAmtBand>> = {
  2022: { single: band(61_610, 112_500), hoh: band(61_610, 112_500), mfj: band(82_150, 150_000), mfs: band(41_080, 75_000) },
  2023: { single: band(65_970, 112_500), hoh: band(65_970, 112_500), mfj: band(87_960, 150_000), mfs: band(43_990, 75_000) },
  2024: { single: band(69_530, 112_500), hoh: band(69_530, 112_500), mfj: band(92_710, 150_000), mfs: band(46_360, 75_000) },
  2025: { single: band(71_470, 112_500), hoh: band(71_470, 112_500), mfj: band(95_300, 150_000), mfs: band(47_660, 75_000) },
  2026: { single: band(73_100, 112_500), hoh: band(73_100, 112_500), mfj: band(97_470, 150_000), mfs: band(48_740, 75_000) },
};

interface MnAmtInput {
  filingStatus: FilingStatus;
  fedModifiedAgiCents: number;
  isoBargainElementCents: number;
  privateActivityBondInterestCents: number;
  otherAmtPreferencesCents: number;
  mnAmtItemizedDeductionCents: number;
  regularTaxCents: number;
}

interface MnAmtResult {
  amtiCents: number;
  exemptionCents: number;
  tentativeMinimumTaxCents: number;
  amtCents: number;
}

function mnAmtExemptionCents(filingStatus: FilingStatus, amtiCents: number, math: LineMath, taxYear: TaxYear = 2025): number {
  const bandForYear = MN_AMT_BANDS[taxYear][filingStatus];
  const reductionCents = math.applyRationalRate(Math.max(0, sumSafeCents([amtiCents, -bandForYear.thresholdCents])), 1n, 4n);
  return Math.max(0, sumSafeCents([bandForYear.exemptionCents, -reductionCents]));
}

export function calculateMnAmt(input: MnAmtInput, math: LineMath, taxYear: TaxYear = 2025): MnAmtResult {
  const amtiCents = Math.max(
    0,
    sumSafeCents([
      input.fedModifiedAgiCents,
      input.isoBargainElementCents,
      input.privateActivityBondInterestCents,
      input.otherAmtPreferencesCents,
      -input.mnAmtItemizedDeductionCents,
    ]),
  );
  const exemptionCents = mnAmtExemptionCents(input.filingStatus, amtiCents, math, taxYear);
  const baseCents = Math.max(0, sumSafeCents([amtiCents, -exemptionCents]));
  const tentativeMinimumTaxCents = math.applyRationalRate(baseCents, 675n, 10_000n);
  const amtCents = Math.max(0, sumSafeCents([tentativeMinimumTaxCents, -input.regularTaxCents]));
  return { amtiCents, exemptionCents, tentativeMinimumTaxCents, amtCents };
}

function mnAmtWarnings(input: TaxReturnInput): EngineWarning[] {
  return [
    ...(input.priorYearAmtCreditCents > 0
      ? [
          {
            code: "MN_PRIOR_YEAR_AMT_CREDIT_NOT_MODELED" as const,
            message:
              "Prior-year Minnesota alternative minimum tax credit carryforward (Schedule M1MTC) is not modeled; review Schedule M1MTC if you paid Minnesota AMT in a prior year.",
          },
        ]
      : []),
  ];
}

export function evaluateMnAmt(
  input: TaxReturnInput,
  federal: StateFederalContext,
  fedModifiedAgiCents: number,
  mnAmtItemizedDeductionCents: number,
  regularTaxCents: number,
  math: LineMath,
) {
  const isoBargainElementCents = federal.form6251?.isoBargainElementCents ?? math.line(input.isoBargainElementCents);
  const federalPabCents = federal.form6251?.privateActivityBondInterestCents ?? 0;
  const privateActivityBondInterestCents = sumSafeCents([federalPabCents, -stateMuniAmtOverlapCents(input, "MN", federalPabCents, math)]);
  const otherAmtPreferencesCents = federal.form6251?.otherAmtPreferencesCents ?? 0;
  const result = calculateMnAmt(
    {
      filingStatus: input.filingStatus,
      fedModifiedAgiCents,
      isoBargainElementCents,
      privateActivityBondInterestCents,
      otherAmtPreferencesCents,
      mnAmtItemizedDeductionCents,
      regularTaxCents,
    },
    math,
    input.taxYear,
  );
  return { ...result, warnings: mnAmtWarnings(input) };
}
