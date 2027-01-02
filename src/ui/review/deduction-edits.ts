import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import { federalStandardDeductionForReturn, nonItemizerCharitableDeductionCents, scheduleOneADeductionsCents } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";

type ScheduleADraft = NonNullable<TaxReturnInputDraft["scheduleA"]>;
type ObbbDraft = NonNullable<TaxReturnInputDraft["obbbDeductions"]>;

export type ScheduleAMoneyField =
  | "stateAndLocalTaxesCents"
  | "realEstateTaxesCents"
  | "personalPropertyTaxesCents"
  | "mortgageInterestCents"
  | "mortgageInsurancePremiumsCents"
  | "mortgageAverageBalanceCents"
  | "mortgagePreDec2017AverageBalanceCents"
  | "mortgagePostDec2017AverageBalanceCents"
  | "charitableCashCents"
  | "charitableNonCashCents"
  | "medicalExpensesCents"
  | "otherItemizedCents";
export type ObbbMoneyField =
  "qualifiedTipsCents" | "qualifiedOvertimeCents" | "qualifiedAutoLoanInterestCents" | "nonItemizerCharitableCashCents";
export type ObbbFlagField = "primaryAge65OrOlder" | "spouseAge65OrOlder";
export type DependentCareMoneyField = "dependentCareExpensesCents" | "employerDependentCareBenefitsCents";

export const OBBB_FIRST_TAX_YEAR = 2025;
export const NON_ITEMIZER_CHARITY_FIRST_TAX_YEAR = 2026;

const SCHEDULE_A_MONEY_FIELDS: readonly ScheduleAMoneyField[] = [
  "stateAndLocalTaxesCents",
  "realEstateTaxesCents",
  "personalPropertyTaxesCents",
  "mortgageInterestCents",
  "mortgageInsurancePremiumsCents",
  "mortgageAverageBalanceCents",
  "mortgagePreDec2017AverageBalanceCents",
  "mortgagePostDec2017AverageBalanceCents",
  "charitableCashCents",
  "charitableNonCashCents",
  "medicalExpensesCents",
  "otherItemizedCents",
];
const ITEMIZED_AMOUNT_FIELDS: readonly ScheduleAMoneyField[] = [
  "stateAndLocalTaxesCents",
  "realEstateTaxesCents",
  "personalPropertyTaxesCents",
  "mortgageInterestCents",
  "mortgageInsurancePremiumsCents",
  "charitableCashCents",
  "charitableNonCashCents",
  "medicalExpensesCents",
  "otherItemizedCents",
];
const SCHEDULE_1A_MONEY_FIELDS: readonly ObbbMoneyField[] = [
  "qualifiedTipsCents",
  "qualifiedOvertimeCents",
  "qualifiedAutoLoanInterestCents",
];

interface DeductionIssue {
  field: string;
  message: string;
}

interface Schedule1ALine {
  key: string;
  label: string;
  cents: number;
}

export interface DeductionComparison {
  standardCents: number;
  itemizedCents: number;
  used: "standard" | "itemized";
  deductionCents: number;
  schedule1a: readonly Schedule1ALine[];
  schedule1aTotalCents: number;
  nonItemizerCharitableCents: number;
}

function withScheduleA(input: TaxReturnInputDraft, next: ScheduleADraft): TaxReturnInputDraft {
  const { scheduleA: _previous, ...rest } = input;
  return Object.keys(next).length > 0 ? { ...rest, scheduleA: next } : rest;
}

function withObbb(input: TaxReturnInputDraft, next: ObbbDraft): TaxReturnInputDraft {
  const { obbbDeductions: _previous, ...rest } = input;
  return Object.keys(next).length > 0 ? { ...rest, obbbDeductions: next } : rest;
}

export function setScheduleAMoney(input: TaxReturnInputDraft, field: ScheduleAMoneyField, cents: number | undefined): TaxReturnInputDraft {
  const { [field]: _previous, ...rest } = input.scheduleA ?? {};
  return withScheduleA(input, cents === undefined ? rest : { ...rest, [field]: cents });
}

export function setMortgageGrandfathered(input: TaxReturnInputDraft, checked: boolean): TaxReturnInputDraft {
  const { mortgagePreDec2017Grandfathered: _previous, ...rest } = input.scheduleA ?? {};
  return withScheduleA(input, checked ? { ...rest, mortgagePreDec2017Grandfathered: true } : rest);
}

export function setObbbMoney(input: TaxReturnInputDraft, field: ObbbMoneyField, cents: number | undefined): TaxReturnInputDraft {
  const { [field]: _previous, ...rest } = input.obbbDeductions ?? {};
  return withObbb(input, cents === undefined ? rest : { ...rest, [field]: cents });
}

export function setObbbFlag(input: TaxReturnInputDraft, field: ObbbFlagField, checked: boolean): TaxReturnInputDraft {
  const { [field]: _previous, ...rest } = input.obbbDeductions ?? {};
  return withObbb(input, checked ? { ...rest, [field]: true } : rest);
}

