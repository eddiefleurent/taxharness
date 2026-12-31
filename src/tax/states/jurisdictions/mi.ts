import type { EngineWarning } from "../../core/engine-warning.js";
import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput, TaxYear } from "../../core/schemas.js";
import {
  buildCalculatedStateResult,
  computeFlatTaxCents,
  exemptionCount,
  federalObligationCents,
  isJointSpouseReturn,
  seniorCount,
  splitRefundableCredits,
  stateLines,
  taxableAfter,
} from "../brackets.js";
import { stateMuniInterestSummary } from "../muni-interest.js";
import { ownStateRefundCents } from "../own-state-refund.js";
import { provisional2026WarningsIf } from "../provisional-params.js";
import { ptetAddbackForStateCents } from "../ptet-settlement.js";
import type { StateFederalContext, StateModule } from "../types.js";

const MI_RATE: Record<TaxYear, number> = { 2022: 42_500, 2023: 40_500, 2024: 42_500, 2025: 42_500, 2026: 42_500 };

const MI_EXEMPTION: Record<TaxYear, number> = { 2022: d(5_000), 2023: d(5_400), 2024: d(5_600), 2025: d(5_800), 2026: d(5_900) };

const MI_DEPENDENT_FILER_EXEMPTION_CENTS = d(1_500);

const MI_SENIOR_INVESTMENT_CAP_SINGLE: Record<TaxYear, number> = {
  2022: d(12_697),
  2023: d(13_712),
  2024: d(14_274),
  2025: d(14_688),
  2026: d(14_688),
};

const MI_PENSION_CAP_SINGLE: Record<TaxYear, number> = {
  2022: d(56_961),
  2023: d(61_518),
  2024: d(64_040),
  2025: d(65_897),
  2026: d(67_610),
};

const MI_SPECIAL_EXEMPTION: Record<TaxYear, number> = { 2022: d(2_900), 2023: d(3_100), 2024: d(3_300), 2025: d(3_400), 2026: d(3_500) };

const MI_PA4_PHASE_PCT: Record<TaxYear, number> = { 2022: 0, 2023: 25, 2024: 50, 2025: 75, 2026: 100 };

const MI_LOCAL_INCOME_TAX_WARNING: EngineWarning = {
  code: "MI_LOCAL_INCOME_TAX",
  message:
    "Michigan city income taxes (such as Detroit, Grand Rapids, and other taxing cities) are not included. Review any applicable city return separately.",
};

function miEffectiveAge(input: TaxReturnInput): number | undefined {
  if (!isJointSpouseReturn(input)) return input.primaryAge;
  if (input.primaryAge === undefined && input.spouseAge === undefined) return undefined;
  return Math.max(input.primaryAge ?? 0, input.spouseAge ?? 0);
}

function miPa4BirthYearEligible(taxYear: TaxYear, birthYear: number): boolean {
  if (taxYear <= 2022) return false;
  if (taxYear === 2023) return birthYear <= 1958;
  if (taxYear === 2024) return birthYear <= 1962;
  if (taxYear === 2025) return birthYear <= 1966;
  return true;
}

function miSeniorAndPensionDeductionCents(
  input: TaxReturnInput,
  federal: StateFederalContext,
  ssSubtractionCents: number,
  treasuryCents: number,
  personalExemptionCents: number,
  math: LineMath,
): { deductionCents: number; hasExactAge: boolean; usedSeniorInvestmentCap: boolean } {
  const effectiveAge = miEffectiveAge(input);
  if (effectiveAge === undefined) {
    return { deductionCents: 0, hasExactAge: false, usedSeniorInvestmentCap: false };
  }
  const birthYear = input.taxYear - effectiveAge;
  const isJoint = isJointSpouseReturn(input);
  const pensionCents = math.line(federal.taxableIraAndPensionCents ?? 0);
  const pensionCapCents = MI_PENSION_CAP_SINGLE[input.taxYear] * (isJoint ? 2 : 1);
  if (birthYear <= 1945) {
    const pensionDeductionCents = Math.min(pensionCents, pensionCapCents);
    const investmentIncomeCents = Math.max(
      0,
      sumSafeCents([
        federal.taxableInterestCents,
        federal.ordinaryDividendsCents,
        Math.max(0, federal.allowableCapitalGainLossCents ?? 0),
        -treasuryCents,
      ]),
    );
    const investmentCapCents = MI_SENIOR_INVESTMENT_CAP_SINGLE[input.taxYear] * (isJoint ? 2 : 1);
    const investmentDeductionCents = Math.min(investmentIncomeCents, taxableAfter(investmentCapCents, pensionDeductionCents));
    return {
      deductionCents: sumSafeCents([pensionDeductionCents, investmentDeductionCents]),
      hasExactAge: true,
      usedSeniorInvestmentCap: investmentDeductionCents > 0,
    };
  }
  const pa4Pct = miPa4BirthYearEligible(input.taxYear, birthYear) ? MI_PA4_PHASE_PCT[input.taxYear] : 0;
  const pa4CapCents = pa4Pct > 0 ? math.applyRationalRate(pensionCapCents, BigInt(pa4Pct), 100n) : 0;
  const pa4PensionCents = Math.min(pensionCents, pa4CapCents);
  const baseStdCents = isJoint ? d(40_000) : d(20_000);
  if (birthYear <= 1952) {
    return { deductionCents: Math.max(baseStdCents, pa4PensionCents), hasExactAge: true, usedSeniorInvestmentCap: false };
  }
  const ssOffsetCents = input.taxYear >= 2026 ? 0 : ssSubtractionCents;
  const tier3StdCents = effectiveAge >= 67 ? Math.max(0, sumSafeCents([baseStdCents, -personalExemptionCents, -ssOffsetCents])) : 0;
  return { deductionCents: Math.max(tier3StdCents, pa4PensionCents), hasExactAge: true, usedSeniorInvestmentCap: false };
}

