import {
  buildFilingTransferSheet,
  describeTxfCoverage,
  ExportReconciliationError,
  evaluateExportReadiness,
  exportTxf,
  reconcileTransferSheet,
} from "../../export/index.js";
import { formatUsd } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import { calculateReturn } from "../../tax/engine.js";
import { dispatchFilingToolCall, FILING_TOOLS } from "./filing-tools.js";
import { attachBlockerFieldPaths, mcpReturnWarnings } from "./input-diagnostics.js";
import { prepare } from "./parse-input.js";
import type { McpToolCallResult, McpToolDefinition } from "./protocol.js";
import { isRecord, toolResult } from "./result.js";
import { extractionReviewReasons, pendingExtractionReviews } from "./review-queue.js";
import { type ComplexityLimits, createDiagnosticSanitizer, sanitizeDiagnostics } from "./sanitize.js";
import { COMPACT_TAX_INPUT_OBJECT_SCHEMA, READ_ONLY_ANNOTATIONS } from "./tool-schemas.js";

export const EXPORT_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "taxharness_transfer_sheet",
    title: "Transfer sheet",
    description: "Transfer sheet; no PII",
    inputSchema: COMPACT_TAX_INPUT_OBJECT_SCHEMA,
    outputSchema: {
      type: "object",
      properties: {
        taxYear: { type: "integer" },
        filingStatus: { type: "string" },
        lineCount: { type: "integer" },
        lines: { type: "array" },
        markdown: { type: "string" },
        warnings: { type: "array" },
      },
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: "taxharness_txf",
    title: "Export TXF",
    description: "Anonymized V042 TXF",
    inputSchema: COMPACT_TAX_INPUT_OBJECT_SCHEMA,
    outputSchema: {
      type: "object",
      properties: {
        taxYear: { type: "integer" },
        filingStatus: { type: "string" },
        recordCount: { type: "integer" },
        txf: { type: "string" },
        path: { type: "string" },
        bytes: { type: "integer" },
        warnings: { type: "array" },
        manualEntryNotices: { type: "array" },
      },
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  ...FILING_TOOLS,
];
function anonymizeTxfInput(input: TaxReturnInput): TaxReturnInput {
  const assigned = new Map<string, string>();
  const counters = new Map<string, number>();
  const label = (category: string, raw: string, exact = false): string => {
    const key = `${category}:${exact ? raw.trim() : raw.trim().toLowerCase().replace(/\s+/g, " ")}`;
    let anonymous = assigned.get(key);
    if (anonymous === undefined) {
      const next = (counters.get(category) ?? 0) + 1;
      counters.set(category, next);
      anonymous = `${category} ${next}`;
      assigned.set(key, anonymous);
    }
    return anonymous;
  };
  const businessRef = (ref: string): string => ((input.scheduleCBusinesses ?? []).some((b) => b.id === ref) ? ref : label("Business", ref));
  return {
    ...input,
    w2s: input.w2s.map((w2) => ({ ...w2, employer: label("Employer", w2.employer) })),
    form1099Ints: input.form1099Ints.map((form) => ({ ...form, payer: label("Payer", form.payer) })),
    form1099Divs: input.form1099Divs.map((form) => ({ ...form, payer: label("Payer", form.payer) })),
    form1099Rs: input.form1099Rs.map((form) => ({ ...form, payer: label("Payer", form.payer) })),
    form1099Necs: input.form1099Necs.map((form) => ({
      ...form,
      payer: label("Payer", form.payer),
      ...(form.scheduleCBusinessId !== undefined ? { scheduleCBusinessId: businessRef(form.scheduleCBusinessId) } : {}),
    })),
    form1099Miscs: input.form1099Miscs.map((form) => ({ ...form, payer: label("Payer", form.payer) })),
    form1099Gs: input.form1099Gs.map((form) => ({
      ...form,
      ...(form.payerName !== undefined ? { payerName: label("Payer", form.payerName) } : {}),
    })),
    form1099Ks: input.form1099Ks.map((form) => ({
      ...form,
      ...(form.payerName !== undefined ? { payerName: label("Payer", form.payerName) } : {}),
    })),
    form1098Es: input.form1098Es.map((form) => ({
      ...form,
      ...(form.lenderName !== undefined ? { lenderName: label("Student Loan Lender", form.lenderName) } : {}),
    })),
    k1s: (input.k1s ?? []).map((k1) => ({ ...k1, entityName: label("K-1 Entity", k1.entityName) })),
    ...(input.scheduleK1s
      ? {
          scheduleK1s: input.scheduleK1s.map((k1) => ({
            ...k1,
            entityName: label("K-1 Entity", k1.entityName),
            ...(k1.recipientName !== undefined ? { recipientName: label("Recipient", k1.recipientName) } : {}),
          })),
        }
      : {}),
    ...(input.sCorpBases ? { sCorpBases: input.sCorpBases.map((b) => ({ ...b, entityName: label("K-1 Entity", b.entityName) })) } : {}),
    ...(input.partnershipBases
      ? { partnershipBases: input.partnershipBases.map((b) => ({ ...b, entityName: label("K-1 Entity", b.entityName) })) }
      : {}),
    ...(input.atRiskActivities
      ? { atRiskActivities: input.atRiskActivities.map((a) => ({ ...a, activityName: label("Activity", a.activityName) })) }
      : {}),
    scheduleCBusinesses: (input.scheduleCBusinesses ?? []).map((business) => ({
      ...business,
      ...(business.businessName !== undefined ? { businessName: label("Business", business.businessName) } : {}),
    })),
    ...(input.seRetirement?.scheduleCBusinessId !== undefined
      ? { seRetirement: { ...input.seRetirement, scheduleCBusinessId: businessRef(input.seRetirement.scheduleCBusinessId) } }
      : {}),
    scheduleEProperties: (input.scheduleEProperties ?? []).map((prop) => ({
      ...prop,
      ...("description" in prop && typeof prop.description === "string" ? { description: label("Property", prop.description) } : {}),
      ...(prop.name !== undefined ? { name: label("Property", prop.name) } : {}),
      ...(prop.address !== undefined ? { address: label("Property", prop.address) } : {}),
      ...(prop.otherExpenseDescription !== undefined ? { otherExpenseDescription: label("Property", prop.otherExpenseDescription) } : {}),
    })),
    capitalLots: input.capitalLots.map((lot) => ({
      ...lot,
      description: label("Asset", lot.description),
      ...(lot.broker !== undefined ? { broker: label("Broker", lot.broker, true) } : {}),
    })),
    capitalAcquisitions: input.capitalAcquisitions.map((buy) => ({
      ...buy,
      description: label("Asset", buy.description),
      broker: label("Broker", buy.broker, true),
    })),
  };
}
function escapeCell(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\r?\n/g, " ").replace(/\|/g, "\\|");
}
export interface ExportToolDispatchOptions {
  txfInput?: "anonymized" | "local-file";
}

