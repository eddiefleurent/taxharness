import { describe, expect, it } from "vitest";
import type { FormFieldValues } from "../../src/export/field-format.js";
import { createSupportingReconciler } from "../../src/export/reconcile/runtime-reconcile-helpers.js";
import type { ExportReconciliationIssue, SupportingFormValuesMap } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import type { TaxCalculationResult } from "../../src/tax/engine.js";

function makeResult(roundingMode: "exact" | "wholeDollar" = "exact"): TaxCalculationResult {
  return { federal: { roundingMode } } as TaxCalculationResult;
}

function makeForm(text: Record<string, string>): FormFieldValues {
  return { text, checkboxes: {}, warnings: [] };
}

describe("createSupportingReconciler", () => {
  it("rounds expected cents according to federal roundingMode", () => {
    const exactIssues: ExportReconciliationIssue[] = [];
    const exactRec = createSupportingReconciler(makeResult("exact"), {}, exactIssues);
    expect(exactRec.exact(12345)).toBe(12345n);

    const wholeIssues: ExportReconciliationIssue[] = [];
    const wholeRec = createSupportingReconciler(makeResult("wholeDollar"), {}, wholeIssues);
    expect(wholeRec.exact(12350)).toBe(12400n);
    expect(wholeRec.exact(12349)).toBe(12300n);
  });

  it("resolves single and multi-copy forms via copiesOf and primary", () => {
    const single = makeForm({ line1: "100.00" });
    const copyA = makeForm({ line1: "50.00" });
    const copyB = makeForm({ line1: "75.00" });
    const forms: SupportingFormValuesMap = { f1040s1: single, f1040sc: [copyA, copyB] };
    const rec = createSupportingReconciler(makeResult(), forms, []);

    expect(rec.copiesOf("f1040s1")).toEqual([single]);
    expect(rec.primary("f1040s1")).toBe(single);
    expect(rec.copiesOf("f1040sc")).toEqual([copyA, copyB]);
    expect(rec.primary("f1040sc")).toBe(copyA);
    expect(rec.copiesOf("f8615")).toBeUndefined();
    expect(rec.primary("f8615")).toBeUndefined();
  });

  it("enforces check, checkNz, and checkIfPresent semantics", () => {
    const issues: ExportReconciliationIssue[] = [];
    const rec = createSupportingReconciler(makeResult(), {}, issues);
    const form = makeForm({ a: "100.00", b: "25.00" });

    rec.check(form, "a", 10_000);
    rec.checkNz(form, "missing", 0);
    rec.checkIfPresent(form, "missing", 5_000);
    expect(issues).toEqual([]);

    rec.checkNz(form, "b", 5_000);
    rec.checkIfPresent(form, "b", 5_000);
    expect(issues).toHaveLength(2);
    expect(issues.every((i) => i.code === "line_mismatch")).toBe(true);
  });

  it("checks zero expected values and treats missing fields as zero in strict sumCheck by default", () => {
    const mismatchIssues: ExportReconciliationIssue[] = [];
    const mismatchRec = createSupportingReconciler(makeResult(), {}, mismatchIssues);
    mismatchRec.sumCheck([makeForm({ line12: "10.00" })], "line12", 0);
    expect(mismatchIssues).toHaveLength(1);
    expect(mismatchIssues[0]?.code).toBe("line_mismatch");

    const missingIssues: ExportReconciliationIssue[] = [];
    const missingRec = createSupportingReconciler(makeResult(), {}, missingIssues);
    missingRec.sumCheck([makeForm({ line12: "10.00" }), makeForm({})], "line12", 1_000);
    expect(missingIssues).toEqual([]);
    missingRec.sumCheck([makeForm({ line12: "10.00" }), makeForm({})], "line12", 2_000);
    expect(missingIssues).toHaveLength(1);
    expect(missingIssues[0]?.code).toBe("line_mismatch");
  });

  it("skips zero expected values and missing fields with sumCheckNz or explicit options", () => {
    const issues: ExportReconciliationIssue[] = [];
    const rec = createSupportingReconciler(makeResult(), {}, issues);
    const copies = [makeForm({ line12: "10.00" }), makeForm({})];

    rec.sumCheckNz(copies, "line12", 0);
    expect(issues).toEqual([]);

    rec.sumCheckNz(copies, "line12", 1_000);
    expect(issues).toEqual([]);

    rec.sumCheck(copies, "line12", 2_000, { skipZeroExpected: true, skipMissingFields: true });
    expect(issues).toHaveLength(1);
    expect(issues[0]?.code).toBe("line_mismatch");
  });
});
