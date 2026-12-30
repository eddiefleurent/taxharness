import { calculateHsaDeduction, includedSsa1099s, miscOwner, taxParamsFor } from "../core/index.js";
import { makeLineMath } from "../core/line-math.js";
import { sumSafeCents } from "../core/money.js";
import { computeScheduleCBusinessAmounts, type StateResidency, type TaxReturnInput, W2_STATE_POSTAL_CODES } from "../core/schemas.js";
import { form1099MiscSeCents, scheduleCProfitForOwner } from "../core/self-employment.js";
import type { OstcRule } from "./ostc-rules.js";
import type { FilingStateCode, StateFederalContext } from "./types.js";

function hasTaxableSavingsAccountDistribution(input: TaxReturnInput): boolean {
  const unworksheeted = input.form1099SAs.some(
    (form) =>
      form.box1GrossDistributionCents > 0 &&
      (form.accountType === "archerMsa" || form.accountType === "maMsa" || form.distributionCode === "6"),
  );
  if (unworksheeted) return true;
  const params = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true);
  const hsa = calculateHsaDeduction(input, params, makeLineMath(input.roundingMode));
  return [hsa?.primary, hsa?.spouse].some(
    (account) => account !== undefined && (account.taxableDistributionCents > 0 || account.earningsOnExcessCents > 0),
  );
}

