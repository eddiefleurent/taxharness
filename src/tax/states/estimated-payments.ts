import type { EngineWarning } from "../core/engine-warning.js";
import type { LineMath } from "../core/line-math.js";
import { taxParamsFor } from "../core/params.js";
import type { TaxReturnInput } from "../core/schemas.js";
import { k1PtetScopeWarnings } from "./ptet-settlement.js";
import type { FilingStateCode } from "./registry.js";

export function enteredStateEstimatedPayments(
  input: Partial<Pick<TaxReturnInput, "ncEstimatedPaymentsCents" | "stateEstimatedPaymentsCents">>,
  code: FilingStateCode | "none",
): { cents: number; source: string } {
  const explicit = code === "none" ? undefined : input.stateEstimatedPaymentsCents?.[code];
  if (explicit === undefined && code === "NC") {
    return { cents: input.ncEstimatedPaymentsCents ?? 0, source: "input.ncEstimatedPaymentsCents" };
  }
  return { cents: explicit ?? 0, source: "input.stateEstimatedPaymentsCents" };
}

export function stateEstimatedPaymentsForState(
  input: Partial<Pick<TaxReturnInput, "ncEstimatedPaymentsCents" | "stateEstimatedPaymentsCents">>,
  code: FilingStateCode,
  { line }: Pick<LineMath, "line">,
): number {
  return line(enteredStateEstimatedPayments(input, code).cents);
}

export function unusedStateEstimatedPaymentWarnings(
  input: Pick<TaxReturnInput, "state" | "partYearStates" | "stateEstimatedPaymentsCents" | "ncEstimatedPaymentsCents">,
): EngineWarning[] {
  const active = new Set<string>(input.partYearStates ? input.partYearStates.map((entry) => entry.state) : [input.state]);
  const warnings: EngineWarning[] = Object.entries(input.stateEstimatedPaymentsCents ?? {})
    .filter(([code, cents]) => cents > 0 && !active.has(code))
    .map(([code]) => ({
      code: "STATE_ESTIMATED_PAYMENTS_NOT_APPLIED",
      message: `State estimated payments for ${code} were not applied because ${code} is not part of this return.`,
    }));
  if (input.stateEstimatedPaymentsCents?.NC === undefined && (input.ncEstimatedPaymentsCents ?? 0) > 0 && !active.has("NC")) {
    warnings.push({
      code: "STATE_ESTIMATED_PAYMENTS_NOT_APPLIED",
      message: "State estimated payments for NC were not applied because NC is not part of this return.",
    });
  }
  return warnings;
}

function stateOmittedFromPartYearWarnings(
  input: Pick<TaxReturnInput, "state" | "partYearStates" | "w2s"> &
    Partial<Pick<TaxReturnInput, "taxYear" | "filingStatus" | "qualifyingSurvivingSpouse">>,
): EngineWarning[] {
  const entries = input.partYearStates;
  if (!entries || input.state === "none" || entries.some((entry) => entry.state === input.state)) return [];
  const includesSpouse = taxParamsFor(
    input.taxYear ?? 2025,
    input.filingStatus ?? "mfj",
    input.qualifyingSurvivingSpouse === true,
  ).includesSpouseWages;
  const hasEvidence = input.w2s.some((w2) => (includesSpouse || w2.owner !== "spouse") && w2.state === input.state);
  if (!hasEvidence) return [];
  return [
    {
      code: "STATE_NOT_IN_PART_YEAR_STATES",
      message: `state is ${input.state} and a W-2 reports ${input.state}, but partYearStates lists only ${entries.map((entry) => entry.state).join(", ")}. When partYearStates is set it replaces state, so no ${input.state} return is calculated. Add a ${input.state} entry to partYearStates (full_year, part_year, or nonresident) to include it.`,
      target: { section: "review-section-tech" },
    },
  ];
}

export function stateScopeWarnings(
  input: Pick<TaxReturnInput, "state" | "partYearStates" | "stateEstimatedPaymentsCents" | "ncEstimatedPaymentsCents" | "w2s"> &
    Partial<Pick<TaxReturnInput, "taxYear" | "filingStatus" | "qualifyingSurvivingSpouse" | "k1s" | "ptetNotElectedConfirmed">>,
): EngineWarning[] {
  return [...unusedStateEstimatedPaymentWarnings(input), ...stateOmittedFromPartYearWarnings(input), ...k1PtetScopeWarnings(input)];
}
