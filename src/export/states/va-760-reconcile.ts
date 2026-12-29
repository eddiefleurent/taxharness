import { sumSafeCents } from "../../tax/core/money.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../tax/core/schemas.js";
import { enumerateStateWithholding, type StateReturnResult } from "../../tax/states/client.js";
import { stateLineCents } from "./state-field-map-kit.js";
import type { StateArithmeticReconcileCheck, StateFieldReconcileCheck, StateTextReconcileCheck } from "./state-pdf-plan.js";
import { VA_760_FIELDS as F } from "./va-760-field-map.js";

const isJoint = (input: TaxReturnInputDraft): boolean => input.filingStatus === "mfj" && !input.qualifyingSurvivingSpouse;

function spouseWithholdingCents(draft: TaxReturnInputDraft, s: StateReturnResult): number {
  if (!isJoint(draft)) return 0;
  const entries = enumerateStateWithholding(TaxReturnInputSchema.parse(draft), "VA", "spouse");
  return Math.min(s.withholdingCents, sumSafeCents(entries.map((entry) => entry.withheldCents)));
}

const fromLine = (field: string, line: string): StateFieldReconcileCheck => ({
  field,
  expectedCents: (_i, s) => stateLineCents(s, line) ?? 0,
});

export const VA_760_RECONCILE_FIELDS: readonly StateFieldReconcileCheck[] = [
  { field: F.netTax, expectedCents: (_i, s) => stateLineCents(s, "18") ?? s.totalTaxCents },
  { field: F.stateRefund, expectedCents: (_i, s) => stateLineCents(s, "6") },
  fromLine(F.ageDeduction, "4"),
  fromLine(F.socialSecurity, "5"),
  fromLine(F.subtractions, "7"),
  fromLine(F.exemptions, "12"),
  fromLine(F.scheduleAdjDeductions, "13"),
  fromLine(F.totalDeductions, "14"),
  fromLine(F.taxAmount, "16"),
  fromLine(F.spouseVagi, "17a"),
  fromLine(F.spouseTaxAdjustment, "17"),
  { field: F.spouseWithholding, expectedCents: (i, s) => spouseWithholdingCents(i, s) },
  { field: F.withholding, expectedCents: (i, s) => sumSafeCents([s.withholdingCents, -spouseWithholdingCents(i, s)]) },
];

export const VA_760_RECONCILE_TEXT: readonly StateTextReconcileCheck[] = [
  { field: F.filingStatus, expected: (i) => (isJoint(i) ? "2" : i.filingStatus === "mfs" ? "3" : "1") },
  { field: F.exemptionCountA, expected: (i) => String((isJoint(i) ? 2 : 1) + (i.federalDependentCredits?.dependents?.length ?? 0)) },
];

const sum = (
  label: string,
  add: readonly string[],
  equals: string,
  subtract: readonly string[] = [],
  toleranceCents = 200,
): StateArithmeticReconcileCheck => ({ label, add, subtract, equals, toleranceCents });

export const VA_760_ARITHMETIC_CHECKS: readonly StateArithmeticReconcileCheck[] = [
  sum("va_exemptions", [F.exemptionDollarsA, F.exemptionDollarsB], F.exemptions),
  sum("va_age_split", [F.youAgeDeduction, F.spouseAgeDeduction], F.ageDeduction),
  sum("va_total_subtractions", [F.ageDeduction, F.socialSecurity, F.stateRefund, F.subtractions], F.totalSubtractions),
  sum("va_agi", [F.line3Subtotal], F.vaAgi, [F.totalSubtractions], 300),
  sum("va_total_deductions", [F.itemizedDeductions, F.standardDeduction, F.exemptions, F.scheduleAdjDeductions], F.totalDeductions),
  sum("va_taxable", [F.vaAgi], F.taxableIncome, [F.totalDeductions]),
  { ...sum("va_net_tax", [F.taxAmount], F.netTax, [F.spouseTaxAdjustment]), clampMinZero: true },
  sum(
    "va_total_payments",
    [
      F.withholding,
      F.spouseWithholding,
      F.estimatedPayments,
      F.priorYearApplied,
      F.extensionPayments,
      F.creditLowIncome,
      F.creditOtherState,
      F.creditSchCr,
    ],
    F.totalPayments,
    [],
    500,
  ),
];
