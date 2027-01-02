import type { EngineWarning } from "../../core/engine-warning.js";
import { d, FILING_STATUS_LABELS } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { mulRateHalfUp, type Rational, sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxReturnInput, TaxYear } from "../../core/schemas.js";
import {
  bracketTable,
  buildCalculatedStateResult,
  computeBracketTaxCents,
  exemptionCount,
  federalSaltCapCents,
  federalStandardDeductionCents,
  federalTreasuryIncomeCents,
  isJointSpouseReturn,
  itemizableScheduleA,
  MILLIONTHS,
  type ProgressiveBracket,
  positiveNetLongTermGainCents,
  resolveStateDeduction,
  seniorCount,
  stateItemizedDeductionCents,
  stateLines,
} from "../brackets.js";
import { mtElderlyHomeownerRenterWarnings } from "../credit-advisory-warnings.js";
import { stateMuniInterestSummary } from "../muni-interest.js";
import { everyStateRefundSubtraction } from "../own-state-refund.js";
import { GENERIC_PAYMENT_LINES, outOfStateLossWarning, partYearCreditWarning, ratioOfTaxApportionment } from "../part-year-methods.js";
import { ptetAddbackForStateCents } from "../ptet-settlement.js";
import type { StateFederalContext, StateModule, StateModuleOutput, StateReturnLine, StateReturnResult } from "../types.js";
import { mtOrdinaryTaxCents } from "./mt-tax-2026.js";

interface MtStandardDeduction {
  single: { minimumCents: number; maximumCents: number };
  joint: { minimumCents: number; maximumCents: number };
}

interface MtYearParams {
  brackets: Record<FilingStatus, ProgressiveBracket[]>;
  federalTaxableIncomeBase: boolean;
  standardDeduction: MtStandardDeduction | null;
  exemptionCents: number | null;
}

const MT_SEVEN_RATES = [10_000, 20_000, 30_000, 40_000, 50_000, 60_000, 67_500] as const;

const mtSevenBrackets = (edgesDollars: readonly number[]): Record<FilingStatus, ProgressiveBracket[]> => {
  const brackets = bracketTable(edgesDollars, MT_SEVEN_RATES);
  return { single: brackets, mfj: brackets, hoh: brackets, mfs: brackets };
};

const mtTwoBracketTable = (
  singleEdgeDollars: number,
  jointEdgeDollars: number,
  headEdgeDollars: number,
  topRateMillionths: number,
): Record<FilingStatus, ProgressiveBracket[]> => ({
  single: bracketTable([singleEdgeDollars], [47_000, topRateMillionths]),
  mfs: bracketTable([singleEdgeDollars], [47_000, topRateMillionths]),
  mfj: bracketTable([jointEdgeDollars], [47_000, topRateMillionths]),
  hoh: bracketTable([headEdgeDollars], [47_000, topRateMillionths]),
});

const MT_2022_STANDARD_DEDUCTION: MtStandardDeduction = {
  single: { minimumCents: d(2_260), maximumCents: d(5_090) },
  joint: { minimumCents: d(4_520), maximumCents: d(10_180) },
};

const MT_2023_STANDARD_DEDUCTION: MtStandardDeduction = {
  single: { minimumCents: d(2_460), maximumCents: d(5_540) },
  joint: { minimumCents: d(4_920), maximumCents: d(11_080) },
};

