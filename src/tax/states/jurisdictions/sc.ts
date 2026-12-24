import { isSubjectToEarlyDistributionPenalty, taxableAmountFor1099R } from "../../core/form-1099r-helpers.js";
import { d, form1099MiscSeCents, isPrimaryAtLeastAge, isSpouseAtLeastAge, miscOwner, taxTableBandMidpointCents } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { mulRateHalfUp, roundToWholeDollarsCents, sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxReturnInput, TaxYear } from "../../core/schemas.js";
import {
  bracketTable,
  buildCalculatedStateResult,
  computeBracketTaxCents,
  dependentCount,
  federalTreasuryIncomeCents,
  filerCount,
  MILLIONTHS,
  type ProgressiveBracket,
  positiveNetLongTermGainCents,
  qualifyingChildUnder17Count,
  taxableAfter,
} from "../brackets.js";
import { excludedDependentCareBenefitsCents } from "../dependent-care-benefits.js";
import { stateMuniInterestSummary } from "../muni-interest.js";
import { proratedDeductionApportionment } from "../part-year-methods.js";
import { ptetExclusionForStateCents } from "../ptet-settlement.js";
import type { StateFederalContext, StateModule } from "../types.js";

const FORM_NAME = "South Carolina SC1040";

const HISTORICAL_SCHEDULES: Record<
  Exclude<TaxYear, 2026>,
  { brackets: readonly ProgressiveBracket[]; topThresholdCents: number; topRate: number; topSubtractionCents: number }
> = {
  2022: { brackets: bracketTable([3_200], [0, 30_000]), topThresholdCents: d(16_040), topRate: 65_000, topSubtractionCents: d(658) },
  2023: { brackets: bracketTable([3_330], [0, 30_000]), topThresholdCents: d(16_680), topRate: 64_000, topSubtractionCents: d(670) },
  2024: { brackets: bracketTable([3_460], [0, 30_000]), topThresholdCents: d(17_330), topRate: 62_000, topSubtractionCents: d(659) },
  2025: { brackets: bracketTable([3_560], [0, 30_000]), topThresholdCents: d(17_830), topRate: 60_000, topSubtractionCents: d(642) },
};

const BRACKETS_2026 = bracketTable([30_000], [19_900, 52_100]);
const SC_TAX_TABLE_BANDS = {
  firstBandWidthCents: d(50),
  firstBandCeilingCents: d(7_000),
  bandWidthCents: d(100),
  tableCeilingCents: d(100_000),
};

const DEDUCTIONS_2026 = {
  single: { maximum: 15_000, start: 40_000, end: 95_000 },
  mfs: { maximum: 15_000, start: 40_000, end: 95_000 },
  hoh: { maximum: 22_500, start: 60_000, end: 142_500 },
  mfj: { maximum: 30_000, start: 80_000, end: 190_000 },
};

function incomeAdjustedDeductionCents(agiCents: number, filingStatus: FilingStatus): number {
  const { maximum, start, end } = DEDUCTIONS_2026[filingStatus];
  if (agiCents <= d(start)) return d(maximum);
  if (agiCents >= d(end)) return 0;
  const excessCents = BigInt(agiCents - d(start));
  const reductionTens = (excessCents * BigInt(maximum / 10)) / BigInt(d(end - start));
  return d(maximum) - Number(reductionTens) * d(10);
}

const DEPENDENT_EXEMPTION_CENTS: Record<TaxYear, number> = {
  2022: d(4_400),
  2023: d(4_610),
  2024: d(4_790),
  2025: d(4_930),
  2026: d(5_040),
};