export function dispatchExportToolCall(
  name: string,
  rawArgs: unknown,
  limits?: ComplexityLimits,
  options?: ExportToolDispatchOptions,
): McpToolCallResult | null {
  const filingResult = dispatchFilingToolCall(name, rawArgs, limits);
  if (filingResult !== null) return filingResult;
  if (name !== "taxharness_transfer_sheet" && name !== "taxharness_txf") return null;
  const prepared = prepare(rawArgs, limits);
  if (!prepared.ok) return prepared.result;
  const { input, labels } = prepared;
  let result: ReturnType<typeof calculateReturn>;
  try {
    result = calculateReturn(input);
  } catch {
    return toolResult({ error: "Export blocked: unresolved tax invariants.", invariants: [] }, true);
  }
  const sanitize = createDiagnosticSanitizer(labels);
  const warnings = sanitizeDiagnostics(mcpReturnWarnings(input, result.warnings), sanitize);
  const invariants = sanitizeDiagnostics(result.invariants, sanitize);
  const reviews = pendingExtractionReviews(isRecord(rawArgs) ? rawArgs.input : undefined, input);
  const gate = evaluateExportReadiness(input, result, {
    mode: "transfer-sheet",
    additionalReasons: extractionReviewReasons(reviews),
    parsedInput: input,
  });
  if (invariants.length > 0 || !gate.ok) {
    const reasons = attachBlockerFieldPaths(sanitizeDiagnostics(gate.readiness.reasons, sanitize));
    return toolResult(
      {
        error: invariants.length > 0 ? "Export blocked: unresolved tax invariants." : "Export blocked: return is not filing-ready.",
        status: gate.readiness.status,
        reasons,
        invariants,
      },
      true,
    );
  }
  if (name === "taxharness_transfer_sheet") {
    try {
      const named = [input.scheduleK1s, input.sCorpBases, input.partnershipBases, input.atRiskActivities].some((rows) => rows?.length);
      const sheetResult = named ? calculateReturn(anonymizeTxfInput(input)) : result;
      const rawLines = buildFilingTransferSheet(sheetResult);
      reconcileTransferSheet(sheetResult, rawLines);
      const lines = rawLines.map((line) => ({ form: line.form, line: line.line, label: line.label, amountCents: line.amountCents }));
      const markdown = [
        `TaxHarness filing transfer sheet (${result.filingStatus}, ${result.federal.taxYear})`,
        "",
        "| Form | Line | Label | Amount |",
        "| --- | --- | --- | ---: |",
        ...lines.map(
          (line) => `| ${escapeCell(line.form)} | ${escapeCell(line.line)} | ${escapeCell(line.label)} | ${formatUsd(line.amountCents)} |`,
        ),
      ].join("\n");
      return toolResult({
        taxYear: result.federal.taxYear,
        filingStatus: result.filingStatus,
        lineCount: lines.length,
        lines,
        markdown,
        warnings,
      });
    } catch (error) {
      if (error instanceof ExportReconciliationError) {
        return toolResult({ error: "Export reconciliation failed.", code: sanitize(error.code) }, true);
      }
      throw error;
    }
  }
  try {
    const anonymized = anonymizeTxfInput(input);
    const localFile = options?.txfInput === "local-file";
    const txf = exportTxf(localFile ? input : anonymized, result, { includeW2Employer: localFile });
    const recordCount = Math.max(0, txf.split(/\r?\n/).filter((line) => line === "^").length - 1);
    const coverage = describeTxfCoverage(anonymized, result);
    const manualEntryNotices = coverage.manualEntryNotices.map((notice) => sanitize(notice));
    const unexportedItems = coverage.unexportedItems ?? [];
    const txfWarnings =
      unexportedItems.length > 0
        ? [
            ...warnings,
            {
              code: "TXF_UNEXPORTED_ITEMS",
              message: sanitize(
                `TXF V042 omits ${unexportedItems.length} return item${unexportedItems.length === 1 ? "" : "s"} (${unexportedItems.map((item) => item.title).join("; ")}); enter them manually in desktop tax software using manualEntryNotices.`,
              ),
            },
          ]
        : warnings;
    return toolResult({
      taxYear: result.federal.taxYear,
      filingStatus: result.filingStatus,
      recordCount,
      txf,
      warnings: txfWarnings,
      manualEntryNotices,
    });
  } catch (error) {
    if (error instanceof ExportReconciliationError) {
      return toolResult({ error: "Export reconciliation failed.", code: sanitize(error.code) }, true);
    }
    throw error;
  }
}
