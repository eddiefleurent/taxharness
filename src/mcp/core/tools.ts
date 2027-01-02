import { stateRefundableCreditSummary } from "../../export/filing-plan/filing-plan.js";
import { form1040LineAliasesFor } from "../../tax/core/index.js";
import { sumSafeCents } from "../../tax/core/money.js";
import { calculateReturn } from "../../tax/engine.js";
import { buildCalculationReceipts, form1040BalanceLines, scheduleTwoPartTwoTaxCents } from "../../tax/index.js";
import type { ApportionedStateReturn, StateReturnResult } from "../../tax/states/client.js";
import { compactReceiptBundle, compactReceiptFields } from "./compact-receipts.js";
import { CROSS_CHECK_TOOL, dispatchCrossCheck } from "./cross-check-tool.js";
import { buildSummaryUsd } from "./display-usd.js";
import { dispatchExportToolCall, EXPORT_TOOLS, type ExportToolDispatchOptions } from "./export-tools.js";
import {
  findUnknownKeys,
  mcpReturnWarnings,
  readinessReport,
  stateScopeHints,
  unitSanityHints,
  unknownKeyIssues,
} from "./input-diagnostics.js";
import { validateIntent } from "./intent.js";
import { dispatchInterview, INTERVIEW_TOOL } from "./interview-tool.js";
import { invalidTaxInputResult, labelsFrom, parseTaxInput, validationHintFields } from "./parse-input.js";
import { passThroughSummary } from "./pass-through-summary.js";
import type { McpToolCallResult, McpToolDefinition } from "./protocol.js";
import { complexityParts, dispatchReasoningTool, REASONING_TOOL_NAMES, REASONING_TOOLS } from "./reasoning-tools.js";
import { resolveReceiptAlias } from "./receipt-aliases.js";
import { detailReceipts, penaltyDetails } from "./receipt-details.js";
import { isRecord, toolResult, unexpectedArgument } from "./result.js";
import { pendingExtractionReviews, withPendingExtractionReviews } from "./review-queue.js";
import {
  type ComplexityLimits,
  collectCallerLabels,
  createDiagnosticSanitizer,
  exceedsComplexityLimits,
  sanitizeDiagnostics,
  sanitizeIssues,
} from "./sanitize.js";
import { dispatchTemplateCall, TEMPLATE_TOOL } from "./template-tool.js";
import {
  CALCULATE_INPUT_OBJECT_SCHEMA,
  CALCULATION_OUTPUT_SCHEMA,
  READ_ONLY_ANNOTATIONS,
  RECEIPTS_INPUT_SCHEMA,
  TAX_INPUT_OBJECT_SCHEMA,
  VALIDATE_OUTPUT_SCHEMA,
} from "./tool-schemas.js";
import { unknownTaxharnessToolError } from "./unknown-tool.js";
import { dispatchWorkpaperVerify, WORKPAPER_VERIFY_TOOL } from "./workpaper-tool.js";

export { MAX_FILED_TEXT_CHARS } from "./cross-check-tool.js";
export { parseTaxInput } from "./parse-input.js";
export { isRecord, toolResult } from "./result.js";
export { collectCallerLabels, sanitizeDiagnosticMessage } from "./sanitize.js";

