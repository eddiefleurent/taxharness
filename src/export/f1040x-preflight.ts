import type { TaxReturnInput } from "../tax/core/schemas.js";
import { calculateReturn, type TaxCalculationResult } from "../tax/engine.js";
import {
  type AmendmentReport,
  AuditInputSchema,
  amendmentInputs,
  calculateAmendment,
  type FiledValues,
  type FilingReadinessReason,
  hasUnresolvedW2Owners,
  markUnresolvedW2Owners,
  statesMissingPaymentHistory,
} from "../tax/index.js";
import { evaluateExportReadiness } from "./export-readiness.js";
import { ExportValidationError } from "./pdf/pdf-field-apply.js";
import { ExportReconciliationError } from "./reconcile/runtime-reconcile-shared.js";

function dedupeManualSteps(steps: readonly FilingReadinessReason[]): FilingReadinessReason[] {
  const seen = new Set<string>();
  const result: FilingReadinessReason[] = [];
  for (const step of steps) {
    const key = `${step.code}\0${step.message}`;
    if (!seen.has(key)) {
      seen.add(key);
      result.push(step);
    }
  }
  return result;
}

function gateFor(
  input: TaxReturnInput,
  result: TaxCalculationResult,
  additionalReasons: readonly FilingReadinessReason[] = [],
  manualSteps: readonly FilingReadinessReason[] = [],
) {
  const gate = evaluateExportReadiness(input, result, { additionalReasons, manualSteps, parsedInput: input });
  return {
    ok: result.invariants.length === 0 && gate.ok,
    status: gate.readiness.status,
    reasons: gate.readiness.reasons,
    manualSteps: gate.readiness.manualSteps,
  };
}

export function amendmentExportReadiness(
  corrected: TaxReturnInput,
  raw: unknown,
  additionalReasons: readonly FilingReadinessReason[] = [],
  additionalManualSteps: readonly FilingReadinessReason[] = [],
) {
  const input = AuditInputSchema.parse(corrected);
  const { baseline, args } = amendmentInputs(input, raw);
  if (hasUnresolvedW2Owners(corrected)) markUnresolvedW2Owners(input);
  if (typeof raw === "object" && raw !== null) {
    const source = args.previouslyAdjusted && "adjusted" in raw ? raw.adjusted : "original" in raw ? raw.original : undefined;
    if (hasUnresolvedW2Owners(source)) markUnresolvedW2Owners(baseline);
  }
  const before = calculateReturn(baseline);
  const after = calculateReturn(input);
  const baselineGate = gateFor(baseline, before);
  const correctedGate = gateFor(input, after, additionalReasons, additionalManualSteps);
  return { input, baseline, args, before, after, baselineGate, correctedGate, ok: baselineGate.ok && correctedGate.ok };
}

type AmendmentReadinessGate = ReturnType<typeof amendmentExportReadiness>;
type AmendmentReadinessReason = AmendmentReadinessGate["baselineGate"]["reasons"][number];
type AmendmentInvariant = AmendmentReadinessGate["before"]["invariants"][number];
type AmendmentDiagnosticLike = { code: string; message: string; confirmable?: boolean; confirmLabel?: string };

export class MissingStatePaymentsError extends Error {
  readonly code = "missing_state_payments" as const;
  readonly missingStates: string[];
  constructor(missingStates: string[], message: string) {
    super(message);
    this.name = "MissingStatePaymentsError";
    this.missingStates = missingStates;
  }
}

interface AmendmentBlockedPreflight {
  ok: false;
  error: "export_blocked_not_ready";
  gate: AmendmentReadinessGate;
  status: AmendmentReadinessGate["correctedGate"]["status"];
  baseline: {
    status: AmendmentReadinessGate["baselineGate"]["status"];
    reasons: AmendmentReadinessReason[];
    invariants: AmendmentInvariant[];
  };
  corrected: {
    status: AmendmentReadinessGate["correctedGate"]["status"];
    reasons: AmendmentReadinessReason[];
    invariants: AmendmentInvariant[];
  };
  reasons: AmendmentReadinessReason[];
  manualSteps: AmendmentReadinessReason[];
  invariants: AmendmentInvariant[];
}

interface AmendmentMissingStatePaymentsPreflight {
  ok: false;
  error: "missing_state_payments";
  gate: AmendmentReadinessGate;
  missingStates: string[];
  message: string;
}

type AmendmentPreflightResult =
  { ok: true; gate: AmendmentReadinessGate; report?: AmendmentReport } | AmendmentBlockedPreflight | AmendmentMissingStatePaymentsPreflight;

interface AmendmentPreflightOptions {
  mode?: "draft" | "packet";
  filedValues?: FiledValues;
  manualSteps?: readonly FilingReadinessReason[];
}