function scRetirementAndAge65Cents(input: TaxReturnInput, federal: StateFederalContext): { retirementCents: number; age65Cents: number } {
  const perPerson = (owner: "primary" | "spouse", senior: boolean) => {
    const taxableCents = Math.max(
      0,
      sumSafeCents([
        owner === "primary" ? (federal.primaryTaxableIraDistributionCents ?? 0) : (federal.spouseTaxableIraDistributionCents ?? 0),
        owner === "primary" ? (federal.primaryTaxableNonIraPensionCents ?? 0) : (federal.spouseTaxableNonIraPensionCents ?? 0),
      ]),
    );
    const recipientAge = (owner === "primary" ? input.primaryAge : input.spouseAge) ?? (senior ? 65 : undefined);
    const penaltyCents = Math.max(
      0,
      sumSafeCents(
        input.form1099Rs
          .filter((form) => (form.owner ?? "primary") === owner && isSubjectToEarlyDistributionPenalty(form, recipientAge))
          .map((form) => taxableAmountFor1099R(form)),
      ),
    );
    const qualifiedCents = Math.max(0, sumSafeCents([taxableCents, -Math.min(penaltyCents, taxableCents)]));
    const retirementCents = Math.min(qualifiedCents, d(senior ? 10_000 : 3_000));
    return { retirementCents, age65Cents: senior ? Math.max(0, sumSafeCents([d(15_000), -retirementCents])) : 0 };
  };
  const primary = perPerson("primary", isPrimaryAtLeastAge(input, 65));
  const spouse = filerCount(input) === 2 ? perPerson("spouse", isSpouseAtLeastAge(input, 65)) : { retirementCents: 0, age65Cents: 0 };
  return {
    retirementCents: sumSafeCents([primary.retirementCents, spouse.retirementCents]),
    age65Cents: sumSafeCents([primary.age65Cents, spouse.age65Cents]),
  };
}

function scDependentsUnder6Count(input: TaxReturnInput): number {
  return (input.federalDependentCredits?.dependents ?? []).filter((dependent) => {
    const birthYear = dependent.eicDetails?.birthYear;
    const age = dependent.age ?? (birthYear === undefined ? undefined : input.taxYear - birthYear);
    return age !== undefined && age >= 0 && age < 6;
  }).length;
}

function scSpouseEarnedCents(input: TaxReturnInput, owner: "primary" | "spouse", federal?: StateFederalContext): number {
  const w2 = input.w2s.filter((w) => w.owner === owner).map((w) => w.box1WagesCents);
  const federalSe = owner === "primary" ? federal?.primarySeProfitCents : federal?.spouseSeProfitCents;
  if (federalSe !== undefined) return Math.max(0, sumSafeCents([...w2, federalSe]));
  const se = input.scheduleCOwner === owner ? input.scheduleCNetProfitCents : 0;
  const nec = input.form1099Necs.filter((f) => (f.owner ?? "primary") === owner).map((f) => f.box1NonemployeeCompensationCents);
  const misc = input.form1099Miscs.filter((f) => miscOwner(f, input) === owner).map(form1099MiscSeCents);
  return Math.max(0, sumSafeCents([...w2, se, ...nec, ...misc]));
}

function scCdccExpensesCents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): number {
  const persons = input.dependentCareQualifyingPersons ?? qualifyingChildUnder17Count(input);
  if (persons <= 0 || input.dependentCareExpensesCents <= 0) return 0;
  const rawCapCents = persons >= 2 ? d(6_000) : d(3_000);
  const primaryEarned = scSpouseEarnedCents(input, "primary", federal);
  const earnedCap =
    federal.form2441EarnedIncomeLimitCents ??
    (filerCount(input) === 2 ? Math.min(primaryEarned, scSpouseEarnedCents(input, "spouse", federal)) : primaryEarned);
  const excludedCents = excludedDependentCareBenefitsCents(input, federal, input.dependentCareExpensesCents, earnedCap, math);
  const netCapCents = Math.max(0, sumSafeCents([rawCapCents, -excludedCents]));
  const netExpensesCents = Math.max(0, sumSafeCents([input.dependentCareExpensesCents, -excludedCents]));
  return Math.min(netExpensesCents, netCapCents, earnedCap);
}

function scIncomeTaxCents(taxableIncomeCents: number, year: TaxYear): number {
  const inTable = taxableIncomeCents < SC_TAX_TABLE_BANDS.tableCeilingCents;
  const incomeCents = taxTableBandMidpointCents(taxableIncomeCents, SC_TAX_TABLE_BANDS);
  if (year === 2026) return computeBracketTaxCents(incomeCents, BRACKETS_2026, inTable ? "wholeDollar" : "cents");

  const { brackets, topThresholdCents, topRate, topSubtractionCents } = HISTORICAL_SCHEDULES[year];
  const taxCents =
    incomeCents > topThresholdCents
      ? sumSafeCents([mulRateHalfUp(incomeCents, topRate, MILLIONTHS), -topSubtractionCents])
      : computeBracketTaxCents(incomeCents, brackets, "cents");
  if (!inTable) return taxCents;
  if (year === 2024 && taxCents % d(2) === 50) return sumSafeCents([taxCents, -50]);
  return roundToWholeDollarsCents(taxCents);
}

