import { sumSafeCents } from "../../tax/core/money.js";
import type { StateResidency, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { computeFlatTaxCents, type StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import { mnM1NrLine28Cents } from "./pynr-wi-mn-ut-field-maps.js";
import {
  apportionmentRatioOf,
  otherStateCreditCentsOf,
  ptetAddbackCentsOf,
  stateLineCents,
  wholeDollarDigits,
} from "./state-field-map-kit.js";
import { ptetCreditExportAmounts } from "./state-ptet-export.js";
import { mnRefundableCreditsCents } from "./state-schedule-attachments.js";
import { mapUtTc40Fields } from "./ut-ia-ks-field-maps.js";
import { UT_RATES, UT_TC40_FIELDS, utTc40CreditCents } from "./ut-tc40-fields.js";
import { MN_M1_FIELDS, mapMnM1Fields, mnDependentExemptionCents } from "./wi-mn-field-maps.js";

const w = wholeDollarDigits;
const lineOf = (s: StateReturnResult, n: string): number => stateLineCents(s, n) ?? 0;

export function mapMnM1FieldsPyNr(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const base = mapMnM1Fields(input, s, r);
  const text = { ...base.text };
  const F = MN_M1_FIELDS;
  const ratio = apportionmentRatioOf(s, residency);
  const fedAgi = r.federal.agiCents;
  const additions = sumSafeCents([lineOf(s, "M1M-1"), ptetAddbackCentsOf(s)]);
  const afterAdditions = sumSafeCents([fedAgi, additions]);
  const worldwide = stateLineCents(s, "M1NR 26") ?? Math.max(0, afterAdditions);
  const depExemption = mnDependentExemptionCents(input, fedAgi);
  const exemptByReciprocity = stateLineCents(s, "M1 9") === undefined;
  const stateRefund = exemptByReciprocity ? (r.federal.taxableStateTaxRefundCents ?? 0) : lineOf(s, "M1 6");
  const subtractions = exemptByReciprocity ? Math.max(0, sumSafeCents([afterAdditions, -depExemption, -stateRefund])) : lineOf(s, "M1 7");
  const fullTaxable = lineOf(s, "M1 9");
  const deduction = lineOf(s, "M1 4");
  const apportionedRegularTax = lineOf(s, "M1NR 32");
  const apportionedAmt = lineOf(s, "M1MT");
  const apportionedTax = sumSafeCents([apportionedRegularTax, apportionedAmt]);
  const fullTax = lineOf(s, "M1 10");
  const fullAmt = lineOf(s, "M1 11");
  const afterAmt = sumSafeCents([fullTax, fullAmt]);
  const surtax = lineOf(s, "M1NI 12");
  const marriage = lineOf(s, "M1MA");
  const ostcCents = otherStateCreditCentsOf(s);
  const taxBeforeCredits = sumSafeCents([apportionedTax, surtax]);
  const taxAfterNonrefundable = Math.max(0, sumSafeCents([taxBeforeCredits, -marriage, -ostcCents]));
  const refundableFull = mnRefundableCreditsCents(s);
  const mnAgi = mnM1NrLine28Cents(s, worldwide, ratio);
  const put = (field: string, cents: number): void => {
    text[field] = w(cents);
  };
  put(F.additions, additions);
  put(F.afterAdditions, afterAdditions);
  put(F.deduction, deduction);
  put(F.exemptions, depExemption);
  put(F.stateRefund, stateRefund);
  put(F.subtractions, subtractions);
  put(F.totalSubtractions, sumSafeCents([deduction, depExemption, stateRefund, subtractions]));
  put(F.taxableIncome, fullTaxable);
  put(F.tax, fullTax);
  put(F.amt, fullAmt);
  put(F.afterAmt, afterAmt);
  put(F.apportionedTax, apportionedTax);
  put(F.apportionedSource, mnAgi);
  put(F.apportionedWorldwide, worldwide);
  put(F.otherTaxes, surtax);
  put(F.advanceChildRepayment, 0);
  put(F.taxBeforeCredits, taxBeforeCredits);
  put(F.nonrefundableCredits, sumSafeCents([marriage, ostcCents]));
  put(F.taxAfterNonrefundable, taxAfterNonrefundable);
  put(F.wildlifeContribution, 0);
  put(F.totalTax, taxAfterNonrefundable);
  put(F.withholding, sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]));
  put(F.estimatedPayments, s.estimatedPaymentsCents);
  put(F.refundableCredits, refundableFull);
  put(F.totalPayments, sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0, s.estimatedPaymentsCents, refundableFull]));
  put(F.refund, s.refundCents);
  put(F.amountOwed, s.amountOwedCents);
  put(F.penaltySchedule, 0);
  put(F.penaltyInterest, 0);
  put(F.refundSent, s.refundCents);
  put(F.appliedToNextYear, 0);
  return { text, checkboxes: base.checkboxes, warnings: [...base.warnings] };
}

