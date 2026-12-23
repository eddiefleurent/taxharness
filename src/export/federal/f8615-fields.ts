import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { divergence, type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const p1 = (n: number) => `topmostSubform[0].Page1[0].f1_${n}[0]`;

export const FORM_8615_FIELDS = {
  parentStatusSingle: "topmostSubform[0].Page1[0].c1_1[0]",
  parentStatusMfj: "topmostSubform[0].Page1[0].c1_1[1]",
  parentStatusMfs: "topmostSubform[0].Page1[0].c1_1[2]",
  parentStatusHoh: "topmostSubform[0].Page1[0].c1_1[3]",
  parentStatusQss: "topmostSubform[0].Page1[0].c1_1[4]",
  line1UnearnedIncome: p1(5),
  line2StandardOrItemized: p1(6),
  line3SubtractLine2FromLine1: p1(7),
  line4ChildTaxableIncome: p1(8),
  line5SmallerOf3Or4: p1(9),
  line6ParentTaxableIncome: p1(10),
  line7OtherChildrenNetUnearned: p1(11),
  line8Add5_6_7: p1(12),
  line9QdcgWorksheetCheckbox: "topmostSubform[0].Page1[0].Line9_ReadOrder[0].c1_2[0]",
  line9TaxOnLine8: p1(13),
  line10QdcgWorksheetCheckbox: "topmostSubform[0].Page1[0].Line10_ReadOrder[0].c1_3[0]",
  line10ParentTax: p1(14),
  line11Subtract10From9: p1(15),
  line12aAdd5And7: p1(16),
  line12bChildShareRatio: p1(17),
  line13Multiply11By12b: p1(18),
  line14Subtract5From4: p1(19),
  line15QdcgWorksheetCheckbox: "topmostSubform[0].Page1[0].Line15_ReadOrder[0].c1_4[0]",
  line15TaxOnLine14: p1(20),
  line16Add13And15: p1(21),
  line17QdcgWorksheetCheckbox: "topmostSubform[0].Page1[0].Line17_ReadOrder[0].c1_5[0]",
  line17TaxOnLine4: p1(22),
  line18FinalTax: p1(23),
} as const;

const PARENT_STATUS_FIELDS = {
  single: FORM_8615_FIELDS.parentStatusSingle,
  mfj: FORM_8615_FIELDS.parentStatusMfj,
  mfs: FORM_8615_FIELDS.parentStatusMfs,
  hoh: FORM_8615_FIELDS.parentStatusHoh,
} as const;

export function form8615Triggered(_input: TaxReturnInput, result: TaxCalculationResult): boolean {
  return result.federal.form8615?.applies === true;
}

export function mapForm8615Fields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const { federal } = result;
  const out = supportingFieldWriter(federal.roundingMode);
  const F = FORM_8615_FIELDS;
  const form = federal.form8615;
  if (!form) return out.done();
  if (form.parentInfoMissing) {
    out.diverge(
      divergence(
        "FORM_8615_PARENT_INFO_REQUIRED",
        "Form 8615",
        "the parent's filing status and taxable income are missing, so Part II cannot be completed.",
      ),
    );
    return out.done();
  }
  const parentStatus = input.form8615?.parentFilingStatus;
  if (parentStatus) out.check(PARENT_STATUS_FIELDS[parentStatus]);
  out.amount(F.line1UnearnedIncome, form.line1UnearnedIncomeCents);
  out.amount(F.line2StandardOrItemized, form.line2StandardOrItemizedBaseCents);
  out.amount(F.line3SubtractLine2FromLine1, form.line3ExcessUnearnedIncomeCents);
  out.amount(F.line4ChildTaxableIncome, form.line4ChildTaxableIncomeCents);
  out.amount(F.line5SmallerOf3Or4, form.line5NetUnearnedIncomeCents);
  out.amount(F.line6ParentTaxableIncome, form.line6ParentTaxableIncomeCents);
  out.nonZero(F.line7OtherChildrenNetUnearned, form.line7OtherChildrenNetUnearnedIncomeCents);
  out.amount(F.line8Add5_6_7, form.line8ParentPlusChildrenTaxableIncomeCents);
  if (form.parentPlusChildPreferentialOnLine8Cents > 0) out.check(F.line9QdcgWorksheetCheckbox);
  out.amount(F.line9TaxOnLine8, form.line9TaxOnLine8Cents);
  if (form.parentQualifiedDividendsAndLtcgCents > 0 && form.line6ParentTaxableIncomeCents > 0) out.check(F.line10QdcgWorksheetCheckbox);
  out.amount(F.line10ParentTax, form.line10ParentTaxOnLine6Cents);
  out.amount(F.line11Subtract10From9, form.line11TentativeParentTaxCents);
  out.amount(F.line12aAdd5And7, form.line12aNetUnearnedPlusOtherChildrenCents);
  const ratioTenThousandths =
    form.line12bChildShareDenominatorCents > 0
      ? Number(
          (BigInt(form.line12bChildShareNumeratorCents) * 10_000n + BigInt(form.line12bChildShareDenominatorCents) / 2n) /
            BigInt(form.line12bChildShareDenominatorCents),
        )
      : 0;
  const clampedTenThousandths = Math.min(10_000, Math.max(0, ratioTenThousandths));
  if (clampedTenThousandths >= 10_000) {
    out.note(F.line12bChildShareRatio, "0000");
    out.step({
      code: "FORM_8615_LINE_12B_WHOLE_DIGIT",
      message:
        "Form 8615 line 12b: write 1 before the pre-printed decimal point (1.0000); the IRS AcroForm field only holds the four digits after the decimal.",
    });
  } else {
    out.note(F.line12bChildShareRatio, String(clampedTenThousandths).padStart(4, "0"));
  }
  out.amount(F.line13Multiply11By12b, form.line13AllocableParentalTaxCents);
  out.amount(F.line14Subtract5From4, form.line14ChildTaxAtChildRateBaseCents);
  const childPreferentialOutsideNet = sumSafeCents([form.childQualifiedDividendsAndLtcgCents, -form.childPreferentialInNetUnearnedCents]);
  if (childPreferentialOutsideNet > 0 && form.line14ChildTaxAtChildRateBaseCents > 0) out.check(F.line15QdcgWorksheetCheckbox);
  out.amount(F.line15TaxOnLine14, form.line15TaxOnLine14Cents);
  out.amount(F.line16Add13And15, form.line16Line13PlusLine15Cents);
  if (form.childQualifiedDividendsAndLtcgCents > 0) out.check(F.line17QdcgWorksheetCheckbox);
  out.amount(F.line17TaxOnLine4, form.line17RegularTaxOnLine4Cents);
  out.amount(F.line18FinalTax, form.line18FinalTaxCents);
  return out.done();
}
