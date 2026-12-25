import type { LineMath } from "./core/line-math.js";
import { sumSafeCents } from "./core/money.js";
import { type ReturnTaxParams, SCHEDULE_H_SS_MEDICARE_THRESHOLD_CENTS } from "./core/params.js";
import type { ScheduleHInput } from "./core/schemas-forms.js";

const SCHEDULE_H_FUTA_WAGE_CAP_PER_EMPLOYEE_CENTS = 700_000;
const SCHEDULE_H_FUTA_QUARTERLY_THRESHOLD_CENTS = 100_000;

export interface ScheduleHResult {
  thresholdCents: number;
  wageBaseCents: number;
  cashWagesCents: number;
  socialSecurityMedicareExempt: boolean;
  ssTaxableWagesCents: number;
  medicareTaxableWagesCents: number;
  socialSecurityTaxCents: number;
  medicareTaxCents: number;
  futaTaxableWagesCents: number;
  futaQuarterlyExempt: boolean;
  futaTaxCents: number;
  futaNetRateBps: number;
  withheldCents: number;
  federalIncomeTaxWithheldCents: number;
  totalTaxCents: number;
  netTaxCents: number;
}

export function calculateScheduleH(input: ScheduleHInput, params: ReturnTaxParams, math: LineMath): ScheduleHResult {
  const { line, applyRationalRate } = math;
  const thresholdCents = SCHEDULE_H_SS_MEDICARE_THRESHOLD_CENTS[params.taxYear] ?? SCHEDULE_H_SS_MEDICARE_THRESHOLD_CENTS[2026] ?? 0;
  const wageBaseCents = params.federal.oasdiWageBaseCents;
  const employees = input.employees && input.employees.length > 0 ? input.employees : undefined;
  const cashWagesCents = employees ? line(sumSafeCents(employees.map((e) => e.cashWagesCents))) : line(input.cashWagesCents);
  const futaQuarterlyMet = (
    maxQuarterly: number | undefined,
    futaWages: number | undefined,
    cashWages: number,
    futaApplies?: boolean,
  ): boolean => {
    if (futaApplies === true) return true;
    if (futaApplies === false) return false;
    if (maxQuarterly !== undefined) return line(maxQuarterly) >= SCHEDULE_H_FUTA_QUARTERLY_THRESHOLD_CENTS;
    const futaCents = line(futaWages ?? cashWages);
    return futaCents >= SCHEDULE_H_FUTA_QUARTERLY_THRESHOLD_CENTS || line(cashWages) >= 400_000;
  };
  const subjectEmployees = employees ? employees.filter((e) => line(e.cashWagesCents) >= thresholdCents) : undefined;
  const subjectEmployeeList = subjectEmployees ?? [];
  const socialSecurityMedicareExempt = employees ? subjectEmployeeList.length === 0 : cashWagesCents < thresholdCents;
  const ssTaxableWagesCents = employees
    ? sumSafeCents(subjectEmployeeList.map((e) => Math.min(line(e.cashWagesCents), wageBaseCents)))
    : Math.min(cashWagesCents, wageBaseCents);
  const medicareTaxableWagesCents = employees ? sumSafeCents(subjectEmployeeList.map((e) => line(e.cashWagesCents))) : cashWagesCents;
  const socialSecurityTaxCents = socialSecurityMedicareExempt ? 0 : applyRationalRate(ssTaxableWagesCents, 124n, 1_000n);
  const medicareTaxCents = socialSecurityMedicareExempt ? 0 : applyRationalRate(medicareTaxableWagesCents, 29n, 1_000n);
  const employerFutaApplies = employees
    ? (input.futaApplies ??
      (employees.some((e) => e.futaApplies === true) ? true : employees.every((e) => e.futaApplies === false) ? false : undefined))
    : input.futaApplies;
  const employerMaxQuarterly = employees
    ? (input.maxQuarterlyFutaWagesCents ??
      (employees.some((e) => e.maxQuarterlyWagesCents !== undefined)
        ? sumSafeCents(employees.map((e) => line(e.maxQuarterlyWagesCents ?? e.futaWagesCents ?? e.cashWagesCents)))
        : undefined))
    : input.maxQuarterlyFutaWagesCents;
  const employerFutaWages = employees
    ? sumSafeCents(employees.map((e) => line(e.futaWagesCents ?? e.cashWagesCents)))
    : input.futaWagesCents;
  const futaApplies = futaQuarterlyMet(employerMaxQuarterly, employerFutaWages, cashWagesCents, employerFutaApplies);
  const futaTaxableWagesCents = !futaApplies
    ? 0
    : employees
      ? sumSafeCents(
          employees.map((e) => Math.min(line(e.futaWagesCents ?? e.cashWagesCents), SCHEDULE_H_FUTA_WAGE_CAP_PER_EMPLOYEE_CENTS)),
        )
      : Math.min(line(input.futaWagesCents ?? cashWagesCents), SCHEDULE_H_FUTA_WAGE_CAP_PER_EMPLOYEE_CENTS);
  const futaQuarterlyExempt = futaTaxableWagesCents === 0 && cashWagesCents > 0;
  const stateCreditBps = Math.min(input.stateUnemploymentCreditRateBps ?? 540, 540);
  const futaNetRateBps = Math.max(0, 600 - stateCreditBps);
  const futaTaxCents = applyRationalRate(futaTaxableWagesCents, BigInt(futaNetRateBps), 10_000n);
  const withheldCents = line(input.socialSecurityMedicareWithheldCents);
  const federalIncomeTaxWithheldCents = line(input.federalIncomeTaxWithheldCents);
  const totalTaxCents = sumSafeCents([socialSecurityTaxCents, medicareTaxCents, futaTaxCents, federalIncomeTaxWithheldCents]);
  return {
    thresholdCents,
    wageBaseCents,
    cashWagesCents,
    socialSecurityMedicareExempt,
    ssTaxableWagesCents: socialSecurityMedicareExempt ? 0 : ssTaxableWagesCents,
    medicareTaxableWagesCents: socialSecurityMedicareExempt ? 0 : medicareTaxableWagesCents,
    socialSecurityTaxCents,
    medicareTaxCents,
    futaTaxableWagesCents,
    futaQuarterlyExempt,
    futaTaxCents,
    futaNetRateBps,
    withheldCents,
    federalIncomeTaxWithheldCents,
    totalTaxCents,
    netTaxCents: totalTaxCents,
  };
}
