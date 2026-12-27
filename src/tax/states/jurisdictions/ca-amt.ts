import type { EngineWarning } from "../../core/engine-warning.js";
import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxReturnInput, TaxYear } from "../../core/schemas.js";

interface CaAmtBand {
  exemptionCents: number;
  thresholdCents: number;
  fullPhaseoutCents: number;
}

const band = (exemption: number, threshold: number): CaAmtBand => ({
  exemptionCents: d(exemption),
  thresholdCents: d(threshold),
  fullPhaseoutCents: d(threshold + exemption * 4),
});

const CA_AMT_BANDS: Record<TaxYear, Record<FilingStatus, CaAmtBand>> = {
  2022: { single: band(84_550, 317_062), hoh: band(84_550, 317_062), mfj: band(112_734, 422_750), mfs: band(56_364, 211_371) },
  2023: { single: band(87_171, 326_891), hoh: band(87_171, 326_891), mfj: band(116_229, 435_855), mfs: band(58_111, 217_924) },
  2024: { single: band(90_048, 337_678), hoh: band(90_048, 337_678), mfj: band(120_065, 450_238), mfs: band(60_029, 225_115) },
  2025: { single: band(92_749, 347_808), hoh: band(92_749, 347_808), mfj: band(123_667, 463_745), mfs: band(61_830, 231_868) },
  2026: { single: band(95_902, 359_633), hoh: band(95_902, 359_633), mfj: band(127_872, 479_512), mfs: band(63_932, 239_752) },
};

interface CaAmtInput {
  filingStatus: FilingStatus;
  taxableIncomeCents: number;
  deductionCents: number;
  itemized: boolean;
  medicalCents: number;
  federalAgiCents: number;
  propertyTaxesCents: number;
  otherTaxesCents?: number;
  reductionCents?: number;
  isoBargainElementCents: number;
  regularTaxBeforeCreditsCents: number;
}

function caAmtExemptionCents(filingStatus: FilingStatus, amtiCents: number, math: LineMath, taxYear: TaxYear = 2025): number {
  const bandForYear = CA_AMT_BANDS[taxYear][filingStatus];
  if (amtiCents >= bandForYear.fullPhaseoutCents) return 0;
  const reductionCents = math.applyRationalRate(Math.max(0, sumSafeCents([amtiCents, -bandForYear.thresholdCents])), 1n, 4n);
  return Math.max(0, sumSafeCents([bandForYear.exemptionCents, -reductionCents]));
}

export function calculateCaAmt(input: CaAmtInput, math: LineMath, taxYear: TaxYear = 2025) {
  const separateBand = CA_AMT_BANDS[taxYear].mfs;
  const itemizedAdjustmentsCents = input.itemized
    ? sumSafeCents([
        Math.min(input.medicalCents, math.applyRationalRate(Math.max(0, input.federalAgiCents), 1n, 40n)),
        input.propertyTaxesCents,
        input.otherTaxesCents ?? 0,
        -(input.reductionCents ?? 0),
      ])
    : input.deductionCents;
  const adjustmentsCents = sumSafeCents([itemizedAdjustmentsCents, input.isoBargainElementCents]);
  const amtiCents = Math.max(0, sumSafeCents([input.taxableIncomeCents, adjustmentsCents]));
  const exemptionCents = caAmtExemptionCents(input.filingStatus, amtiCents, math, taxYear);
  const separateFilerAdjustmentCents =
    input.filingStatus === "mfs" && amtiCents > separateBand.fullPhaseoutCents
      ? Math.min(separateBand.exemptionCents, math.applyRationalRate(sumSafeCents([amtiCents, -separateBand.fullPhaseoutCents]), 1n, 4n))
      : 0;
  const baseCents = Math.max(0, sumSafeCents([amtiCents, separateFilerAdjustmentCents, -exemptionCents]));
  const tentativeMinimumTaxCents = math.applyRationalRate(baseCents, 7n, 100n);
  const amtCents = Math.max(0, sumSafeCents([tentativeMinimumTaxCents, -input.regularTaxBeforeCreditsCents]));
  return { amtiCents, exemptionCents, tentativeMinimumTaxCents, amtCents, separateFilerAdjustmentCents };
}

export function applyCaNonrefundableCredits(
  taxBeforeExemptionCreditsCents: number,
  exemptionCreditCents: number,
  tentativeMinimumTaxCents: number,
  caCdccCents: number,
  rentersCreditCents = 0,
) {
  const taxAfterExemptionCreditsCents = Math.max(0, sumSafeCents([taxBeforeExemptionCreditsCents, -exemptionCreditCents]));
  const excessTaxCents = Math.max(0, sumSafeCents([taxAfterExemptionCreditsCents, -tentativeMinimumTaxCents]));
  const allowedCaCdccCents = Math.min(caCdccCents, excessTaxCents);
  const taxAfterSectionACents = sumSafeCents([taxAfterExemptionCreditsCents, -allowedCaCdccCents]);
  const allowedRentersCreditCents = Math.min(rentersCreditCents, taxAfterSectionACents);
  const regularTaxAfterCreditsCents = sumSafeCents([taxAfterSectionACents, -allowedRentersCreditCents]);
  return { allowedCaCdccCents, allowedRentersCreditCents, regularTaxAfterCreditsCents };
}

export function caPriorYearAmtCreditWarnings(input: TaxReturnInput): EngineWarning[] {
  if (input.priorYearAmtCreditCents <= 0) return [];
  return [
    {
      code: "CA_PRIOR_YEAR_AMT_CREDIT_NOT_MODELED",
      message:
        "Prior-year California minimum tax credit carryforward (Form 3510) is not modeled; review Form 3510 if you paid California AMT in a prior year.",
    },
  ];
}
