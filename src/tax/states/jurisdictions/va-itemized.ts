import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { mulRateHalfUp, sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxReturnInput, TaxYear } from "../../core/schemas.js";
import { federalSaltCapCents, resolveStateScheduleAComponents } from "../brackets.js";
import type { StateFederalContext } from "../types.js";

const VA_LIMITED_ITEMIZED_THRESHOLDS: Record<TaxYear, Record<FilingStatus | "qss", number>> = {
  2022: { single: d(286_600), hoh: d(315_300), mfj: d(343_950), qss: d(343_950), mfs: d(171_975) },
  2023: { single: d(307_400), hoh: d(338_150), mfj: d(368_900), qss: d(368_900), mfs: d(184_450) },
  2024: { single: d(323_650), hoh: d(356_000), mfj: d(388_400), qss: d(388_400), mfs: d(194_200) },
  2025: { single: d(332_700), hoh: d(365_950), mfj: d(399_200), qss: d(399_200), mfs: d(199_600) },
  2026: { single: d(340_750), hoh: d(374_800), mfj: d(408_900), qss: d(408_900), mfs: d(204_450) },
};

export function virginiaItemizedDeductionCents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): number {
  const sch = input.scheduleA;
  if (!sch) return 0;
  const { line, applyRationalRate } = math;
  const agiCents = Math.max(0, line(federal.agiCents));
  const components = resolveStateScheduleAComponents(input, agiCents, math, federal);
  if (!components) return 0;
  const medicalCents = Math.max(0, sumSafeCents([components.grossMedicalCents, -applyRationalRate(agiCents, 3n, 40n)]));
  const salesTaxCents = line(sch.stateAndLocalGeneralSalesTaxCents ?? 0);
  const stateIncomeTaxCents = line(sch.stateAndLocalTaxesCents);
  const salesElected = salesTaxCents > stateIncomeTaxCents;
  const vaSaltCapCents = federalSaltCapCents(input, agiCents, math);
  const line5aCents = salesElected ? salesTaxCents : stateIncomeTaxCents;
  const realEstateCents = line(sch.realEstateTaxesCents ?? 0);
  const personalPropertyCents = line(sch.personalPropertyTaxesCents ?? 0);
  const line5dCents = sumSafeCents([line5aCents, realEstateCents, personalPropertyCents]);
  const line5eCents = Math.min(line5dCents, vaSaltCapCents);
  const otherTaxesCents = components.otherTaxesCents;
  const mortgageCents = components.mortgageInterestCents;
  const investmentCents = line(federal.investmentInterestCents ?? components.investmentInterestCents);
  const charityCents = line(
    federal.charitableDeductionCents ?? sumSafeCents([components.charitableCashCents, components.charitableNonCashCents]),
  );
  const casualtyCents = line(federal.casualtyAndDisasterLossCents ?? input.qualifiedDisasterLossCents ?? 0);
  const gamblingCents = components.gamblingLossesCents;
  const otherCents = components.otherItemizedCents;
  const totalLine17Cents = sumSafeCents([
    medicalCents,
    line5eCents,
    otherTaxesCents,
    mortgageCents,
    investmentCents,
    charityCents,
    casualtyCents,
    gamblingCents,
    otherCents,
  ]);
  const thresholdKey = input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse ? "qss" : input.filingStatus;
  const thresholdCents = VA_LIMITED_ITEMIZED_THRESHOLDS[input.taxYear][thresholdKey];
  let line17Cents = totalLine17Cents;
  const baseLine18Cents = salesElected
    ? 0
    : Math.max(0, Math.min(stateIncomeTaxCents, sumSafeCents([line5eCents, -realEstateCents, -personalPropertyCents])));
  let line18Cents = baseLine18Cents;
  if (agiCents > thresholdCents) {
    const exemptFromLimitCents = sumSafeCents([medicalCents, investmentCents, casualtyCents, gamblingCents]);
    const subjectCents = sumSafeCents([totalLine17Cents, -exemptFromLimitCents]);
    if (subjectCents > 0) {
      const limitationCents = Math.min(
        applyRationalRate(subjectCents, 4n, 5n),
        applyRationalRate(sumSafeCents([agiCents, -thresholdCents]), 3n, 100n),
      );
      line17Cents = sumSafeCents([totalLine17Cents, -limitationCents]);
      const ratioMilli = mulRateHalfUp(limitationCents, 1_000, subjectCents);
      line18Cents = sumSafeCents([baseLine18Cents, -applyRationalRate(baseLine18Cents, BigInt(ratioMilli), 1_000n)]);
    }
  }
  return Math.max(0, sumSafeCents([line17Cents, -line18Cents]));
}
