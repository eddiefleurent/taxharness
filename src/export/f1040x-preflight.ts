import type { TaxReturnInput } from "../tax/core/schemas.js";
import { amendmentInputs, calculateAmendment, type FiledValues, type FilingReadinessReason } from "../tax/index.js";
import { amendmentExportReadiness } from "./f1040x-fields.js";
import { ExportValidationError } from "./pdf/pdf-field-apply.js";
import { ExportReconciliationError } from "./reconcile/runtime-reconcile-shared.js";

type AmendmentReadinessGate = ReturnType<typeof amendmentExportReadiness>;
type AmendmentReadinessReason = AmendmentReadinessGate["baselineGate"]["reasons"][number];
type AmendmentInvariant = AmendmentReadinessGate["before"]["invariants"][number];
type AmendmentDiagnosticLike = { code: string; message: string; confirmable?: boolean; confirmLabel?: string };

interface AmendmentBlockedPreflight {
  ok: false;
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
  invariants: AmendmentInvariant[];
}

type AmendmentPreflightResult = { ok: true; gate: AmendmentReadinessGate } | AmendmentBlockedPreflight;

export function preflightAmendmentExport(
  corrected: TaxReturnInput,
  amendment: unknown,
  additionalReasons: readonly FilingReadinessReason[] = [],
): AmendmentPreflightResult {
  const gate = amendmentExportReadiness(corrected, amendment, additionalReasons);
  if (gate.ok) return { ok: true, gate };
  const baseline = { status: gate.baselineGate.status, reasons: [...gate.baselineGate.reasons], invariants: [...gate.before.invariants] };
  const correctedBlock = {
    status: gate.correctedGate.status,
    reasons: [...gate.correctedGate.reasons],
    invariants: [...gate.after.invariants],
  };
  const status = gate.correctedGate.status !== "ready" ? gate.correctedGate.status : gate.baselineGate.status;
  return {
    ok: false,
    gate,
    status,
    baseline,
    corrected: correctedBlock,
    reasons: [...baseline.reasons, ...correctedBlock.reasons],
    invariants: [...baseline.invariants, ...correctedBlock.invariants],
  };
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

interface MissingStatePaymentsBlock {
  error: "missing_state_payments";
  missingStates: string[];
  message: string;
}

export function checkMissingAmendmentStatePayments(
  corrected: TaxReturnInput,
  amendment: unknown,
  gate: AmendmentReadinessGate,
  filedValues?: FiledValues,
): MissingStatePaymentsBlock | null {
  const { args } = amendmentInputs(corrected, amendment);
  const preview = calculateAmendment(corrected, amendment, (c) => (c === corrected ? gate.after : gate.before), filedValues);
  const missingStates = preview.states
    .filter((s) => s.changed && s.settlement !== null && !Object.hasOwn(args.statePayments ?? {}, s.code))
    .filter((s) => preview.warnings.some((w) => w.startsWith(`Missing amendment.statePayments.${s.code}:`)))
    .map((s) => s.code);
  if (missingStates.length === 0) return null;
  const needed = missingStates.map((st) => `amendment.statePayments.${st} = { paidCents, overpaymentCents }`).join("; ");
  const message = `Packet 1040-X export blocked: missing prior state payment history for changed state(s) ${missingStates.join(", ")}. Provide ${needed} (even if both are 0).`;
  return { error: "missing_state_payments", missingStates, message };
}
