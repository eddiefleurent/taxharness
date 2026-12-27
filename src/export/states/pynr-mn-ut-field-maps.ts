import { sumSafeCents } from "../../tax/core/money.js";
import type { StateResidency, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { computeFlatTaxCents, type StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import { mnM1NrLine28Cents } from "./pynr-wi-mn-ut-field-maps.js";
import { apportionmentRatioOf, otherStateCreditCentsOf, stateLineCents, wholeDollarDigits } from "./state-field-map-kit.js";
import { mapUtTc40Fields, UT_TC40_FIELDS } from "./ut-ia-ks-field-maps.js";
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
  const additions = sumSafeCents([lineOf(s, "M1M-1"), lineOf(s, "PTET-ADD")]);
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
  const excessRefundable = s.refundableCreditsCents ?? 0;
  const refundableFull = Math.max(0, sumSafeCents([taxAfterNonrefundable, -s.totalTaxCents])) + excessRefundable;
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

const UT_RATES_PY: Record<number, number> = { 2022: 48_500, 2023: 46_500, 2024: 45_500, 2025: 45_000, 2026: 44_500 };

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
  const taxYear = input.taxYear ?? 2025;
  const baseTaxable = lineOf(s, "Base");
  const fullTax = lineOf(s, "Full");
  const grossTax = computeFlatTaxCents(baseTaxable, UT_RATES_PY[taxYear] ?? 45_000, mode);
  const threshold = Number(text[F.phaseoutThreshold] ?? 0) * 100;
  const phaseoutIncome = Math.max(0, sumSafeCents([baseTaxable, -threshold]));
  const phaseout = computeFlatTaxCents(phaseoutIncome, 13_000, mode);
  const initialCredit = Number(text[F.initialCredit] ?? 0) * 100;
  const taxpayerCredit = Math.max(0, sumSafeCents([initialCredit, -phaseout]));
  const taxAfterCredit = Math.max(0, sumSafeCents([grossTax, -taxpayerCredit]));
  const ostcCents = otherStateCreditCentsOf(s);
  const apportionedBeforeOstc = sumSafeCents([s.totalTaxCents, ostcCents]);
  const apportionable = Math.max(0, sumSafeCents([taxAfterCredit, -fullTax]));
  const totalWithkeeping = Number(text[F.totalWithholdingRefundable] ?? 0) * 100;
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
  put(F.afterNonrefundable, apportionedBeforeOstc);
  put(F.nonresidentTax, ostcCents);
  put(F.afterApportionment, s.totalTaxCents);
  put(F.totalTaxUseTax, s.totalTaxCents);
  put(F.taxDue, Math.max(0, sumSafeCents([s.totalTaxCents, -totalWithkeeping])));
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
  return { text, checkboxes: base.checkboxes, warnings };
}
