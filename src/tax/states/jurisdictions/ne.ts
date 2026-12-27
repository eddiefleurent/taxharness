import { d, type TaxBracket, taxParamsFor } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { rateToRational, roundRationalHalfUpToCents, roundRationalToWholeDollarsCents, sumSafeCents } from "../../core/money.js";
import type { FilingStatus, RoundingMode, TaxReturnInput, TaxYear } from "../../core/schemas.js";
import {
  bracketTable,
  buildCalculatedStateResult,
  computeBracketTaxCents,
  computeScheduledTaxCents,
  exemptionCount,
  federalTreasuryIncomeCents,
  isJointSpouseReturn,
  itemizableScheduleA,
  positiveNetLongTermGainCents,
  resolveStateDeduction,
  seniorCount,
  splitRefundableCredits,
  stateLines,
  taxSchedule,
} from "../brackets.js";
import { stateMuniInterestSummary } from "../muni-interest.js";
import { everyStateRefundSubtraction } from "../own-state-refund.js";
import { withRatioOfTaxApportionment } from "../part-year-methods.js";
import { ptetAddbackForStateCents } from "../ptet-settlement.js";
import type { StateFederalContext, StateModule } from "../types.js";

const FORM_NAME = "Nebraska Form 1040N";

type NebraskaStatus = Exclude<FilingStatus, "mfs">;
type HistoricalYear = Exclude<TaxYear, 2026>;

const BRACKET_EDGES: Record<HistoricalYear, Record<NebraskaStatus, readonly number[]>> = {
  2022: { single: [3_440, 20_590, 33_180], mfj: [6_860, 41_190, 66_360], hoh: [6_410, 32_950, 49_200] },
  2023: { single: [3_700, 22_170, 35_730], mfj: [7_390, 44_350, 71_460], hoh: [6_900, 35_480, 52_980] },
  2024: { single: [3_900, 23_370, 37_670], mfj: [7_790, 46_760, 75_340], hoh: [7_270, 37_400, 55_850] },
  2025: { single: [4_030, 24_120, 38_870], mfj: [8_040, 48_250, 77_730], hoh: [7_510, 38_590, 57_630] },
};

const UPPER_RATES: Record<HistoricalYear, readonly [number, number]> = {
  2022: [50_100, 68_400],
  2023: [50_100, 66_400],
  2024: [50_100, 58_400],
  2025: [50_100, 52_000],
};

const RATES_2026 = [24_600, 35_100, 45_500, 45_500];
const SCHEDULES_2026 = {
  single: taxSchedule([4_130, 24_760, 39_900], RATES_2026, [0, 10_160, 82_571, 151_458]),
  mfj: taxSchedule([8_250, 49_530, 79_800], RATES_2026, [0, 20_295, 165_188, 302_916]),
  hoh: taxSchedule([7_700, 39_620, 59_160], RATES_2026, [0, 18_942, 130_981, 219_888]),
};

const STANDARD_DEDUCTION_DOLLARS: Record<TaxYear, Record<NebraskaStatus, number>> = {
  2022: { single: 7_350, mfj: 14_700, hoh: 10_750 },
  2023: { single: 7_900, mfj: 15_800, hoh: 11_600 },
  2024: { single: 8_350, mfj: 16_700, hoh: 12_250 },
  2025: { single: 8_600, mfj: 17_200, hoh: 12_600 },
  2026: { single: 8_850, mfj: 17_700, hoh: 12_950 },
};

const SENIOR_ADDL_DED_DOLLARS: Record<TaxYear, Record<NebraskaStatus, number>> = {
  2022: { single: 1_750, mfj: 1_400, hoh: 1_750 },
  2023: { single: 1_850, mfj: 1_500, hoh: 1_850 },
  2024: { single: 1_950, mfj: 1_600, hoh: 1_950 },
  2025: { single: 2_000, mfj: 1_650, hoh: 2_000 },
  2026: { single: 2_050, mfj: 1_700, hoh: 2_050 },
};

const PERSONAL_EXEMPTION_CREDIT_DOLLARS: Record<TaxYear, number> = { 2022: 146, 2023: 157, 2024: 166, 2025: 171, 2026: 176 };

