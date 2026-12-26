import { isPrimaryAtLeastAge, isSpouseAtLeastAge } from "../../tax/core/index.js";
import { sumSafeCents } from "../../tax/core/money.js";
import type { StateResidency, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { orFederalTaxSubtractionCents, orRegularExemptions, type StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import { apportionedCentsByRatio, apportionmentRatioOf, stateLineCents, wholeDollarDigits } from "./state-field-map-kit.js";
import { orFilingStatusRadios } from "./state-radio-maps.js";

export const OR_40P_FIELDS = {
  exemptionSelf: "or-40-p2-6",
  exemptionSpouse: "or-40-p2-10",
  exemptionDependents: "or-40-p2-36",
  exemptionDisability: "or-40-p2-37",
  exemptionTotal: "or-40-p3-1",
  residentFrom: "or-40-p1-13",
  residentTo: "or-40-p1-14",
  wagesFederal: "or-40-p3-2",
  wagesOregon: "or-40-p3-3",
  totalIncomeFederal: "or-40-p4-11",
  totalIncomeOregon: "or-40-p4-12",
  adjustmentsFederal: "or-40-p5-11",
  adjustmentsOregon: "or-40-p5-12",
  incomeAfterAdjustmentsFederal: "or-40-p5-13",
  incomeAfterAdjustmentsOregon: "or-40-p5-14",
  additionsFederal: "or-40-p5-15",
  incomeAfterAdditionsFederal: "or-40-p6-1",
  incomeAfterAdditionsOregon: "or-40-p6-2",
  socialSecuritySubtraction: "or-40-p6-3",
  subtractionsFederal: "or-40-p6-4",
  subtractionsOregon: "or-40-p6-5",
  incomeAfterSubtractionsFederal: "or-40-p6-6",
  incomeAfterSubtractionsOregon: "or-40-p6-7",
  oregonPercentageWhole: "or-40-p6-8",
  oregonPercentageDigit: "or-40-p6-9",
  amountFrom34F: "or-40-p6-10",
  itemizedDeduction: "or-40-p6-11",
  standardDeduction: "or-40-p6-12",
  largerDeduction: "or-40-p6-17",
  federalTaxSubtraction: "or-40-p6-18",
  modifications: "or-40-p7-1",
  deductionsTotal: "or-40-p7-2",
  taxableIncome: "or-40-p7-3",
  taxWorldwide: "or-40-p7-4",
  taxApportioned: "or-40-p7-9",
  installmentInterest: "or-40-p7-10",
  recaptures: "or-40-p7-11",
  additionsToTax: "or-40-p7-12",
  taxBeforeCredits: "or-40-p7-13",
  exemptionCredit: "or-40-p7-14",
  standardCredits: "or-40-p7-15",
  totalStandardCredits: "or-40-p7-16",
  taxMinusStandard: "or-40-p7-17",
  carryforwardCredits: "or-40-p9-1",
  taxAfterCredits: "or-40-p9-2",
  kicker: "or-40-p9-3",
  withholding: "or-40-p9-4",
  priorYearApplied: "or-40-p9-5",
  estimatedPayments: "or-40-p9-6",
  k1Estimated: "or-40-p9-7",
  eitc: "or-40-p9-8",
  kidsCredit: "or-40-p9-9",
  otherRefundable: "or-40-p9-10",
  totalPayments: "or-40-p9-11",
  overpayment: "or-40-p9-12",
  netTax: "or-40-p9-13",
  penaltyInterest: "or-40-n-p9-1",
  underpaymentInterest: "or-40-n-p9-2",
  totalPenaltyInterest: "or-40-n-p9-5",
  amountOwed: "or-40-n-p9-6",
  refund: "or-40-n-p9-7",
  appliedNextYear: "or-40-n-p9-8",
  donations: "or-40-n-p9-9",
  educationDeposits: "or-40-n-p9-10",
  refundTotal: "or-40-n-p9-11",
  netRefund: "or-40-n-p9-12",
  age65PrimaryCheckbox: "or-40-p6-13",
  blindPrimaryCheckbox: "or-40-p6-14",
  age65SpouseCheckbox: "or-40-p6-15",
  blindSpouseCheckbox: "or-40-p6-16",
  regularSelfCheckbox: "or-40-p2-7",
  claimableSelfCheckbox: "or-40-p2-9",
  regularSpouseCheckbox: "or-40-p2-11",
  claimableSpouseCheckbox: "or-40-p2-13",
} as const;

export const OR_40N_FIELDS = {
  exemptionSelf: "or-40-n-p2-1",
  exemptionSpouse: "or-40-n-p2-5",
  exemptionDependents: "or-40-n-p2-31",
  exemptionDisability: "or-40-n-p2-32",
  exemptionTotal: "or-40-n-p2-33",
  wagesFederal: "or-40-n-p3-1",
  wagesOregon: "or-40-n-p3-2",
  totalIncomeFederal: "or-40-n-p4-9",
  totalIncomeOregon: "or-40-n-p4-10",
  adjustmentsFederal: "or-40-n-p5-9",
  adjustmentsOregon: "or-40-n-p5-10",
  incomeAfterAdjustmentsFederal: "or-40-n-p5-11",
  incomeAfterAdjustmentsOregon: "or-40-n-p5-12",
  additionsFederal: "or-40-n-p5-13",
  additionsOregon: "or-40-n-p5-14",
  incomeAfterAdditionsFederal: "or-40-n-p5-15",
  incomeAfterAdditionsOregon: "or-40-n-p5-16",
  socialSecuritySubtraction: "or-40-n-p6-1",
  subtractionsFederal: "or-40-n-p6-2",
  subtractionsOregon: "or-40-n-p6-3",
  incomeAfterSubtractionsFederal: "or-40-n-p6-4",
  incomeAfterSubtractionsOregon: "or-40-n-p6-5",
  oregonPercentageWhole: "or-40-n-p6-6",
  oregonPercentageDigit: "or-40-n-p6-7",
  amountFrom34S: "or-40-n-p6-8",
  itemizedDeduction: "or-40-n-p6-9",
  standardDeduction: "or-40-n-p6-10",
  largerDeduction: "or-40-n-p6-15",
  federalTaxSubtraction: "or-40-n-p6-16",
  modifications: "or-40-n-p6-17",
  deductionsTimesPercentage: "or-40-n-p6-18",
  modificationsNotMultiplied: "or-40-n-p7-1",
  totalDeductionsModifications: "or-40-n-p7-2",
  taxableIncome: "or-40-n-p7-3",
  tax: "or-40-n-p7-4",
  installmentInterest: "or-40-n-p7-8",
  recaptures: "or-40-n-p7-9",
  additionsToTax: "or-40-n-p7-10",
  taxBeforeCredits: "or-40-n-p7-11",
  exemptionCredit: "or-40-n-p7-12",
  standardCredits: "or-40-n-p7-13",
  totalStandardCredits: "or-40-n-p7-14",
  taxMinusStandard: "or-40-n-p7-15",
  carryforwardCredits: "or-40-n-p7-16",
  taxAfterCredits: "or-40-n-p8-1",
  kicker: "or-40-n-p8-2",
  withholding: "or-40-n-p8-3",
  priorYearApplied: "or-40-n-p8-4",
  estimatedPayments: "or-40-n-p8-5",
  k1Estimated: "or-40-n-p8-6",
  eitc: "or-40-n-p8-8",
  kidsCredit: "or-40-n-p8-7",
  otherRefundable: "or-40-n-p8-10",
  totalPayments: "or-40-n-p8-11",
  overpayment: "or-40-n-p8-12",
  netTax: "or-40-n-p8-13",
  penaltyInterest: "or-40-n-p8-14",
  underpaymentInterest: "or-40-n-p9-1",
  totalPenaltyInterest: "or-40-n-p9-4",
  amountOwed: "or-40-n-p9-5",
  refund: "or-40-n-p9-6",
  appliedNextYear: "or-40-n-p9-7",
  donations: "or-40-n-p9-8",
  educationDeposits: "or-40-n-p9-9",
  refundTotal: "or-40-n-p9-10",
  netRefund: "or-40-n-p9-11",
  age65PrimaryCheckbox: "or-40-n-p6-11",
  blindPrimaryCheckbox: "or-40-n-p6-12",
  age65SpouseCheckbox: "or-40-n-p6-13",
  blindSpouseCheckbox: "or-40-n-p6-14",
  regularSelfCheckbox: "or-40-n-p2-2",
  claimableSelfCheckbox: "or-40-n-p2-4",
  regularSpouseCheckbox: "or-40-n-p2-6",
  claimableSpouseCheckbox: "or-40-n-p2-8",
} as const;

function orExemptionFields(F: typeof OR_40P_FIELDS | typeof OR_40N_FIELDS, c: ReturnType<typeof orRegularExemptions>) {
  return {
    [F.exemptionSelf]: c.self ? "1" : "0",
    [F.exemptionSpouse]: c.spouse ? "1" : "0",
    [F.exemptionDependents]: String(c.deps),
    [F.exemptionDisability]: "0",
    [F.exemptionTotal]: String(c.total),
  };
}
const w = wholeDollarDigits;
const lineOf = (s: StateReturnResult, n: string): number => stateLineCents(s, n) ?? 0;
const isoToUs = (iso?: string): string | undefined => (iso ? iso.split("-").reverse().join("/") : undefined);
function percentParts(ratio: number): [string, string] {
  const tenth = Math.round(Math.min(1, Math.max(0, ratio)) * 1000);
  return [String(Math.floor(tenth / 10)), String(tenth % 10)];
}
function federalTaxSubtraction(input: TaxReturnInputDraft, r: TaxCalculationResult): number {
  const cap = orFederalTaxSubtractionCents(r.federal.agiCents, input.taxYear ?? 2025, input.filingStatus ?? "single");
  const engineFederalTax = Math.max(0, sumSafeCents([r.federal.totalTaxCents, -r.federal.seTaxCents]));
  return Math.min(engineFederalTax, cap);
}
function orCommon(input: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult) {
  const kicker = lineOf(s, s.formName === "Form OR-40-P" ? "56" : "57");
  const eitc = lineOf(s, "EITC");
  const kids = lineOf(s, "KIDS");
  const wfhdc = lineOf(s, "WFHDC");
  const otherRefundable = Math.max(0, sumSafeCents([s.refundableCreditsCents ?? 0, -eitc, -kids, -kicker]));
  const refundableOther = wfhdc > 0 ? sumSafeCents([wfhdc, Math.max(0, otherRefundable - wfhdc)]) : otherRefundable;
  const totalPayments = sumSafeCents([
    s.withholdingCents,
    s.localWithholdingCents ?? 0,
    s.estimatedPaymentsCents,
    eitc,
    kids,
    kicker,
    refundableOther,
  ]);
  const fedTaxSub = federalTaxSubtraction(input, r);
  const ss = r.federal.socialSecurityTaxableCents ?? 0;
  return { ...orRegularExemptions(input), kicker, eitc, kids, refundableOther, totalPayments, fedTaxSub, ss };
}

export function mapOr40PFields(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const F = OR_40P_FIELDS;
  const c = orCommon(input, s, r);
  const ratio = apportionmentRatioOf(s, residency);
  const agi = r.federal.agiCents;
  const orAgi = apportionedCentsByRatio(agi, ratio);
  const income34F = stateLineCents(s, "34F") ?? Math.max(0, sumSafeCents([agi, -c.ss]));
  const income34S = apportionedCentsByRatio(income34F, ratio);
  const taxableWorldwide = stateLineCents(s, "43") ?? s.taxableIncomeCents;
  const taxWorldwide = lineOf(s, "44");
  const taxApportioned = stateLineCents(s, "45") ?? s.totalTaxCents;
  const exemptionProrated = lineOf(s, "51");
  const standardPlug = Math.max(0, sumSafeCents([income34F, -taxableWorldwide, -c.fedTaxSub]));
  const [pctWhole, pctDigit] = percentParts(ratio);
  const text: Record<string, string> = orExemptionFields(F, c);
  const put = (field: string, cents: number): void => {
    text[field] = w(cents);
  };
  const from = isoToUs(residency?.startDate);
  const to = isoToUs(residency?.endDate);
  if (from) text[F.residentFrom] = from;
  if (to) text[F.residentTo] = to;
  put(F.wagesFederal, agi);
  put(F.wagesOregon, orAgi);
  put(F.totalIncomeFederal, agi);
  put(F.totalIncomeOregon, orAgi);
  put(F.incomeAfterAdjustmentsFederal, agi);
  put(F.incomeAfterAdjustmentsOregon, orAgi);
  put(F.additionsFederal, 0);
  put(F.incomeAfterAdditionsFederal, agi);
  put(F.incomeAfterAdditionsOregon, orAgi);
  put(F.socialSecuritySubtraction, c.ss);
  put(F.subtractionsFederal, Math.max(0, sumSafeCents([agi, -c.ss, -income34F])));
  put(F.subtractionsOregon, Math.max(0, sumSafeCents([orAgi, -income34S])));
  put(F.incomeAfterSubtractionsFederal, income34F);
  put(F.incomeAfterSubtractionsOregon, income34S);
  text[F.oregonPercentageWhole] = pctWhole;
  text[F.oregonPercentageDigit] = pctDigit;
  put(F.amountFrom34F, income34F);
  put(F.itemizedDeduction, 0);
  put(F.standardDeduction, standardPlug);
  put(F.largerDeduction, standardPlug);
  put(F.federalTaxSubtraction, c.fedTaxSub);
  put(F.modifications, 0);
  put(F.deductionsTotal, sumSafeCents([standardPlug, c.fedTaxSub]));
  put(F.taxableIncome, taxableWorldwide);
  put(F.taxWorldwide, taxWorldwide);
  put(F.taxApportioned, taxApportioned);
  for (const f of [F.installmentInterest, F.recaptures, F.additionsToTax]) put(f, 0);
  put(F.taxBeforeCredits, taxApportioned);
  put(F.exemptionCredit, exemptionProrated);
  put(F.standardCredits, 0);
  put(F.totalStandardCredits, exemptionProrated);
  put(F.taxMinusStandard, s.totalTaxCents);
  put(F.carryforwardCredits, 0);
  put(F.taxAfterCredits, s.totalTaxCents);
  put(F.kicker, c.kicker);
  put(F.withholding, sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]));
  put(F.priorYearApplied, 0);
  put(F.estimatedPayments, s.estimatedPaymentsCents);
  put(F.k1Estimated, 0);
  put(F.eitc, c.eitc);
  put(F.kidsCredit, c.kids);
  put(F.otherRefundable, c.refundableOther);
  put(F.totalPayments, c.totalPayments);
  put(F.overpayment, s.refundCents);
  put(F.netTax, s.amountOwedCents);
  for (const f of [F.penaltyInterest, F.underpaymentInterest, F.totalPenaltyInterest]) put(f, 0);
  put(F.amountOwed, s.amountOwedCents);
  put(F.refund, s.refundCents);
  for (const f of [F.appliedNextYear, F.donations, F.educationDeposits, F.refundTotal]) put(f, 0);
  put(F.netRefund, s.refundCents);
  return {
    text,
    checkboxes: {
      [F.age65PrimaryCheckbox]: isPrimaryAtLeastAge(input, 65),
      [F.blindPrimaryCheckbox]: input.primaryBlind === true,
      [F.age65SpouseCheckbox]: c.joint && isSpouseAtLeastAge(input, 65),
      [F.blindSpouseCheckbox]: c.joint && input.spouseBlind === true,
      [F.regularSelfCheckbox]: c.self,
      [F.regularSpouseCheckbox]: c.spouse,
      [F.claimableSelfCheckbox]: !c.self,
      [F.claimableSpouseCheckbox]: c.joint && !c.spouse,
    },
    radios: orFilingStatusRadios("or-40_p2_1", input),
    warnings: [
      "OR_40P_INCOME_AGGREGATED: Oregon income detail on Lines 7 through 19 of this PDF export is aggregated on Line 7 in each column so Lines 20, 29, 31, and 34 equal the engine amounts; verify the Federal/Oregon column sourcing detail before filing.",
      "OR_40P_DEDUCTION_BUNDLED: Oregon standard/itemized deductions on Line 38 of this PDF export bundle the engine deduction amount (net of the federal tax subtraction on Line 40) so Line 43 equals the engine worldwide taxable income; verify Schedule OR-A and Line 38 before filing.",
    ],
  };
}

