import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { scheduleOneADeductionsCents } from "../../tax/index.js";
import { acroFormYearPipeline } from "../acroform-year-registry.js";
import { FORM_8863_FIELDS } from "../federal/f8863-fields.js";
import { createSupportingReconciler } from "./runtime-reconcile-helpers.js";
import type { SupportingFormValuesMap } from "./runtime-reconcile-shared.js";
import { checkEqual, type ExportReconciliationIssue } from "./runtime-reconcile-shared.js";

function checkRatioFields(
  issues: ExportReconciliationIssue[],
  text: Record<string, string>,
  wholeField: string,
  fracField: string,
  expectedWhole: string,
  expectedFrac: string,
): void {
  if ((text[wholeField] ?? "").trim() !== expectedWhole) {
    issues.push({ scope: "supporting", code: "line_mismatch", field: wholeField });
  }
  if ((text[fracField] ?? "").trim() !== expectedFrac) {
    issues.push({ scope: "supporting", code: "line_mismatch", field: fracField });
  }
}

export function reconcileSchedule1AAndForm8863(
  result: TaxCalculationResult,
  forms: SupportingFormValuesMap,
  issues: ExportReconciliationIssue[],
): void {
  const f = result.federal;
  const { check, copiesOf, primary, sumCheck } = createSupportingReconciler(result, forms, issues);

  const s1a = primary("f1040s1a");
  if (s1a) {
    const s1aYear = acroFormYearPipeline(f.taxYear).supportingReconcile.f1040s1a;
    const fields = s1aYear.fields;
    const totalField = s1aYear.layout === "2026" ? s1aYear.fields.line44Total : s1aYear.fields.line38Total;
    const expectedTotal = s1aYear.layout === "2026" ? scheduleOneADeductionsCents(f) : f.obbbDeductionsCents;
    if (f.obbbDeductions) {
      check(s1a, fields.line2aPuertoRicoExclusion, f.obbbDeductions.puertoRicoExclusionAddBackCents);
      check(s1a, fields.line2bForm2555Exclusion, f.obbbDeductions.form2555ExclusionAddBackCents);
      check(s1a, fields.line2cForm2555HousingDeduction, f.obbbDeductions.form2555HousingDeductionAddBackCents);
      check(s1a, fields.line2dForm4563Exclusion, f.obbbDeductions.form4563ExclusionAddBackCents);
      check(s1a, fields.line2eTotalAdjustments, sumSafeCents([f.obbbDeductions.magiCents, -f.agiCents]));
      check(s1a, fields.line3Magi, f.obbbDeductions.magiCents);
    }
    check(s1a, totalField, expectedTotal);
  }

  const f8863Copies = copiesOf("f8863");
  if (f8863Copies && f8863Copies.length > 0 && f.form8863) {
    const credit = f.form8863;
    const f8863 = f8863Copies[0];
    if (f8863) {
      const remaining = Math.max(0, sumSafeCents([credit.phaseoutEndCents, -credit.magiCents]));
      const width = sumSafeCents([credit.phaseoutEndCents, -credit.phaseoutStartCents]);
      const thousandths = width > 0 ? (remaining >= width ? 1000 : Math.round((remaining / width) * 1000)) : 0;
      const expectedWhole = String(Math.floor(thousandths / 1000));
      const expectedFrac = String(thousandths % 1000).padStart(3, "0");

      check(f8863, FORM_8863_FIELDS.line1, credit.tentativeAotcCents);
      check(f8863, FORM_8863_FIELDS.line2, credit.phaseoutEndCents);
      check(f8863, FORM_8863_FIELDS.line3, credit.magiCents);
      check(f8863, FORM_8863_FIELDS.line4, remaining);
      check(f8863, FORM_8863_FIELDS.line5, width);
      checkRatioFields(issues, f8863.text, FORM_8863_FIELDS.line6Whole, FORM_8863_FIELDS.line6Frac, expectedWhole, expectedFrac);
      check(f8863, FORM_8863_FIELDS.line7, credit.phasedOutAotcCents);
      check(f8863, FORM_8863_FIELDS.line8, f.educationRefundableCreditCents);
      check(f8863, FORM_8863_FIELDS.line19, f.educationNonrefundableCreditCents);

      if (credit.tentativeLlcCents > 0) {
        check(f8863, FORM_8863_FIELDS.line13, credit.phaseoutEndCents);
        check(f8863, FORM_8863_FIELDS.line14, credit.magiCents);
        check(f8863, FORM_8863_FIELDS.line15, remaining);
        check(f8863, FORM_8863_FIELDS.line16, width);
        checkRatioFields(issues, f8863.text, FORM_8863_FIELDS.line17Whole, FORM_8863_FIELDS.line17Frac, expectedWhole, expectedFrac);
        check(f8863, FORM_8863_FIELDS.line18, credit.phasedOutLlcCents);
      }
    }
    const claimedStudents = credit.students.filter(
      (student) => student.qualifiedExpensesCents > 0 && (student.creditType === "llc" || student.aotcEligible),
    );
    checkEqual(
      issues,
      "supporting",
      "copy_count_mismatch",
      BigInt(f8863Copies.length),
      BigInt(Math.max(1, claimedStudents.length)),
      "f8863",
    );
    sumCheck(f8863Copies, FORM_8863_FIELDS.line30, credit.tentativeAotcCents);
    sumCheck(
      f8863Copies,
      FORM_8863_FIELDS.line31,
      sumSafeCents(claimedStudents.filter((student) => student.creditType === "llc").map((student) => student.qualifiedExpensesCents)),
    );
  }
}
