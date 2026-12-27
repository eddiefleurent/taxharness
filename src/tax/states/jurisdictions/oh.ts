import type { EngineWarning } from "../../core/engine-warning.js";
import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { mulRateHalfUp, sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput, TaxYear } from "../../core/schemas.js";
import type { StateReturnLine } from "../../core/state-types.js";
import { ZERO } from "../apportionment-ratio.js";
import {
  buildCalculatedStateResult,
  computeScheduledTaxCents,
  exemptionCount,
  federalTreasuryIncomeCents,
  filerCount,
  MILLIONTHS,
  seniorCount,
  stateLines,
  type TaxScheduleBand,
  taxSchedule,
} from "../brackets.js";
import { resolveStateScheduleAComponents } from "../itemized-deductions.js";
import { stateMuniInterestSummary } from "../muni-interest.js";
import { ptetAddbackForStateCents } from "../ptet-settlement.js";
import type { StateFederalContext, StateModule } from "../types.js";
import { ohApportionedIncomeCents, ohBusinessIncome, ohOwnerBusinessIncomeCents } from "./oh-business-income.js";

const FORM_NAME = "Ohio IT 1040";

const BRACKETS: Record<TaxYear, readonly TaxScheduleBand[]> = {
  2022: taxSchedule([26_050, 46_100, 92_150, 115_300], [0, 27_650, 32_260, 36_880, 39_900], [0, 36_069, 91_507, 240_064, 325_441]),
  2023: taxSchedule([26_050, 100_000, 115_300], [0, 27_500, 36_880, 37_500], [0, 36_069, 239_432, 295_858]),
  2024: taxSchedule([26_050, 100_000], [0, 27_500, 35_000], [0, 36_069, 239_432]),
  2025: taxSchedule([26_050, 100_000], [0, 27_500, 31_250], [0, 34_200, 239_432]),
  2026: taxSchedule([26_050], [0, 27_500], [0, 33_200]),
};

const JOINT_FILING_CREDIT_MAGI_LIMIT: Partial<Record<TaxYear, number>> = { 2025: d(750_000), 2026: d(500_000) };

const OH_BUSINESS_SOURCE_WARNING: EngineWarning = {
  code: "OH_BUSINESS_SOURCE_REVIEW",
  message:
    "Ohio treated business income as earned in Ohio in the same share as total income. Enter the Ohio-apportioned business income from Schedule IT NRC, Section II, line 22, column C in ohioApportionedBusinessIncomeCents on the Ohio residency entry, because the full business income deduction is subtracted from that amount alone.",
};

function ohRetirementIncomeCents(federal: StateFederalContext, includeSpouse: boolean): number {
  return Math.max(
    0,
    sumSafeCents([
      federal.primaryTaxableNonIraPensionCents ?? 0,
      federal.primaryTaxableIraDistributionCents ?? 0,
      ...(includeSpouse ? [federal.spouseTaxableNonIraPensionCents ?? 0, federal.spouseTaxableIraDistributionCents ?? 0] : []),
    ]),
  );
}

function ohRetirementCreditCents(retirementIncomeCents: number): number {
  if (retirementIncomeCents > d(8_000)) return d(200);
  if (retirementIncomeCents > d(5_000)) return d(130);
  if (retirementIncomeCents > d(3_000)) return d(80);
  if (retirementIncomeCents > d(1_500)) return d(50);
  if (retirementIncomeCents > d(500)) return d(25);
  return 0;
}

function ohQualifyingIncomeCents(
  input: TaxReturnInput,
  federal: StateFederalContext,
  owner: "primary" | "spouse",
  excessBusinessIncomeCents: number,
  totalBusinessIncomeCents: number,
  math: LineMath,
): number {
  const w2Cents = sumSafeCents(input.w2s.filter((w) => w.owner === owner).map((w) => w.box1WagesCents));
  const retirementCents =
    owner === "primary"
      ? sumSafeCents([federal.primaryTaxableNonIraPensionCents ?? 0, federal.primaryTaxableIraDistributionCents ?? 0])
      : sumSafeCents([federal.spouseTaxableNonIraPensionCents ?? 0, federal.spouseTaxableIraDistributionCents ?? 0]);
  const ownerBusinessCents = Math.max(0, ohOwnerBusinessIncomeCents(input, federal.farmProfit, owner, math));
  const clampedOwnerBusinessCents = Math.min(ownerBusinessCents, totalBusinessIncomeCents);
  const excessShareCents =
    totalBusinessIncomeCents > 0 && excessBusinessIncomeCents > 0
      ? math.applyRationalRate(excessBusinessIncomeCents, BigInt(clampedOwnerBusinessCents), BigInt(totalBusinessIncomeCents))
      : 0;
  return sumSafeCents([Math.max(0, w2Cents), Math.max(0, retirementCents), excessShareCents]);
}