export const MT_PARAMS: Record<TaxYear, MtYearParams> = {
  2022: {
    brackets: mtSevenBrackets([3_300, 5_800, 8_900, 12_000, 15_400, 19_800]),
    federalTaxableIncomeBase: false,
    standardDeduction: MT_2022_STANDARD_DEDUCTION,
    exemptionCents: d(2_710),
  },
  2023: {
    brackets: mtSevenBrackets([3_600, 6_300, 9_700, 13_000, 16_800, 21_600]),
    federalTaxableIncomeBase: false,
    standardDeduction: MT_2023_STANDARD_DEDUCTION,
    exemptionCents: d(2_960),
  },
  2024: {
    brackets: mtTwoBracketTable(20_500, 41_000, 30_750, 59_000),
    federalTaxableIncomeBase: true,
    standardDeduction: null,
    exemptionCents: null,
  },
  2025: {
    brackets: mtTwoBracketTable(21_100, 42_200, 31_700, 59_000),
    federalTaxableIncomeBase: true,
    standardDeduction: null,
    exemptionCents: null,
  },
  2026: {
    brackets: mtTwoBracketTable(47_500, 95_000, 71_250, 56_500),
    federalTaxableIncomeBase: true,
    standardDeduction: null,
    exemptionCents: null,
  },
};

export const MT_FORM_NAME = "Form 2";

const MT_SENIOR_EXEMPTION_CENTS: Record<TaxYear, number> = { 2022: 0, 2023: 0, 2024: d(5_500), 2025: d(5_660), 2026: d(5_810) };

const MT_PENSION_EXEMPTION_CAP_CENTS: Record<TaxYear, number> = { 2022: d(4_640), 2023: d(5_060), 2024: 0, 2025: 0, 2026: 0 };
const MT_PENSION_PHASEOUT_THRESHOLD_CENTS: Record<TaxYear, number> = { 2022: d(38_660), 2023: d(42_140), 2024: 0, 2025: 0, 2026: 0 };

const MT_EITC_PERCENT: Record<TaxYear, bigint> = { 2022: 3n, 2023: 3n, 2024: 10n, 2025: 10n, 2026: 20n };

interface MtForm2Breakdown {
  state: StateReturnResult;
  ostcEligibleTaxCents?: number;
  ordinaryTaxCents: number;
  ltcgTaxCents: number;
  netLtcgCents: number;
  mtEitcCents: number;
  ptetAddbackCents: number;
}

