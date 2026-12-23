import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { divergence, positive, type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const p1 = (path: string) => `topmostSubform[0].Page1[0].${path}`;

export const FORM_6252_FIELDS = {
  description: p1("f1_3[0]"),
  relatedPartyYes: p1("c1_1[0]"),
  relatedPartyNo: p1("c1_1[1]"),
  sellingPriceDeterminedYes: p1("c1_2[0]"),
  line5SellingPrice: p1("f1_6[0]"),
  line6MortgagesAssumed: p1("f1_7[0]"),
  line7SellingPriceLessMortgages: p1("f1_8[0]"),
  line10AdjustedBasis: p1("f1_11[0]"),
  line11SellingExpenses: p1("f1_12[0]"),
  line12Recapture: p1("f1_13[0]"),
  line13InstallmentBasis: p1("f1_14[0]"),
  line14GrossProfitBeforeExclusion: p1("f1_15[0]"),
  line16GrossProfit: p1("f1_17[0]"),
  line17ExcessMortgageOverBasis: p1("f1_18[0]"),
  line18ContractPrice: p1("f1_19[0]"),
  line19GrossProfitRatio: p1("f1_20[0]"),
  line20YearOfSaleExcessMortgage: p1("f1_21[0]"),
  line21PaymentsReceivedCurrentYear: p1("f1_22[0]"),
  line22CurrentYearTotalPayments: p1("f1_23[0]"),
  line23PriorYearPayments: p1("f1_24[0]"),
  line24TotalRecognizedGain: p1("f1_25[0]"),
  line25OrdinaryRecapture: p1("f1_26[0]"),
  line26InstallmentGain: p1("f1_27[0]"),
} as const;

export function form6252Triggered(_input: TaxReturnInput, result: TaxCalculationResult): boolean {
  const form = result.federal.form6252;
  return (
    (form?.sellingPriceCents ?? 0) > 0 ||
    (form?.currentYearTotalPaymentsCents ?? 0) > 0 ||
    (form?.totalRecognizedGainCents ?? 0) > 0 ||
    (form?.remainingDeferredGainCents ?? 0) > 0
  );
}

function formatRatio(ratio: number): string {
  const scaled = Math.round(Math.min(1, Math.max(0, ratio)) * 10000);
  return `${Math.floor(scaled / 10000)}.${String(scaled % 10000).padStart(4, "0")}`;
}

export function mapForm6252Fields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const { federal } = result;
  const out = supportingFieldWriter(federal.roundingMode);
  const form = federal.form6252;
  if (!form || !form6252Triggered(input, result)) return out.done();

  const F = FORM_6252_FIELDS;
  const recaptureAddedToBasisCents = positive(
    sumSafeCents([form.installmentBasisCents, -form.adjustedBasisCents, -form.sellingExpensesCents]),
  );

  if (input.form6252?.description) out.note(F.description, input.form6252.description);
  const relatedParty = input.form6252?.relatedParty ?? false;
  out.check(relatedParty ? F.relatedPartyYes : F.relatedPartyNo, true);
  if (form.sellingPriceCents > 0) out.check(F.sellingPriceDeterminedYes, true);

  out.amount(F.line5SellingPrice, form.sellingPriceCents);
  out.nonZero(F.line6MortgagesAssumed, form.mortgagesAssumedCents);
  out.amount(F.line7SellingPriceLessMortgages, sumSafeCents([form.sellingPriceCents, -form.mortgagesAssumedCents]));
  out.amount(F.line10AdjustedBasis, form.adjustedBasisCents);
  out.nonZero(F.line11SellingExpenses, form.sellingExpensesCents);
  out.nonZero(F.line12Recapture, recaptureAddedToBasisCents);
  out.amount(F.line13InstallmentBasis, form.installmentBasisCents);
  out.amount(F.line14GrossProfitBeforeExclusion, form.grossProfitCents);
  out.amount(F.line16GrossProfit, form.grossProfitCents);
  out.nonZero(F.line17ExcessMortgageOverBasis, form.excessMortgageOverBasisCents);
  out.amount(F.line18ContractPrice, form.contractPriceCents);
  if (form.grossProfitRatio > 0) out.note(F.line19GrossProfitRatio, formatRatio(form.grossProfitRatio));
  out.nonZero(F.line20YearOfSaleExcessMortgage, form.isYearOfSale ? form.excessMortgageOverBasisCents : 0);
  out.nonZero(F.line21PaymentsReceivedCurrentYear, form.paymentsReceivedCurrentYearCents);
  out.amount(F.line22CurrentYearTotalPayments, form.currentYearTotalPaymentsCents);
  out.nonZero(F.line23PriorYearPayments, form.priorYearPaymentsReceivedCents);
  out.amount(F.line24TotalRecognizedGain, form.totalRecognizedGainCents);
  out.nonZero(F.line25OrdinaryRecapture, form.ordinaryRecaptureCents);
  out.amount(F.line26InstallmentGain, form.recognizedInstallmentGainCents);

  if (relatedParty) {
    out.diverge(
      divergence(
        "FORM_6252_RELATED_PARTY_REQUIRED",
        "Form 6252",
        "this installment sale was to a related party and Part III second-disposition information is not modeled.",
      ),
    );
  } else if (
    sumSafeCents([form.ordinaryRecaptureCents, form.recognizedInstallmentGainCents]) !== form.totalRecognizedGainCents ||
    form.recognizedShortTermGainCents + form.recognizedLongTermGainCents !== form.recognizedInstallmentGainCents
  ) {
    out.diverge(
      divergence("FORM_6252_MISMATCH", "Form 6252", "line 26 does not match the installment gain reported on Schedule D or Form 4797."),
    );
  }
  return out.done();
}