export function setDeductionChoice(
  input: TaxReturnInputDraft,
  field: "electItemized" | "spouseItemizes",
  value: boolean | undefined,
): TaxReturnInputDraft {
  const { [field]: _previous, ...rest } = input;
  return value === undefined ? rest : { ...rest, [field]: value };
}

export function setMfsLivedApartChoice(input: TaxReturnInputDraft, value: boolean | undefined): TaxReturnInputDraft {
  const { mfsLivedApartAllYear: _previous, scheduleEMfsLivedApartAllYear: _previousScheduleE, ...rest } = input;
  return value === undefined ? rest : { ...rest, mfsLivedApartAllYear: value, scheduleEMfsLivedApartAllYear: value };
}

export function setDependentCareMoney(
  input: TaxReturnInputDraft,
  field: DependentCareMoneyField,
  cents: number | undefined,
): TaxReturnInputDraft {
  const { [field]: _previous, ...rest } = input;
  return cents === undefined ? rest : { ...rest, [field]: cents };
}

export function setDependentCarePersons(input: TaxReturnInputDraft, count: number): TaxReturnInputDraft {
  return { ...input, dependentCareQualifyingPersons: count };
}

function enteredItemizedCents(input: TaxReturnInputDraft): number {
  const scheduleA = input.scheduleA;
  return sumSafeCents([input.itemizedDeductionsCents ?? 0, ...ITEMIZED_AMOUNT_FIELDS.map((field) => scheduleA?.[field] ?? 0)]);
}

function standardDeductionCents(input: TaxReturnInputDraft, result: TaxCalculationResult): number {
  if (result.federal.deductionUsed === "standard") return result.federal.deductionCents;
  return federalStandardDeductionForReturn({
    taxYear: input.taxYear,
    filingStatus: input.filingStatus ?? result.filingStatus,
    qualifyingSurvivingSpouse: input.qualifyingSurvivingSpouse,
    primaryAge: input.primaryAge,
    spouseAge: input.spouseAge,
    primaryBlind: input.primaryBlind,
    spouseBlind: input.spouseBlind,
    primaryClaimable: input.primaryClaimable,
    spouseClaimable: input.spouseClaimable,
    obbbDeductions: input.obbbDeductions,
  });
}

export function deductionComparison(
  input: TaxReturnInputDraft,
  result: TaxCalculationResult | null | undefined,
): DeductionComparison | null {
  if (!result) return null;
  const federal = result.federal;
  const itemizedCents =
    federal.scheduleA?.itemizedDeductionsCents ??
    (federal.deductionUsed === "itemized" ? federal.deductionCents : enteredItemizedCents(input));
  const obbb = federal.obbbDeductions;
  const schedule1a: Schedule1ALine[] = obbb
    ? [
        { key: "tips", label: "No tax on tips", cents: obbb.tipsDeductionCents },
        { key: "overtime", label: "No tax on overtime", cents: obbb.overtimeDeductionCents },
        { key: "autoLoan", label: "Car loan interest", cents: obbb.autoLoanInterestDeductionCents },
        { key: "senior", label: "Senior deduction (65 or older)", cents: obbb.seniorDeductionCents },
      ]
    : [];
  return {
    standardCents: standardDeductionCents(input, result),
    itemizedCents,
    used: federal.deductionUsed,
    deductionCents: federal.deductionCents,
    schedule1a,
    schedule1aTotalCents: scheduleOneADeductionsCents(federal),
    nonItemizerCharitableCents: nonItemizerCharitableDeductionCents(federal),
  };
}

export function validateDeductions(input: TaxReturnInputDraft): DeductionIssue[] {
  const issues: DeductionIssue[] = [];
  const scheduleA = input.scheduleA;
  for (const field of SCHEDULE_A_MONEY_FIELDS) {
    if ((scheduleA?.[field] ?? 0) < 0) issues.push({ field, message: "Itemized amounts cannot be negative." });
  }
  for (const field of SCHEDULE_1A_MONEY_FIELDS) {
    if ((input.obbbDeductions?.[field] ?? 0) < 0) issues.push({ field, message: "Schedule 1-A amounts cannot be negative." });
  }
  if ((input.obbbDeductions?.nonItemizerCharitableCashCents ?? 0) < 0) {
    issues.push({ field: "nonItemizerCharitableCashCents", message: "Non-itemizer charitable cash gifts cannot be negative." });
  }
  const total = scheduleA?.mortgageAverageBalanceCents;
  const split = sumSafeCents([
    scheduleA?.mortgagePreDec2017AverageBalanceCents ?? 0,
    scheduleA?.mortgagePostDec2017AverageBalanceCents ?? 0,
  ]);
  if (total !== undefined && split > total) {
    issues.push({
      field: "mortgagePostDec2017AverageBalanceCents",
      message: "The pre- and post-December 2017 balances add up to more than the average mortgage balance.",
    });
  }
  if (input.filingStatus === "mfs" && input.spouseItemizes === undefined) {
    issues.push({ field: "spouseItemizes", message: "Answer whether your spouse itemizes on their separate return." });
  }
  return issues;
}