const NE_SS_AGI_THRESHOLD_CENTS: Record<2022 | 2023, Record<FilingStatus, number>> = {
  2022: { single: d(45_790), hoh: d(45_790), mfs: d(45_790), mfj: d(61_760) },
  2023: { single: d(49_310), hoh: d(49_310), mfs: d(49_310), mfj: d(66_510) },
};

const NE_FEDERAL_TAX_CAP_NET_ADJ_LIMIT_CENTS = d(5_000);

function neFederalBracketTax(
  taxableCents: number,
  brackets: readonly TaxBracket[],
  startingOffsetCents: number,
  roundingMode: RoundingMode,
  perSliceWholeDollar: boolean,
): number {
  if (taxableCents <= 0) return 0;
  let remaining = taxableCents;
  let cursor = startingOffsetCents;
  let totalNum = 0n;
  let totalDen = 1n;
  let perSliceCents = 0;
  for (const bracket of brackets) {
    if (remaining <= 0) break;
    if (cursor >= bracket.upToCents) continue;
    const room = bracket.upToCents === Number.POSITIVE_INFINITY ? remaining : bracket.upToCents - cursor;
    const slice = Math.min(remaining, room);
    const { num, den } = rateToRational(bracket.rate);
    if (perSliceWholeDollar) {
      perSliceCents = sumSafeCents([perSliceCents, roundRationalToWholeDollarsCents(BigInt(slice) * num, den)]);
    } else if (den === totalDen) {
      totalNum += BigInt(slice) * num;
    } else {
      totalNum = totalNum * den + BigInt(slice) * num * totalDen;
      totalDen *= den;
    }
    cursor += slice;
    remaining -= slice;
  }
  if (perSliceWholeDollar) return perSliceCents;
  return roundingMode === "wholeDollar"
    ? roundRationalToWholeDollarsCents(totalNum, totalDen)
    : roundRationalHalfUpToCents(totalNum, totalDen);
}

function neFederalOrdinaryTaxCents(taxableCents: number, brackets: readonly TaxBracket[], roundingMode: RoundingMode): number {
  if (taxableCents <= 0) return 0;
  let baseCents = taxableCents;
  if (roundingMode === "wholeDollar" && taxableCents < d(100_000)) {
    const dollars = Math.floor(taxableCents / 100);
    if (dollars < 5) return 0;
    if (dollars < 25) {
      baseCents = (5 + Math.floor((dollars - 5) / 10) * 10 + 5) * 100;
    } else {
      const width = dollars < 3_000 ? 25 : 50;
      baseCents = (Math.floor(dollars / width) * width + width / 2) * 100;
    }
  }
  return neFederalBracketTax(baseCents, brackets, 0, roundingMode, false);
}

function neFederalLine16BaseCents(
  taxableCents: number,
  netCapGainCents: number,
  ordinaryBrackets: readonly TaxBracket[],
  ltcgBrackets: readonly TaxBracket[],
  roundingMode: RoundingMode,
): number {
  if (taxableCents <= 0) return 0;
  const regularCents = neFederalOrdinaryTaxCents(taxableCents, ordinaryBrackets, roundingMode);
  const prefCents = Math.min(taxableCents, netCapGainCents);
  if (prefCents <= 0) return regularCents;
  const ordCents = sumSafeCents([taxableCents, -prefCents]);
  const ordTaxCents = neFederalOrdinaryTaxCents(ordCents, ordinaryBrackets, roundingMode);
  const prefTaxCents = neFederalBracketTax(prefCents, ltcgBrackets, ordCents, roundingMode, roundingMode === "wholeDollar");
  return Math.min(regularCents, sumSafeCents([ordTaxCents, prefTaxCents]));
}

