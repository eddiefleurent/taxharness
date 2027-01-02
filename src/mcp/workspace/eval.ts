import { stateRefundableCreditSummary } from "../../export/filing-plan/filing-plan.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { ApportionedStateReturn, StateReturnResult } from "../../tax/core/state-types.js";
import { calculateReturn } from "../../tax/engine.js";
import { form1040BalanceLines } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { findDuplicateCollectionIdIssues } from "../../workspace/hub-service.js";
import { LOCAL_COMPLEXITY_LIMITS } from "../../workspace/local-limits.js";
import { buildSummaryUsd } from "../core/display-usd.js";
import { type BlockingReason, findUnknownKeys, mcpReturnWarnings, readinessReport, unknownKeyIssues } from "../core/input-diagnostics.js";
import { labelsFrom, parseTaxInput } from "../core/parse-input.js";
import { type ReturnSnapshot, snapshotReturn } from "../core/return-diff.js";
import { withConfirmable } from "../core/review-queue.js";
import { createDiagnosticSanitizer, sanitizeDiagnostics, sanitizeIssues } from "../core/sanitize.js";

export { findDuplicateCollectionIdIssues };

export interface WorkspaceEvaluation {
  data: TaxReturnInput;
  result: TaxCalculationResult | null;
  snapshot: ReturnSnapshot | null;
  report: {
    filingReadiness: "ready" | "draft";
    blockingReasons: BlockingReason[];
    manualSteps: BlockingReason[];
    warnings: Array<{ code: string; message: string; confirmable: boolean }>;
    invariants: Array<{ code: string; message: string }>;
  };
}

type EvaluationOutcome = { ok: true; evaluation: WorkspaceEvaluation } | { ok: false; issues: Array<{ path: string; message: string }> };

export function evaluateWorkspaceInput(raw: unknown): EvaluationOutcome {
  const labels = labelsFrom(raw);
  const unknownKeys = findUnknownKeys(raw);
  const parsed = parseTaxInput(raw, LOCAL_COMPLEXITY_LIMITS);
  const duplicateIds = findDuplicateCollectionIdIssues(raw);
  if (!parsed.ok || unknownKeys.length > 0 || duplicateIds.length > 0) {
    const issues = parsed.ok ? unknownKeyIssues(unknownKeys, "reject") : parsed.issues;
    return { ok: false, issues: sanitizeIssues([...issues, ...duplicateIds], labels) };
  }
  const sanitize = createDiagnosticSanitizer(labels);
  let result: TaxCalculationResult | null = null;
  try {
    result = calculateReturn(parsed.data);
  } catch {
    result = null;
  }
  if (result === null) {
    return {
      ok: true,
      evaluation: {
        data: parsed.data,
        result,
        snapshot: null,
        report: {
          filingReadiness: "draft",
          blockingReasons: [
            { code: "CALCULATION_FAILED", message: "Calculation could not complete; resolve tax invariants before filing." },
          ],
          manualSteps: [],
          warnings: [],
          invariants: [],
        },
      },
    };
  }
  return {
    ok: true,
    evaluation: {
      data: parsed.data,
      result,
      snapshot: snapshotReturn(result),
      report: {
        ...readinessReport(parsed.data, result, sanitize),
        warnings: withConfirmable(sanitizeDiagnostics(mcpReturnWarnings(parsed.data, result.warnings), sanitize)),
        invariants: sanitizeDiagnostics(result.invariants, sanitize),
      },
    },
  };
}

export function totalsOf(evaluation: WorkspaceEvaluation): Record<string, unknown> | null {
  const snapshot = evaluation.snapshot;
  if (!snapshot) return null;
  const balance = evaluation.result ? form1040BalanceLines(evaluation.result.federal) : null;
  const rawStates: ReadonlyArray<StateReturnResult | ApportionedStateReturn> = evaluation.result
    ? evaluation.result.stateReturns && evaluation.result.stateReturns.length > 0
      ? evaluation.result.stateReturns
      : [evaluation.result.state]
    : [];
  const rawByCode = new Map<string, StateReturnResult | ApportionedStateReturn>(rawStates.map((state) => [state.code, state]));
  return {
    taxYear: snapshot.taxYear,
    filingStatus: snapshot.filingStatus,
    ...(evaluation.result ? { summaryUsd: buildSummaryUsd(evaluation.result) } : {}),
    federal: {
      agiCents: snapshot.federal.agiCents,
      taxableIncomeCents: snapshot.federal.taxableIncomeCents,
      totalTaxCents: snapshot.federal.totalTaxCents,
      totalPaymentsCents: snapshot.federal.totalPaymentsCents,
      ...(balance && balance.penaltyCents > 0 ? { estimatedTaxPenaltyCents: balance.penaltyCents } : {}),
      refundOrOwedCents: snapshot.federal.refundOrOwedCents,
    },
    states: Object.entries(snapshot.states).map(([code, state]) => {
      const raw = rawByCode.get(code);
      return {
        code,
        totalTaxCents: state.totalTaxCents,
        ...(raw ? stateRefundableCreditSummary(raw) : {}),
        refundOrOwedCents: state.refundOrOwedCents,
      };
    }),
  };
}
