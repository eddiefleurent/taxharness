import type { LineMath } from "./core/line-math.js";
import { sumSafeCents } from "./core/money.js";
import { type ReturnTaxParams, taxParamsFor } from "./core/params.js";
import type { TaxReturnInput, TaxReturnInputDraft } from "./core/schemas.js";
import { isIraDistribution, taxableAmountFor1099R } from "./form-8606.js";

export function disabilityPensionEarnedIncomeCents(
  input: Pick<TaxReturnInput, "form1099Rs">,
  params: Pick<ReturnTaxParams, "includesSpouseWages">,
  { line }: Pick<LineMath, "line">,
  owner?: "primary" | "spouse",
): number {
  return sumSafeCents(
    input.form1099Rs
      .filter(
        (form) =>
          form.disabilityBeforeMinimumRetirementAge &&
          !isIraDistribution(form) &&
          (owner === undefined ? params.includesSpouseWages || form.owner !== "spouse" : (form.owner ?? "primary") === owner),
      )
      .map((form) => line(taxableAmountFor1099R(form))),
  );
}

export function disabilityPensionReview(input: TaxReturnInputDraft) {
  const includesSpouseWages = input.taxYear
    ? taxParamsFor(input.taxYear, input.filingStatus ?? "mfj", input.qualifyingSurvivingSpouse === true).includesSpouseWages
    : true;
  return input.form1099Rs?.some(
    (row) =>
      (includesSpouseWages || row.owner !== "spouse") &&
      !row.iraSepSimple &&
      !row.isRothConversion &&
      !row.box7DistributionCode?.trim().toUpperCase().startsWith("S") &&
      row.disabilityBeforeMinimumRetirementAge === undefined &&
      row.box7DistributionCode?.trim().startsWith("3") &&
      row.box1GrossDistributionCents > 0,
  )
    ? ({
        code: "DISABILITY_PENSION_REVIEW",
        message:
          "Check Form 1099-R code 3 with your plan. Taxable employer disability payments before minimum retirement age generally count as wages. TaxHarness treated this as a retirement distribution. Verify income classification and earned income credits with your filer.",
      } as const)
    : undefined;
}