function computeMtForm2(input: TaxReturnInput, federal: StateFederalContext, math: LineMath, includeEitc = true): MtForm2Breakdown {
  const { line } = math;
  const params = MT_PARAMS[input.taxYear];
  const treasuryCents = federalTreasuryIncomeCents(federal, math);
  const startingBaseCents = params.federalTaxableIncomeBase ? Math.max(0, federal.taxableIncomeCents) : federal.agiCents;
  const saltAddBackCents =
    params.federalTaxableIncomeBase && federal.usedItemizedDeduction === true && input.scheduleA
      ? (() => {
          const incomeTaxCents = math.line(Math.max(0, input.scheduleA.stateAndLocalTaxesCents));
          const salesTaxCents = math.line(Math.max(0, input.scheduleA.stateAndLocalGeneralSalesTaxCents ?? 0));
          if (salesTaxCents > incomeTaxCents) return 0;
          const realEstateCents = math.line(Math.max(0, input.scheduleA.realEstateTaxesCents ?? 0));
          const personalPropertyCents = math.line(Math.max(0, input.scheduleA.personalPropertyTaxesCents ?? 0));
          const totalSaltCents = sumSafeCents([Math.max(incomeTaxCents, salesTaxCents), realEstateCents, personalPropertyCents]);
          const saltClaimedCents = Math.min(totalSaltCents, federalSaltCapCents(input, federal.agiCents, math));
          const deductedStateIncomeTaxCents = Math.min(
            incomeTaxCents,
            Math.max(0, sumSafeCents([saltClaimedCents, -realEstateCents, -personalPropertyCents])),
          );
          const ceilingCents = Math.max(0, sumSafeCents([federal.deductionCents, -federalStandardDeductionCents(input, federal)]));
          return Math.min(deductedStateIncomeTaxCents, ceilingCents);
        })()
      : 0;
  const saltAddBackBeforeFloorCents = input.taxYear === 2024 ? saltAddBackCents : 0;
  const saltAddBackAfterFloorCents = input.taxYear >= 2025 ? saltAddBackCents : 0;
  const ptetAddbackCents = ptetAddbackForStateCents(input, "MT", math);
  const muni = stateMuniInterestSummary(input, "MT", math);
  const refund = everyStateRefundSubtraction(params.federalTaxableIncomeBase ? {} : federal, math);
  const baseCents = sumSafeCents([
    Math.max(
      0,
      sumSafeCents([
        startingBaseCents,
        saltAddBackBeforeFloorCents,
        ptetAddbackCents,
        muni.outOfStateMuniInterestCents,
        -treasuryCents,
        -refund.cents,
      ]),
    ),
    saltAddBackAfterFloorCents,
  ]);
  const pensionExemptionCents = (() => {
    const capCents = MT_PENSION_EXEMPTION_CAP_CENTS[input.taxYear];
    if (capCents <= 0) return 0;
    const primaryPensionCents = sumSafeCents([
      federal.primaryTaxableNonIraPensionCents ?? 0,
      federal.primaryTaxableIraDistributionCents ?? 0,
    ]);
    const joint = isJointSpouseReturn(input);
    const spousePensionCents = joint
      ? sumSafeCents([federal.spouseTaxableNonIraPensionCents ?? 0, federal.spouseTaxableIraDistributionCents ?? 0])
      : 0;
    const beforePhaseOutCents = sumSafeCents([
      Math.min(capCents, Math.max(0, primaryPensionCents)),
      joint ? Math.min(capCents, Math.max(0, spousePensionCents)) : 0,
    ]);
    const thresholdCents = MT_PENSION_PHASEOUT_THRESHOLD_CENTS[input.taxYear];
    const reductionCents = math.applyRationalRate(Math.max(0, sumSafeCents([federal.agiCents, -thresholdCents])), 2n, 1n);
    return Math.max(0, sumSafeCents([beforePhaseOutCents, -reductionCents]));
  })();
  const joint = input.filingStatus === "mfj";
  const deductionLines: StateReturnLine[] = [];
  let deductionCents = 0;
  let exemptionCents = 0;
  if (params.standardDeduction) {
    const ded = joint || input.filingStatus === "hoh" ? params.standardDeduction.joint : params.standardDeduction.single;
    const standardDeductionCents = Math.min(ded.maximumCents, Math.max(ded.minimumCents, math.applyRationalRate(baseCents, 20n, 100n)));
    const scheduleACents = itemizableScheduleA(input, federal) ? stateItemizedDeductionCents(input, baseCents, { federal, math }) : 0;
    const disasterCents = federal.scheduleA?.qualifiedDisasterLossCents ?? math.line(input.qualifiedDisasterLossCents ?? 0);
    const federalTaxCapCents = isJointSpouseReturn(input) ? d(10_000) : d(5_000);
    const federalTaxDeductionCents = Math.min(federalTaxCapCents, Math.max(0, federal.federalIncomeTaxAfterCreditsCents));
    const itemizedDeductionCents = sumSafeCents([scheduleACents, disasterCents, federalTaxDeductionCents]);
    const resolved = resolveStateDeduction(input, standardDeductionCents, itemizedDeductionCents);
    deductionCents = resolved.deductionCents;
    const exemptions = exemptionCount(input);
    exemptionCents = exemptions * (params.exemptionCents ?? 0);
    deductionLines.push({
      line: "SD",
      label: resolved.usedItemized
        ? `Montana itemized deductions (${FILING_STATUS_LABELS[input.filingStatus]})`
        : `Montana standard deduction (${FILING_STATUS_LABELS[input.filingStatus]})`,
      amountCents: deductionCents,
    });
    deductionLines.push({ line: "EX", label: `Montana personal exemptions (${exemptions})`, amountCents: exemptionCents });
  }
  const seniorExemptionCents = seniorCount(input) * MT_SENIOR_EXEMPTION_CENTS[input.taxYear];
  if (seniorExemptionCents > 0) {
    deductionLines.push({ line: "6", label: "Montana age 65+ exemption", amountCents: seniorExemptionCents });
  }
  const taxableIncomeCents = Math.max(
    0,
    sumSafeCents([baseCents, -deductionCents, -exemptionCents, -seniorExemptionCents, -pensionExemptionCents]),
  );
  const brackets = params.brackets[input.filingStatus];
  const netLtcgCents = positiveNetLongTermGainCents(federal);
  let taxCents: number;
  let capitalGainsCreditCents = 0;
  let ordinaryTaxCents = 0;
  let ltcgTaxCents = 0;
  if (input.taxYear <= 2023) {
    const bracketTaxCents = line(computeBracketTaxCents(taxableIncomeCents, brackets, "cents"));
    capitalGainsCreditCents = Math.min(bracketTaxCents, math.applyRationalRate(netLtcgCents, 20_000n, 1_000_000n));
    taxCents = sumSafeCents([bracketTaxCents, -capitalGainsCreditCents]);
    ordinaryTaxCents = taxCents;
  } else {
    const ltcgTaxableCents = Math.min(taxableIncomeCents, netLtcgCents);
    const ordinaryTaxableCents = sumSafeCents([taxableIncomeCents, -ltcgTaxableCents]);
    const lowerThresholdCents = brackets[0]?.upToCents ?? 0;
    ordinaryTaxCents = mtOrdinaryTaxCents(ordinaryTaxableCents, brackets, input, math);
    const lowerRoomCents = Math.max(0, sumSafeCents([lowerThresholdCents, -ordinaryTaxableCents]));
    const ltcgLowerCents = Math.min(ltcgTaxableCents, lowerRoomCents);
    const ltcgUpperCents = sumSafeCents([ltcgTaxableCents, -ltcgLowerCents]);
    ltcgTaxCents = sumSafeCents([mulRateHalfUp(ltcgLowerCents, 30_000, MILLIONTHS), mulRateHalfUp(ltcgUpperCents, 41_000, MILLIONTHS)]);
    taxCents = line(sumSafeCents([ordinaryTaxCents, ltcgTaxCents]));
  }
  const mtEitcCents = includeEitc ? math.applyRationalRate(federal.earnedIncomeCreditCents ?? 0, MT_EITC_PERCENT[input.taxYear], 100n) : 0;
  const netTaxCents = Math.max(0, sumSafeCents([taxCents, -mtEitcCents]));
  const mtWarnings = [
    ...muni.muniInterestWarnings,
    ...mtElderlyHomeownerRenterWarnings(input, federal),
    ...mtScheduleIIIBreakdownWarnings(input),
  ];
  const built = buildCalculatedStateResult(input, math, {
    code: "MT",
    formName: MT_FORM_NAME,
    taxableIncomeCents,
    totalTaxCents: taxCents,
    refundableCreditsCents: mtEitcCents,
    ...(mtWarnings.length > 0 ? { warnings: mtWarnings } : {}),
    lines: [
      { line: "1", label: params.federalTaxableIncomeBase ? "Federal taxable income" : "Federal AGI", amountCents: startingBaseCents },
      { line: "2", label: "U.S. Treasury interest subtraction", amountCents: treasuryCents },
      ...stateLines(refund.rows),
      ...(ptetAddbackCents > 0 ? [{ line: "PTET-ADD", label: "Montana PTET add-back", amountCents: ptetAddbackCents }] : []),
      ...(muni.outOfStateMuniInterestCents > 0
        ? [
            {
              line: "MUNI-ADD",
              label: "Montana taxable out-of-state municipal bond interest",
              amountCents: muni.outOfStateMuniInterestCents,
            },
          ]
        : []),
      ...(saltAddBackCents > 0
        ? [{ line: "4", label: "State income tax deducted federally (Schedule I addition)", amountCents: saltAddBackCents }]
        : []),
      ...(pensionExemptionCents > 0
        ? [{ line: "34", label: "Montana partial pension, annuity, and IRA income exemption", amountCents: pensionExemptionCents }]
        : []),
      ...deductionLines,
      { line: "TI", label: "Montana taxable income", amountCents: taxableIncomeCents },
      ...(capitalGainsCreditCents > 0
        ? [{ line: "CG", label: "Montana capital gains tax credit (2%)", amountCents: capitalGainsCreditCents }]
        : []),
      ...(mtEitcCents > 0 ? [{ line: "15", label: "Montana earned income tax credit", amountCents: mtEitcCents }] : []),
      { line: "Tax", label: "Montana income tax", amountCents: netTaxCents },
    ],
    stateNamedPaymentLines: { withholding: "Payments", refund: "Refund", owed: "Balance due" },
  });
  return {
    state: built.state,
    ostcEligibleTaxCents: built.ostcEligibleTaxCents,
    ordinaryTaxCents,
    ltcgTaxCents,
    netLtcgCents,
    mtEitcCents,
    ptetAddbackCents,
  };
}

