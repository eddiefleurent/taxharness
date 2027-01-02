import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { buildPolicyEngineInput, type PolicyEngineInput } from "./mapper.js";

export function mapToPolicyEngineObbb(draft: TaxReturnInputDraft, taxsimid: number): PolicyEngineInput {
  const input = buildPolicyEngineInput(draft, taxsimid, 0, true);
  const deductions = draft.obbbDeductions;
  const { primary, spouse } = input.situation.people;
  if (!primary) throw new Error("PolicyEngine mapping did not produce a primary filer");
  const period = (value: number) => ({ [draft.taxYear]: value });
  const amount = (cents: number) => period(cents / 100);
  if (deductions?.qualifiedTipsCents) {
    primary.tip_income = amount(deductions.qualifiedTipsCents);
    primary.treasury_tipped_occupation_code = period(102);
  }
  const primaryOvertime = deductions?.primaryQualifiedOvertimeCents ?? deductions?.qualifiedOvertimeCents;
  if (primaryOvertime) primary.fsla_overtime_premium = amount(primaryOvertime);
  if (spouse && deductions?.spouseQualifiedOvertimeCents) {
    spouse.fsla_overtime_premium = amount(deductions.spouseQualifiedOvertimeCents);
  }
  if (deductions?.qualifiedAutoLoanInterestCents) {
    primary.qualified_passenger_vehicle_loan_interest_person = amount(deductions.qualifiedAutoLoanInterestCents);
  }
  if (draft.qbiW2WagesCents) primary.w2_wages_from_qualified_business = amount(draft.qbiW2WagesCents);
  const scheduleA = draft.scheduleA;
  if (scheduleA?.mortgageAverageBalanceCents) {
    delete primary.deductible_mortgage_interest;
    primary.home_mortgage_interest = amount(scheduleA.mortgageInterestCents ?? 0);
    Object.assign(input.situation.tax_units.filer, { first_home_mortgage_balance: amount(scheduleA.mortgageAverageBalanceCents) });
  }
  return input;
}