function neFederalTaxBeforeCreditsCents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): number {
  const taxableCents = Math.max(0, federal.taxableIncomeCents);
  const { ordinaryBrackets, ltcgBrackets } = taxParamsFor(
    input.taxYear,
    input.filingStatus,
    input.qualifyingSurvivingSpouse === true,
  ).federal;
  const joint = isJointSpouseReturn(input);
  const qualDivCents = sumSafeCents(
    input.form1099Divs.filter((form) => joint || form.owner !== "spouse").map((form) => math.line(form.box1bQualifiedDividendsCents)),
  );
  const netCapGainCents = sumSafeCents([qualDivCents, positiveNetLongTermGainCents(federal)]);
  const feieStackCents = Math.max(0, sumSafeCents([federal.section911ExclusionCents ?? 0, federal.foreignHousingDeductionCents ?? 0]));
  const line16Cents =
    taxableCents <= 0
      ? 0
      : feieStackCents > 0
        ? Math.max(
            0,
            sumSafeCents([
              neFederalLine16BaseCents(
                sumSafeCents([taxableCents, feieStackCents]),
                netCapGainCents,
                ordinaryBrackets,
                ltcgBrackets,
                input.roundingMode,
              ),
              -neFederalLine16BaseCents(feieStackCents, 0, ordinaryBrackets, ltcgBrackets, input.roundingMode),
            ]),
          )
        : neFederalLine16BaseCents(taxableCents, netCapGainCents, ordinaryBrackets, ltcgBrackets, input.roundingMode);
  const amtCents = Math.max(0, federal.form6251?.amtCents ?? 0);
  const line16AndAmtFloorCents = (input.form1095As?.length ?? 0) === 0 ? Math.max(0, federal.federalIncomeTaxAfterCreditsCents) : 0;
  const line3abCents = Math.max(sumSafeCents([line16Cents, amtCents]), line16AndAmtFloorCents);
  const line3cCents = Math.max(0, federal.earlyDistributionPenaltyCents ?? 0);
  return sumSafeCents([line3abCents, line3cCents]);
}

function neModifiedAgiComponents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath) {
  const treasuryCents = federalTreasuryIncomeCents(federal, math);
  const { filingStatus, taxYear } = input;
  const taxableSsCents = federal.socialSecurityTaxableCents ?? 0;
  const ssThreshold = taxYear === 2022 || taxYear === 2023 ? NE_SS_AGI_THRESHOLD_CENTS[taxYear][filingStatus] : undefined;
  const ssExemptionCents =
    ssThreshold === undefined || federal.agiCents <= ssThreshold
      ? taxableSsCents
      : math.applyRationalRate(taxableSsCents, taxYear === 2022 ? 40n : 60n, 100n);
  const ptetAddbackCents = ptetAddbackForStateCents(input, "NE", math);
  const muni = stateMuniInterestSummary(input, "NE", math);
  const refund = everyStateRefundSubtraction(federal, math);
  const netAdjustmentsCents = sumSafeCents([
    ptetAddbackCents,
    muni.outOfStateMuniInterestCents,
    -treasuryCents,
    -ssExemptionCents,
    -refund.cents,
  ]);
  const neAgiCents = Math.max(0, sumSafeCents([federal.agiCents, netAdjustmentsCents]));
  return { treasuryCents, ssExemptionCents, refund, ptetAddbackCents, muni, netAdjustmentsCents, neAgiCents };
}

