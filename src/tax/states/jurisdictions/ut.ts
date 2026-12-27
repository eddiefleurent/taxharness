import type { EngineWarning } from "../../core/engine-warning.js";
import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { FederalDependent, FilingStatus, TaxReturnInput, TaxYear } from "../../core/schemas.js";
import {
  buildCalculatedStateResult,
  computeFlatTaxCents,
  federalObligationCents,
  federalSaltCapCents,
  filerCount,
  seniorCount,
  stateLines,
  taxableAfter,
} from "../brackets.js";
import { stateMuniInterestSummary } from "../muni-interest.js";
import { everyStateRefundSubtraction } from "../own-state-refund.js";
import { withRatioOfTaxApportionment } from "../part-year-methods.js";
import { ptetAddbackForStateCents } from "../ptet-settlement.js";
import type { StateFederalContext, StateModule } from "../types.js";

const CREDIT_RATE = 60_000;
const PHASEOUT_RATE = 13_000;
const UT_RETIREMENT_CREDIT_PER_PERSON_CENTS = d(450);
const UT_RETIREMENT_PHASEOUT_RATE = 25_000;
const UT_RETIREMENT_BIRTH_YEAR_CUTOFF = 1952;
const UT_PRE_2025_STATE_TAX_CAP_CENTS = d(10_000);

const UT_RATE: Record<TaxYear, number> = { 2022: 48_500, 2023: 46_500, 2024: 45_500, 2025: 45_000, 2026: 44_500 };

const UT_DEP_EXEMPTION_CENTS: Record<TaxYear, number> = { 2022: d(1_802), 2023: d(1_941), 2024: d(2_046), 2025: d(2_111), 2026: d(2_167) };

const UT_EITC_PERCENT: Record<TaxYear, bigint> = { 2022: 15n, 2023: 20n, 2024: 20n, 2025: 20n, 2026: 20n };

const PHASEOUT_CENTS: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: d(15_548), mfs: d(15_548), hoh: d(23_322), mfj: d(31_096) },
  2023: { single: d(16_742), mfs: d(16_742), hoh: d(25_114), mfj: d(33_484) },
  2024: { single: d(17_652), mfs: d(17_652), hoh: d(26_478), mfj: d(35_304) },
  2025: { single: d(18_213), mfs: d(18_213), hoh: d(27_320), mfj: d(36_426) },
  2026: { single: d(18_696), mfs: d(18_696), hoh: d(28_045), mfj: d(37_392) },
};

const UT_RETIREMENT_CREDIT_THRESHOLD_CENTS: Record<FilingStatus, number> = {
  single: d(25_000),
  mfj: d(32_000),
  hoh: d(32_000),
  mfs: d(16_000),
};

const UT_CTC_THRESHOLD_CENTS: Partial<Record<TaxYear, Record<FilingStatus, number>>> = {
  2024: { single: d(43_000), mfs: d(27_000), hoh: d(43_000), mfj: d(54_000) },
  2025: { single: d(43_000), mfs: d(27_000), hoh: d(43_000), mfj: d(54_000) },
  2026: { single: d(49_000), mfs: d(30_500), hoh: d(49_000), mfj: d(61_000) },
};

const UT_SS_CREDIT_THRESHOLD_CENTS: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: d(37_000), mfj: d(62_000), hoh: d(62_000), mfs: d(31_000) },
  2023: { single: d(45_000), mfj: d(75_000), hoh: d(75_000), mfs: d(37_500) },
  2024: { single: d(45_000), mfj: d(75_000), hoh: d(75_000), mfs: d(37_500) },
  2025: { single: d(54_000), mfj: d(90_000), hoh: d(90_000), mfs: d(45_000) },
  2026: { single: d(54_000), mfj: d(90_000), hoh: d(90_000), mfs: d(45_000) },
};

function utDependentAge(input: TaxReturnInput, dep: FederalDependent): number | undefined {
  return dep.age ?? (dep.eicDetails?.birthYear === undefined ? undefined : input.taxYear - dep.eicDetails.birthYear);
}

function utExemptionDependentCount(input: TaxReturnInput): number {
  return (input.federalDependentCredits?.dependents ?? []).reduce((total, dep) => {
    const age = utDependentAge(input, dep);
    return total + 1 + (age === 0 ? 1 : 0);
  }, 0);
}

function utChildTaxCreditCents(input: TaxReturnInput, magiCents: number): number {
  const thresholds = UT_CTC_THRESHOLD_CENTS[input.taxYear];
  if (!thresholds) return 0;
  const count = (input.federalDependentCredits?.dependents ?? []).filter((dep) => {
    if (dep.tin !== "work_ssn") return false;
    if (dep.meetsCitizenshipRequirement === false) return false;
    if (dep.qualifyingChildUnder17 === false) return false;
    const age = utDependentAge(input, dep);
    if (age === undefined) return false;
    return input.taxYear >= 2025 ? age >= 0 && age < 6 : age >= 1 && age < 5;
  }).length;
  if (count <= 0) return 0;
  const reductionCents = computeFlatTaxCents(taxableAfter(magiCents, thresholds[input.filingStatus]), 100_000, input.roundingMode);
  return taxableAfter(d(1_000) * count, reductionCents);
}

