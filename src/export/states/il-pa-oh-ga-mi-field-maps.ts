import { sumSafeCents } from "../../tax/core/money.js";
import type { StateResidency, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { computeFlatTaxCents, type StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import { mi1040FieldsForYear, mi1040TotalDueFieldForYear, miExemptionAmounts } from "./mi-year-amounts.js";
import { il1040Checkboxes } from "./state-checkbox-maps.js";
import {
  mapStandard,
  otherStateCreditCentsOf,
  ptetCreditAppliedCentsOf,
  ptetCreditTotalCentsOf,
  stateAdditionsCentsOf,
  stateLineCents,
  treasuryObligationCentsOf,
  wholeDollarDigits,
} from "./state-field-map-kit.js";
import { stateScheduleAttachments } from "./state-schedule-attachments.js";

export const IL_1040_FIELDS = {
  federalAgi: "Federally adjusted income",
  additions: "Other additions",
  totalIncome: "Total income",
  retirementSubtraction: "step3-5",
  refundSubtraction: "step3-6",
  otherSubtractions: "step3-7",
  totalSubtractions: "Total of your subtractions",
  baseIncome: "Illinois base income",
  personalExemption: "Exemption amount",
  seniorExemption: "65 or older exemption amount",
  blindExemption: "Legally blind exemption amount",
  dependentExemption: "Claiming dependents",
  exemptionAllowance: "Exemption allowance",
  netIncome: "Illinois net income from Schedule NR",
  taxOnNetIncome: "Multiply residency rate",
  incomeTax: "Income tax",
  otherStateCredit: "Income tax paid to another state",
  icrCredit: "Schedule ICR",
  educatorCredit: "Credit amount from Schedule 1299-C",
  totalCredits: "Total of your credits",
  taxAfterNonref: "Tax after nonrefundable credits",
  useTax: "Use tax",
  totalTax: "Total Tax",
  taxFromPageOne: "Total tax from Page 1",
  withholding: "Illinois Income Tax withheld",
  estimatedPayments: "Estimated payments",
  ptetCredit: "Pass-through entity tax credit",
  eitc: "Earned Income Tax Credit from Schedule IL-E/EIC",
  childCredit: "Child Tax credit from Sch.IL-EITC",
  totalPayments: "Total payments and refundable credit",
  overpaymentPre: "If Line 31 is greater",
  owedPre: "If Line 24 is greater",
  overpayment: "Overpayment amount",
  refund: "Refunded to you",
  amountOwed: "Amount you owe",
} as const;

export { GA_500_FIELDS, mapGa500Fields } from "./ga-500-field-map.js";
export { MI_1040_FIELDS } from "./mi-year-amounts.js";
export { mapOhIt1040Fields, OH_IT1040_FIELDS, ohBusinessSplitCents } from "./oh-field-map.js";
export { mapPa40Fields, PA_40_FIELDS } from "./pa-40-field-map.js";

type Draft = TaxReturnInputDraft;
type StateRes = StateReturnResult;
type Calc = TaxCalculationResult;
const line = (s: StateRes, n: string): number => stateLineCents(s, n) ?? 0;
const w = wholeDollarDigits;

export function mapIl1040Fields(input: Draft, s: StateRes, r: Calc, residency?: StateResidency): FormFieldValues {
  const F = IL_1040_FIELDS;
  const isNr = stateLineCents(s, "NR 51") !== undefined;
  const ostcCents = otherStateCreditCentsOf(s);
  const ptetAppliedCents = ptetCreditAppliedCentsOf(s);
  const ptetTotalCents = ptetCreditTotalCentsOf(s);
  const line4Cents = stateLineCents(s, "4");
  const additionsCents =
    line4Cents !== undefined
      ? Math.max(0, sumSafeCents([line4Cents, -r.federal.agiCents]))
      : sumSafeCents([
          stateLineCents(s, "2") ?? 0,
          stateLineCents(s, "3") ?? sumSafeCents([input.ilScheduleMOtherAdditionsCents ?? 0, stateAdditionsCentsOf(s)]),
        ]);
  const totalIncomeCents = line4Cents ?? sumSafeCents([r.federal.agiCents, additionsCents]);
  const retirementCents =
    stateLineCents(s, "5") ?? sumSafeCents([r.federal.socialSecurityTaxableCents ?? 0, r.federal.taxableIraAndPensionCents ?? 0]);
  const refundSubtractionCents = line(s, "6");
  const nrBase =
    stateLineCents(s, isNr ? "NR 47" : "9") ??
    (isNr ? stateLineCents(s, "NR 46") : undefined) ??
    Math.max(0, sumSafeCents([totalIncomeCents, -treasuryObligationCentsOf(input), -retirementCents]));
  const useTaxCents = line(s, "21");
  const nonrefCents = line(s, isNr ? "NR 18" : "18");
  const grossTaxCents =
    stateLineCents(s, isNr ? "IL 13" : "12") ??
    stateLineCents(s, "14") ??
    sumSafeCents([s.totalTaxCents, ptetAppliedCents, ostcCents, nonrefCents, -useTaxCents]);
  const totalCreditsCents = sumSafeCents([nonrefCents, ostcCents]);
  const taxAfterCreditsCents = sumSafeCents([grossTaxCents, -totalCreditsCents]);
  const nrTotalTax = sumSafeCents([taxAfterCreditsCents, useTaxCents]);
  const totalSubtractions = Math.max(0, sumSafeCents([totalIncomeCents, -nrBase]));
  const line31Cents = stateLineCents(s, "31");
  const paymentsCents =
    line31Cents !== undefined
      ? sumSafeCents([line31Cents, ptetTotalCents])
      : sumSafeCents([
          s.withholdingCents,
          s.localWithholdingCents ?? 0,
          s.estimatedPaymentsCents,
          s.refundableCreditsCents ?? 0,
          ptetAppliedCents,
        ]);
  const balanceCents = sumSafeCents([paymentsCents, -nrTotalTax]);
  const mapped = mapStandard(
    s,
    r,
    {
      agi: F.federalAgi,
      taxable: F.netIncome,
      tax: F.totalTax,
      withholding: F.withholding,
      estimated: F.estimatedPayments,
      totalPayments: F.totalPayments,
      refund: [F.overpayment, F.refund],
      owed: F.amountOwed,
    },
    [
      [F.additions, w(additionsCents)],
      [F.totalIncome, w(totalIncomeCents)],
      [F.retirementSubtraction, w(retirementCents)],
      ...(refundSubtractionCents > 0 ? ([[F.refundSubtraction, w(refundSubtractionCents)]] as const) : []),
      [F.otherSubtractions, w(Math.max(0, sumSafeCents([totalSubtractions, -retirementCents, -refundSubtractionCents])))],
      [F.totalSubtractions, w(totalSubtractions)],
      [F.baseIncome, w(nrBase)],
      [F.personalExemption, w(line(s, "10a"))],
      [F.seniorExemption, w(line(s, "10b"))],
      [F.blindExemption, w(line(s, "10c"))],
      [F.dependentExemption, w(line(s, "10d"))],
      [F.exemptionAllowance, w(stateLineCents(s, isNr ? "NR 49" : "10") ?? line(s, "10"))],
      [F.taxOnNetIncome, w(grossTaxCents)],
      [F.incomeTax, w(grossTaxCents)],
      [F.otherStateCredit, w(ostcCents)],
      [F.icrCredit, w(line(s, "16"))],
      [F.educatorCredit, w(line(s, "17"))],
      [F.totalCredits, w(totalCreditsCents)],
      [F.taxAfterNonref, w(taxAfterCreditsCents)],
      [F.useTax, w(useTaxCents)],
      [F.totalTax, w(nrTotalTax)],
      [F.taxFromPageOne, w(nrTotalTax)],
      ...(ptetTotalCents > 0 ? ([[F.ptetCredit, w(ptetTotalCents)]] as const) : []),
      [F.eitc, w(stateLineCents(s, isNr ? "IL-EIC 9" : "29") ?? line(s, "29"))],
      [F.childCredit, w(line(s, "30"))],
      [F.totalPayments, w(paymentsCents)],
      [F.overpaymentPre, w(Math.max(0, balanceCents))],
      [F.owedPre, w(Math.max(0, -balanceCents))],
    ],
  );
  mapped.checkboxes = il1040Checkboxes(input, residency);
  for (const item of stateScheduleAttachments(s, input)) mapped.warnings.push(`${item.code}: ${item.message}`);
  return mapped;
}

export function mapMi1040Fields(input: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult): FormFieldValues {
  const F = mi1040FieldsForYear(input.taxYear);
  const { count, exemptionCents, blindSpecialCount, specialCents, dependentFilerCents, allowanceCents, rateBps } =
    miExemptionAmounts(input);
  const seAddbackCents = line(s, "1a");
  const ptetTotalCents = ptetCreditTotalCentsOf(s);
  const additionsCents = sumSafeCents([seAddbackCents, stateAdditionsCentsOf(s)]);
  const totalIncomeCents = sumSafeCents([r.federal.agiCents, additionsCents]);
  const rawIncomeSubjectCents = sumSafeCents([s.taxableIncomeCents, allowanceCents]);
  const residentSubtractionCents = stateLineCents(s, "2");
  const incomeSubjectCents =
    s.taxableIncomeCents > 0
      ? rawIncomeSubjectCents
      : residentSubtractionCents === undefined
        ? Math.min(Math.max(0, totalIncomeCents), rawIncomeSubjectCents)
        : Math.max(0, sumSafeCents([totalIncomeCents, allowanceCents, -residentSubtractionCents]));
  const grossTaxCents = computeFlatTaxCents(s.taxableIncomeCents, rateBps, r.federal.roundingMode);
  const totalRefundableCents = sumSafeCents([grossTaxCents, -s.totalTaxCents, s.refundableCreditsCents ?? 0]);
  const eitcCents = Math.max(0, sumSafeCents([totalRefundableCents, -ptetTotalCents]));
  const mapped = mapStandard(
    s,
    r,
    {
      agi: F.federalAgi,
      taxable: F.taxableIncome,
      tax: F.totalTaxLiability,
      withholding: F.withholding,
      estimated: F.estimatedPayments,
      totalPayments: F.totalPayments,
      refund: [F.overpayment, F.refund],
      owed: F.amountOwed,
    },
    [
      [F.exemptionCount, String(count)],
      [F.exemptionAmount, w(exemptionCents)],
      [F.specialExemption, w(specialCents)],
      ...(dependentFilerCents > 0 ? ([[F.dependentFilerExemption, w(dependentFilerCents)]] as const) : []),
      [F.exemptionTotal, w(allowanceCents)],
      [F.additions, w(additionsCents)],
      [F.totalIncome, w(totalIncomeCents)],
      [F.subtractions, w(Math.max(0, sumSafeCents([totalIncomeCents, -incomeSubjectCents])))],
      [F.incomeSubjectToTax, w(incomeSubjectCents)],
      [F.exemptionAllowance, w(allowanceCents)],
      [F.tax, w(grossTaxCents)],
      [F.taxAfterCredits, w(grossTaxCents)],
      [F.totalTaxLiability, w(grossTaxCents)],
      [F.federalEitc, w(r.federal.earnedIncomeCreditCents ?? 0)],
      [F.michiganEitc, w(eitcCents)],
      ...(ptetTotalCents > 0 ? ([[F.ptetCredit, w(ptetTotalCents)]] as const) : []),
      [F.totalPayments, w(sumSafeCents([s.withholdingCents, s.estimatedPaymentsCents, eitcCents, ptetTotalCents]))],
    ],
  );
  mapped.checkboxes = {
    [F.singleCheckbox]: input.filingStatus === "single" || input.filingStatus === "hoh" || input.qualifyingSurvivingSpouse === true,
    [F.jointCheckbox]: input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true,
    [F.separateCheckbox]: input.filingStatus === "mfs",
    [F.residentCheckbox]: true,
    [F.dependentCheckbox]: dependentFilerCents > 0,
  };
  mapped.text[F.specialExemptionCount] = String(blindSpecialCount);
  if (input.taxYear === 2026) mapped.text[mi1040TotalDueFieldForYear(input.taxYear)] = w(s.amountOwedCents);
  return mapped;
}
