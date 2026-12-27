import type { EngineWarning } from "../core/engine-warning.js";
import type { NcD400Result } from "../core/index.js";
import type { LineMath } from "../core/line-math.js";
import { sumSafeCents } from "../core/money.js";
import type { StateCode, TaxReturnInput } from "../core/schemas.js";
import { stateName, stateSupport } from "./registry.js";
import type { StateFederalContext, StateReturnLine, StateReturnResult } from "./types.js";
import { collectStateWarnings } from "./warnings.js";

export function emptyNcD400(): NcD400Result {
  return {
    federalAgiCents: 0,
    ncAdditionsCents: 0,
    usTreasuryDeductionCents: 0,
    ncAgiDeductionsCents: 0,
    ncChildDeductionPerChildCents: 0,
    ncChildDeductionCents: 0,
    ncStandardDeductionCents: 0,
    ncTotalDeductionsCents: 0,
    ncTaxableIncomeCents: 0,
    ncTaxRate: 0,
    ncTaxCents: 0,
    ncUseTaxCents: 0,
    ncWithheldCents: 0,
    ncEstimatedPaymentsCents: 0,
    ncTotalPaymentsCents: 0,
    ncApplyToEstimatedTaxCents: 0,
    ncVoluntaryContributionsCents: 0,
    refundOrOwedCents: 0,
  };
}

export function uncalculatedStateResult(input: TaxReturnInput, _federal: StateFederalContext, math?: LineMath): StateReturnResult {
  const line = math ? math.line : (cents: number): number => cents;
  const warnings = collectStateWarnings(input);
  const estimatedPaymentsCents =
    input.state === "none"
      ? 0
      : line(input.stateEstimatedPaymentsCents?.[input.state] ?? (input.state === "NC" ? (input.ncEstimatedPaymentsCents ?? 0) : 0));
  if (estimatedPaymentsCents > 0) {
    warnings.push({
      code: "STATE_ESTIMATED_PAYMENTS_NOT_APPLIED",
      message: `No ${input.state} income tax return is calculated, so state estimated payments were not applied to a refund or balance due.`,
    });
  }
  return {
    code: input.state,
    name: stateName(input.state),
    status: stateSupport(input.state),
    formName: null,
    taxableIncomeCents: 0,
    totalTaxCents: 0,
    withholdingCents: 0,
    estimatedPaymentsCents: 0,
    refundCents: 0,
    amountOwedCents: 0,
    lines: [],
    warnings,
  };
}

export function specialTaxStateOutput(params: {
  code: StateCode;
  formName: string | null;
  taxableIncomeCents: number;
  computedTaxCents: number;
  estimatedPaymentsCents: number;
  lines: StateReturnLine[];
  warnings: EngineWarning[];
  line: (cents: number) => number;
}): { state: StateReturnResult; nc: null } {
  const { code, formName, taxableIncomeCents, computedTaxCents, estimatedPaymentsCents, lines, warnings, line } = params;
  const hasComputedReturn = formName !== null;
  if (!hasComputedReturn && estimatedPaymentsCents > 0) {
    warnings.push({
      code: "STATE_ESTIMATED_PAYMENTS_NOT_APPLIED",
      message: `No ${code} income tax return is calculated, so state estimated payments were not applied to a refund or balance due.`,
    });
  }
  const appliedEstimatedCents = hasComputedReturn ? estimatedPaymentsCents : 0;
  const balanceCents = sumSafeCents([appliedEstimatedCents, -computedTaxCents]);
  return {
    state: {
      code,
      name: stateName(code),
      status: computedTaxCents > 0 ? "calculated" : stateSupport(code),
      formName,
      taxableIncomeCents: line(taxableIncomeCents),
      totalTaxCents: line(computedTaxCents),
      withholdingCents: 0,
      estimatedPaymentsCents: appliedEstimatedCents,
      refundCents: Math.max(0, balanceCents),
      amountOwedCents: Math.max(0, -balanceCents),
      lines,
      warnings,
    },
    nc: null,
  };
}
