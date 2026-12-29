import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import { pa40Checkboxes } from "./state-checkbox-maps.js";
import { mapStandard, otherStateCreditCentsOf, stateLineCents, statePaymentsTotal, wholeDollarDigits } from "./state-field-map-kit.js";
import { stateScheduleAttachments } from "./state-schedule-attachments.js";

export const PA_40_FIELDS = {
  grossCompensation: "1a. Gross Compensation",
  netCompensation: "1c. Net Compensation",
  interest: "2. Interest Income",
  dividends: "3. Dividend  and Capital Gains Distributions Income",
  business: "4. Net Income or Loss from the Operation of a Business, etc",
  gains: "5. Net Gain or Loss from Sale, etc. of Property",
  rentsLossCheckbox: "6. Loss",
  rents: "6. Net Income or Loss from Rents, etc",
  totalTaxable: "9. Total PA Taxable Income",
  otherDeductionCode: "Code",
  otherDeductions: "10.  Other Deductions",
  adjustedTaxable: "11. Adjusted PA Taxable Income",
  taxLiability: "12. PA Tax Liability. Multiply Line 11 by 3.07%",
  withholding: "13. Total PA Tax Withheld",
  estimatedPayments: "15. Estimated Installment Payments",
  totalEstimated: "18.Total Estimated Payments and Credits",
  forgivenessStatusCheckbox: "Tax Forgiveness",
  forgivenessDependentCount: "Dependents",
  eligibilityIncome: "20. Total Eligibility Income",
  forgivenessCredit: "21. Tax Forgiveness Credit",
  residentCredit: "22. Resident Credit",
  otherCredits: "23.Total Other Credits",
  totalPayments: "24. Total Payments and Credits",
  useTax: "25. USE TAX",
  taxDue: "26. TAX DUE",
  totalDue: "28. TOTAL PAYMENT",
  overpayment: "29. OVERPAYMENT",
  refund: "30. Refund",
} as const;

const line = (s: StateReturnResult, n: string): number => stateLineCents(s, n) ?? 0;
const w = wholeDollarDigits;

export const paTotalTaxableCentsOf = (s: StateReturnResult): number => stateLineCents(s, "9") ?? s.taxableIncomeCents;

export function pa40CreditAmounts(s: StateReturnResult) {
  const grossTaxCents = line(s, "12");
  const forgivenessCents = line(s, "SP");
  const residentCreditCents = otherStateCreditCentsOf(s);
  const absorbedCents = Math.max(0, sumSafeCents([grossTaxCents, -s.totalTaxCents, -forgivenessCents, -residentCreditCents]));
  const otherCreditsCents = sumSafeCents([absorbedCents, s.refundableCreditsCents ?? 0]);
  return {
    grossTaxCents,
    forgivenessCents,
    residentCreditCents,
    otherCreditsCents,
    totalPaymentsCents: sumSafeCents([statePaymentsTotal(s), absorbedCents, forgivenessCents, residentCreditCents]),
  };
}

export function applyPa40CreditsAndScheduleWarnings(mapped: FormFieldValues, input: TaxReturnInputDraft, s: StateReturnResult): void {
  for (const item of stateScheduleAttachments(s, input)) mapped.warnings.push(`${item.code}: ${item.message}`);
  const F = PA_40_FIELDS;
  const credits = pa40CreditAmounts(s);
  mapped.text[F.taxLiability] = w(credits.grossTaxCents);
  if (credits.residentCreditCents > 0) mapped.text[F.residentCredit] = w(credits.residentCreditCents);
  if (credits.otherCreditsCents > 0) {
    mapped.text[F.otherCredits] = w(credits.otherCreditsCents);
    mapped.warnings.push(
      `PA_OTHER_CREDITS_SCHEDULES_REQUIRED: Pennsylvania refundable credits of $${w(credits.otherCreditsCents)} are entered on PA-40 Line 23 of this PDF export; complete and attach the Pennsylvania schedule for each credit before filing.`,
    );
  }
  mapped.text[F.totalPayments] = w(credits.totalPaymentsCents);
  if (credits.forgivenessCents <= 0) return;
  mapped.text[F.forgivenessDependentCount] = String(input.federalDependentCredits?.dependents?.length ?? 0);
  mapped.text[F.eligibilityIncome] = w(line(s, "SP-INC"));
  mapped.text[F.forgivenessCredit] = w(credits.forgivenessCents);
  const married = (input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true) || input.filingStatus === "mfs";
  mapped.checkboxes[F.forgivenessStatusCheckbox] = married ? "2" : "1";
  mapped.warnings.push(
    `PA_SCHEDULE_SP_REQUIRED: Pennsylvania tax forgiveness of $${w(credits.forgivenessCents)} is entered on PA-40 Lines 19 through 21 of this PDF export; complete and attach Schedule SP before filing.`,
  );
}

export function mapPa40Fields(input: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult): FormFieldValues {
  const F = PA_40_FIELDS;
  const rents = line(s, "6") || Math.min(0, line(s, "6-E"));
  const otherDeductionsCents = line(s, "10");
  const deductionCode = line(s, "10H") > 0 ? (line(s, "10S") > 0 ? "C" : "H") : "S";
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
      [F.rents, w(Math.abs(rents))],
      [F.totalTaxable, w(paTotalTaxableCentsOf(s))],
      ...(otherDeductionsCents > 0
        ? ([
            [F.otherDeductionCode, deductionCode],
            [F.otherDeductions, w(otherDeductionsCents)],
          ] as const)
        : []),
      [F.totalEstimated, w(s.estimatedPaymentsCents)],
      [F.useTax, w(0)],
    ],
  );
  mapped.checkboxes = { ...pa40Checkboxes(input), [F.rentsLossCheckbox]: rents < 0 };
  applyPa40CreditsAndScheduleWarnings(mapped, input, s);
  if (line(s, "8") > 0) {
    mapped.warnings.push(
      "PA_OTHER_INCOME_MANUAL_LINE: Pennsylvania other taxable income is included in the Line 9 total on this PDF export but is not entered on a separate PA-40 income line (Lines 7-8 cover estate/trust and gambling income); enter it on the correct line before filing.",
    );
  }
  if (otherDeductionsCents > 0) {
    mapped.warnings.push(
      `PA_SCHEDULE_O_REQUIRED: Pennsylvania deductions of $${w(otherDeductionsCents)} are entered on PA-40 Line 10 of this PDF export; complete and attach Schedule O before filing.`,
    );
  }
  return mapped;
}
