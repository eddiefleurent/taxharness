import type { TaxCalculationResult } from "../../tax/engine.js";
import type { Form1116PassiveResult } from "../../tax/index.js";
import { FORM_1116_FIELDS } from "../federal/f1116-fields.js";
import { FORM_1116_2026_FIELDS } from "../federal/f1116-fields-2026.js";
import { createSupportingReconciler } from "./runtime-reconcile-helpers.js";
import type { SupportingFormValuesMap } from "./runtime-reconcile-shared.js";
import { checkEqual, type ExportReconciliationIssue, selectFieldsForYear } from "./runtime-reconcile-shared.js";

type Form1116Category = "passive" | "general" | "foreign_branch" | "section_951a";

function activeBasket(basket: Form1116PassiveResult | undefined): Form1116PassiveResult | undefined {
  if (!basket) return undefined;
  return basket.foreignTaxPaidCents > 0 || basket.priorCarryforwardCents > 0 || basket.carryforwardOutCents > 0 ? basket : undefined;
}

function checkBlank(issues: ExportReconciliationIssue[], text: Record<string, string>, field: string): void {
  if ((text[field] ?? "").trim() !== "") {
    issues.push({ scope: "supporting", code: "line_mismatch", field });
  }
}

export function reconcileForm1116Forms(
  result: TaxCalculationResult,
  forms: SupportingFormValuesMap,
  issues: ExportReconciliationIssue[],
): void {
  const { check, copiesOf } = createSupportingReconciler(result, forms, issues);
  const f1116Copies = copiesOf("f1116");
  if (!f1116Copies) return;

  const f = result.federal;
  const f1116Fields = selectFieldsForYear<Record<keyof typeof FORM_1116_FIELDS, string>>(f.taxYear, FORM_1116_FIELDS, {
    2026: FORM_1116_2026_FIELDS,
  });
  const baskets = (
    [
      { category: "passive", basket: activeBasket(f.form1116) },
      { category: "general", basket: activeBasket(f.form1116General) },
      { category: "foreign_branch", basket: activeBasket(f.form1116ForeignBranch) },
      { category: "section_951a", basket: activeBasket(f.form1116Section951a) },
    ] as const
  ).filter((entry): entry is { category: Form1116Category; basket: Form1116PassiveResult } => entry.basket !== undefined);

  checkEqual(issues, "supporting", "copy_count_mismatch", BigInt(f1116Copies.length), BigInt(baskets.length), "f1116");

  const partFourFields = [
    f1116Fields.line25Section951aCredit,
    f1116Fields.line26ForeignBranchCredit,
    f1116Fields.line27PassiveCredit,
    f1116Fields.line28GeneralCredit,
    f1116Fields.line32TotalCredits,
    f1116Fields.line33SmallerCredit,
    f1116Fields.line34BoycottReduction,
    f1116Fields.line35ForeignTaxCredit,
  ] as const;

  const basketByCategory = new Map<Form1116Category, Form1116PassiveResult>(baskets.map((entry) => [entry.category, entry.basket]));

  baskets.forEach((entry, index) => {
    const copy = f1116Copies[index];
    if (!copy) return;
    check(copy, f1116Fields.line2ColA, entry.basket.relatedExpensesCents);
    check(copy, f1116Fields.line3aColA, entry.basket.line3aDeductionCents);
    check(copy, f1116Fields.line3dColA, entry.basket.grossForeignIncomeCents);
    check(copy, f1116Fields.line21Limitation, entry.basket.limitationCents);
    check(copy, f1116Fields.line24PassiveCredit, entry.basket.allowedCreditCents);
    if (entry.category === "section_951a") {
      checkBlank(issues, copy.text, f1116Fields.line10Carryover);
    }
    if (index === 0) {
      const partFourCategoryLines: ReadonlyArray<readonly [Form1116Category, string]> = [
        ["section_951a", f1116Fields.line25Section951aCredit],
        ["foreign_branch", f1116Fields.line26ForeignBranchCredit],
        ["passive", f1116Fields.line27PassiveCredit],
        ["general", f1116Fields.line28GeneralCredit],
      ];
      for (const [category, field] of partFourCategoryLines) {
        const active = basketByCategory.get(category);
        if (active) {
          check(copy, field, active.allowedCreditCents);
        } else {
          checkBlank(issues, copy.text, field);
        }
      }
      check(copy, f1116Fields.line35ForeignTaxCredit, f.foreignTaxCreditCents);
    } else {
      for (const field of partFourFields) {
        checkBlank(issues, copy.text, field);
      }
    }
  });
}
