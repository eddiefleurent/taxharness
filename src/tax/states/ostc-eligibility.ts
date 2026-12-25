import { includedSsa1099s, miscOwner, taxParamsFor } from "../core/index.js";
import { sumSafeCents } from "../core/money.js";
import type { StateResidency, TaxReturnInput } from "../core/schemas.js";
import { scheduleCProfitForOwner } from "../core/self-employment.js";
import type { OstcRule } from "./ostc-rules.js";
import type { StateFederalContext } from "./types.js";

export function hasInvestmentOrPassiveIncome(input: TaxReturnInput): boolean {
  const includesSpouse = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages;
  return (
    input.form1099Ints.some((form) => form.box1InterestCents > 0) ||
    input.form1099Divs.some((form) => form.box1aOrdinaryDividendsCents > 0) ||
    input.form1099Rs.some((form) => form.box1GrossDistributionCents > 0) ||
    input.form1099SAs.some((form) => form.box1GrossDistributionCents > 0) ||
    includedSsa1099s(input.ssa1099s, includesSpouse).some((form) => form.box5NetBenefitsCents > 0) ||
    input.form1099Miscs.some(
      (form) =>
        (includesSpouse || miscOwner(form, input) !== "spouse") &&
        (form.box1RentsCents > 0 ||
          form.box2RoyaltiesCents > 0 ||
          form.box3OtherIncomeCents > 0 ||
          form.box8SubstitutePaymentsCents > 0 ||
          (form.box6SubjectToSeTax === false && form.box6MedicalHealthCarePaymentsCents > 0)),
    ) ||
    input.capitalLots.length > 0 ||
    input.scheduleEOrdinaryIncomeCents !== 0 ||
    (input.scheduleEProperties?.length ?? 0) > 0 ||
    (input.k1s?.length ?? 0) > 0 ||
    (input.passiveActivities?.length ?? 0) > 0 ||
    input.form4797Section1231GainCents !== 0 ||
    input.k1ShortTermCapitalGainCents !== 0 ||
    input.k1LongTermCapitalGainCents !== 0
  );
}

function combinedScheduleC(input: TaxReturnInput): number {
  const joint = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages;
  return sumSafeCents([scheduleCProfitForOwner(input, "primary", joint), scheduleCProfitForOwner(input, "spouse", joint)]);
}

export function isWageOnlyIncome(input: TaxReturnInput, federal: StateFederalContext): boolean {
  if (federal.wagesCents <= 0 || combinedScheduleC(input) !== 0) return false;
  if (input.form1099Necs.some((form) => form.box1NonemployeeCompensationCents > 0)) return false;
  if (hasInvestmentOrPassiveIncome(input)) return false;
  return (federal.totalIncomeCents ?? federal.agiCents) === federal.wagesCents;
}

function isWageOrBusinessOnlyIncome(input: TaxReturnInput, federal: StateFederalContext): boolean {
  if (hasInvestmentOrPassiveIncome(input)) return false;
  const totalIncome = federal.totalIncomeCents ?? federal.agiCents;
  return totalIncome > 0 && totalIncome >= federal.wagesCents;
}

export function borderStateWorksheetApplies(
  rule: OstcRule | undefined,
  claimingRow: { entry: StateResidency; taxableIncomeCents: number },
  otherRow: { entry: StateResidency },
  doubleTaxedIncomeCents: number | undefined,
  input: TaxReturnInput,
  federal: StateFederalContext,
  residentsCount: number,
  nonresidentsCount: number,
): boolean {
  if (rule?.borderStates === undefined || !rule.borderStates.has(otherRow.entry.state)) return false;
  if (claimingRow.entry.residency !== "full_year") return false;
  if (residentsCount !== 1 || nonresidentsCount !== 1) return false;
  if (doubleTaxedIncomeCents === undefined) return false;
  if (claimingRow.taxableIncomeCents < doubleTaxedIncomeCents) return false;
  const evidencedCents = sumSafeCents([
    ...input.w2s.filter((w2) => w2.state.trim().toUpperCase() === otherRow.entry.state).map((w2) => w2.box1WagesCents),
    Math.max(0, combinedScheduleC(input)),
  ]);
  return evidencedCents >= doubleTaxedIncomeCents && isWageOrBusinessOnlyIncome(input, federal);
}