const MT_SCHEDULE_III_BREAKDOWN_REVIEW: EngineWarning = {
  code: "MT_SCHEDULE_III_BREAKDOWN_REVIEW",
  message:
    "Montana Schedule III excludes the unallocated federal itemized subtotal because Montana deductions differ. Enter Schedule A details to compare allowable deductions with the Montana standard deduction.",
};

const mtScheduleIIIBreakdownWarnings = (input: TaxReturnInput): EngineWarning[] =>
  MT_PARAMS[input.taxYear].standardDeduction && !input.scheduleA && input.itemizedDeductionsCents > 0
    ? [MT_SCHEDULE_III_BREAKDOWN_REVIEW]
    : [];

const MT_PART_YEAR_LTCG_RATIO_REVIEW: EngineWarning = {
  code: "MT_PART_YEAR_LTCG_RATIO_REVIEW",
  message:
    "Montana Schedule II (2024+) apportions ordinary-income tax and long-term capital-gains tax by separate ratios and needs Montana-sourced capital gains; this return applies one income ratio to both, so verify the capital-gains ratio.",
};

const mtPartYearWarnings = (input: TaxReturnInput, federal: StateFederalContext): EngineWarning[] =>
  input.taxYear >= 2024 && positiveNetLongTermGainCents(federal) > 0 ? [MT_PART_YEAR_LTCG_RATIO_REVIEW] : [];

