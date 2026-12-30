import { sumSafeCents } from "../../tax/core/money.js";
import type { StateResidency, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { MD_LARGE_SCHEDULE, mdExemptionBreakdown, mdLocalTaxRateDigits, type StateReturnResult } from "../../tax/states/client.js";
import { md502Checkboxes, md502ExemptionCheckboxes, mdUsesItemized } from "./state-checkbox-maps.js";
import {
  isoDateToMmDdYyyy,
  md502TaxSummary,
  ptetAddbackCentsOf,
  stateLineCents,
  wholeDollarDigits,
  wholeDollarPairs,
} from "./state-field-map-kit.js";
import { md502SuCodes, stateScheduleAttachments } from "./state-schedule-attachments.js";

export const MD_502_FIELDS = {
  partYearIndicator: "If you began or ended legal residence in Maryland in 2023 place a P in the box",
  residenceFrom: "Enter dates of Maryland Residence from MM/DD/YYYY",
  residenceTo: "Enter dates of Maryland Residence  beginning MM/DD/YYYY",
  physicalCounty: "Physical Maryland County",
  regularExemptionCount: "Text Field 15",
  regularExemptionAmount: "Enter A $",
  ageBlindExemptionCount: "B. Enter number exemptions checked B",
  ageBlindExemptionAmount: "Enter B $ ",
  dependentExemptionCount: "Text Field 16",
  dependentExemptionAmount: "Enter C $ ",
  totalExemptionCount: "Text Field 17",
  totalExemptionAmount: "D. Enter Dollar Amount Total Exemptions (Add A, B and C.) ",
  federalAgi: "Enter 1",
  wages: "Enter 1a",
  earnedIncome: "Enter 1b",
  capitalGain: "Enter 1c",
  pensions: "Enter 1dEnter 1d",
  muniInterestAddition: "Enter 2",
  otherAdditions: "Enter 5",
  additionsTotal: "Enter 6",
  additionsAndAgi: "Enter 7",
  taxableRefunds: "Enter 8",
  dependentCareSubtraction: "Enter 9",
  pensionExclusion: "Enter 10a",
  socialSecuritySubtraction: "Enter 11",
  nonresidenceIncome: "Enter 12",
  otherSubtractions: "Enter 13",
  twoIncomeSubtraction: "Enter 14",
  subtractionCode1: "Text Field 9",
  subtractionCode2: "Text Field 10",
  subtractionCode3: "Text Field 11",
  subtractionCode4: "Text Field 12",
  subtractionsTotal: "Enter 15",
  mdAgi: "Enter 16",
  federalItemized: "Enter 17a ",
  itemizedIncomeTaxes: "Enter 17a  2",
  itemizedPhaseout: "Enter 17a  3",
  deduction: "Enter 17",
  netIncome: "Enter 18",
  exemptions: "Enter 19 ",
  taxableIncome: "Enter 20",
  capitalGainSurtaxBase: "Enter 19",
  bracketTax: "Text Box 30",
  recapture: "Text Box 32",
  capitalGainSurtax: "Enter 17a  6",
  eitcNonrefundable: "Text Box 34",
  povertyCredit: "Text Box 36",
  otherCredits: "Text Box 38",
  totalCredits: "Text Box 40",
  stateTaxAfterCredits: "Text Box 42",
  localTaxRate: "Enter local tax rate",
  localTax: "Text Box 44",
  localEitc: "Text Box 46",
  localPovertyCredit: "Text Box 48",
  localOtherCredits: "Text Box 50",
  totalLocalCredits: "Text Box 52",
  localAfterCredits: "Text Box 54",
  totalTax: "Text Box 56",
  totalWithContributions: "Text Box 66",
  withholding: "Text Box 68",
  otherWithholding: "Text Box 114",
  estimatedPayments: "Text Box 70",
  eitcRefundable: "Text Box 72",
  refundableCredits: "Text Box 74",
  totalPayments: "Text Box 76",
  balanceDue: "Text Box 78",
  overpayment: "Text Box 80",
  refund: "Text Box 84",
  totalAmountDue: "Text Box 91",
} as const;

export const MD_502_2026_FIELD_OVERRIDES = {
  partYearIndicator: "If you began or ended legal residence in Maryland in 2023 place a P in the box.\rMILITARY: If you or  2",
  bracketTax: "Text Box 94",
  otherCredits: "Enter dollar amount Other income tax credits for individuals from Part AA, line 14 of Form 502CR",
} as const;

export const MD_502_2026_TOTAL_TAX_FIELD = "Text Box 95";

export const MD_502_2026_FIELDS = {
  ...MD_502_FIELDS,
  ...MD_502_2026_FIELD_OVERRIDES,
  totalMarylandTax: MD_502_2026_TOTAL_TAX_FIELD,
} as const;

export function md502SubtractionLines(s: StateReturnResult, r: TaxCalculationResult, residency?: StateResidency) {
  const line = (n: string): number => stateLineCents(s, n) ?? 0;
  const muniAdd = line("3");
  const otherAdd = ptetAddbackCentsOf(s);
  const additionsTotal = sumSafeCents([muniAdd, otherAdd]);
  const additionsAndAgi = sumSafeCents([r.federal.agiCents, additionsTotal]);
  const taxableRefunds = line("8");
  const dependentCare = line("9");
  const pension = line("10a");
  const socialSecurity = line("11");
  const twoIncome = line("14");
  const mdAgi = stateLineCents(s, "16") ?? Math.max(0, r.federal.agiCents);
  const subtractions15 = Math.max(0, sumSafeCents([additionsAndAgi, -mdAgi]));
  const remainingSubtractions = Math.max(
    0,
    sumSafeCents([subtractions15, -taxableRefunds, -dependentCare, -pension, -socialSecurity, -twoIncome]),
  );
  const form502Su = Math.max(0, sumSafeCents([line("502SU ab"), line("502SU hh")]));
  const otherSubtractions13 = residency?.residency === "part_year" ? Math.min(remainingSubtractions, form502Su) : remainingSubtractions;
  const nonresidenceIncome12 =
    residency?.residency === "part_year" ? Math.max(0, sumSafeCents([remainingSubtractions, -otherSubtractions13])) : 0;
  return {
    muniAdd,
    otherAdd,
    additionsTotal,
    additionsAndAgi,
    taxableRefunds,
    dependentCare,
    pension,
    socialSecurity,
    nonresidenceIncome12,
    otherSubtractions13,
    twoIncome,
    subtractions15,
    mdAgi,
  };
}

function md502ItemizedLines(s: StateReturnResult, r: TaxCalculationResult) {
  const federalCents = r.federal.scheduleA?.itemizedDeductionsCents;
  const grossCents = stateLineCents(s, "17 gross") ?? 0;
  if (federalCents === undefined || federalCents < grossCents) return undefined;
  const phaseoutCents = stateLineCents(s, "17c") ?? 0;
  const dollars = (cents: number) => Number(wholeDollarDigits(cents));
  const federal17a = dollars(federalCents);
  const line17 = dollars(sumSafeCents([grossCents, -phaseoutCents]));
  const rawPhaseout17c = dollars(phaseoutCents);
  const incomeTaxes17b = Math.max(0, federal17a - rawPhaseout17c - line17);
  const phaseout17c = federal17a - incomeTaxes17b - line17;
  return { federal17a: String(federal17a), incomeTaxes17b: String(incomeTaxes17b), phaseout17c: String(phaseout17c) };
}

export function mapMd502Fields(input: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult, residency?: StateResidency) {
  const is2026OrLater = input.taxYear >= 2026;
  const F: Record<keyof typeof MD_502_FIELDS, string> = is2026OrLater
    ? { ...MD_502_FIELDS, ...MD_502_2026_FIELD_OVERRIDES }
    : MD_502_FIELDS;
  const line = (n: string): number => stateLineCents(s, n) ?? 0;
  const m = md502SubtractionLines(s, r, residency);
  const t = md502TaxSummary(s);
  const eitcRefundable = line("44");
  const totalRefundable = Math.max(0, sumSafeCents([t.totalTax34, -s.totalTaxCents, s.refundableCreditsCents ?? 0]));
  const otherRefundable45 = Math.max(0, sumSafeCents([totalRefundable, -eitcRefundable]));
  const totalPayments46 = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0, s.estimatedPaymentsCents, totalRefundable]);
  const isPartYear = residency?.residency === "part_year";
  const usingItemized = mdUsesItemized(s, "17");
  const exemptions = mdExemptionBreakdown(input, r.federal.agiCents);
  const text = wholeDollarPairs([
    [F.regularExemptionAmount, exemptions.regularCents],
    [F.ageBlindExemptionAmount, exemptions.ageBlindCents],
    [F.dependentExemptionAmount, exemptions.dependentCents],
    [F.totalExemptionAmount, exemptions.totalCents],
    [F.federalAgi, r.federal.agiCents],
    [F.wages, r.federal.wagesCents],
    [F.earnedIncome, line("1b")],
    [F.capitalGain, r.federal.scheduleD.allowableCapitalGainLossCents],
    [F.pensions, r.federal.taxableIraAndPensionCents],
    ...(m.muniAdd > 0 ? ([[F.muniInterestAddition, m.muniAdd]] as const) : []),
    ...(m.otherAdd > 0 ? ([[F.otherAdditions, m.otherAdd]] as const) : []),
    [F.additionsTotal, m.additionsTotal],
    [F.additionsAndAgi, m.additionsAndAgi],
    ...(m.taxableRefunds > 0 ? ([[F.taxableRefunds, m.taxableRefunds]] as const) : []),
    ...(m.dependentCare > 0 ? ([[F.dependentCareSubtraction, m.dependentCare]] as const) : []),
    [F.pensionExclusion, m.pension],
    ...(m.socialSecurity > 0 ? ([[F.socialSecuritySubtraction, m.socialSecurity]] as const) : []),
    ...(isPartYear ? ([[F.nonresidenceIncome, m.nonresidenceIncome12]] as const) : []),
    [F.otherSubtractions, m.otherSubtractions13],
    ...(m.twoIncome > 0 ? ([[F.twoIncomeSubtraction, m.twoIncome]] as const) : []),
    [F.subtractionsTotal, m.subtractions15],
    [F.mdAgi, m.mdAgi],
    [F.deduction, line("17")],
    [F.netIncome, Math.max(0, sumSafeCents([m.mdAgi, -line("17")]))],
    [F.exemptions, line("19")],
    [F.taxableIncome, s.taxableIncomeCents],
    [F.bracketTax, t.bracket],
    [F.capitalGainSurtax, t.surtax],
    ...(is2026OrLater ? ([[MD_502_2026_TOTAL_TAX_FIELD, sumSafeCents([t.bracket, t.surtax])]] as const) : []),
    [F.eitcNonrefundable, t.eitcNonref],
    ...(t.statePoverty > 0 ? ([[F.povertyCredit, t.statePoverty]] as const) : []),
    ...(t.otherCredits24 > 0 ? ([[F.otherCredits, t.otherCredits24]] as const) : []),
    [F.totalCredits, t.totalCredits26],
    [F.stateTaxAfterCredits, t.stateAfter],
    [F.localTax, t.grossLocal],
    ...(t.localEitc > 0 ? ([[F.localEitc, t.localEitc]] as const) : []),
    ...(t.localPoverty > 0 ? ([[F.localPovertyCredit, t.localPoverty]] as const) : []),
    ...(t.localOstc > 0 ? ([[F.localOtherCredits, t.localOstc]] as const) : []),
    ...(t.totalLocalCredits > 0 ? ([[F.totalLocalCredits, t.totalLocalCredits]] as const) : []),
    [F.localAfterCredits, t.localAfter],
    [F.totalTax, t.totalTax34],
    [F.totalWithContributions, t.totalTax34],
    [F.withholding, sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0])],
    [F.estimatedPayments, s.estimatedPaymentsCents],
    [F.eitcRefundable, eitcRefundable],
    [F.refundableCredits, otherRefundable45],
    [F.totalPayments, totalPayments46],
    [F.balanceDue, s.amountOwedCents],
    [F.overpayment, Math.max(0, sumSafeCents([totalPayments46, -t.totalTax34]))],
    [F.refund, s.refundCents],
    [F.totalAmountDue, s.amountOwedCents],
  ]);
  text[F.regularExemptionCount] = String(exemptions.regularCount);
  text[F.ageBlindExemptionCount] = String(exemptions.ageBlindCount);
  text[F.dependentExemptionCount] = String(exemptions.dependentExemptions);
  text[F.totalExemptionCount] = String(exemptions.totalCount);
  if (input.mdCounty) text[F.physicalCounty] = input.mdCounty;
  const rate = mdLocalTaxRateDigits(input, s.taxableIncomeCents, MD_LARGE_SCHEDULE[input.filingStatus ?? "mfj"]);
  if (rate) text[F.localTaxRate] = rate;
  if (m.otherSubtractions13 > 0) {
    const codeFields = [F.subtractionCode1, F.subtractionCode2, F.subtractionCode3, F.subtractionCode4];
    md502SuCodes(s).forEach((code, index) => {
      const field = codeFields[index];
      if (field) text[field] = code;
    });
  }
  const warnings = stateScheduleAttachments(s, input).map((item) => `${item.code}: ${item.message}`);
  if (usingItemized) {
    const itemized = md502ItemizedLines(s, r);
    if (itemized) {
      text[F.federalItemized] = itemized.federal17a;
      text[F.itemizedIncomeTaxes] = itemized.incomeTaxes17b;
      text[F.itemizedPhaseout] = itemized.phaseout17c;
    } else {
      warnings.push(
        "MD_502_ITEMIZED_DETAIL_MISSING: Maryland uses itemized deductions but federal Schedule A detail does not support Form 502 lines 17a-17c; complete those lines before filing.",
      );
    }
  }
  if (isPartYear) {
    text[F.partYearIndicator] = "P";
    const fromDate = isoDateToMmDdYyyy(residency.startDate);
    const toDate = isoDateToMmDdYyyy(residency.endDate);
    if (fromDate) text[F.residenceFrom] = fromDate;
    if (toDate) text[F.residenceTo] = toDate;
    if (!fromDate || !toDate) {
      warnings.push(
        "MD_PART_YEAR_DATES_MISSING: Maryland part-year residency dates (startDate/endDate) are incomplete; enter the FROM and TO dates of Maryland residence on Form 502 before filing.",
      );
    }
  }
  return { text, checkboxes: { ...md502Checkboxes(input, usingItemized), ...md502ExemptionCheckboxes(input) }, warnings };
}