export function mapOr40NFields(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const F = OR_40N_FIELDS;
  const c = orCommon(input, s, r);
  const ratio = apportionmentRatioOf(s, residency);
  const agi = r.federal.agiCents;
  const orAgi = apportionedCentsByRatio(agi, ratio);
  const income34F = stateLineCents(s, "34F") ?? Math.max(0, sumSafeCents([agi, -c.ss]));
  const income34S = stateLineCents(s, "34S") ?? apportionedCentsByRatio(income34F, ratio);
  const proratedDeductions = lineOf(s, "42");
  const standardWorldwide = Math.max(
    0,
    sumSafeCents([
      proratedDeductions > 0 && ratio > 0 ? Math.round(proratedDeductions / ratio) : sumSafeCents([c.fedTaxSub, 0]),
      -c.fedTaxSub,
    ]),
  );
  const [pctWhole, pctDigit] = percentParts(ratio);
  const text: Record<string, string> = orExemptionFields(F, c);
  const put = (field: string, cents: number): void => {
    text[field] = w(cents);
  };
  put(F.wagesFederal, agi);
  put(F.wagesOregon, orAgi);
  put(F.totalIncomeFederal, agi);
  put(F.totalIncomeOregon, orAgi);
  put(F.incomeAfterAdjustmentsFederal, agi);
  put(F.incomeAfterAdjustmentsOregon, orAgi);
  put(F.additionsFederal, 0);
  put(F.additionsOregon, 0);
  put(F.incomeAfterAdditionsFederal, agi);
  put(F.incomeAfterAdditionsOregon, orAgi);
  put(F.socialSecuritySubtraction, c.ss);
  put(F.subtractionsFederal, Math.max(0, sumSafeCents([agi, -c.ss, -income34F])));
  put(F.subtractionsOregon, Math.max(0, sumSafeCents([orAgi, -income34S])));
  put(F.incomeAfterSubtractionsFederal, income34F);
  put(F.incomeAfterSubtractionsOregon, income34S);
  text[F.oregonPercentageWhole] = pctWhole;
  text[F.oregonPercentageDigit] = pctDigit;
  put(F.amountFrom34S, income34S);
  put(F.itemizedDeduction, 0);
  put(F.standardDeduction, standardWorldwide);
  put(F.largerDeduction, standardWorldwide);
  put(F.federalTaxSubtraction, c.fedTaxSub);
  put(F.modifications, 0);
  put(F.deductionsTimesPercentage, proratedDeductions);
  put(F.modificationsNotMultiplied, 0);
  put(F.totalDeductionsModifications, proratedDeductions);
  put(F.taxableIncome, s.taxableIncomeCents);
  put(F.tax, lineOf(s, "46"));
  for (const f of [F.installmentInterest, F.recaptures, F.additionsToTax]) put(f, 0);
  put(F.taxBeforeCredits, lineOf(s, "46"));
  put(F.exemptionCredit, lineOf(s, "52"));
  put(F.standardCredits, 0);
  put(F.totalStandardCredits, lineOf(s, "52"));
  put(F.taxMinusStandard, s.totalTaxCents);
  put(F.carryforwardCredits, 0);
  put(F.taxAfterCredits, s.totalTaxCents);
  put(F.kicker, c.kicker);
  put(F.withholding, sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]));
  put(F.priorYearApplied, 0);
  put(F.estimatedPayments, s.estimatedPaymentsCents);
  put(F.k1Estimated, 0);
  put(F.eitc, c.eitc);
  put(F.kidsCredit, c.kids);
  put(F.otherRefundable, c.refundableOther);
  put(F.totalPayments, c.totalPayments);
  put(F.overpayment, s.refundCents);
  put(F.netTax, s.amountOwedCents);
  for (const f of [F.penaltyInterest, F.underpaymentInterest, F.totalPenaltyInterest]) put(f, 0);
  put(F.amountOwed, s.amountOwedCents);
  put(F.refund, s.refundCents);
  for (const f of [F.appliedNextYear, F.donations, F.educationDeposits, F.refundTotal]) put(f, 0);
  put(F.netRefund, s.refundCents);
  return {
    text,
    checkboxes: {
      [F.age65PrimaryCheckbox]: isPrimaryAtLeastAge(input, 65),
      [F.blindPrimaryCheckbox]: input.primaryBlind === true,
      [F.age65SpouseCheckbox]: c.joint && isSpouseAtLeastAge(input, 65),
      [F.blindSpouseCheckbox]: c.joint && input.spouseBlind === true,
      [F.regularSelfCheckbox]: c.self,
      [F.regularSpouseCheckbox]: c.spouse,
      [F.claimableSelfCheckbox]: !c.self,
      [F.claimableSpouseCheckbox]: c.joint && !c.spouse,
    },
    radios: orFilingStatusRadios("or-40_n_p1_35", input),
    warnings: [
      "OR_40N_INCOME_AGGREGATED: Oregon income detail on Lines 7 through 19 of this PDF export is aggregated on Line 7 in each column so Lines 20, 29, 31, and 34 equal the engine amounts; verify the Federal/Oregon column sourcing detail before filing.",
      "OR_40N_DEDUCTION_BUNDLED: Oregon standard/itemized deductions on Line 38 of this PDF export bundle the engine deduction amount (net of the federal tax subtraction on Line 40) so Line 42 (after multiplying by the Oregon percentage) plus Line 43 equals Line 44 and Line 36 minus Line 44 reconciles to Line 45; verify Schedule OR-A and Line 38 before filing.",
    ],
  };
}
