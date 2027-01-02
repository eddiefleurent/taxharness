import { isPrimaryAtLeastAge, isSpouseAtLeastAge } from "../../tax/core/index.js";
import { sumSafeCents } from "../../tax/core/money.js";
import type { StateResidency, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { orRegularExemptions, type StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import { orFieldsForYear, orFilingStatusForYear } from "./or-field-layout.js";
import { OR_40N_FIELDS, OR_40P_FIELDS } from "./pynr-or-fields.js";
import { apportionedCentsByRatio, apportionmentRatioOf, stateLineCents, wholeDollarDigits } from "./state-field-map-kit.js";
import { ptetPaymentExportAmounts } from "./state-ptet-export.js";

export { OR_40N_FIELDS, OR_40P_FIELDS };

type OrPyNrFields = Omit<typeof OR_40P_FIELDS, "kicker"> | Omit<typeof OR_40N_FIELDS, "kicker">;

function orExemptionFields(F: OrPyNrFields, c: ReturnType<typeof orRegularExemptions>) {
  return {
    [F.exemptionSelf]: c.self ? "1" : "0",
    [F.exemptionSpouse]: c.spouse ? "1" : "0",
    [F.exemptionDependents]: String(c.deps),
    [F.exemptionDisability]: "0",
    [F.exemptionTotal]: String(c.total),
  };
}
function orCheckboxes(F: OrPyNrFields, input: TaxReturnInputDraft, c: ReturnType<typeof orRegularExemptions>) {
  return {
    [F.age65PrimaryCheckbox]: isPrimaryAtLeastAge(input, 65),
    [F.blindPrimaryCheckbox]: input.primaryBlind === true,
    [F.age65SpouseCheckbox]: c.joint && isSpouseAtLeastAge(input, 65),
    [F.blindSpouseCheckbox]: c.joint && input.spouseBlind === true,
    [F.regularSelfCheckbox]: c.self,
    [F.regularSpouseCheckbox]: c.spouse,
    [F.claimableSelfCheckbox]: !c.self,
    [F.claimableSpouseCheckbox]: c.joint && !c.spouse,
  };
}
const w = wholeDollarDigits;
const lineOf = (s: StateReturnResult, n: string): number => stateLineCents(s, n) ?? 0;
const isoToUs = (iso?: string): string | undefined => (iso ? iso.split("-").reverse().join("/") : undefined);
function percentParts(ratio: number): [string, string] {
  const tenth = Math.round(Math.min(1, Math.max(0, ratio)) * 1000);
  return [String(Math.floor(tenth / 10)), String(tenth % 10)];
}
function orCommon(input: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult) {
  const ptet = ptetPaymentExportAmounts(s);
  const kicker = lineOf(s, s.formName === "Form OR-40-P" ? "56" : "57");
  const eitc = lineOf(s, "EITC");
  const kids = lineOf(s, "KIDS");
  const wfhdc = lineOf(s, "WFHDC");
  const otherRefundable = Math.max(0, sumSafeCents([ptet.nonPtetRefundableCents, -eitc, -kids, -kicker]));
  const nonPtetOther = wfhdc > 0 ? sumSafeCents([wfhdc, Math.max(0, otherRefundable - wfhdc)]) : otherRefundable;
  const refundableOther = sumSafeCents([nonPtetOther, ptet.ptetTotalCents]);
  const totalPayments = sumSafeCents([
    s.withholdingCents,
    s.localWithholdingCents ?? 0,
    s.estimatedPaymentsCents,
    eitc,
    kids,
    kicker,
    refundableOther,
  ]);
  const fedTaxSub = lineOf(s, "FED-SUB");
  const ss = r.federal.socialSecurityTaxableCents ?? 0;
  const ptetWarn =
    ptet.ptetTotalCents > 0
      ? [
          "OR_PTET_BUNDLED: Oregon pass-through entity tax credit is bundled on the other refundable credits line of this PDF export so total payments and balance reconcile to pre-PTET tax; verify Schedule OR-ASC-NP before filing.",
        ]
      : [];
  return { ...orRegularExemptions(input), ptet, kicker, eitc, kids, refundableOther, totalPayments, fedTaxSub, ss, ptetWarn };
}

function orFillIncomeColumns(
  put: (field: string, cents: number) => void,
  F: OrPyNrFields,
  s: StateReturnResult,
  agi: number,
  ss: number,
  ratio: number,
  income34F: number,
  income34S: number,
): { additionsFederal: number } {
  const additionsFederal = Math.max(0, stateLineCents(s, "30F") ?? 0);
  const incomeAfterAdditionsFederal = sumSafeCents([agi, additionsFederal]);
  const subtractionsFederal = Math.max(
    0,
    stateLineCents(s, "33F") ?? Math.max(0, sumSafeCents([incomeAfterAdditionsFederal, -ss, -income34F])),
  );
  const totalFedSubtractions = sumSafeCents([ss, subtractionsFederal]);
  const rawAdditionsOregon = apportionedCentsByRatio(additionsFederal, ratio);
  const rawSubtractionsOregon = apportionedCentsByRatio(totalFedSubtractions, ratio);
  let orAgi: number;
  let additionsOregon: number;
  let incomeAfterAdditionsOregon: number;
  let subtractionsOregon: number;
  if (income34S > 0) {
    incomeAfterAdditionsOregon = sumSafeCents([income34S, rawSubtractionsOregon]);
    additionsOregon = Math.min(rawAdditionsOregon, incomeAfterAdditionsOregon);
    orAgi = sumSafeCents([incomeAfterAdditionsOregon, -additionsOregon]);
    subtractionsOregon = rawSubtractionsOregon;
  } else {
    orAgi = apportionedCentsByRatio(Math.max(0, agi), ratio);
    additionsOregon = rawAdditionsOregon;
    incomeAfterAdditionsOregon = sumSafeCents([orAgi, additionsOregon]);
    subtractionsOregon = Math.max(rawSubtractionsOregon, incomeAfterAdditionsOregon);
  }
  put(F.wagesFederal, agi);
  put(F.wagesOregon, orAgi);
  put(F.totalIncomeFederal, agi);
  put(F.totalIncomeOregon, orAgi);
  put(F.incomeAfterAdjustmentsFederal, agi);
  put(F.incomeAfterAdjustmentsOregon, orAgi);
  put(F.additionsFederal, additionsFederal);
  put(F.additionsOregon, additionsOregon);
  put(F.incomeAfterAdditionsFederal, incomeAfterAdditionsFederal);
  put(F.incomeAfterAdditionsOregon, incomeAfterAdditionsOregon);
  put(F.socialSecuritySubtraction, ss);
  put(F.subtractionsFederal, subtractionsFederal);
  put(F.subtractionsOregon, subtractionsOregon);
  put(F.incomeAfterSubtractionsFederal, income34F);
  put(F.incomeAfterSubtractionsOregon, income34S);
  return { additionsFederal };
}

function orFillPayments(
  put: (field: string, cents: number) => void,
  F: OrPyNrFields,
  s: StateReturnResult,
  c: ReturnType<typeof orCommon>,
  kickerField?: string,
): void {
  put(F.taxMinusStandard, c.ptet.prePtetTaxCents);
  put(F.carryforwardCredits, 0);
  put(F.taxAfterCredits, c.ptet.prePtetTaxCents);
  if (kickerField) put(kickerField, c.kicker);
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
}

export function mapOr40PFields(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const { fields: F, kicker: kickerField } = orFieldsForYear(OR_40P_FIELDS, "kicker", input.taxYear);
  const c = orCommon(input, s, r);
  const ratio = apportionmentRatioOf(s, residency);
  const agi = r.federal.agiCents;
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
  const { additionsFederal } = orFillIncomeColumns(put, F, s, agi, c.ss, ratio, income34F, income34S);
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
  orFillPayments(put, F, s, c, kickerField);
  const additionsWarn =
    additionsFederal > 0
      ? [
          "OR_40P_ADDITIONS_PRORATED: Oregon column additions on Line 30S of this PDF export are prorated from worldwide additions on Line 30F using the Oregon apportionment ratio because the return input does not provide separate Oregon-sourced additions; verify Schedule OR-ASC-NP and Line 30S before filing.",
        ]
      : [];
  const filingStatus = orFilingStatusForYear("or_40p", input);
  return {
    ...filingStatus,
    text,
    checkboxes: { ...orCheckboxes(F, input, c), ...filingStatus.checkboxes },
    warnings: [
      "OR_40P_INCOME_AGGREGATED: Oregon income detail on Lines 7 through 19 of this PDF export is aggregated on Line 7 in each column so Lines 20, 29, 31, and 34 equal the engine amounts; verify the Federal/Oregon column sourcing detail before filing.",
      "OR_40P_DEDUCTION_BUNDLED: Oregon standard/itemized deductions on Line 38 of this PDF export bundle the engine deduction amount (net of the federal tax subtraction on Line 40) so Line 43 equals the engine worldwide taxable income; verify Schedule OR-A and Line 38 before filing.",
      ...additionsWarn,
      ...c.ptetWarn,
    ],
  };
}

export function mapOr40NFields(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const { fields: F, kicker: kickerField } = orFieldsForYear(OR_40N_FIELDS, "kicker", input.taxYear);
  const c = orCommon(input, s, r);
  const ratio = apportionmentRatioOf(s, residency);
  const agi = r.federal.agiCents;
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
  const { additionsFederal } = orFillIncomeColumns(put, F, s, agi, c.ss, ratio, income34F, income34S);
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
  orFillPayments(put, F, s, c, kickerField);
  const additionsWarn =
    additionsFederal > 0
      ? [
          "OR_40N_ADDITIONS_PRORATED: Oregon column additions on Line 30S of this PDF export are prorated from worldwide additions on Line 30F using the Oregon apportionment ratio because the return input does not provide separate Oregon-sourced additions; verify Schedule OR-ASC-NP and Line 30S before filing.",
        ]
      : [];
  const filingStatus = orFilingStatusForYear("or_40n", input);
  return {
    ...filingStatus,
    text,
    checkboxes: { ...orCheckboxes(F, input, c), ...filingStatus.checkboxes },
    warnings: [
      "OR_40N_INCOME_AGGREGATED: Oregon income detail on Lines 7 through 19 of this PDF export is aggregated on Line 7 in each column so Lines 20, 29, 31, and 34 equal the engine amounts; verify the Federal/Oregon column sourcing detail before filing.",
      "OR_40N_DEDUCTION_BUNDLED: Oregon standard/itemized deductions on Line 38 of this PDF export bundle the engine deduction amount (net of the federal tax subtraction on Line 40) so Line 42 (after multiplying by the Oregon percentage) plus Line 43 equals Line 44 and Line 36 minus Line 44 reconciles to Line 45; verify Schedule OR-A and Line 38 before filing.",
      ...additionsWarn,
      ...c.ptetWarn,
    ],
  };
}
