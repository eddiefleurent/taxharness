import type { EngineWarning } from "../../core/engine-warning.js";
import { isIraDistribution, taxableAmountFor1099R } from "../../core/form-1099r-helpers.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { Form1099R, TaxReturnInput } from "../../core/schemas.js";
import { filerCount } from "../brackets.js";

const reportedForms = (input: TaxReturnInput): Form1099R[] =>
  input.form1099Rs.filter((form) => (form.owner ?? "primary") === "primary" || filerCount(input) === 2);

export function governmentRetirementCents(
  input: TaxReturnInput,
  type: NonNullable<Form1099R["governmentRetirementType"]>,
  math: LineMath,
): number {
  return sumSafeCents(
    reportedForms(input)
      .filter((form) => form.governmentRetirementType === type)
      .map((form) => math.line(taxableAmountFor1099R(form))),
  );
}

export function governmentRetirementWarnings(input: TaxReturnInput): EngineWarning[] {
  const unmarked = reportedForms(input).some(
    (form) => form.governmentRetirementType === undefined && !isIraDistribution(form) && taxableAmountFor1099R(form) > 0,
  );
  if (!unmarked) return [];
  return [
    {
      code: "STATE_GOVERNMENT_RETIREMENT_REVIEW",
      message:
        "North and South Carolina deduct military and other uniformed services retired pay, and North Carolina also deducts government pensions covered by the Bailey settlement. Set governmentRetirementType on each pension Form 1099-R to uniformed_services, bailey or other.",
    },
  ];
}
