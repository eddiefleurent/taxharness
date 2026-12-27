import { isSubjectToEarlyDistributionPenalty, taxableAmountFor1099R } from "../../core/form-1099r-helpers.js";
import { d, form1099MiscSeCents, isPrimaryAtLeastAge, isSpouseAtLeastAge, miscOwner } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { type Rational, sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxReturnInput, TaxYear } from "../../core/schemas.js";
import {
  dependentCount,
  federalSaltCapCents,
  federalStandardDeductionCents,
  filerCount,
  qualifyingChildUnder17Count,
  taxableAfter,
} from "../brackets.js";
import { excludedDependentCareBenefitsCents } from "../dependent-care-benefits.js";
import type { StateFederalContext } from "../types.js";

type ScOwner = "primary" | "spouse";

const DEPENDENT_EXEMPTION_CENTS: Record<TaxYear, number> = {
  2022: d(4_430),
  2023: d(4_610),
  2024: d(4_790),
  2025: d(4_930),
  2026: d(5_040),
};

const OBBBA_STD_DEDUCTION_BUMP_CENTS: Record<FilingStatus, number> = { single: d(750), mfs: d(750), hoh: d(1_125), mfj: d(1_500) };

const scOwners = (input: TaxReturnInput): readonly ScOwner[] => (filerCount(input) === 2 ? ["primary", "spouse"] : ["primary"]);

function dependentsUnder6Count(input: TaxReturnInput): number {
  return (input.federalDependentCredits?.dependents ?? []).filter((dependent) => {
    const birthYear = dependent.eicDetails?.birthYear;
    const age = dependent.age ?? (birthYear === undefined ? undefined : input.taxYear - birthYear);
    return age !== undefined && age >= 0 && age < 6;
  }).length;
}

export function scDependentDeductionsCents(input: TaxReturnInput): { exemptionCents: number; under6Cents: number } {
  const perDependentCents = DEPENDENT_EXEMPTION_CENTS[input.taxYear];
  return { exemptionCents: perDependentCents * dependentCount(input), under6Cents: perDependentCents * dependentsUnder6Count(input) };
}

interface ScAgeDeductions {
  militaryCents: number;
  retirementCents: number;
  age65Cents: number;
}

export function scAgeDeductionsCents(
  input: TaxReturnInput,
  federal: StateFederalContext,
  math: LineMath,
  taxedShare: Rational = { num: 1n, den: 1n },
): ScAgeDeductions {
  const perPerson = scOwners(input).map((owner): ScAgeDeductions => {
    const primary = owner === "primary";
    const senior = primary ? isPrimaryAtLeastAge(input, 65) : isSpouseAtLeastAge(input, 65);
    const recipientAge = (primary ? input.primaryAge : input.spouseAge) ?? (senior ? 65 : undefined);
    const forms = input.form1099Rs.filter((form) => (form.owner ?? "primary") === owner);
    const sumTaxable = (rows: typeof forms) => sumSafeCents(rows.map((form) => math.line(taxableAmountFor1099R(form))));
    const militaryForms = forms.filter((form) => form.governmentRetirementType === "uniformed_services");
    const grossMilitaryCents = sumTaxable(militaryForms);
    const penalizedCents = sumTaxable(
      forms.filter((form) => !militaryForms.includes(form) && isSubjectToEarlyDistributionPenalty(form, recipientAge)),
    );
    const taxableCents = sumSafeCents([
      (primary ? federal.primaryTaxableIraDistributionCents : federal.spouseTaxableIraDistributionCents) ?? 0,
      (primary ? federal.primaryTaxableNonIraPensionCents : federal.spouseTaxableNonIraPensionCents) ?? 0,
    ]);
    const onTaxedShare = (cents: number) => math.applyRationalRate(cents, taxedShare.num, taxedShare.den);
    const militaryCents = onTaxedShare(grossMilitaryCents);
    const qualifiedCents = onTaxedShare(Math.max(0, sumSafeCents([taxableCents, -grossMilitaryCents, -penalizedCents])));
    const retirementCents = Math.min(qualifiedCents, taxableAfter(d(senior ? 10_000 : 3_000), militaryCents));
    const age65Cents = senior ? taxableAfter(d(15_000), sumSafeCents([militaryCents, retirementCents])) : 0;
    return { militaryCents, retirementCents, age65Cents };
  });
  return {
    militaryCents: sumSafeCents(perPerson.map((row) => row.militaryCents)),
    retirementCents: sumSafeCents(perPerson.map((row) => row.retirementCents)),
    age65Cents: sumSafeCents(perPerson.map((row) => row.age65Cents)),
  };
}

