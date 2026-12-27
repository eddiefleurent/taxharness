import { sumSafeCents } from "../../tax/core/money.js";
import type { StateResidency, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { computeFlatTaxCents, type StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import { MI_1040_FIELDS, miExemptionAmounts } from "./mi-year-amounts.js";
import { il1040Checkboxes, pa40Checkboxes } from "./state-checkbox-maps.js";
import {
  mapStandard,
  otherStateCreditCentsOf,
  ptetCreditAppliedCentsOf,
  ptetCreditTotalCentsOf,
  ptetExclusionCentsOf,
  stateAdditionsCentsOf,
  stateLineCents,
  statePaymentsTotal,
  treasuryObligationCentsOf,
  wholeDollarDigits,
} from "./state-field-map-kit.js";

export const IL_1040_FIELDS = {
  federalAgi: "Federally adjusted income",
  additions: "Other additions",
  totalIncome: "Total income",
  retirementSubtraction: "step3-5",
  otherSubtractions: "step3-7",
  totalSubtractions: "Total of your subtractions",
  baseIncome: "Illinois base income",
  exemptionAllowance: "Exemption allowance",
  netIncome: "Illinois net income from Schedule NR",
  incomeTax: "Income tax",
  totalCredits: "Total of your credits",
  taxAfterNonref: "Tax after nonrefundable credits",
  useTax: "Use tax",
  totalTax: "Total Tax",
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

export const PA_40_FIELDS = {
  grossCompensation: "1a. Gross Compensation",
  netCompensation: "1c. Net Compensation",
  interest: "2. Interest Income",
  dividends: "3. Dividend  and Capital Gains Distributions Income",
  business: "4. Net Income or Loss from the Operation of a Business, etc",
  gains: "5. Net Gain or Loss from Sale, etc. of Property",
  rents: "6. Net Income or Loss from Rents, etc",
  totalTaxable: "9. Total PA Taxable Income",
  adjustedTaxable: "11. Adjusted PA Taxable Income",
  taxLiability: "12. PA Tax Liability. Multiply Line 11 by 3.07%",
  withholding: "13. Total PA Tax Withheld",
  estimatedPayments: "15. Estimated Installment Payments",
  totalEstimated: "18.Total Estimated Payments and Credits",
  residentCredit: "22. Resident Credit",
  otherCredits: "23.Total Other Credits",
  totalPayments: "24. Total Payments and Credits",
  useTax: "25. USE TAX",
  taxDue: "26. TAX DUE",
  totalDue: "28. TOTAL PAYMENT",
  overpayment: "29. OVERPAYMENT",
  refund: "30. Refund",
} as const;

export const GA_500_FIELDS = {
  residencyStatus: "L4_RESIDENCY_STATUS",
  filingStatus: "L5_FILING_STATUS",
  dependentsA: "L7A",
  dependentsC: "L7C",
  federalAgi: "L8",
  adjustments: "L9",
  gaAgi: "L10",
  standardDeduction: "L11",
  itemizedDeduction: "L12C",
  incomeAfterDeduction: "L13",
  dependentCount14: "L14_7C",
  dependentExemption: "L14",
  incomeBeforeCredits: "L15A",
  taxableIncome: "L15C",
  tax: "L16",
  totalCredits: "L22",
  balanceAfterCredits: "L23",
  withholding: "L24",
  estimatedPayments: "L26",
  totalPrepayments: "L28",
  balanceDue: "L29",
  overpayment: "L30",
} as const;

export { MI_1040_FIELDS } from "./mi-year-amounts.js";
export { mapOhIt1040Fields, OH_IT1040_FIELDS, ohBusinessSplitCents } from "./oh-field-map.js";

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
      [F.otherSubtractions, w(Math.max(0, sumSafeCents([totalSubtractions, -retirementCents])))],
      [F.totalSubtractions, w(totalSubtractions)],
      [F.baseIncome, w(nrBase)],
      [F.exemptionAllowance, w(stateLineCents(s, isNr ? "NR 49" : "10") ?? line(s, "10"))],
      [F.incomeTax, w(grossTaxCents)],
      [F.totalCredits, w(totalCreditsCents)],
      [F.taxAfterNonref, w(taxAfterCreditsCents)],
      [F.useTax, w(useTaxCents)],
      [F.totalTax, w(nrTotalTax)],
      ...(ptetTotalCents > 0 ? ([[F.ptetCredit, w(ptetTotalCents)]] as const) : []),
      [F.eitc, w(stateLineCents(s, isNr ? "IL-EIC 9" : "29") ?? line(s, "29"))],
      [F.childCredit, w(line(s, "30"))],
      [F.totalPayments, w(paymentsCents)],
      [F.overpaymentPre, w(Math.max(0, balanceCents))],
      [F.owedPre, w(Math.max(0, -balanceCents))],
    ],
  );
  mapped.checkboxes = il1040Checkboxes(input, residency);
  const refundSubtractionCents = line(s, "6");
  if (refundSubtractionCents > 0) {
    mapped.warnings.push(
      `IL_REFUND_SUBTRACTION_LINE6: The Illinois income tax refund subtraction of $${w(refundSubtractionCents)} is included in Line 7 of this PDF export; move it to Line 6 before filing.`,
    );
  }
  return mapped;
}