function utBornBy1952Count(input: TaxReturnInput): { count: number; needsBirthYearReview: boolean } {
  const isJoint = filerCount(input) === 2;
  const primaryBornBy1952 = input.primaryAge !== undefined && input.taxYear - input.primaryAge <= UT_RETIREMENT_BIRTH_YEAR_CUTOFF;
  const spouseBornBy1952 = isJoint && input.spouseAge !== undefined && input.taxYear - input.spouseAge <= UT_RETIREMENT_BIRTH_YEAR_CUTOFF;
  const count = (primaryBornBy1952 ? 1 : 0) + (spouseBornBy1952 ? 1 : 0);
  const missingAge = input.primaryAge === undefined || (isJoint && input.spouseAge === undefined);
  return { count, needsBirthYearReview: seniorCount(input) > 0 && missingAge };
}

function utModifiedAgiComponents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath) {
  const subtraction = math.line(federalObligationCents(input, federal.usTreasuryDividendCents, math));
  const ptetAddbackCents = ptetAddbackForStateCents(input, "UT", math);
  const muni = stateMuniInterestSummary(input, "UT", math);
  const refund = everyStateRefundSubtraction(federal, math);
  const taxableIncomeCents = taxableAfter(
    sumSafeCents([federal.agiCents, ptetAddbackCents, muni.outOfStateMuniInterestCents]),
    sumSafeCents([subtraction, refund.cents]),
  );
  return { subtraction, refund, ptetAddbackCents, muni, taxableIncomeCents };
}

export function utStateIncomeTaxInItemizedCents(
  input: TaxReturnInput,
  usedItemizedDeduction: boolean | undefined,
  federalAgiCents: number,
  math: LineMath,
): number {
  if (!usedItemizedDeduction || !input.scheduleA) return 0;
  const sch = input.scheduleA;
  const incomeTaxCents = math.line(Math.max(0, sch.stateAndLocalTaxesCents));
  const salesTaxCents = math.line(Math.max(0, sch.stateAndLocalGeneralSalesTaxCents ?? 0));
  if (salesTaxCents > incomeTaxCents || incomeTaxCents <= 0) return 0;
  if (input.taxYear <= 2024) {
    return Math.min(incomeTaxCents, UT_PRE_2025_STATE_TAX_CAP_CENTS);
  }
  const realEstateCents = math.line(Math.max(0, sch.realEstateTaxesCents ?? 0));
  const personalPropertyCents = math.line(Math.max(0, sch.personalPropertyTaxesCents ?? 0));
  const saltPaidCents = sumSafeCents([incomeTaxCents, realEstateCents, personalPropertyCents]);
  const saltClaimedCents = Math.min(saltPaidCents, federalSaltCapCents(input, federalAgiCents, math));
  return Math.min(incomeTaxCents, taxableAfter(saltClaimedCents, sumSafeCents([realEstateCents, personalPropertyCents])));
}