function earnedCents(input: TaxReturnInput, owner: ScOwner, federal: StateFederalContext): number {
  const w2 = input.w2s.filter((w) => w.owner === owner).map((w) => w.box1WagesCents);
  const federalSe = owner === "primary" ? federal.primarySeProfitCents : federal.spouseSeProfitCents;
  if (federalSe !== undefined) return Math.max(0, sumSafeCents([...w2, federalSe]));
  const se = input.scheduleCOwner === owner ? input.scheduleCNetProfitCents : 0;
  const nec = input.form1099Necs.filter((f) => (f.owner ?? "primary") === owner).map((f) => f.box1NonemployeeCompensationCents);
  const misc = input.form1099Miscs.filter((f) => miscOwner(f, input) === owner).map(form1099MiscSeCents);
  return Math.max(0, sumSafeCents([...w2, se, ...nec, ...misc]));
}

function earnedIncomeAdjustmentsCents(owner: ScOwner, federal: StateFederalContext): number {
  const primary = owner === "primary";
  return sumSafeCents([
    (primary ? federal.primaryDeductibleHalfSeTaxCents : federal.spouseDeductibleHalfSeTaxCents) ?? 0,
    (primary ? federal.primarySeRetirementDeductionCents : federal.spouseSeRetirementDeductionCents) ?? 0,
    (primary ? federal.primarySeHealthInsuranceDeductionCents : federal.spouseSeHealthInsuranceDeductionCents) ?? 0,
    (primary ? federal.primaryIraDeductionCents : federal.spouseIraDeductionCents) ?? 0,
  ]);
}

function scWagesCents(input: TaxReturnInput, owner: ScOwner): number {
  const isSc = (state: string) => state.trim().toUpperCase() === "SC";
  return sumSafeCents(
    input.w2s
      .filter((w2) => w2.owner === owner)
      .map((w2) => {
        const additionalCents = sumSafeCents(
          (w2.additionalStates ?? []).filter((row) => isSc(row.state)).map((row) => row.incomeCents ?? 0),
        );
        const primaryRowCents = isSc(w2.state) ? (w2.box16StateWagesCents > 0 ? w2.box16StateWagesCents : w2.box1WagesCents) : 0;
        return Math.min(w2.box1WagesCents, sumSafeCents([primaryRowCents, additionalCents]));
      }),
  );
}

export function scTwoWageEarnerCreditCents(
  input: TaxReturnInput,
  federal: StateFederalContext,
  math: LineMath,
  taxedShare?: Rational,
): number {
  if (filerCount(input) !== 2) return 0;
  const wagesAreLabeled = input.w2s.some((w2) => w2.state.trim() !== "");
  const qualifiedCents = scOwners(input).map((owner) => {
    const everywhereCents = earnedCents(input, owner, federal);
    const adjustmentsCents = earnedIncomeAdjustmentsCents(owner, federal);
    if (taxedShare === undefined) return taxableAfter(everywhereCents, adjustmentsCents);
    const wagesCents = sumSafeCents(input.w2s.filter((w2) => w2.owner === owner).map((w2) => w2.box1WagesCents));
    const share = (cents: number) => math.applyRationalRate(cents, taxedShare.num, taxedShare.den);
    const taxedWagesCents = wagesAreLabeled ? scWagesCents(input, owner) : share(wagesCents);
    return taxableAfter(sumSafeCents([taxedWagesCents, share(taxableAfter(everywhereCents, wagesCents))]), share(adjustmentsCents));
  });
  const capCents = input.taxYear === 2022 ? d(46_667) : d(50_000);
  return math.applyRationalRate(Math.min(...qualifiedCents, capCents), 7n, 1000n);
}