const OBBBA_STD_DEDUCTION_BUMP_CENTS: Record<FilingStatus, number> = { single: d(750), mfs: d(750), hoh: d(1_125), mfj: d(1_500) };

const SC_SUBTRACTION_SOURCING_REVIEW = {
  code: "SC_PART_YEAR_SUBTRACTION_SOURCING_REVIEW" as const,
  message:
    "Schedule NR sources South Carolina additions and subtractions (US Treasury interest, Social Security, capital-gain deduction, retirement and age-65 deductions) individually to Column B; they were prorated with deductions by the income ratio here. Verify the Column B amounts.",
};

export const SC_STATE_MODULE: StateModule<"SC"> = {
  code: "SC",
  calculate: (input, federal, math) => {
    const treasuryCents = federalTreasuryIncomeCents(federal, math);
    const ltcgDeductionCents = math.applyRationalRate(positiveNetLongTermGainCents(federal), 44n, 100n);
    const { taxYear, filingStatus } = input;
    const baseIncomeCents = taxYear === 2026 ? federal.agiCents : federal.taxableIncomeCents;
    const qbiAddbackCents = taxYear < 2026 ? (federal.qbiDeductionCents ?? 0) : 0;
    const rawObbb2025AddbackCents =
      taxYear === 2025
        ? sumSafeCents([
            !federal.usedItemizedDeduction ? OBBBA_STD_DEDUCTION_BUMP_CENTS[filingStatus] : 0,
            federal.obbbTotalDeductionCents ?? 0,
          ])
        : 0;
    const preObbbFedDeductionCents = !federal.usedItemizedDeduction
      ? Math.max(0, sumSafeCents([federal.deductionCents, -OBBBA_STD_DEDUCTION_BUMP_CENTS[filingStatus]]))
      : federal.deductionCents;
    const maxObbb2025AddbackCents = Math.max(0, sumSafeCents([federal.agiCents, -preObbbFedDeductionCents, -federal.taxableIncomeCents]));
    const obbb2025AddbackCents = Math.min(rawObbb2025AddbackCents, maxObbb2025AddbackCents);
    const incomeCents = sumSafeCents([baseIncomeCents, qbiAddbackCents, obbb2025AddbackCents]);
    const muni = stateMuniInterestSummary(input, "SC", math);
    const scGrossIncomeCents = sumSafeCents([incomeCents, muni.outOfStateMuniInterestCents]);
    const deductionCents = taxYear === 2026 ? incomeAdjustedDeductionCents(scGrossIncomeCents, filingStatus) : 0;
    const depExemptionCents = DEPENDENT_EXEMPTION_CENTS[taxYear] * sumSafeCents([dependentCount(input), scDependentsUnder6Count(input)]);
    const { retirementCents: retirementDeductionCents, age65Cents: age65DeductionCents } = scRetirementAndAge65Cents(input, federal);
    const ssSubtractionCents = federal.socialSecurityTaxableCents ?? 0;
    const ptetExclusionCents = ptetExclusionForStateCents(input, "SC", math);
    const totalSubtractions = sumSafeCents([
      treasuryCents,
      ssSubtractionCents,
      ptetExclusionCents,
      ltcgDeductionCents,
      deductionCents,
      depExemptionCents,
      age65DeductionCents,
      retirementDeductionCents,
    ]);
    const taxableIncomeCents = taxableAfter(scGrossIncomeCents, totalSubtractions);
    const taxOn = (cents: number) => scIncomeTaxCents(cents, taxYear);
    const taxBeforeCreditsCents = taxOn(taxableIncomeCents);
    const lowerSpouseEarned =
      filerCount(input) === 2 ? Math.min(scSpouseEarnedCents(input, "primary", federal), scSpouseEarnedCents(input, "spouse", federal)) : 0;
    const twoWageCapCents = taxYear === 2022 ? d(46_667) : d(50_000);
    const twoWageCreditCents = lowerSpouseEarned > 0 ? math.applyRationalRate(Math.min(lowerSpouseEarned, twoWageCapCents), 7n, 1000n) : 0;
    const scCdccCents =
      filingStatus !== "mfs" && (federal.childAndDependentCareCreditCents ?? 0) > 0
        ? math.applyRationalRate(scCdccExpensesCents(input, federal, math), 7n, 100n)
        : 0;
    const eitcNum = taxYear === 2022 ? 10_417n : 12_500n;
    const eitcRawCents = math.applyRationalRate(federal.earnedIncomeCreditCents ?? 0, eitcNum, 10_000n);
    const scEitcCents = taxYear >= 2026 ? Math.min(d(200), eitcRawCents) : eitcRawCents;
    const proratableCreditsCents = Math.min(taxBeforeCreditsCents, sumSafeCents([twoWageCreditCents, scCdccCents]));
    const nonrefundableCreditsCents = Math.min(taxBeforeCreditsCents, sumSafeCents([proratableCreditsCents, scEitcCents]));
    const taxCents = sumSafeCents([taxBeforeCreditsCents, -nonrefundableCreditsCents]);
    const resident = buildCalculatedStateResult(input, math, {
      code: "SC",
      formName: FORM_NAME,
      taxableIncomeCents,
      totalTaxCents: taxCents,
      ...(muni.muniInterestWarnings.length > 0 ? { warnings: muni.muniInterestWarnings } : {}),
      lines: [
        { line: "1", label: taxYear === 2026 ? "Federal AGI" : "Federal taxable income (plus QBI addback)", amountCents: incomeCents },
        ...(muni.outOfStateMuniInterestCents > 0
          ? [
              {
                line: "MUNI-ADD",
                label: "South Carolina taxable out-of-state municipal bond interest",
                amountCents: muni.outOfStateMuniInterestCents,
              },
            ]
          : []),
        ...(ptetExclusionCents > 0
          ? [{ line: "PTET-EXCL", label: "South Carolina PTET pass-through income exclusion", amountCents: ptetExclusionCents }]
          : []),
        { line: "2", label: "US Treasury interest/dividends subtraction", amountCents: treasuryCents },
        { line: "2b", label: "South Carolina net capital gain deduction (44%)", amountCents: ltcgDeductionCents },
        {
          line: "2c",
          label: "South Carolina dependent exemption, retirement deduction, and age-65 deduction",
          amountCents: sumSafeCents([depExemptionCents, age65DeductionCents, retirementDeductionCents]),
        },
        ...(taxYear === 2026 ? [{ line: "SCIAD", label: "South Carolina income adjusted deduction", amountCents: deductionCents }] : []),
        { line: "3", label: "South Carolina taxable income", amountCents: taxableIncomeCents },
        { line: "4", label: "South Carolina income tax", amountCents: taxCents },
      ],
      stateNamedPaymentLines: { withholding: "12", refund: "15", owed: "14" },
    });
    const federalDeductionCents = taxYear === 2026 ? 0 : Math.max(0, sumSafeCents([federal.agiCents, -incomeCents]));
    const scSubtractionsCents = sumSafeCents([treasuryCents, ssSubtractionCents, ltcgDeductionCents]);
    return {
      ...resident,
      apportionment: proratedDeductionApportionment(
        {
          code: "SC",
          formName: "SC1040 (Schedule NR)",
          totalIncomeCents: Math.max(0, sumSafeCents([federal.agiCents, -ptetExclusionCents])),
          deductionCents: sumSafeCents([federalDeductionCents, totalSubtractions, -ptetExclusionCents]),
          ratioScale: 100n,
          taxBeforeCredits: taxOn,
          credits: { nonrefundableCents: proratableCreditsCents, refundableCents: 0 },
          ...((scSubtractionsCents > 0 || retirementDeductionCents > 0 || age65DeductionCents > 0) && {
            warnings: [SC_SUBTRACTION_SOURCING_REVIEW],
          }),
          lines: { income: "NR 44", deduction: "NR 47", taxable: "NR 48", tax: "Tax" },
        },
        math,
      ),
    };
  },
};