export const MCP_TOOLS: readonly McpToolDefinition[] = [
  TEMPLATE_TOOL,
  {
    name: "taxharness_validate",
    title: "Validate input",
    description: "Validate fields, readiness",
    inputSchema: TAX_INPUT_OBJECT_SCHEMA,
    outputSchema: VALIDATE_OUTPUT_SCHEMA,
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: "taxharness_calculate",
    title: "Calculate return",
    description: "Calculate federal/state tax",
    inputSchema: CALCULATE_INPUT_OBJECT_SCHEMA,
    outputSchema: CALCULATION_OUTPUT_SCHEMA,
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: "taxharness_receipts",
    title: "Receipts",
    description: "Citations",
    inputSchema: RECEIPTS_INPUT_SCHEMA,
    outputSchema: {
      type: "object",
      properties: { schemaVersion: { type: "string" }, taxYear: { type: "integer" }, receipts: { type: "array" } },
      additionalProperties: true,
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  INTERVIEW_TOOL,
  CROSS_CHECK_TOOL,
  ...EXPORT_TOOLS,
  WORKPAPER_VERIFY_TOOL,
  ...REASONING_TOOLS,
];

function summarizeState(state: StateReturnResult | ApportionedStateReturn) {
  const base = {
    code: state.code,
    name: state.name,
    status: state.status,
    formName: state.formName,
    taxableIncomeCents: state.taxableIncomeCents,
    totalTaxCents: state.totalTaxCents,
    ...stateRefundableCreditSummary(state),
    withholdingCents: state.withholdingCents,
    estimatedPaymentsCents: state.estimatedPaymentsCents,
    refundCents: state.refundCents,
    amountOwedCents: state.amountOwedCents,
    refundOrOwedCents: sumSafeCents([state.refundCents, -state.amountOwedCents]),
  };
  return "residency" in state
    ? {
        ...base,
        residency: state.residency,
        apportionmentRatio: state.apportionmentRatio,
        otherStateTaxCreditCents: state.otherStateTaxCreditCents,
      }
    : base;
}

const MISSING_INPUT = { ok: false, issues: [{ path: "input", message: "Missing required argument: input" }] };

function validateInput(rawArgs: unknown, limits?: ComplexityLimits): McpToolCallResult {
  if (!isRecord(rawArgs) || !("input" in rawArgs)) return toolResult(MISSING_INPUT, true);
  const labels = labelsFrom(rawArgs.input);
  const unknownKeys = findUnknownKeys(rawArgs.input);
  const parsed = parseTaxInput(rawArgs.input, limits);
  if (!parsed.ok || unknownKeys.length > 0) {
    const issues = sanitizeIssues(parsed.ok ? unknownKeyIssues(unknownKeys) : parsed.issues, labels);
    return toolResult({ ok: false, issues, unknownKeys, ...validationHintFields(issues) });
  }
  const sanitize = createDiagnosticSanitizer(labels);
  const reviews = pendingExtractionReviews(rawArgs.input, parsed.data);
  const hints = [...unitSanityHints(parsed.data), ...stateScopeHints(parsed.data)];
  try {
    return toolResult({
      ok: true,
      issues: [],
      hints,
      ...withPendingExtractionReviews(readinessReport(parsed.data, calculateReturn(parsed.data), sanitize), reviews),
    });
  } catch {
    return toolResult({
      ok: true,
      issues: [],
      hints,
      ...withPendingExtractionReviews(
        {
          filingReadiness: "draft",
          blockingReasons: [
            { code: "CALCULATION_FAILED", message: "Calculation could not complete; resolve tax invariants before filing." },
          ],
          manualSteps: [],
        },
        reviews,
      ),
    });
  }
}

const RECEIPT_1040_PREFIX = /^(?:(?:form\s*|f)?1040)(?:\.(?:line\s*)?|[\s-]+(?:line\s*)?)([a-z0-9_]+)$/i;
const RECEIPT_LINE_PREFIX = /^line(?:\s+([a-z0-9_]+)|([0-9][a-z0-9_]*))$/i;

function normalizeReceiptSelector(raw: string): string {
  const collapsed = raw.trim().toLowerCase().replace(/\s+/g, " ");
  const f1040 = RECEIPT_1040_PREFIX.exec(collapsed);
  if (f1040?.[1]) return `f1040.${f1040[1]}`;
  const line = RECEIPT_LINE_PREFIX.exec(collapsed);
  if (line) return line[1] ?? line[2] ?? collapsed;
  return collapsed;
}

function receiptSelectors(receipt: { line: string; id: string }, taxYear: number): Set<string> {
  const label = receipt.line.toLowerCase();
  const receiptId = receipt.id.toLowerCase();
  const dot = receiptId.lastIndexOf(".");
  const prefix = receiptId.slice(0, dot + 1);
  const suffix = receiptId.slice(dot + 1);
  if (receiptId === "schedule_c.31") return new Set([receiptId, "schedule_c.net_profit"]);
  if (prefix === "schedule_1." || receiptId === "f2210.penalty") return new Set([receiptId]);
  const selectors = new Set<string>([label, receiptId, prefix + label]);
  if (suffix) selectors.add(suffix);
  const overpaymentAlias = receiptId === "f1040.34_or_37" && label === "35a" ? ["34"] : [];
  const form1040Aliases = prefix === "f1040." ? form1040LineAliasesFor(taxYear, label) : [];
  for (const part of [...label.split("/"), ...overpaymentAlias, ...form1040Aliases]) {
    const trimmed = part.trim();
    if (trimmed) {
      selectors.add(trimmed);
      selectors.add(prefix + trimmed);
    }
  }
  return selectors;
}

function calculateInput(name: string, rawArgs: unknown, limits?: ComplexityLimits): McpToolCallResult {
  const rawInput = isRecord(rawArgs) ? rawArgs.input : undefined;
  const parsed = parseTaxInput(rawInput, limits);
  if (!parsed.ok) return invalidTaxInputResult(parsed.issues, labelsFrom(rawInput));
  let result: ReturnType<typeof calculateReturn>;
  try {
    result = calculateReturn(parsed.data);
  } catch {
    return toolResult({ error: "Calculation could not complete; resolve tax invariants first." }, true);
  }
  if (name === "taxharness_receipts") {
    const bundle = buildCalculationReceipts(parsed.data, result);
    bundle.receipts.push(...detailReceipts(result.federal));
    const linesArg = isRecord(rawArgs) ? rawArgs.lines : undefined;
    const includeAll = isRecord(rawArgs) ? rawArgs.includeAll : undefined;
    const detail = isRecord(rawArgs) ? rawArgs.detail : undefined;
    const verbose = isRecord(rawArgs) ? rawArgs.verbose : undefined;
    if (includeAll !== undefined && typeof includeAll !== "boolean") {
      return toolResult({ error: "Invalid params: includeAll must be a boolean." }, true);
    }
    if (detail !== undefined && detail !== "compact" && detail !== "full") {
      return toolResult({ error: 'Invalid params: detail must be "compact" or "full".' }, true);
    }
    if (verbose !== undefined && typeof verbose !== "boolean") {
      return toolResult({ error: "Invalid params: verbose must be a boolean." }, true);
    }
    const fullReceipts = includeAll === true || detail === "full" || verbose === true;
    if (linesArg === undefined) return toolResult(fullReceipts ? bundle : compactReceiptBundle(bundle, result.federal));
    if (
      !Array.isArray(linesArg) ||
      linesArg.length === 0 ||
      !linesArg.every((entry) => typeof entry === "string" && entry.trim().length > 0)
    ) {
      return toolResult({ error: "Invalid params: lines must be a non-empty array of non-empty strings." }, true);
    }
    const normalizedLines = linesArg.map(normalizeReceiptSelector);
    const wanted = new Set(normalizedLines);
    const perReceipt = bundle.receipts.map((receipt) => ({ receipt, selectors: receiptSelectors(receipt, bundle.taxYear) }));
    const allSelectors = new Set(perReceipt.flatMap(({ selectors }) => [...selectors]));
    const indirect = [...new Set(linesArg)]
      .filter((entry) => !allSelectors.has(normalizeReceiptSelector(entry)))
      .map((entry) => ({ entry, alias: resolveReceiptAlias(entry, normalizeReceiptSelector(entry), bundle) }));
    const aliases = indirect.flatMap(({ alias }) => (alias ? [alias] : []));
    const unmatchedLines = linesArg.filter((entry) => indirect.some((row) => row.entry === entry && !row.alias));
    const receipts = perReceipt
      .filter(
        ({ receipt, selectors }) =>
          [...wanted].some((entry) => selectors.has(entry)) ||
          aliases.some(({ receiptId, factId }) => receiptId === receipt.id || factId === receipt.id),
      )
      .map(({ receipt }) => receipt);
    return toolResult({
      ...bundle,
      receipts: fullReceipts ? receipts : receipts.map(compactReceiptFields),
      ...(aliases.length > 0 ? { containedLines: aliases } : {}),
      ...(unmatchedLines.length > 0 ? { unmatchedLines, available: bundle.receipts.map((r) => ({ id: r.id, line: r.line })) } : {}),
    });
  }
  const f = result.federal;
  const states = (result.stateReturns ?? (result.state.status !== "federal_only" ? [result.state] : [])).map(summarizeState);
  const callerLabelSet = new Set<string>();
  collectCallerLabels(parsed.data, callerLabelSet);
  const sanitizeMessage = createDiagnosticSanitizer([...callerLabelSet].sort((a, b) => b.length - a.length));
  const balance = form1040BalanceLines(f);
  const estimatedTaxPenaltyCents = balance.penaltyCents;
  const amountDueWithPenaltyCents = estimatedTaxPenaltyCents > 0 ? balance.owedCents : 0;
  const refundOrOwedCents = sumSafeCents([balance.refundCents, -balance.owedCents]);
  return toolResult({
    taxYear: f.taxYear,
    filingStatus: result.filingStatus,
    roundingMode: f.roundingMode,
    summaryUsd: buildSummaryUsd(result),
    federal: {
      form2210: penaltyDetails(f),
      wagesCents: f.wagesCents,
      totalIncomeCents: f.totalIncomeCents,
      adjustmentsCents: f.adjustmentsCents,
      agiCents: f.agiCents,
      deductionUsed: f.deductionUsed,
      deductionCents: f.deductionCents,
      qbiDeductionCents: f.qbiDeductionCents,
      obbbDeductionsCents: f.obbbDeductionsCents,
      taxableIncomeCents: f.taxableIncomeCents,
      incomeTaxCents: f.incomeTaxCents,
      amtCents: f.amtCents,
      priorYearAmtCreditUsedCents: f.priorYearAmtCreditUsedCents,
      earlyDistributionPenaltyCents: f.earlyDistributionPenaltyCents,
      seTaxCents: f.seTaxCents,
      niitCents: f.niitCents,
      additionalMedicareTaxCents: f.additionalMedicareTaxCents,
      foreignTaxCreditCents: f.foreignTaxCreditCents,
      childAndDependentCareCreditCents: f.childAndDependentCareCreditCents,
      educationNonrefundableCreditCents: f.educationNonrefundableCreditCents,
      educationRefundableCreditCents: f.educationRefundableCreditCents,
      netPremiumTaxCreditCents: f.netPremiumTaxCreditCents,
      excessAptcRepaymentCents: f.excessAptcRepaymentCents,
      earnedIncomeCreditCents: f.earnedIncomeCreditCents,
      excessSocialSecurityCreditCents: f.excessSocialSecurityCreditCents,
      childTaxCreditAndOdcCents: f.childTaxCreditAndOdcCents,
      additionalChildTaxCreditCents: f.additionalChildTaxCreditCents,
      scheduleRCreditCents: f.scheduleRCreditCents ?? 0,
      otherTaxesCents: scheduleTwoPartTwoTaxCents(f),
      totalTaxCents: f.totalTaxCents,
      totalWithheldCents: f.totalWithheldCents,
      estimatedPaymentsCents: f.estimatedPaymentsCents,
      totalPaymentsCents: f.totalPaymentsCents,
      refundOrOwedCents,
      ...(estimatedTaxPenaltyCents > 0 ? { estimatedTaxPenaltyCents } : {}),
      ...(amountDueWithPenaltyCents > 0 ? { amountDueWithPenaltyCents } : {}),
    },
    states,
    ...passThroughSummary(f),
    warnings: sanitizeDiagnostics(mcpReturnWarnings(parsed.data, result.warnings), sanitizeMessage),
    invariants: sanitizeDiagnostics(result.invariants, sanitizeMessage),
    ...withPendingExtractionReviews(readinessReport(parsed.data, result, sanitizeMessage), pendingExtractionReviews(rawInput, parsed.data)),
  });
}

const MCP_TOOL_NAMES = MCP_TOOLS.map((tool) => tool.name);

export function dispatchToolCall(
  name: string,
  rawArgs: unknown,
  limits?: ComplexityLimits,
  options?: ExportToolDispatchOptions,
): McpToolCallResult {
  if (complexityParts(name, rawArgs).some((part) => exceedsComplexityLimits(part, limits)))
    return toolResult({ error: "Input exceeds maximum allowed length or complexity limits." }, true);
  const intentCheck = validateIntent(rawArgs);
  if (!intentCheck.ok) return intentCheck.result;
  const tool = MCP_TOOLS.find((candidate) => candidate.name === name);
  const unexpected = tool && isRecord(rawArgs) ? unexpectedArgument(tool, rawArgs) : null;
  if (unexpected) return unexpected;
  switch (name) {
    case "taxharness_template":
      return dispatchTemplateCall(rawArgs);
    case "taxharness_validate":
      return validateInput(rawArgs, limits);
    case "taxharness_calculate":
    case "taxharness_receipts":
      return calculateInput(name, rawArgs, limits);
    case "taxharness_interview":
      return dispatchInterview(rawArgs, limits);
    case "taxharness_cross_check":
      return dispatchCrossCheck(rawArgs, limits);
    case "taxharness_workpaper_verify":
      return dispatchWorkpaperVerify(rawArgs);
    default:
      if (REASONING_TOOL_NAMES.has(name)) return dispatchReasoningTool(name, rawArgs, limits, false);
      return (
        dispatchExportToolCall(name, rawArgs, limits, options) ??
        unknownTaxharnessToolError(name, MCP_TOOL_NAMES, "Use tools/list to find exact tool names.")
      );
  }
}

export async function dispatchToolCallAsync(name: string, rawArgs: unknown, limits?: ComplexityLimits): Promise<McpToolCallResult> {
  return dispatchToolCall(name, rawArgs, limits);
}