function calculateNeResident(input: TaxReturnInput, federal: StateFederalContext, math: LineMath, applyFederalTaxCap: boolean) {
  const { filingStatus, taxYear } = input;
  const status = filingStatus === "mfs" ? "single" : filingStatus;
  const { treasuryCents, refund, ptetAddbackCents, muni, netAdjustmentsCents } = neModifiedAgiComponents(input, federal, math);
  const seniorAddlStatus = filingStatus === "mfs" ? "mfj" : status;
  const blindAddlCount = (input.primaryBlind === true ? 1 : 0) + (isJointSpouseReturn(input) && input.spouseBlind === true ? 1 : 0);
  const standardDeductionCents = sumSafeCents([
    d(STANDARD_DEDUCTION_DOLLARS[taxYear][status]),
    d(SENIOR_ADDL_DED_DOLLARS[taxYear][seniorAddlStatus]) * (seniorCount(input) + blindAddlCount),
  ]);
  const neStateIncomeTaxAddbackCents =
    federal.usedItemizedDeduction === true && input.scheduleA
      ? (() => {
          const incomeTaxCents = math.line(Math.max(0, input.scheduleA.stateAndLocalTaxesCents));
          const salesTaxCents = math.line(Math.max(0, input.scheduleA.stateAndLocalGeneralSalesTaxCents ?? 0));
          if (salesTaxCents > incomeTaxCents) return 0;
          return incomeTaxCents;
        })()
      : 0;
  const neItemizedCents =
    federal.usedItemizedDeduction === true && itemizableScheduleA(input, federal)
      ? Math.max(0, sumSafeCents([federal.deductionCents, -neStateIncomeTaxAddbackCents]))
      : 0;
  const { deductionCents, usedItemized } = resolveStateDeduction(input, standardDeductionCents, neItemizedCents);
  const taxableIncomeCents = Math.max(0, sumSafeCents([federal.agiCents, netAdjustmentsCents, -deductionCents]));
  const bracketTaxCents =
    taxYear === 2026
      ? computeScheduledTaxCents(taxableIncomeCents, SCHEDULES_2026[status])
      : computeBracketTaxCents(
          taxableIncomeCents,
          bracketTable(BRACKET_EDGES[taxYear][status], [24_600, 35_100, ...UPPER_RATES[taxYear]]),
          "perBracket",
        );
  const exemptions = exemptionCount(input);
  const requestedCreditCents = d(PERSONAL_EXEMPTION_CREDIT_DOLLARS[taxYear]) * exemptions;
  const creditCents = Math.min(bracketTaxCents, requestedCreditCents);
  const taxAfterExemptionCents = sumSafeCents([bracketTaxCents, -creditCents]);
  const neEntry = input.partYearStates?.find((entry) => entry.state === "NE");
  const neNonresident = neEntry?.residency === "nonresident";
  const refundableCdccBaseCents = federal.childAndDependentCareTentativeCreditCents ?? federal.childAndDependentCareCreditCents ?? 0;
  const nonrefundableCdccBaseCents = federal.childAndDependentCareCreditCents ?? 0;
  const nonrefundableCdccCents =
    !neNonresident && federal.agiCents > d(29_000)
      ? Math.min(taxAfterExemptionCents, math.applyRationalRate(nonrefundableCdccBaseCents, 25n, 100n))
      : 0;
  const refundableCdccCents =
    !neNonresident && federal.agiCents <= d(29_000)
      ? math.applyRationalRate(
          refundableCdccBaseCents,
          BigInt(federal.agiCents <= d(22_000) ? 100 : Math.max(30, 100 - 10 * Math.ceil((federal.agiCents - d(22_000)) / d(1_000)))),
          100n,
        )
      : 0;
  const taxAfterNonrefundableCents = Math.max(0, sumSafeCents([taxAfterExemptionCents, -nonrefundableCdccCents]));
  const federalTaxCapCents =
    netAdjustmentsCents < NE_FEDERAL_TAX_CAP_NET_ADJ_LIMIT_CENTS ? neFederalTaxBeforeCreditsCents(input, federal, math) : undefined;
  const cappedTaxAfterNonrefundableCents =
    applyFederalTaxCap && federalTaxCapCents !== undefined
      ? Math.min(taxAfterNonrefundableCents, federalTaxCapCents)
      : taxAfterNonrefundableCents;
  const federalTaxCapReductionCents = sumSafeCents([taxAfterNonrefundableCents, -cappedTaxAfterNonrefundableCents]);
  const eitcCents = neNonresident ? 0 : math.applyRationalRate(federal.earnedIncomeCreditCents ?? 0, 10n, 100n);
  const {
    totalTaxCents: taxCents,
    refundableCreditsCents,
    ostcEligibleTaxCents,
    absorbedRefundableCreditsCents,
  } = splitRefundableCredits(cappedTaxAfterNonrefundableCents, sumSafeCents([refundableCdccCents, eitcCents]));
  return buildCalculatedStateResult(input, math, {
    code: "NE",
    formName: FORM_NAME,
    taxableIncomeCents,
    totalTaxCents: taxCents,
    ostcEligibleTaxCents,
    refundableCreditsCents,
    absorbedRefundableCreditsCents,
    appliedCreditsCents: sumSafeCents([creditCents, nonrefundableCdccCents, refundableCdccCents, eitcCents]),
    ...(muni.muniInterestWarnings.length > 0 ? { warnings: muni.muniInterestWarnings } : {}),
    lines: [
      { line: "1", label: "Federal AGI", amountCents: federal.agiCents },
      ...(ptetAddbackCents > 0 ? [{ line: "PTET-ADD", label: "Nebraska PTET add-back", amountCents: ptetAddbackCents }] : []),
      ...(muni.outOfStateMuniInterestCents > 0
        ? [
            {
              line: "MUNI-ADD",
              label: "Nebraska taxable out-of-state municipal bond interest",
              amountCents: muni.outOfStateMuniInterestCents,
            },
          ]
        : []),
      { line: "2", label: "US Treasury interest/dividends subtraction", amountCents: treasuryCents },
      ...stateLines(refund.rows),
      { line: "3", label: usedItemized ? "Nebraska itemized deductions" : "Nebraska standard deduction", amountCents: deductionCents },
      { line: "6", label: "Nebraska taxable income", amountCents: taxableIncomeCents },
      { line: "7", label: "Nebraska income tax before credit", amountCents: bracketTaxCents },
      { line: "8", label: "Nebraska personal exemption credit", amountCents: creditCents },
      ...(federalTaxCapReductionCents > 0
        ? [{ line: "8f", label: "Federal tax liability cap (Form 1040N Line 35)", amountCents: federalTaxCapReductionCents }]
        : []),
      { line: "9", label: "Nebraska income tax", amountCents: taxCents },
    ],
    stateNamedPaymentLines: { withholding: "15", refund: "21", owed: "20" },
  });
}