export const paTotalTaxableCentsOf = (s: StateRes): number => stateLineCents(s, "9") ?? s.taxableIncomeCents;

export function mapPa40Fields(input: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult): FormFieldValues {
  const F = PA_40_FIELDS;
  const excessRefundableCents = s.refundableCreditsCents ?? 0;
  const ostcCents = otherStateCreditCentsOf(s);
  const mapped = mapStandard(
    s,
    r,
    {
      taxable: F.adjustedTaxable,
      withholding: F.withholding,
      estimated: F.estimatedPayments,
      refund: [F.overpayment, F.refund],
      owed: [F.taxDue, F.totalDue],
    },
    [
      [F.grossCompensation, w(line(s, "1"))],
      [F.netCompensation, w(line(s, "1"))],
      [F.interest, w(line(s, "2"))],
      [F.dividends, w(line(s, "3"))],
      [F.business, w(line(s, "4"))],
      [F.gains, w(line(s, "5"))],
      [F.rents, w(line(s, "6"))],
      [F.totalTaxable, w(paTotalTaxableCentsOf(s))],
      [F.taxLiability, w(sumSafeCents([s.totalTaxCents, ostcCents]))],
      [F.totalEstimated, w(s.estimatedPaymentsCents)],
      ...(ostcCents > 0 ? ([[F.residentCredit, w(ostcCents)]] as const) : []),
      ...(excessRefundableCents > 0 ? ([[F.otherCredits, w(excessRefundableCents)]] as const) : []),
      [F.totalPayments, w(sumSafeCents([statePaymentsTotal(s), ostcCents]))],
      [F.useTax, w(0)],
    ],
  );
  const grossTaxCents = computeFlatTaxCents(s.taxableIncomeCents, 30_700, r.federal.roundingMode);
  const bundledCents = sumSafeCents([grossTaxCents, -s.totalTaxCents, -ostcCents, -excessRefundableCents]);
  if (bundledCents > 0) {
    mapped.warnings.push(
      `PA_CREDITS_BUNDLED: Pennsylvania tax forgiveness and refundable credits of $${w(bundledCents)} are included in the PA-40 Line 12 tax amount on this PDF export (the engine total tax is net of Schedule SP forgiveness and dependent-care/working-family credits, which have no separate filled lines on the Line 12/21/23 layout); verify Lines 21-23 from Schedule SP/OC before filing.`,
    );
  }
  if (line(s, "8") > 0) {
    mapped.warnings.push(
      "PA_OTHER_INCOME_MANUAL_LINE: Pennsylvania other taxable income is included in the Line 9 total on this PDF export but is not entered on a separate PA-40 income line (Lines 7-8 cover estate/trust and gambling income); enter it on the correct line before filing.",
    );
  }
  const otherDeductionsCents = line(s, "10");
  if (otherDeductionsCents > 0) {
    mapped.warnings.push(
      `PA_OTHER_DEDUCTIONS_MANUAL_LINE: Pennsylvania deductions of $${w(otherDeductionsCents)} are subtracted between Lines 9 and 11 of this PDF export; enter them on Line 10 and complete Schedule O before filing.`,
    );
  }
  mapped.checkboxes = pa40Checkboxes(input);
  return mapped;
}