function personalExemptionCents(magiCents: number, count: number, year: TaxYear): number {
  if ((year === 2025 && magiCents >= d(750_000)) || (year === 2026 && magiCents >= d(500_000))) {
    return 0;
  }
  const perExemptionCents = magiCents <= d(40_000) ? d(2_400) : magiCents <= d(80_000) ? d(2_150) : d(1_900);
  return perExemptionCents * count;
}

function ohMedicalDeductionCents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): number {
  const components = resolveStateScheduleAComponents(input, federal.agiCents, math, federal);
  if (!components) return 0;
  const floorCents = math.applyRationalRate(Math.max(0, federal.agiCents), 3n, 40n);
  const careCents = sumSafeCents([components.grossMedicalCents, -components.ltcAllowedCents, -floorCents]);
  return sumSafeCents([components.ltcQualifiedEnteredCents, Math.max(0, careCents)]);
}

export const OH_STATE_MODULE: StateModule<"OH"> = {
  code: "OH",
  calculate: (input, federal, math) => {
    const treasuryCents = federalTreasuryIncomeCents(federal, math);
    const ssSubtractionCents = federal.socialSecurityTaxableCents ?? 0;
    const ptetAddbackCents = ptetAddbackForStateCents(input, "OH", math);
    const muni = stateMuniInterestSummary(input, "OH", math);
    const refundDeductionCents = math.line(federal.taxableStateTaxRefundCents ?? 0);
    const medicalDeductionCents = ohMedicalDeductionCents(input, federal, math);
    const magiCents = Math.max(
      0,
      sumSafeCents([
        federal.agiCents,
        ptetAddbackCents,
        muni.outOfStateMuniInterestCents,
        -treasuryCents,
        -ssSubtractionCents,
        -refundDeductionCents,
        -medicalDeductionCents,
      ]),
    );
    const business = ohBusinessIncome(input, federal.farmProfit, federal.agiCents, math);
    const businessIncomeCents = Math.max(0, business.totalCents);
    const { deductionCents: businessDeductionCents, excessCents: excessBusinessIncomeCents } = business;
    const ohioAgiCents = Math.max(0, sumSafeCents([magiCents, -businessDeductionCents]));
    const exemptions = exemptionCount(input);
    const exemptionCents = personalExemptionCents(magiCents, exemptions, input.taxYear);
    const taxableIncomeCents = Math.max(0, sumSafeCents([ohioAgiCents, -exemptionCents]));
    const taxableBusinessIncomeCents = Math.min(taxableIncomeCents, excessBusinessIncomeCents);
    const nonBusinessTaxableIncomeCents = Math.max(0, sumSafeCents([taxableIncomeCents, -taxableBusinessIncomeCents]));
    const nonBusinessTaxCents = computeScheduledTaxCents(nonBusinessTaxableIncomeCents, BRACKETS[input.taxYear]);
    const businessTaxCents = mulRateHalfUp(taxableBusinessIncomeCents, 30_000, MILLIONTHS);
    const grossTaxCents = sumSafeCents([nonBusinessTaxCents, businessTaxCents]);
    const magiLessExemptionsCents = sumSafeCents([magiCents, -exemptionCents]);
    const exemptionCreditCents = magiLessExemptionsCents < d(30_000) ? d(20) * exemptions : 0;
    const seniorCreditCents = seniorCount(input) > 0 && magiLessExemptionsCents < d(100_000) ? d(50) : 0;
    const retirementCreditCents =
      magiLessExemptionsCents < d(100_000) ? ohRetirementCreditCents(ohRetirementIncomeCents(federal, filerCount(input) === 2)) : 0;
    const fedCdcc = federal.childAndDependentCareCreditCents ?? 0;
    const ohCdccCents = magiCents < d(20_000) ? fedCdcc : magiCents < d(40_000) ? math.applyRationalRate(fedCdcc, 25n, 100n) : 0;
    const precedingCreditsCents = sumSafeCents([retirementCreditCents, seniorCreditCents, ohCdccCents, exemptionCreditCents]);
    const taxBeforeJointFilingCreditCents = Math.max(0, sumSafeCents([grossTaxCents, -precedingCreditsCents]));
    const jfcMagiLimitCents = JOINT_FILING_CREDIT_MAGI_LIMIT[input.taxYear];
    const bothEarn500 =
      filerCount(input) === 2 &&
      (jfcMagiLimitCents === undefined || magiCents < jfcMagiLimitCents) &&
      ohQualifyingIncomeCents(input, federal, "primary", excessBusinessIncomeCents, businessIncomeCents, math) >= d(500) &&
      ohQualifyingIncomeCents(input, federal, "spouse", excessBusinessIncomeCents, businessIncomeCents, math) >= d(500);
    const jfcPct =
      magiLessExemptionsCents <= d(25_000)
        ? 20n
        : magiLessExemptionsCents <= d(50_000)
          ? 15n
          : magiLessExemptionsCents <= d(75_000)
            ? 10n
            : 5n;
    const jointFilingCreditCents = bothEarn500
      ? Math.min(d(650), math.applyRationalRate(taxBeforeJointFilingCreditCents, jfcPct, 100n))
      : 0;
    const ohEitcCents = math.applyRationalRate(federal.earnedIncomeCreditCents ?? 0, 30n, 100n);
    const creditsCents = Math.min(grossTaxCents, sumSafeCents([precedingCreditsCents, jointFilingCreditCents, ohEitcCents]));
    const taxCents = sumSafeCents([grossTaxCents, -creditsCents]);
    const residentTaxCents = math.line(taxCents);
    const incomeLines: StateReturnLine[] = [
      { line: "1", label: "Federal AGI", amountCents: federal.agiCents },
      ...(ptetAddbackCents > 0 ? [{ line: "PTET-ADD", label: "Ohio PTET add-back", amountCents: ptetAddbackCents }] : []),
      ...(muni.outOfStateMuniInterestCents > 0
        ? [{ line: "MUNI-ADD", label: "Ohio taxable out-of-state municipal bond interest", amountCents: muni.outOfStateMuniInterestCents }]
        : []),
      { line: "2", label: "US Treasury interest/dividends deduction", amountCents: treasuryCents },
      ...(refundDeductionCents > 0
        ? [{ line: "2c", label: "State and local income tax refund deduction", amountCents: refundDeductionCents }]
        : []),
      ...(medicalDeductionCents > 0
        ? [{ line: "2d", label: "Unreimbursed medical and long-term care insurance deduction", amountCents: medicalDeductionCents }]
        : []),
      ...(businessDeductionCents > 0
        ? [{ line: "2b", label: "Ohio business income deduction (IT BUS)", amountCents: businessDeductionCents }]
        : []),
      { line: "3", label: "Ohio adjusted gross income", amountCents: ohioAgiCents },
      { line: "4", label: "Ohio personal exemption", amountCents: exemptionCents },
    ];
    const creditLines: StateReturnLine[] = [
      { line: "CR-RET", label: "Retirement income credit", amountCents: retirementCreditCents },
      { line: "CR-SENIOR", label: "Senior citizen credit", amountCents: seniorCreditCents },
      { line: "CR-CARE", label: "Child care and dependent care credit", amountCents: ohCdccCents },
      { line: "CR-EXEMPT", label: "Exemption credit", amountCents: exemptionCreditCents },
      { line: "CR-JOINT", label: `Joint filing credit (${jfcPct}%)`, amountCents: jointFilingCreditCents },
      { line: "CR-EIC", label: "Ohio earned income credit", amountCents: ohEitcCents },
      { line: "9", label: "Ohio nonrefundable credits", amountCents: creditsCents },
    ].filter((row) => row.amountCents > 0);
    const resident = buildCalculatedStateResult(input, math, {
      code: "OH",
      formName: FORM_NAME,
      taxableIncomeCents,
      totalTaxCents: taxCents,
      lines: [
        ...incomeLines,
        { line: "5", label: "Ohio taxable income", amountCents: taxableIncomeCents },
        { line: "8c", label: "Ohio income tax before credits", amountCents: grossTaxCents },
        ...creditLines,
        { line: "6", label: "Ohio income tax", amountCents: taxCents },
      ],
      stateNamedPaymentLines: { withholding: "12", refund: "15", owed: "14" },
      warnings: [
        ...(input.ohioScheduleEBusinessCents === undefined && federal.scheduleEOrdinaryIncomeCents
          ? [
              {
                code: "OH_SCHEDULE_E_REVIEW" as const,
                message:
                  "Ohio treated Schedule E as nonbusiness. Enter the signed net qualifying business portion from IT BUS in ohioScheduleEBusinessCents, including eligible losses. Joint returns attribute it to the primary filer.",
              },
            ]
          : []),
        ...((input.scheduleA?.medicalExpensesCents ?? 0) > 0
          ? [
              {
                code: "OH_HEALTH_PREMIUMS_REVIEW" as const,
                message:
                  "Ohio deducted qualified long-term care premiums in full and other medical expenses above 7.5% of federal AGI. Health insurance premiums paid after tax for months without employer or Medicare eligibility are deductible in full, so check the Ohio medical expense worksheet if any are included.",
              },
            ]
          : []),
        {
          code: "OH_LOCAL_INCOME_TAX",
          message:
            "Ohio municipal and school-district income taxes are not included. The employer withholds them separately, so review the local return for each work location.",
        },
        ...muni.muniInterestWarnings,
      ],
    });
    return {
      ...resident,
      ostcIncomeBaseCents: ohioAgiCents,
      ostcBaseOmitsBusinessIncome: businessDeductionCents > 0,
      apportionment: {
        worldwideIncomeCents: () => magiCents,
        ratioScale: 10_000n,
        calculate(entry, ratio) {
          const roundedLines = (rows: readonly StateReturnLine[]) =>
            rows.map((row) => ({ ...row, amountCents: math.line(row.amountCents) }));
          const prorate = (amount: number) => math.applyRationalRate(amount, ratio.num, ratio.den);
          const incomeBeforeDeductionCents = Math.max(0, math.line(magiCents));
          const sourceIncomeCents =
            entry.apportionmentRatio === undefined && entry.stateSourceIncomeCents !== undefined
              ? Math.max(0, math.line(entry.stateSourceIncomeCents))
              : prorate(incomeBeforeDeductionCents);
          const apportionedBusinessCents =
            entry.ohioApportionedBusinessIncomeCents !== undefined
              ? math.line(entry.ohioApportionedBusinessIncomeCents)
              : incomeBeforeDeductionCents > 0
                ? math.applyRationalRate(
                    businessIncomeCents,
                    BigInt(Math.min(sourceIncomeCents, incomeBeforeDeductionCents)),
                    BigInt(incomeBeforeDeductionCents),
                  )
                : 0;
          const totalOhAgiCents = math.line(ohioAgiCents);
          const ohSourceAgiCents = ohApportionedIncomeCents(sourceIncomeCents, apportionedBusinessCents, businessDeductionCents);
          const nonOhAgiCents = Math.max(0, sumSafeCents([totalOhAgiCents, -ohSourceAgiCents]));
          const nonresidentRatio =
            totalOhAgiCents > 0
              ? { num: (BigInt(nonOhAgiCents) * 10_000n) / BigInt(totalOhAgiCents), den: 10_000n }
              : ohSourceAgiCents > 0
                ? ZERO
                : { num: ((ratio.den - ratio.num) * 10_000n) / ratio.den, den: 10_000n };
          const nonresidentCreditCents = math.applyRationalRate(residentTaxCents, nonresidentRatio.num, nonresidentRatio.den);
          const netTaxCents = Math.max(0, sumSafeCents([residentTaxCents, -nonresidentCreditCents]));
          const apportionedTaxableCents = prorate(taxableIncomeCents);
          const nrcRatioLabel = (Number(nonresidentRatio.num) / Number(nonresidentRatio.den)).toFixed(4);
          return {
            formName: "Ohio IT 1040 (Schedule IT NRC)",
            taxableIncomeCents: apportionedTaxableCents,
            totalTaxCents: netTaxCents,
            paymentLines: { withholding: "12", estimated: "13", refund: "15", owed: "14" },
            warnings:
              businessDeductionCents > 0 && entry.ohioApportionedBusinessIncomeCents === undefined ? [OH_BUSINESS_SOURCE_WARNING] : [],
            lines: [
              ...roundedLines(incomeLines),
              ...stateLines([
                ["IT 1040 5", "Total Ohio taxable income", taxableIncomeCents],
                ["IT 1040 8c", "Ohio income tax before credits", math.line(grossTaxCents)],
              ]),
              ...roundedLines(creditLines),
              ...stateLines([
                ...(businessDeductionCents > 0 ? [["NRC BUS", "Ohio-apportioned business income", apportionedBusinessCents] as const] : []),
                ["NRC 14", "Ohio-source adjusted gross income", ohSourceAgiCents],
                ["NRC 15", "Total Ohio adjusted gross income", totalOhAgiCents],
                ["NRC 16", "Non-Ohio portion of Ohio adjusted gross income", nonOhAgiCents],
                ["NRC 17", "Ohio income tax subject to nonresident credit", residentTaxCents],
                ["NRC 20", `Ohio nonresident credit (ratio ${nrcRatioLabel})`, nonresidentCreditCents],
                ["IT 1040 9", "Ohio income tax after nonresident credit", netTaxCents],
              ]),
            ],
          };
        },
      },
    };
  },
};