const NE_UNCAPPED_APPORTIONMENT_MODULE = withRatioOfTaxApportionment(
  { code: "NE", calculate: (input, federal, math) => calculateNeResident(input, federal, math, false) },
  "Form 1040N (Schedule III)",
  (input, federal, math) => neModifiedAgiComponents(input, federal, math).neAgiCents,
);

export const NE_STATE_MODULE: StateModule<"NE"> = {
  code: "NE",
  calculate: (input, federal, math) => {
    const resident = calculateNeResident(input, federal, math, true);
    const uncapped = NE_UNCAPPED_APPORTIONMENT_MODULE.calculate(input, federal, math);
    const baseApportionment = uncapped.apportionment;
    if (!baseApportionment) return resident;
    const { netAdjustmentsCents } = neModifiedAgiComponents(input, federal, math);
    const federalTaxCapCents =
      netAdjustmentsCents < NE_FEDERAL_TAX_CAP_NET_ADJ_LIMIT_CENTS ? neFederalTaxBeforeCreditsCents(input, federal, math) : undefined;
    return {
      ...resident,
      apportionment: {
        ...baseApportionment,
        calculate: (entry, ratio, reciprocity) => {
          const base = baseApportionment.calculate(entry, ratio, reciprocity);
          if (federalTaxCapCents === undefined) return base;
          const preRefundableCents = base.ostcEligibleTaxCents ?? base.totalTaxCents;
          if (preRefundableCents <= federalTaxCapCents) return base;
          const proratedRefundableCents = sumSafeCents([base.absorbedRefundableCreditsCents ?? 0, base.refundableCreditsCents ?? 0]);
          const split = splitRefundableCredits(federalTaxCapCents, proratedRefundableCents);
          return {
            ...base,
            totalTaxCents: split.totalTaxCents,
            ostcEligibleTaxCents: split.ostcEligibleTaxCents,
            refundableCreditsCents: split.refundableCreditsCents,
            absorbedRefundableCreditsCents: split.absorbedRefundableCreditsCents,
            ...(base.ptetCreditEligibleTaxCents !== undefined ? { ptetCreditEligibleTaxCents: split.ostcEligibleTaxCents } : {}),
            lines: base.lines.map((row) => (row.line === "Tax" ? { ...row, amountCents: split.totalTaxCents } : row)),
          };
        },
      },
    };
  },
};