export function scDependentCareCreditCents(
  input: TaxReturnInput,
  federal: StateFederalContext,
  math: LineMath,
  taxedShare: Rational = { num: 1n, den: 1n },
): number {
  if (input.filingStatus === "mfs" || (federal.childAndDependentCareCreditCents ?? 0) <= 0) return 0;
  const persons = input.dependentCareQualifyingPersons ?? qualifyingChildUnder17Count(input);
  if (persons <= 0 || input.dependentCareExpensesCents <= 0) return 0;
  const earnedLimitCents =
    federal.form2441EarnedIncomeLimitCents ?? Math.min(...scOwners(input).map((owner) => earnedCents(input, owner, federal)));
  const excludedCents = excludedDependentCareBenefitsCents(input, federal, input.dependentCareExpensesCents, earnedLimitCents, math);
  const expensesCents = Math.min(
    taxableAfter(input.dependentCareExpensesCents, excludedCents),
    taxableAfter(persons >= 2 ? d(6_000) : d(3_000), excludedCents),
    earnedLimitCents,
  );
  return math.applyRationalRate(math.applyRationalRate(expensesCents, taxedShare.num, taxedShare.den), 7n, 100n);
}

export function scEarnedIncomeCreditCents(taxYear: TaxYear, federal: StateFederalContext, math: LineMath): number {
  const creditCents = math.applyRationalRate(federal.earnedIncomeCreditCents ?? 0, taxYear === 2022 ? 10_417n : 12_500n, 10_000n);
  return taxYear >= 2026 ? Math.min(d(200), creditCents) : creditCents;
}

interface ScFederalDeductionAdjustments {
  stateTaxCents: number;
  unadoptedCents: number;
  allowedCents: number;
}

export function scFederalDeductionAdjustments(
  input: TaxReturnInput,
  federal: StateFederalContext,
  math: LineMath,
): ScFederalDeductionAdjustments {
  const { taxYear, filingStatus, scheduleA } = input;
  if (!federal.usedItemizedDeduction || !scheduleA) {
    const unadoptedCents = taxYear === 2025 ? Math.min(OBBBA_STD_DEDUCTION_BUMP_CENTS[filingStatus], federal.deductionCents) : 0;
    return { stateTaxCents: 0, unadoptedCents, allowedCents: sumSafeCents([federal.deductionCents, -unadoptedCents]) };
  }
  const standardCents = filingStatus === "mfs" ? 0 : federalStandardDeductionCents(input, federal);
  const propertyTaxCents = sumSafeCents([
    math.line(scheduleA.realEstateTaxesCents ?? 0),
    math.line(scheduleA.personalPropertyTaxesCents ?? 0),
  ]);
  const saltCapCents = federalSaltCapCents(input, federal.agiCents, math);
  const stateTaxCents = Math.min(
    taxableAfter(federal.deductionCents, standardCents),
    Math.max(math.line(scheduleA.stateAndLocalTaxesCents), math.line(scheduleA.stateAndLocalGeneralSalesTaxCents ?? 0)),
    taxableAfter(saltCapCents, propertyTaxCents),
  );
  const afterStateTaxCents = sumSafeCents([federal.deductionCents, -stateTaxCents]);
  const adoptedCapCents = filingStatus === "mfs" ? d(5_000) : d(10_000);
  const adoptedStandardCents = filingStatus === "mfs" ? 0 : taxableAfter(standardCents, OBBBA_STD_DEDUCTION_BUMP_CENTS[filingStatus]);
  const unadoptedCents =
    taxYear === 2025
      ? Math.min(
          taxableAfter(Math.min(propertyTaxCents, saltCapCents), adoptedCapCents),
          taxableAfter(afterStateTaxCents, adoptedStandardCents),
        )
      : 0;
  return { stateTaxCents, unadoptedCents, allowedCents: sumSafeCents([afterStateTaxCents, -unadoptedCents]) };
}