export const MI_STATE_MODULE: StateModule<"MI"> = {
  code: "MI",
  calculate: (input, federal, math) => {
    const treasuryCents = math.line(federalObligationCents(input, federal.usTreasuryDividendCents, math));
    const ssSubtractionCents = math.line(federal.socialSecurityTaxableCents ?? 0);
    const obbbTipsOvertimeCents =
      input.taxYear >= 2026 ? math.line(sumSafeCents([federal.tipDeductionCents ?? 0, federal.overtimeDeductionCents ?? 0])) : 0;
    const seTaxAddbackCents = math.line(federal.deductibleHalfSeTaxCents ?? 0);
    const ptetAddbackCents = ptetAddbackForStateCents(input, "MI", math);
    const muni = stateMuniInterestSummary(input, "MI", math);
    const refundSubtractionCents = ownStateRefundCents(input, federal, "MI", math);
    const totalBaseCents = Math.max(
      0,
      sumSafeCents([
        federal.agiCents,
        seTaxAddbackCents,
        ptetAddbackCents,
        muni.outOfStateMuniInterestCents,
        -treasuryCents,
        -ssSubtractionCents,
        -obbbTipsOvertimeCents,
        -refundSubtractionCents,
      ]),
    );
    const claimableFilers = Number(!!input.primaryClaimable) + Number(isJointSpouseReturn(input) && !!input.spouseClaimable);
    const personalExemptionCents = MI_EXEMPTION[input.taxYear] * (exemptionCount(input) - claimableFilers);
    const blindSpecialCount = Number(!!input.primaryBlind) + Number(isJointSpouseReturn(input) && !!input.spouseBlind);
    const allowance = sumSafeCents([
      personalExemptionCents,
      MI_DEPENDENT_FILER_EXEMPTION_CENTS * claimableFilers,
      MI_SPECIAL_EXEMPTION[input.taxYear] * blindSpecialCount,
    ]);
    const {
      deductionCents: seniorPensionCents,
      hasExactAge,
      usedSeniorInvestmentCap,
    } = miSeniorAndPensionDeductionCents(input, federal, ssSubtractionCents, treasuryCents, personalExemptionCents, math);
    const subtraction = math.line(
      sumSafeCents([treasuryCents, ssSubtractionCents, obbbTipsOvertimeCents, refundSubtractionCents, seniorPensionCents, allowance]),
    );
    const taxableIncomeCents = taxableAfter(
      sumSafeCents([federal.agiCents, seTaxAddbackCents, ptetAddbackCents, muni.outOfStateMuniInterestCents]),
      subtraction,
    );
    const rate = MI_RATE[input.taxYear];
    const taxBeforeCreditsCents = computeFlatTaxCents(taxableIncomeCents, rate, input.roundingMode);
    const eitcRate = input.taxYear === 2022 ? 6n : 30n;
    const eitcCents = math.applyRationalRate(federal.earnedIncomeCreditCents ?? 0, eitcRate, 100n);
    const { totalTaxCents, refundableCreditsCents, ostcEligibleTaxCents, absorbedRefundableCreditsCents } = splitRefundableCredits(
      taxBeforeCreditsCents,
      eitcCents,
    );
    const eitcLines = (creditCents: number) =>
      creditCents > 0
        ? [["28b", `Michigan earned income tax credit (${input.taxYear === 2022 ? "6" : "30"}% of federal EITC)`, creditCents] as const]
        : [];
    const warnings: EngineWarning[] = [
      MI_LOCAL_INCOME_TAX_WARNING,
      ...muni.muniInterestWarnings,
      ...(seniorCount(input) > 0 && !hasExactAge
        ? [
            {
              code: "MI_SENIOR_DEDUCTION_BIRTH_YEAR" as const,
              message:
                "Michigan retirement/pension and senior standard deductions depend on birth-year tier (generally age 67+ for the full deduction). Review Form MI-1040 Schedule 1.",
            },
          ]
        : []),
      ...provisional2026WarningsIf(input.taxYear, usedSeniorInvestmentCap, "MI_SENIOR_INVESTMENT_CAP_2026_ESTIMATE"),
    ];
    const resident = buildCalculatedStateResult(input, math, {
      code: "MI",
      formName: "MI-1040",
      taxableIncomeCents,
      totalTaxCents,
      ostcEligibleTaxCents,
      refundableCreditsCents,
      absorbedRefundableCreditsCents,
      warnings,
      lines: stateLines([
        ["1", "Federal AGI", federal.agiCents],
        ...(seTaxAddbackCents > 0
          ? [["1a", "Addition: deduction for self-employment tax (Schedule 1, line 2)", seTaxAddbackCents] as const]
          : []),
        ...(ptetAddbackCents > 0 ? [["PTET-ADD", "Michigan PTET add-back", ptetAddbackCents] as const] : []),
        ...(muni.outOfStateMuniInterestCents > 0
          ? [["MUNI-ADD", "Michigan taxable out-of-state municipal bond interest", muni.outOfStateMuniInterestCents] as const]
          : []),
        ...(refundSubtractionCents > 0 ? [["16", "Michigan income tax refund subtraction", refundSubtractionCents] as const] : []),
        ["2", "Personal exemption and U.S. obligation subtraction", subtraction],
        ["3", "Michigan taxable income", taxableIncomeCents],
        ["4", `Michigan income tax (${(rate / 10_000).toFixed(2)}%)`, taxBeforeCreditsCents],
        ...eitcLines(eitcCents),
      ]),
    });
    return {
      ...resident,
      apportionment: {
        worldwideIncomeCents: () => totalBaseCents,
        ratioScale: 10_000n,
        calculate(entry, ratio) {
          const prorate = (amount: number) => math.applyRationalRate(amount, ratio.num, ratio.den);
          const miSourceCents =
            entry.apportionmentRatio === undefined && entry.stateSourceIncomeCents !== undefined
              ? Math.max(0, math.line(entry.stateSourceIncomeCents))
              : prorate(totalBaseCents);
          const proratedAllowanceCents = prorate(allowance);
          const proratedSeniorPensionCents = prorate(seniorPensionCents);
          const miTaxableCents = taxableAfter(miSourceCents, sumSafeCents([proratedAllowanceCents, proratedSeniorPensionCents]));
          const miTaxCents = computeFlatTaxCents(miTaxableCents, rate, input.roundingMode);
          const eligibleForMiEitc = entry.residency === "part_year" || miTaxableCents > 0;
          const apportionedEitcCents = eligibleForMiEitc ? eitcCents : 0;
          return {
            formName: "MI-1040 (Schedule NR)",
            taxableIncomeCents: miTaxableCents,
            totalTaxCents: miTaxCents,
            ostcEligibleTaxCents: miTaxCents,
            ...(apportionedEitcCents > 0 ? { refundableCreditsCents: apportionedEitcCents } : {}),
            paymentLines: { withholding: "29", estimated: "30", refund: "36", owed: "35" },
            lines: stateLines([
              ["NR 14A", "Michigan income", miSourceCents],
              ["NR 14B", "Total income", totalBaseCents],
              ["NR 15", "Total personal exemption allowance", allowance],
              [
                "NR 16",
                `Prorated personal exemption allowance (ratio ${(Number(ratio.num) / Number(ratio.den)).toFixed(4)})`,
                proratedAllowanceCents,
              ],
              ...(proratedSeniorPensionCents > 0
                ? [["NR 17", "Prorated senior/retirement pension subtraction", proratedSeniorPensionCents] as const]
                : []),
              ["NR 18", "Michigan taxable income", miTaxableCents],
              ...eitcLines(apportionedEitcCents),
              ["20", `Michigan income tax (${(rate / 10_000).toFixed(2)}%)`, miTaxCents],
            ]),
          };
        },
      },
    };
  },
};
