import { sumSafeCents } from "../../tax/core/money.js";

export interface Form5329PartTwoAmounts {
  line5DistributionsCents: number;
  line6ExceptionsCents: number;
  line7SubjectToTaxCents: number;
  line8AdditionalTaxCents: number;
}

interface Form1099QPartTwoSource {
  forms: ReadonlyArray<{ taxableEarningsCents: number; penaltyExceptionAmountCents: number }>;
  totalTaxableEarningsCents: number;
  totalAdditionalTaxCents: number;
}

export function form5329PartTwoAmounts(form1099Q: Form1099QPartTwoSource | undefined): Form5329PartTwoAmounts {
  if (!form1099Q) {
    return { line5DistributionsCents: 0, line6ExceptionsCents: 0, line7SubjectToTaxCents: 0, line8AdditionalTaxCents: 0 };
  }
  const line5DistributionsCents = form1099Q.totalTaxableEarningsCents;
  const line6ExceptionsCents = sumSafeCents(
    form1099Q.forms.map((form) => Math.min(form.taxableEarningsCents, form.penaltyExceptionAmountCents)),
  );
  const line7SubjectToTaxCents = sumSafeCents(
    form1099Q.forms.map((form) => Math.max(0, sumSafeCents([form.taxableEarningsCents, -form.penaltyExceptionAmountCents]))),
  );
  return {
    line5DistributionsCents,
    line6ExceptionsCents,
    line7SubjectToTaxCents,
    line8AdditionalTaxCents: form1099Q.totalAdditionalTaxCents,
  };
}
