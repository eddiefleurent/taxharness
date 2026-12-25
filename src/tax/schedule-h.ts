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
  futaQuarterlyAssumed?: boolean;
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
    ? (input.futaApplies ?? (employees.some((e) => e.futaApplies === true) ? true : undefined))
    : input.futaApplies;
  const employerMaxQuarterly = employees
    ? (input.maxQuarterlyFutaWagesCents ??
      (employees.some((e) => e.maxQuarterlyWagesCents !== undefined)
        ? sumSafeCents(
            employees.map((e) => {
              const empFuta = line(e.futaWagesCents ?? e.cashWagesCents);
              return e.maxQuarterlyWagesCents !== undefined ? Math.min(line(e.maxQuarterlyWagesCents), empFuta) : empFuta;
            }),
          )
        : undefined))
    : input.maxQuarterlyFutaWagesCents;
  const employerFutaWages = employees
    ? sumSafeCents(employees.map((e) => line(e.futaWagesCents ?? e.cashWagesCents)))
    : line(input.futaWagesCents ?? cashWagesCents);
  const futaApplies =
    employerFutaApplies === true
      ? true
      : employerFutaApplies === false
        ? false
        : (employerMaxQuarterly !== undefined ? line(employerMaxQuarterly) : employerFutaWages) >=
          SCHEDULE_H_FUTA_QUARTERLY_THRESHOLD_CENTS;
  const knownQuarterlyCents = employees
    ? sumSafeCents(
        employees.map((e) =>
          e.maxQuarterlyWagesCents !== undefined ? Math.min(line(e.maxQuarterlyWagesCents), line(e.futaWagesCents ?? e.cashWagesCents)) : 0,
        ),
      )
    : 0;
  const futaQuarterlyAssumed =
    futaApplies &&
    employerFutaApplies === undefined &&
    input.maxQuarterlyFutaWagesCents === undefined &&
    knownQuarterlyCents < SCHEDULE_H_FUTA_QUARTERLY_THRESHOLD_CENTS &&
    employerFutaWages >= SCHEDULE_H_FUTA_QUARTERLY_THRESHOLD_CENTS &&
    employerFutaWages < 4 * SCHEDULE_H_FUTA_QUARTERLY_THRESHOLD_CENTS;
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
    ...(futaQuarterlyAssumed && { futaQuarterlyAssumed: true }),
    futaTaxCents,
    futaNetRateBps,
    withheldCents,
    federalIncomeTaxWithheldCents,
    totalTaxCents,
    netTaxCents: totalTaxCents,
  };
}