export function mapUtTc40FieldsPyNr(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  _residency?: StateResidency,
): FormFieldValues {
  const base = mapUtTc40Fields(input, s, r);
  const text: Record<string, string> = { ...base.text };
  const F = UT_TC40_FIELDS;
  const mode = r.federal.roundingMode;
  const { taxYear, threshold, initialCredit } = utTc40CreditCents(input, r);
  const baseTaxable = lineOf(s, "Base");
  const fullTax = lineOf(s, "Full");
  const grossTax = computeFlatTaxCents(baseTaxable, UT_RATES[taxYear] ?? 45_000, mode);
  const phaseoutIncome = Math.max(0, sumSafeCents([baseTaxable, -threshold]));
  const phaseout = computeFlatTaxCents(phaseoutIncome, 13_000, mode);
  const taxpayerCredit = Math.max(0, sumSafeCents([initialCredit, -phaseout]));
  const taxAfterCredit = Math.max(0, sumSafeCents([grossTax, -taxpayerCredit]));
  const ostcCents = otherStateCreditCentsOf(s);
  const ptet = ptetCreditExportAmounts(
    s,
    ostcCents,
    `UT_TC40_PTET_BUNDLED: Utah Pass-Through Entity Tax credit of $${w(s.ptetCreditAppliedCents ?? 0)} is combined with other-state credits on Line 26 of this PDF export so Line 27 equals the engine tax; verify Form TC-40A Part 4 before filing.`,
  );
  const apportionedBeforeCredits = sumSafeCents([ptet.prePtetTaxCents, ostcCents]);
  const apportionable = Math.max(0, sumSafeCents([taxAfterCredit, -fullTax]));
  const put = (field: string, cents: number): void => {
    text[field] = w(cents);
  };
  put(F.stateRefund, r.federal.taxableStateTaxRefundCents ?? 0);
  put(F.taxableIncome, baseTaxable);
  put(F.tax, grossTax);
  put(F.phaseoutIncome, phaseoutIncome);
  put(F.phaseoutAmount, phaseout);
  put(F.taxpayerCredit, taxpayerCredit);
  put(F.taxAfterCredit, taxAfterCredit);
  put(F.carryTax, taxAfterCredit);
  put(F.apportionableNonrefundable, apportionable);
  put(F.afterNonrefundable, apportionedBeforeCredits);
  put(F.nonresidentTax, ptet.combinedNonrefundableCents);
  put(F.afterApportionment, s.totalTaxCents);
  put(F.totalTaxUseTax, s.totalTaxCents);
  put(F.taxDue, s.amountOwedCents);
  put(F.refund, s.refundCents);
  const warnings = base.warnings.filter((warning) => !warning.startsWith("UT_TC40S_REQUIRED"));
  if (apportionable > 0) {
    warnings.push(
      `UT_TC40_APPORTIONABLE_BUNDLED: Apportionable nonrefundable credits of $${w(apportionable)} on Line 24 of this PDF export are the reconciling amount so Line 25 equals Schedule TC-40B Line 41; verify TC-40A Part 3 before filing.`,
    );
  }
  if (ostcCents > 0) {
    warnings.push(
      `UT_TC40_OTHER_STATE_CREDIT_BUNDLED: Other-state credit of $${w(ostcCents)} on Line 26 of this PDF export is subtracted from Line 25 (Schedule TC-40B Line 41 before the credit) so Line 27 equals the engine tax; verify other-state credit forms before filing.`,
    );
  }
  if (ptet.warning) warnings.push(ptet.warning);
  return { text, checkboxes: base.checkboxes, warnings };
}
