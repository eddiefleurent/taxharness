import type { AttachedIrsForms } from "./attached-irs-forms.js";
import type { TaxCalculationResult } from "./results.js";

interface PassThroughFilingStep {
  code: string;
  message: string;
}

type Federal = TaxCalculationResult["federal"];

function names(list: readonly string[]): string {
  return list.join(", ");
}

export function passThroughFilingSteps(federal: Federal, attached: AttachedIrsForms): PassThroughFilingStep[] {
  const steps: PassThroughFilingStep[] = [];
  const sCorps = (federal.form7203s ?? []).filter(
    (r) =>
      r.allowedLossCents > 0 ||
      r.suspendedLossCents > 0 ||
      r.line6DistributionsCents > 0 ||
      r.loans.some((loan) => loan.line19RepaymentCents > 0),
  );
  if (sCorps.length)
    steps.push({
      code: "FORM_7203_ATTACH",
      message: `Complete and attach Form 7203 for ${names(sCorps.map((r) => r.entityName))} using the stock and debt basis figures on the transfer sheet.`,
    });
  const atRisk = (federal.form6198s ?? []).filter((r) => r.line5ProfitLossCents < 0 || r.recaptureCents > 0);
  if (atRisk.length)
    steps.push({
      code: "FORM_6198_ATTACH",
      message: `Complete and attach Form 6198 for ${names(atRisk.map((r) => r.activityName))} using the at-risk figures on the transfer sheet.`,
    });
  const credit = federal.form8801;
  if (credit && credit.priorCreditAvailableCents > 0 && federal.priorYearAmtCreditUsedCents === 0 && !attached.has("f8801"))
    steps.push({
      code: "FORM_8801_CARRYFORWARD",
      message:
        "Complete and attach Form 8801 to carry the unused prior-year minimum tax credit forward, using the Form 8801 figures on the transfer sheet.",
    });
  return steps;
}