export function mapGa500Fields(input: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult): FormFieldValues {
  const F = GA_500_FIELDS;
  const agiCents = r.federal.agiCents;
  const deps = input.federalDependentCredits?.dependents?.length ?? 0;
  const exemptionCents = deps * 400_000;
  const filingLetter =
    input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true
      ? "B"
      : input.filingStatus === "mfs"
        ? "C"
        : input.filingStatus === "hoh" || input.qualifyingSurvivingSpouse === true
          ? "D"
          : "A";
  const itemized = r.federal.deductionUsed === "itemized" && Boolean(input.scheduleA ?? r.federal.stateScheduleA);
  const treasuryCents = treasuryObligationCentsOf(input);
  const ssCents = r.federal.socialSecurityTaxableCents ?? 0;
  const ptetExclCents = ptetExclusionCentsOf(s);
  const standardCents = filingLetter === "B" ? 2_400_000 : 1_200_000;
  const adjustmentsCents =
    itemized || s.taxableIncomeCents === 0
      ? -sumSafeCents([treasuryCents, ssCents, ptetExclCents])
      : sumSafeCents([s.taxableIncomeCents, standardCents, exemptionCents, -agiCents]);
  const gaAgiCents = sumSafeCents([agiCents, adjustmentsCents]);
  const deductionCents = itemized ? Math.max(0, sumSafeCents([gaAgiCents, -s.taxableIncomeCents, -exemptionCents])) : standardCents;
  const grossTaxCents = computeFlatTaxCents(s.taxableIncomeCents, 51_900, r.federal.roundingMode);
  return mapStandard(
    s,
    r,
    {
      agi: F.federalAgi,
      taxable: [F.taxableIncome],
      tax: F.balanceAfterCredits,
      withholding: F.withholding,
      estimated: F.estimatedPayments,
      totalPayments: F.totalPrepayments,
      refund: F.overpayment,
      owed: F.balanceDue,
    },
    [
      [F.residencyStatus, "1"],
      [F.filingStatus, filingLetter],
      [F.dependentsA, String(deps)],
      [F.dependentsC, String(deps)],
      [F.adjustments, w(adjustmentsCents)],
      [F.gaAgi, w(gaAgiCents)],
      ...(itemized ? [[F.itemizedDeduction, w(deductionCents)] as const] : [[F.standardDeduction, w(deductionCents)] as const]),
      [F.incomeAfterDeduction, w(sumSafeCents([gaAgiCents, -deductionCents]))],
      [F.dependentCount14, String(deps)],
      [F.dependentExemption, w(exemptionCents)],
      [F.incomeBeforeCredits, w(s.taxableIncomeCents)],
      [F.tax, w(grossTaxCents)],
      [F.totalCredits, w(Math.max(0, sumSafeCents([grossTaxCents, -s.totalTaxCents])))],
      [F.totalPrepayments, w(sumSafeCents([s.withholdingCents, s.estimatedPaymentsCents, s.refundableCreditsCents ?? 0]))],
    ],
  );
}

export function mapMi1040Fields(input: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult): FormFieldValues {
  const F = MI_1040_FIELDS;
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
  if (dependentFilerCents > 0) {
    mapped.warnings.push(
      `MI_DEPENDENT_FILER_EXEMPTION: The $${w(dependentFilerCents)} Michigan exemption for a filer who can be claimed as a dependent is included in Line 15 of this PDF export; enter it on Line 9e before filing.`,
    );
  }
  mapped.text[F.specialExemptionCount] = String(blindSpecialCount);
  return mapped;
}