function clampedMtRatio(numCents: number, denCents: number): Rational {
  if (denCents <= 0 || numCents <= 0) return { num: 0n, den: 1n };
  if (numCents >= denCents) return { num: 1n, den: 1n };
  return { num: BigInt(mulRateHalfUp(MILLIONTHS, numCents, denCents)), den: 1_000_000n };
}

const formatMtRatio = (ratio: Rational): string => (Number(ratio.num) / Number(ratio.den)).toFixed(6);

export const MT_STATE_MODULE: StateModule<"MT"> = {
  code: "MT",
  calculate(input, federal, math) {
    const breakdown = computeMtForm2(input, federal, math);
    const resident: StateModuleOutput = { state: breakdown.state, nc: null, ostcEligibleTaxCents: breakdown.ostcEligibleTaxCents };
    const worldwideIncomeCents = sumSafeCents([federal.agiCents, breakdown.ptetAddbackCents]);
    const scheduleIIIWarnings = mtScheduleIIIBreakdownWarnings(input);
    const formName = "Montana Form 2 (Nonresident/Part-Year Ratio)";
    const partYearWarnings = [...mtPartYearWarnings(input, federal), ...scheduleIIIWarnings];
    const makeFallback = (base: StateModuleOutput) =>
      ratioOfTaxApportionment("MT", formName, base, worldwideIncomeCents, math, partYearWarnings);
    const fallback = makeFallback(resident);
    return {
      ...resident,
      apportionment: {
        worldwideIncomeCents: () => worldwideIncomeCents,
        calculate(entry, resolvedRatio) {
          if (input.taxYear < 2024 || entry.stateSourceLongTermCapitalGainCents === undefined) {
            const base =
              entry.residency === "nonresident" && breakdown.mtEitcCents > 0
                ? (() => {
                    const nr = computeMtForm2(input, federal, math, false);
                    return makeFallback({ state: nr.state, nc: null, ostcEligibleTaxCents: nr.ostcEligibleTaxCents });
                  })()
                : fallback;
            const apportioned = base.calculate(entry, resolvedRatio);
            return scheduleIIIWarnings.length > 0
              ? { ...apportioned, excludeResidentWarningCodes: ["MT_SCHEDULE_III_BREAKDOWN_REVIEW"] }
              : apportioned;
          }
          const mtLtcgCents = Math.max(0, math.line(entry.stateSourceLongTermCapitalGainCents));
          const mtTotalIncomeCents =
            entry.apportionmentRatio === undefined && entry.stateSourceIncomeCents !== undefined
              ? Math.max(0, math.line(entry.stateSourceIncomeCents))
              : math.applyRationalRate(Math.max(0, worldwideIncomeCents), resolvedRatio.num, resolvedRatio.den);
          const mtOrdinaryCents = Math.max(0, sumSafeCents([mtTotalIncomeCents, -mtLtcgCents]));
          const worldwideOrdinaryCents = Math.max(0, sumSafeCents([worldwideIncomeCents, -breakdown.netLtcgCents]));
          const ordinaryRatio = clampedMtRatio(mtOrdinaryCents, worldwideOrdinaryCents);
          const ltcgRatio = clampedMtRatio(mtLtcgCents, breakdown.netLtcgCents);
          const apportionedOrdinaryTaxCents = math.applyRationalRate(breakdown.ordinaryTaxCents, ordinaryRatio.num, ordinaryRatio.den);
          const apportionedLtcgTaxCents = math.applyRationalRate(breakdown.ltcgTaxCents, ltcgRatio.num, ltcgRatio.den);
          const grossApportionedTaxCents = math.line(sumSafeCents([apportionedOrdinaryTaxCents, apportionedLtcgTaxCents]));
          const proratedEitcCents =
            entry.residency === "nonresident" ? 0 : math.applyRationalRate(breakdown.mtEitcCents, resolvedRatio.num, resolvedRatio.den);
          const totalTaxCents = Math.max(0, sumSafeCents([grossApportionedTaxCents, -proratedEitcCents]));
          const refundableCreditsCents = Math.max(0, sumSafeCents([proratedEitcCents, -grossApportionedTaxCents]));
          const outOfStateLoss =
            entry.apportionmentRatio === undefined &&
            entry.stateSourceIncomeCents !== undefined &&
            entry.stateSourceIncomeCents > 0 &&
            entry.stateSourceIncomeCents > federal.agiCents;
          const warnings: EngineWarning[] = [
            ...(proratedEitcCents > 0 ? [partYearCreditWarning("MT")] : []),
            ...(outOfStateLoss ? [outOfStateLossWarning("MT")] : []),
          ];
          return {
            formName,
            taxableIncomeCents: math.applyRationalRate(breakdown.state.taxableIncomeCents, resolvedRatio.num, resolvedRatio.den),
            totalTaxCents,
            ostcEligibleTaxCents: grossApportionedTaxCents,
            refundableCreditsCents,
            paymentLines: GENERIC_PAYMENT_LINES,
            warnings,
            lines: stateLines([
              ["Base", "MT taxable income as if a full-year resident", breakdown.state.taxableIncomeCents],
              ["Ord", `MT ordinary tax × ordinary ratio (${formatMtRatio(ordinaryRatio)})`, apportionedOrdinaryTaxCents],
              ["LTCG", `MT LTCG tax × capital gains ratio (${formatMtRatio(ltcgRatio)})`, apportionedLtcgTaxCents],
              ["Tax", "Apportioned MT income tax (Schedule II)", totalTaxCents],
            ]),
          };
        },
      },
    };
  },
};