export function preflightAmendmentExport(
  corrected: TaxReturnInput,
  amendment: unknown,
  additionalReasons: readonly FilingReadinessReason[] = [],
  options: AmendmentPreflightOptions = {},
): AmendmentPreflightResult {
  const gate = amendmentExportReadiness(corrected, amendment, additionalReasons, options.manualSteps);
  if (!gate.ok) {
    const baseline = { status: gate.baselineGate.status, reasons: [...gate.baselineGate.reasons], invariants: [...gate.before.invariants] };
    const correctedBlock = {
      status: gate.correctedGate.status,
      reasons: [...gate.correctedGate.reasons],
      invariants: [...gate.after.invariants],
    };
    const status = gate.correctedGate.status !== "ready" ? gate.correctedGate.status : gate.baselineGate.status;
    return {
      ok: false,
      error: "export_blocked_not_ready",
      gate,
      status,
      baseline,
      corrected: correctedBlock,
      reasons: [...baseline.reasons, ...correctedBlock.reasons],
      manualSteps: dedupeManualSteps([...gate.correctedGate.manualSteps, ...gate.baselineGate.manualSteps]),
      invariants: [...baseline.invariants, ...correctedBlock.invariants],
    };
  }
  const mode = options.mode ?? "packet";
  if (mode === "packet") {
    const report = calculateAmendment(
      gate.input,
      gate.args,
      (candidate) => (candidate === gate.input ? gate.after : gate.before),
      options.filedValues,
    );
    const missingStates = statesMissingPaymentHistory(report, gate.args.statePayments);
    if (missingStates.length > 0) {
      const needed = missingStates.map((st) => `amendment.statePayments.${st} = { paidCents, overpaymentCents }`).join("; ");
      const message = `Packet 1040-X export blocked: missing prior state payment history for changed state(s) ${missingStates.join(", ")}. Provide ${needed} (even if both are 0).`;
      return { ok: false, error: "missing_state_payments", gate, missingStates, message };
    }
    return { ok: true, gate, report };
  }
  return { ok: true, gate };
}

export function buildAmendmentBlockedPayload(
  blocked: AmendmentBlockedPreflight,
  sanitizeDiagnosticsList: (items: readonly AmendmentDiagnosticLike[]) => unknown[],
  mode: "draft" | "packet" = "draft",
): Record<string, unknown> {
  const baseline = {
    status: blocked.baseline.status,
    reasons: sanitizeDiagnosticsList(blocked.baseline.reasons),
    invariants: sanitizeDiagnosticsList(blocked.baseline.invariants),
  };
  const corrected = {
    status: blocked.corrected.status,
    reasons: sanitizeDiagnosticsList(blocked.corrected.reasons),
    invariants: sanitizeDiagnosticsList(blocked.corrected.invariants),
  };
  const invariants = [...baseline.invariants, ...corrected.invariants];
  const prefix = mode === "packet" ? "Packet" : "Draft";
  return {
    error: "export_blocked_not_ready",
    message:
      invariants.length > 0
        ? `${prefix} 1040-X export blocked: unresolved tax invariants.`
        : `${prefix} 1040-X export blocked: baseline or corrected return is not ready for filing.`,
    status: blocked.status,
    baseline,
    corrected,
    reasons: [...baseline.reasons, ...corrected.reasons],
    invariants,
  };
}

interface MappedAmendmentExportError {
  kind: "validation" | "reconciliation";
  httpStatus: 422;
  payload: { error: "export_validation_failed" | "export_reconciliation_failed"; code: string; issues: Array<Record<string, unknown>> };
  details: Array<Record<string, unknown>>;
}

export function mapAmendmentExportError(
  error: unknown,
  sanitize: (text: string) => string = (text) => text,
): MappedAmendmentExportError | null {
  if (error instanceof ExportValidationError) {
    const issues = error.diagnostics.map((diagnostic) => ({
      ...diagnostic,
      formLabel: sanitize(diagnostic.formLabel),
      fieldName: sanitize(diagnostic.fieldName),
      ...(diagnostic.actualType !== undefined ? { actualType: sanitize(diagnostic.actualType) } : {}),
    }));
    return {
      kind: "validation",
      httpStatus: 422,
      payload: { error: "export_validation_failed", code: sanitize(error.code), issues },
      details: issues,
    };
  }
  if (error instanceof ExportReconciliationError) {
    const issues = error.issues.map((issue) => ({
      ...issue,
      code: sanitize(issue.code),
      ...(issue.field !== undefined ? { field: sanitize(issue.field) } : {}),
    }));
    return {
      kind: "reconciliation",
      httpStatus: 422,
      payload: { error: "export_reconciliation_failed", code: sanitize(error.code), issues },
      details: issues,
    };
  }
  return null;
}
