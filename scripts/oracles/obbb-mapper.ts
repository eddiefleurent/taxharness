import { sumSafeCents } from "../../src/tax/core/money.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { buildPolicyEngineInput, type PolicyEngineInput } from "./mapper.js";

export function mapToPolicyEngineObbb(draft: TaxReturnInputDraft, taxsimid: number): PolicyEngineInput {
  const input = buildPolicyEngineInput(draft, taxsimid, 0, true);
  const deductions = draft.obbbDeductions;
  const { primary, spouse } = input.situation.people;
  if (!primary) throw new Error("PolicyEngine mapping did not produce a primary filer");
  const { filer } = input.situation.tax_units;
  const period = (value: number | boolean) => ({ [draft.taxYear]: value });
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
    Object.assign(filer, { first_home_mortgage_balance: amount(scheduleA.mortgageAverageBalanceCents) });
  }
  if (draft.isoBargainElementCents) Object.assign(filer, { amt_non_agi_income: amount(draft.isoBargainElementCents) });
  for (const student of draft.form8863?.students ?? []) {
    const person = input.situation.people[student.id];
    if (!person) throw new Error(`Form 8863 student ${student.id} does not match a PolicyEngine filer or dependent`);
    person.qualified_tuition_expenses = amount(student.qualifiedExpensesCents);
    const has1098T = Boolean(student.details?.received1098T || student.details?.prior1098TBox7);
    if (student.creditType === "aotc" && student.meetsAotcEligibility !== false) {
      person.is_pursuing_credential_for_american_opportunity_credit = period(true);
      person.attends_eligible_educational_institution_for_american_opportunity_credit = period(true);
      person.is_enrolled_at_least_half_time_for_american_opportunity_credit = period(student.details?.halfTime ?? true);
      person.has_completed_first_four_years_of_postsecondary_education = period(student.details?.completedFourYears ?? false);
      person.american_opportunity_credit_claimed_prior_years = period(student.details?.fourPriorYears ? 4 : 0);
      person.has_felony_drug_conviction = period(student.details?.felony ?? false);
      person.has_american_opportunity_credit_1098_t_or_exception = period(has1098T);
      person.has_american_opportunity_credit_institution_ein = period(Boolean(student.details?.ein));
    } else if (student.creditType === "llc") {
      person.attends_eligible_educational_institution_for_lifetime_learning_credit = period(true);
      person.has_lifetime_learning_credit_1098_t_or_exception = period(has1098T);
    }
  }
  if (draft.saversCredit?.primary.contributionsCents) {
    primary.roth_ira_contributions = amount(draft.saversCredit.primary.contributionsCents);
  }
  const marketplace = draft.form8962?.annual;
  if (marketplace) {
    primary.is_aca_marketplace_enrollee = period(true);
    Object.assign(filer, {
      takes_up_aca_if_eligible: period(true),
      selected_marketplace_plan_premium_proxy: amount(marketplace.enrollmentPremiumsCents),
      aca_ptc_slcsp: amount(marketplace.slcspCents),
    });
  }
  if (draft.passiveActivities?.length) {
    const rental = draft.passiveActivities.filter(({ activityKind }) => activityKind === "rental");
    primary.rental_income = amount(sumSafeCents(rental.map(({ currentIncomeOrLossCents }) => currentIncomeOrLossCents)));
  }
  return input;
}
