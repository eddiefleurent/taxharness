export { findUnknownKeys, safeKeyLabel, taxInputJsonSchema, unknownKeyIssues } from "../../pipeline/input/unknown-keys.js";
export { unitSanityHints } from "./unit-sanity-hints.js";

import { evaluateExportReadiness } from "../../export/index.js";
import type { EngineWarning } from "../../tax/core/engine-warning.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { warningReadinessPolicy } from "../../tax/index.js";
import { plainMessageFor } from "./blocker-prompts.js";
import { type SanitizedDiagnostic, sanitizeDiagnostics } from "./sanitize.js";

export interface BlockingReason {
  code: string;
  message: string;
  plainMessage?: string;
  fieldPath?: string;
  confirmable?: boolean;
  confirmLabel?: string;
}

interface ReadinessReport {
  filingReadiness: "ready" | "draft";
  blockingReasons: BlockingReason[];
  manualSteps: BlockingReason[];
}

export const STATE_SUPERSEDED_BY_PART_YEAR_CODE = "STATE_SUPERSEDED_BY_PART_YEAR_STATES";

export function partYearStateSupersessionWarning(
  input: Pick<TaxReturnInput, "state" | "partYearStates">,
  existingWarnings: readonly { code: string }[] = [],
): { code: string; message: string } | null {
  const entries = input.partYearStates;
  if (!entries || entries.length === 0 || input.state === "none") return null;
  if (entries.some((entry) => entry.state === input.state)) return null;
  if (existingWarnings.some((warning) => warning.code === "STATE_NOT_IN_PART_YEAR_STATES")) return null;
  const listed = entries.map((entry) => entry.state).join(", ");
  return {
    code: STATE_SUPERSEDED_BY_PART_YEAR_CODE,
    message: `partYearStates (${listed}) replaces full-year state (${input.state}), so no ${input.state} return is calculated. Add ${input.state} to partYearStates (e.g. residency: "full_year" or "part_year") to include it, or set state to "none".`,
  };
}

export function mcpReturnWarnings<T extends { code: string; message: string }>(
  input: Pick<TaxReturnInput, "state" | "partYearStates">,
  warnings: readonly T[],
): Array<{ code: string; message: string }> {
  const extra = partYearStateSupersessionWarning(input, warnings);
  return extra ? [...warnings, extra] : [...warnings];
}

export function stateScopeHints(input: Pick<TaxReturnInput, "state" | "partYearStates">): string[] {
  const warning = partYearStateSupersessionWarning(input);
  return warning ? [warning.message] : [];
}

const BLOCKER_FIELD_PATHS: ReadonlyMap<string, string> = new Map([
  ["W2_CODE_W_HSA_COVERAGE_MISSING", "hsa"],
  ["FORM_1099G_STATE_REFUND_REVIEW", "priorYearStateRefundWorksheet"],
  ["FORM_8615_PARENT_INFO_MISSING", "form8615"],
  ["FORM_8615_SIBLING_PREFERENTIAL_REVIEW", "form8615.otherChildrenPreferentialIncome"],
  ["FORM_2210_UNDERPAYMENT_REVIEW", "form2210"],
  ["FORM_2210_PENALTY_UNRESOLVED", "form2210"],
  ["MFS_SPOUSE_ITEMIZING_CHECK", "spouseItemizes"],
  ["FORM_6251_PRIVATE_ACTIVITY_BOND_REVIEW", "privateActivityBondAmtConfirmed"],
]);

export function fieldPathFor(code: string): string | undefined {
  const mapped = BLOCKER_FIELD_PATHS.get(code);
  if (mapped !== undefined) return mapped;
  if (code === "CENTS_ESTIMATE") return "roundingMode";
  if (code.startsWith("DEPENDENT_CREDIT_")) return "federalDependentCredits";
  if (code === "W2_OWNER_UNCONFIRMED" || code === "W2_STATE_MISSING") return "w2s";
  if (warningReadinessPolicy(code)?.disposition === "confirmable") return "reviewedWarnings";
  return undefined;
}

function warningTargetFieldPath(warning: EngineWarning): string | undefined {
  const target = warning.target;
  if (!target?.group) return undefined;
  const base = target.index !== undefined ? `${target.group}[${target.index}]` : target.group;
  return target.field ? `${base}.${target.field}` : base;
}

function warningFieldPathsByCode(warnings: readonly EngineWarning[]): Map<string, string> {
  const paths = new Map<string, string>();
  for (const warning of warnings) {
    if (paths.has(warning.code)) continue;
    const path = warningTargetFieldPath(warning);
    if (path) paths.set(warning.code, path);
  }
  return paths;
}

export function attachBlockerFieldPaths(
  items: readonly SanitizedDiagnostic[],
  warningPaths?: ReadonlyMap<string, string>,
): BlockingReason[] {
  return items.map((item) => {
    const fieldPath = BLOCKER_FIELD_PATHS.get(item.code) ?? warningPaths?.get(item.code) ?? fieldPathFor(item.code);
    const plainMessage = plainMessageFor(item.code, item.message);
    return { ...item, ...(plainMessage ? { plainMessage } : {}), ...(fieldPath ? { fieldPath } : {}) };
  });
}

export function readinessReport(
  input: TaxReturnInput,
  result: TaxCalculationResult,
  sanitize: (message: string) => string,
): ReadinessReport {
  const { readiness } = evaluateExportReadiness(input, result, { parsedInput: input });
  const warningPaths = warningFieldPathsByCode(result.warnings);
  const blockingReasons = attachBlockerFieldPaths(sanitizeDiagnostics(readiness.reasons, sanitize), warningPaths);
  const manualSteps = attachBlockerFieldPaths(sanitizeDiagnostics(readiness.manualSteps, sanitize), warningPaths);
  return { filingReadiness: readiness.status, blockingReasons, manualSteps };
}