export function hasInvestmentOrPassiveIncome(input: TaxReturnInput): boolean {
  const includesSpouse = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages;
  return (
    input.form1099Ints.some((form) => form.box1InterestCents > 0) ||
    input.form1099Divs.some((form) => form.box1aOrdinaryDividendsCents > 0) ||
    input.form1099Rs.some((form) => form.box1GrossDistributionCents > 0) ||
    hasTaxableSavingsAccountDistribution(input) ||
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
    (input.scheduleEProperties ?? []).length > 0 ||
    (input.k1s ?? []).length > 0 ||
    (input.passiveActivities ?? []).length > 0 ||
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

const POSTAL_JURISDICTION_CODES: ReadonlySet<string> = new Set(W2_STATE_POSTAL_CODES);

function normalizeStateCode(state: string | undefined): string {
  return (state ?? "").trim().toUpperCase();
}

function scheduleCBusinessStateCode(businessCityStateZip: string | undefined): string | undefined {
  if (!businessCityStateZip) return undefined;
  const trimmed = businessCityStateZip.trim();
  const beforeZip = trimmed.match(/(?:^|,\s*|\s+)([A-Za-z]{2})\s+\d{5}(?:-\d{4})?$/)?.[1];
  if (beforeZip !== undefined) return beforeZip.toUpperCase();
  const lastComma = trimmed.lastIndexOf(",");
  if (lastComma >= 0) {
    const afterLastComma = trimmed
      .slice(lastComma + 1)
      .trim()
      .match(/^([A-Za-z]{2})(?:\s+[A-Za-z]\d[A-Za-z]\s?\d[A-Za-z]\d)?$/)?.[1];
    if (afterLastComma !== undefined) return afterLastComma.toUpperCase();
  }
  const trailing = trimmed.match(/(?:^|\s+)([A-Za-z]{2})$/);
  const code = trailing?.[1]?.toUpperCase();
  return code !== undefined && POSTAL_JURISDICTION_CODES.has(code) ? code : undefined;
}

function hasTaxExemptInterestOrDividends(input: TaxReturnInput, includesSpouse: boolean): boolean {
  const includedInts = includesSpouse ? input.form1099Ints : input.form1099Ints.filter((f) => f.owner !== "spouse");
  if (includedInts.some((f) => f.box8TaxExemptInterestCents > 0)) return true;
  const includedDivs = includesSpouse ? input.form1099Divs : input.form1099Divs.filter((f) => f.owner !== "spouse");
  return includedDivs.some((f) => f.exemptInterestDividendsCents > 0);
}

function hasNonBorderSeFormIncome(input: TaxReturnInput, borderState: FilingStateCode, includesSpouse: boolean): boolean {
  const includedNecs = includesSpouse ? input.form1099Necs : input.form1099Necs.filter((f) => f.owner !== "spouse");
  if (includedNecs.some((f) => f.box1NonemployeeCompensationCents > 0 && normalizeStateCode(f.state) !== borderState)) return true;
  const includedKs = includesSpouse ? input.form1099Ks : input.form1099Ks.filter((f) => f.owner !== "spouse");
  if (includedKs.some((f) => !f.isPersonalOrNonBusiness && f.box1aGrossAmountCents > 0 && normalizeStateCode(f.state) !== borderState)) {
    return true;
  }
  const includedMiscs = includesSpouse ? input.form1099Miscs : input.form1099Miscs.filter((f) => miscOwner(f, input) !== "spouse");
  if (includedMiscs.some((f) => form1099MiscSeCents(f) > 0 && normalizeStateCode(f.state) !== borderState)) return true;
  const includedBusinesses = includesSpouse
    ? (input.scheduleCBusinesses ?? [])
    : (input.scheduleCBusinesses ?? []).filter((b) => b.owner !== "spouse");
  return includedBusinesses.some((b) => {
    if (computeScheduleCBusinessAmounts(b).netProfitCents === 0) return false;
    const cityState = scheduleCBusinessStateCode(b.businessCityStateZip);
    return cityState !== undefined && cityState !== borderState;
  });
}

function hasUnattributedScheduleCProfit(input: TaxReturnInput, borderState: FilingStateCode, includesSpouse: boolean): boolean {
  const expensesCents = input.scheduleCExpensesCents ?? 0;
  const primaryManual = input.scheduleCOwner === "primary" ? sumSafeCents([input.scheduleCNetProfitCents, -expensesCents]) : 0;
  const spouseManual = includesSpouse
    ? sumSafeCents([
        input.scheduleCOwner === "spouse" ? sumSafeCents([input.scheduleCNetProfitCents, -expensesCents]) : 0,
        input.spouseScheduleCNetProfitCents,
      ])
    : 0;
  if (primaryManual > 0 || spouseManual > 0) return true;
  const includedBusinesses = includesSpouse
    ? (input.scheduleCBusinesses ?? [])
    : (input.scheduleCBusinesses ?? []).filter((b) => b.owner !== "spouse");
  return includedBusinesses.some(
    (b) => scheduleCBusinessStateCode(b.businessCityStateZip) !== borderState && computeScheduleCBusinessAmounts(b).netProfitCents > 0,
  );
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
  if (doubleTaxedIncomeCents === undefined || doubleTaxedIncomeCents <= 0) return false;
  if (claimingRow.taxableIncomeCents < doubleTaxedIncomeCents) return false;
  if (!isWageOrBusinessOnlyIncome(input, federal)) return false;
  const borderState = otherRow.entry.state;
  const includesSpouse = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages;
  if (hasTaxExemptInterestOrDividends(input, includesSpouse)) return false;
  const includedW2s = includesSpouse ? input.w2s : input.w2s.filter((w2) => w2.owner !== "spouse");
  if (includedW2s.some((w2) => w2.box1WagesCents > 0 && normalizeStateCode(w2.state) !== borderState)) return false;
  if (hasNonBorderSeFormIncome(input, borderState, includesSpouse)) return false;
  const totalIncome = federal.totalIncomeCents ?? federal.agiCents;
  const math = makeLineMath(input.roundingMode);
  if (hasUnattributedScheduleCProfit(input, borderState, includesSpouse)) {
    const fullBorderSource =
      otherRow.entry.stateSourceIncomeCents !== undefined
        ? math.line(otherRow.entry.stateSourceIncomeCents) >= totalIncome
        : otherRow.entry.apportionmentRatio !== undefined && otherRow.entry.apportionmentRatio >= 1;
    if (!fullBorderSource) return false;
  }
  const borderWagesCents = math.line(
    sumSafeCents(includedW2s.filter((w2) => normalizeStateCode(w2.state) === borderState).map((w2) => w2.box1WagesCents)),
  );
  const federalScheduleCCents =
    federal.primarySeProfitCents !== undefined || federal.spouseSeProfitCents !== undefined
      ? sumSafeCents([federal.primarySeProfitCents ?? 0, federal.spouseSeProfitCents ?? 0])
      : math.line(combinedScheduleC(input));
  if (federalScheduleCCents < 0) return false;
  const evidencedCents = sumSafeCents([borderWagesCents, federalScheduleCCents]);
  const coversAllIncome = federal.totalIncomeCents !== undefined ? evidencedCents === totalIncome : evidencedCents >= totalIncome;
  return coversAllIncome && evidencedCents >= doubleTaxedIncomeCents;
}
