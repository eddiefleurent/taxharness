import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { acroFormYearPipeline } from "../acroform-year-registry.js";
import { SCHEDULE_H_FIELDS } from "../federal/f1040sh-fields.js";
import { SCHEDULE_SE_FIELDS } from "../federal/f1040sse-fields.js";
import { FORM_4137_FIELDS } from "../federal/f4137-fields.js";
import { FORM_8615_FIELDS } from "../federal/f8615-fields.js";
import { FORM_8919_FIELDS } from "../federal/f8919-fields.js";
import type { FormFieldValues } from "../field-format.js";
import { createSupportingReconciler } from "./runtime-reconcile-helpers.js";
import type { SupportingFormValuesMap } from "./runtime-reconcile-shared.js";
import { checkEqual, type ExportReconciliationIssue, readFieldCents } from "./runtime-reconcile-shared.js";

export function reconcileScheduleHAndForm8615(
  result: TaxCalculationResult,
  forms: SupportingFormValuesMap,
  issues: ExportReconciliationIssue[],
): void {
  const f = result.federal;
  const { primary, check, checkNz, copiesOf, sumCheckNz: sumCheck } = createSupportingReconciler(result, forms, issues);
  const yearSupporting = acroFormYearPipeline(f.taxYear).supportingReconcile;
  const sh = primary("f1040sh");
  if (sh && f.scheduleH) {
    const h = SCHEDULE_H_FIELDS;
    const s = f.scheduleH;
    check(sh, h.line26TotalTax, s.totalTaxCents);
    if (sh.text[h.line8TotalSocialSecurityMedicareAndFit] !== undefined) {
      check(
        sh,
        h.line8TotalSocialSecurityMedicareAndFit,
        sumSafeCents([s.socialSecurityTaxCents, s.medicareTaxCents, s.federalIncomeTaxWithheldCents]),
      );
    }
    const lines: ReadonlyArray<readonly [string, number]> = [
      [h.line2SocialSecurityTax, s.socialSecurityTaxCents],
      [h.line4MedicareTax, s.medicareTaxCents],
      [h.line7FederalIncomeTaxWithheld, s.federalIncomeTaxWithheldCents],
      [h.line20FutaWages, s.futaTaxableWagesCents],
      [h.line24FutaTax, s.futaTaxCents],
    ];
    for (const [field, cents] of lines) checkNz(sh, field, cents);
  }
  const f8615 = primary("f8615");
  if (f8615 && f.form8615) {
    const h = FORM_8615_FIELDS;
    const form = f.form8615;
    check(f8615, h.line18FinalTax, form.line18FinalTaxCents);
    const lines: ReadonlyArray<readonly [string, number]> = [
      [h.line1UnearnedIncome, form.line1UnearnedIncomeCents],
      [h.line2StandardOrItemized, form.line2StandardOrItemizedBaseCents],
      [h.line3SubtractLine2FromLine1, form.line3ExcessUnearnedIncomeCents],
      [h.line4ChildTaxableIncome, form.line4ChildTaxableIncomeCents],
      [h.line5SmallerOf3Or4, form.line5NetUnearnedIncomeCents],
      [h.line6ParentTaxableIncome, form.line6ParentTaxableIncomeCents],
      [h.line7OtherChildrenNetUnearned, form.line7OtherChildrenNetUnearnedIncomeCents],
      [h.line8Add5_6_7, form.line8ParentPlusChildrenTaxableIncomeCents],
      [h.line9TaxOnLine8, form.line9TaxOnLine8Cents],
      [h.line10ParentTax, form.line10ParentTaxOnLine6Cents],
      [h.line11Subtract10From9, form.line11TentativeParentTaxCents],
      [h.line13Multiply11By12b, form.line13AllocableParentalTaxCents],
      [h.line14Subtract5From4, form.line14ChildTaxAtChildRateBaseCents],
      [h.line15TaxOnLine14, form.line15TaxOnLine14Cents],
      [h.line16Add13And15, form.line16Line13PlusLine15Cents],
      [h.line17TaxOnLine4, form.line17RegularTaxOnLine4Cents],
    ];
    for (const [field, cents] of lines) checkNz(f8615, field, cents);
  }
  const tipsCopies = copiesOf("f4137");
  if (tipsCopies && f.form4137) {
    const owners = f.form4137.owners;
    const total = (pick: (owner: (typeof owners)[number]) => number) => sumSafeCents(owners.map(pick));
    const t = FORM_4137_FIELDS;
    sumCheck(tipsCopies, t.line13TotalTax, f.form4137.schedule2Line5Cents);
    sumCheck(
      tipsCopies,
      t.line2CashTipsReceived,
      total((o) => o.line1CashTipsReceivedCents),
    );
    sumCheck(
      tipsCopies,
      t.line3CashTipsReported,
      total((o) => o.line2TipsReportedToEmployerCents),
    );
    sumCheck(
      tipsCopies,
      t.line4TotalTips,
      total((o) => o.line4TotalTipsCents),
    );
    sumCheck(
      tipsCopies,
      t.line6MedicareTaxableTips,
      total((o) => o.line6MedicareTaxableTipsCents),
    );
    sumCheck(
      tipsCopies,
      t.line10SsTaxableTips,
      total((o) => o.line10SsTaxableTipsCents),
    );
    sumCheck(
      tipsCopies,
      t.line11SsTax,
      total((o) => o.line11SsTaxCents),
    );
    sumCheck(
      tipsCopies,
      t.line12MedicareTax,
      total((o) => o.line12MedicareTaxCents),
    );
  }
  const wagesCopies = copiesOf("f8919");
  if (wagesCopies && f.form8919) {
    const owners = f.form8919.owners;
    const total = (pick: (owner: (typeof owners)[number]) => number) => sumSafeCents(owners.map(pick));
    const w = FORM_8919_FIELDS;
    sumCheck(wagesCopies, w.line13TotalTax, f.form8919.schedule2Line6Cents);
    sumCheck(
      wagesCopies,
      w.line6TotalWages,
      total((o) => o.line6TotalWagesCents),
    );
    sumCheck(
      wagesCopies,
      w.line10SsTaxableWages,
      total((o) => o.line10SsTaxableWagesCents),
    );
    sumCheck(
      wagesCopies,
      w.line11SsTax,
      total((o) => o.line11SsTaxCents),
    );
    sumCheck(
      wagesCopies,
      w.line12MedicareTax,
      total((o) => o.line12MedicareTaxCents),
    );
  }
  const s2 = primary("f1040s2");
  if (s2) {
    const s2Year = yearSupporting.f1040s2;
    if (s2Year.layout === "2026") {
      const F = s2Year.fields;
      checkNz(s2, F.line16aForm4137Tax, f.form4137?.schedule2Line5Cents ?? 0);
      checkNz(s2, F.line16bForm8919Tax, f.form8919?.schedule2Line6Cents ?? 0);
      checkNz(s2, F.line16cSsMedicareSubtotal, sumSafeCents([f.form4137?.schedule2Line5Cents ?? 0, f.form8919?.schedule2Line6Cents ?? 0]));
    } else {
      const F = s2Year.fields;
      checkNz(s2, F.line5Form4137Tax, f.form4137?.schedule2Line5Cents ?? 0);
      checkNz(s2, F.line6Form8919Tax, f.form8919?.schedule2Line6Cents ?? 0);
      checkNz(s2, F.line7SsMedicareSubtotal, sumSafeCents([f.form4137?.schedule2Line5Cents ?? 0, f.form8919?.schedule2Line6Cents ?? 0]));
    }
  }
  const f8959 = primary("f8959");
  if (f8959) {
    const f8959Fields = yearSupporting.f8959.fields;
    checkNz(f8959, f8959Fields.line2Form4137Tips, f.form4137?.medicareTaxableTipsCents ?? 0);
    checkNz(f8959, f8959Fields.line3Form8919Wages, f.form8919?.totalWagesCents ?? 0);
  }
  const sseCopies = copiesOf("f1040sse");
  if (sseCopies && sseCopies.length > 0) {
    const read0 = (copy: FormFieldValues, field: string) =>
      copy.text[field] === undefined ? 0n : readFieldCents(issues, "supporting", copy.text, field);
    for (const copy of sseCopies) {
      const expected8d =
        read0(copy, SCHEDULE_SE_FIELDS.line8aSsWages) +
        read0(copy, SCHEDULE_SE_FIELDS.line8bForm4137SsTips) +
        read0(copy, SCHEDULE_SE_FIELDS.line8cForm8919SsWages);
      checkEqual(
        issues,
        "supporting",
        "line_mismatch",
        read0(copy, SCHEDULE_SE_FIELDS.line8dTotalWages),
        expected8d,
        SCHEDULE_SE_FIELDS.line8dTotalWages,
      );
    }
  }
}