const UT_RESIDENT_MODULE: StateModule<"UT"> = {
  code: "UT",
  calculate: (input, federal, math) => {
    const { subtraction, refund, ptetAddbackCents, muni, taxableIncomeCents } = utModifiedAgiComponents(input, federal, math);
    const rate = UT_RATE[input.taxYear];
    const initialTaxCents = computeFlatTaxCents(taxableIncomeCents, rate, input.roundingMode);
    const federalDeductionCents = math.line(federal.deductionCents);
    const stateIncomeTaxInItemizedCents = utStateIncomeTaxInItemizedCents(input, federal.usedItemizedDeduction, federal.agiCents, math);
    const federalDeductionForCreditCents = Math.max(0, sumSafeCents([federalDeductionCents, -stateIncomeTaxInItemizedCents]));
    const depExemptionCents = utExemptionDependentCount(input) * UT_DEP_EXEMPTION_CENTS[input.taxYear];
    const initialCreditCents = computeFlatTaxCents(
      sumSafeCents([federalDeductionForCreditCents, depExemptionCents]),
      CREDIT_RATE,
      input.roundingMode,
    );
    const phaseoutCents = computeFlatTaxCents(
      taxableAfter(taxableIncomeCents, PHASEOUT_CENTS[input.taxYear][input.filingStatus]),
      PHASEOUT_RATE,
      input.roundingMode,
    );
    const creditCents = taxableAfter(initialCreditCents, phaseoutCents);
    const isFullYearUt = (input.partYearStates?.length ?? 0) === 0;
    const utWagesCents = sumSafeCents(
      input.w2s
        .filter((w2) => {
          const st = w2.state.trim().toUpperCase();
          return st === "UT" || (isFullYearUt && st === "");
        })
        .map((w2) => (w2.box16StateWagesCents > 0 ? w2.box16StateWagesCents : w2.box1WagesCents)),
    );
    const eitcPercent = UT_EITC_PERCENT[input.taxYear];
    const earnedCreditCents = math.applyRationalRate(federal.earnedIncomeCreditCents ?? 0, eitcPercent, 100n);
    const taxExemptInterestCents = sumSafeCents([
      ...input.form1099Ints.map((f) => f.box8TaxExemptInterestCents),
      ...input.form1099Divs.map((f) => f.exemptInterestDividendsCents ?? 0),
    ]);
    const magiCents = sumSafeCents([federal.agiCents, taxExemptInterestCents]);
    const ssCreditBaseCents = sumSafeCents([taxableIncomeCents, muni.inStateExemptInterestCents]);
    const { count: retirementEligibleCount, needsBirthYearReview } = utBornBy1952Count(input);
    const retirementGrossCents = retirementEligibleCount * UT_RETIREMENT_CREDIT_PER_PERSON_CENTS;
    const retirementPhaseoutCents = computeFlatTaxCents(
      taxableAfter(magiCents, UT_RETIREMENT_CREDIT_THRESHOLD_CENTS[input.filingStatus]),
      UT_RETIREMENT_PHASEOUT_RATE,
      input.roundingMode,
    );
    const retirementCreditCents = taxableAfter(retirementGrossCents, retirementPhaseoutCents);
    const ssTaxableCents = federal.socialSecurityTaxableCents ?? 0;
    const ssGrossCreditCents = ssTaxableCents > 0 ? computeFlatTaxCents(ssTaxableCents, rate, input.roundingMode) : 0;
    const ssPhaseoutCents = computeFlatTaxCents(
      taxableAfter(ssCreditBaseCents, UT_SS_CREDIT_THRESHOLD_CENTS[input.taxYear][input.filingStatus]),
      UT_RETIREMENT_PHASEOUT_RATE,
      input.roundingMode,
    );
    const ssCreditCents = taxableAfter(ssGrossCreditCents, ssPhaseoutCents);
    const chosenAgeOrSsCreditCents = Math.max(retirementCreditCents, ssCreditCents);
    const usingSsCredit = ssCreditCents > retirementCreditCents;
    const utEitcCents = input.taxYear === 2022 ? earnedCreditCents : Math.min(earnedCreditCents, utWagesCents);
    const ctcCents = utChildTaxCreditCents(input, magiCents);
    const totalNonrefundableCreditsCents = sumSafeCents([creditCents, utEitcCents, chosenAgeOrSsCreditCents, ctcCents]);
    const appliedCreditsCents = Math.min(initialTaxCents, totalNonrefundableCreditsCents);
    const totalTaxCents = taxableAfter(initialTaxCents, totalNonrefundableCreditsCents);
    const warnings: EngineWarning[] = [
      ...muni.muniInterestWarnings,
      ...(needsBirthYearReview
        ? [
            {
              code: "UT_RETIREMENT_CREDIT_BIRTH_YEAR_REVIEW" as const,
              message:
                "Utah Retirement Tax Credit ($450, Utah Code § 59-10-1019) applies only to taxpayers born on or before December 31, 1952, and is not granted automatically for age 65+.",
            },
          ]
        : []),
    ];
    return buildCalculatedStateResult(input, math, {
      code: "UT",
      formName: "TC-40",
      taxableIncomeCents,
      totalTaxCents,
      appliedCreditsCents,
      lines: stateLines([
        ["1", "Federal AGI", federal.agiCents],
        ...(muni.outOfStateMuniInterestCents > 0
          ? [["MUNI-ADD", "Non-Utah municipal bond interest addition (TC-40A code 52)", muni.outOfStateMuniInterestCents] as const]
          : []),
        ...(ptetAddbackCents > 0 ? [["PTET-ADD", "Utah PTET add-back", ptetAddbackCents] as const] : []),
        ["2", "U.S. obligation interest subtraction", subtraction],
        ...refund.rows,
        ["3", "Utah taxable income", taxableIncomeCents],
        ["4", "Taxpayer tax credit", creditCents],
        ...(chosenAgeOrSsCreditCents > 0
          ? [
              [
                "4a",
                usingSsCredit ? "Utah Social Security benefits credit" : "Utah retirement tax credit",
                chosenAgeOrSsCreditCents,
              ] as const,
            ]
          : []),
        ...(utEitcCents > 0 ? [["4b", `Utah earned income tax credit (${eitcPercent}%)`, utEitcCents] as const] : []),
        ...(ctcCents > 0 ? [["4c", "Utah under-6 child tax credit (TC-40A code AT)", ctcCents] as const] : []),
        ["5", `Utah income tax (${(rate / 10_000).toFixed(2)}%)`, totalTaxCents],
      ]),
      warnings,
    });
  },
};

export const UT_STATE_MODULE = withRatioOfTaxApportionment(
  UT_RESIDENT_MODULE,
  "Form TC-40 (Schedule TC-40B)",
  (input, federal, math) => utModifiedAgiComponents(input, federal, math).taxableIncomeCents,
);
