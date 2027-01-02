import { traceRelations } from "../../pipeline/line-provenance-graph.js";
import { buildReturnProvenance, type LineProvenance } from "../../tax/engine.js";
import { analyzeReturnGaps, MAX_PRIOR_1040_TEXT_CHARS, mergeInventory, reconcileInventory } from "../../tax/index.js";
import { explainLineListing, resolveExplainLine } from "./explain-line-resolver.js";
import { partYearStateSupersessionWarning, readinessReport } from "./input-diagnostics.js";
import { INTENT_SCHEMA_PROPERTY } from "./intent.js";
import { dispatchInvestorTool, INVESTOR_TOOL_NAMES, INVESTOR_TOOLS } from "./investor-tools.js";
import type { McpToolCallResult, McpToolDefinition } from "./protocol.js";
import {
  compute,
  diffReturns,
  resolveInventoryOverrides,
  resolvePriorContext,
  sanitizeFact,
  sanitizeLine,
} from "./reasoning-tool-helpers.js";
import { penaltyDetails } from "./receipt-details.js";
import { isRecord, toolResult } from "./result.js";
import type { LineAmount } from "./return-diff.js";
import {
  buildMcpReviewQueue,
  EXTRACTION_REVIEW_CODE,
  extractionReviewsOf,
  isWarningReviewed,
  withConfirmable,
  withPendingExtractionReviews,
} from "./review-queue.js";
import { type ComplexityLimits, createDiagnosticSanitizer, exceedsComplexityLimits, sanitizeDiagnostics } from "./sanitize.js";
import { dispatchScenarioPlan, SCENARIO_PLAN_TOOL } from "./scenario-plan-tool.js";
import { auditPacket, SECOND_OPINION_TOOL } from "./second-opinion-tool.js";
import { discoverEligibleTaxBreaks } from "./tax-break-discovery.js";
import { COMPACT_TAX_INPUT_PROPERTY, DETAIL_SCHEMA_PROPERTY, READ_ONLY_ANNOTATIONS } from "./tool-schemas.js";

export const EXPLAIN_LINE_TOOL: McpToolDefinition = {
  name: "taxharness_explain_line",
  title: "Explain line",
  description: "Explain line: steps/citations/graph",
  inputSchema: {
    type: "object",
    properties: {
      input: COMPACT_TAX_INPUT_PROPERTY,
      line: { type: "string", description: "string; omit lists all", examples: ["16", "16a", "11a", "17", "amt"] },
      form: { type: "string" },
      state: { type: "string" },
      includeGraph: { type: "boolean" },
      intent: INTENT_SCHEMA_PROPERTY,
    },
    required: ["input"],
    additionalProperties: false,
  },
  annotations: READ_ONLY_ANNOTATIONS,
};

export const DIFF_RETURNS_TOOL: McpToolDefinition = {
  name: "taxharness_diff_returns",
  title: "Diff two returns",
  description: "Cent diff lines/rate/refund/warnings;",
  inputSchema: {
    type: "object",
    properties: {
      before: { type: "object", properties: { input: COMPACT_TAX_INPUT_PROPERTY }, required: ["input"], additionalProperties: false },
      after: { type: "object", properties: { input: COMPACT_TAX_INPUT_PROPERTY }, required: ["input"], additionalProperties: false },
      includeUnchanged: { type: "boolean" },
      intent: INTENT_SCHEMA_PROPERTY,
    },
    required: ["before", "after"],
    additionalProperties: false,
  },
  annotations: READ_ONLY_ANNOTATIONS,
};

const CHECK_GAPS_TOOL: McpToolDefinition = {
  name: "taxharness_check_gaps",
  title: "Check gaps",
  description: "Find missing docs, savings, credits",
  inputSchema: {
    type: "object",
    properties: {
      input: COMPACT_TAX_INPUT_PROPERTY,
      priorSummary: { type: "object" },
      prior1040Text: { type: "string", maxLength: MAX_PRIOR_1040_TEXT_CHARS },
      inventory: { type: "array", items: { type: "object" } },
      detail: DETAIL_SCHEMA_PROPERTY,
      verbose: { type: "boolean" },
      intent: INTENT_SCHEMA_PROPERTY,
    },
    required: ["input"],
    additionalProperties: false,
  },
  annotations: READ_ONLY_ANNOTATIONS,
};

export const REASONING_TOOLS: readonly McpToolDefinition[] = [
  EXPLAIN_LINE_TOOL,
  DIFF_RETURNS_TOOL,
  SCENARIO_PLAN_TOOL,
  CHECK_GAPS_TOOL,
  SECOND_OPINION_TOOL,
  ...INVESTOR_TOOLS,
];
export const REASONING_TOOL_NAMES: ReadonlySet<string> = new Set(REASONING_TOOLS.map((tool) => tool.name));

const MAX_TRANSITIVE_FACTS = 50;
const EXPLAIN_ERROR_AVAILABLE_LIMIT = 15;

function explainErrorCatalog<T>(available: readonly T[]) {
  if (available.length <= EXPLAIN_ERROR_AVAILABLE_LIMIT) return { available: [...available] };
  return {
    available: available.slice(0, EXPLAIN_ERROR_AVAILABLE_LIMIT),
    availableTotalCount: available.length,
    availableTruncatedCount: available.length - EXPLAIN_ERROR_AVAILABLE_LIMIT,
    hint: `Line catalog truncated to the first ${EXPLAIN_ERROR_AVAILABLE_LIMIT} entries; omit line to list all, or pass form or state to narrow it.`,
  };
}

const READINESS_NOTE =
  "Only filingReadiness and blockingReasons decide readiness. clues, missingDocRadar, itemizedGap, opportunities and eligibleTaxBreaks are optional questions, and manualSteps are finished on the exported forms; none of them makes a ready return a draft.";
const COMPACT_READINESS_NOTE =
  "Only filingReadiness and blockingReasons decide readiness; clues, missingDocRadar, opportunities, eligibleTaxBreaks and itemizedGap are optional questions.";

function explainLine(args: Record<string, unknown>, limits?: ComplexityLimits, includeLocalRecordIds = false): McpToolCallResult {
  if (args.state !== undefined && typeof args.state !== "string") return toolResult({ error: "state must be a string." }, true);
  if (args.form !== undefined && typeof args.form !== "string") return toolResult({ error: "form must be a string." }, true);
  if (args.includeGraph !== undefined && typeof args.includeGraph !== "boolean") {
    return toolResult({ error: "includeGraph must be a boolean." }, true);
  }
  const computed = compute(args.input, limits, "input");
  if (!computed.ok) return computed.error;
  const { data, result, labels } = computed.value;
  const sanitize = createDiagnosticSanitizer(labels);
  const provenance = buildReturnProvenance(data, result);
  const stateCode = (typeof args.state === "string" ? args.state.trim().toUpperCase() : "") || null;
  const scope = stateCode ?? "federal";
  const pool = stateCode ? (provenance.states[stateCode] ?? []) : provenance.federal;
  const available = pool.map((line) => ({ form: line.form, line: line.line, label: sanitize(line.label), amountCents: line.amountCents }));
  if (stateCode && !(stateCode in provenance.states)) {
    return toolResult({ error: "No explainable lines for that state on this return.", states: Object.keys(provenance.states) }, true);
  }
  const supersession = partYearStateSupersessionWarning(data, result.warnings);
  const warnings = withConfirmable([
    ...sanitizeDiagnostics(result.warnings, sanitize),
    ...(supersession ? sanitizeDiagnostics([supersession], sanitize) : []),
  ]);
  if (args.line === undefined) {
    return toolResult(explainLineListing(available, args.form, provenance, scope, warnings));
  }
  if (typeof args.line !== "string" || args.line.trim().length === 0)
    return toolResult({ error: 'Pass line as a string, e.g. "16" or "16a".' }, true);
  const resolved = resolveExplainLine({ pool, available, result, provenance, stateCode, rawLine: args.line, rawForm: args.form, labels });
  if (!resolved.ok) return toolResult({ error: resolved.error, scope, ...explainErrorCatalog(resolved.available) }, true);
  const { selected, note } = resolved;
  const localInput = includeLocalRecordIds ? data : undefined;
  const includeGraph = args.includeGraph !== false;
  let graph:
    | {
        upstream: LineAmount[];
        downstream: LineAmount[];
        transitiveFacts: ReturnType<typeof sanitizeFact>[];
        transitiveFactsTruncatedCount?: number;
        transitiveFactsHint?: string;
      }
    | undefined;
  if (includeGraph) {
    const scopeByLine = new Map<LineProvenance, string>();
    for (const entry of provenance.federal) scopeByLine.set(entry, "federal");
    for (const [code, entries] of Object.entries(provenance.states)) {
      for (const entry of entries) scopeByLine.set(entry, code);
    }
    const existingLines = [...provenance.federal, ...Object.values(provenance.states).flat()];
    const allLines = existingLines.includes(selected) ? existingLines : [...existingLines, selected];
    const relations = traceRelations(selected, allLines);
    const compactLine = (entry: LineProvenance): LineAmount => ({
      scope: scopeByLine.get(entry) ?? scope,
      form: entry.form,
      line: entry.line,
      label: sanitize(entry.label),
      amountCents: entry.amountCents,
    });
    const truncated = Math.max(0, relations.facts.length - MAX_TRANSITIVE_FACTS);
    graph = {
      upstream: relations.upstream.map(compactLine),
      downstream: relations.downstream.map(compactLine),
      transitiveFacts: relations.facts.slice(0, MAX_TRANSITIVE_FACTS).map((fact) => sanitizeFact(fact, sanitize, localInput)),
      ...(truncated > 0
        ? {
            transitiveFactsTruncatedCount: truncated,
            transitiveFactsHint: `Showing first ${MAX_TRANSITIVE_FACTS} of ${relations.facts.length} transitive facts; pass includeGraph: false to omit graph.`,
          }
        : {}),
    };
  }
  return toolResult({
    taxYear: provenance.taxYear,
    filingStatus: provenance.filingStatus,
    scope,
    ...(!stateCode && selected.form === "Form 1040" && selected.line === "38" ? { form2210: penaltyDetails(result.federal) } : {}),
    line: sanitizeLine(selected, sanitize, localInput),
    ...(note ? { note } : {}),
    ...(graph ? { graph } : {}),
    warnings,
  });
}

function checkGaps(args: Record<string, unknown>, limits?: ComplexityLimits): McpToolCallResult {
  if (args.detail !== undefined && args.detail !== "compact" && args.detail !== "full") {
    return toolResult({ error: 'detail must be "compact" or "full".' }, true);
  }
  if (args.verbose !== undefined && typeof args.verbose !== "boolean") {
    return toolResult({ error: "verbose must be a boolean." }, true);
  }
  const computed = compute(args.input, limits, "input");
  if (!computed.ok) return computed.error;
  const priorResolved = resolvePriorContext(args);
  if (!priorResolved.ok) return priorResolved.error;
  const inventoryResolved = resolveInventoryOverrides(args.inventory);
  if (!inventoryResolved.ok) return inventoryResolved.error;
  const { data, result, labels } = computed.value;
  const sanitize = createDiagnosticSanitizer(labels);
  const sanitizePriorPayers = createDiagnosticSanitizer(priorResolved.prior?.payers ?? []);
  const sanitizeClue = (text: string) => sanitize(sanitizePriorPayers(text));
  const analysis = analyzeReturnGaps(data, result, priorResolved.prior);
  const reviews = extractionReviewsOf(args.input);
  const reviewed = isWarningReviewed(data, EXTRACTION_REVIEW_CODE);
  const readiness = withPendingExtractionReviews(readinessReport(data, result, sanitize), reviewed ? [] : reviews);
  const { reviewQueue, confirmedWarnings } = buildMcpReviewQueue(data, result, readiness, sanitize);
  const { merged } = mergeInventory(data, inventoryResolved.inventory ?? []);
  const missingDocRadar = analysis.missingDocRadar.map((category) => ({
    ...category,
    status: category.status === "missing" ? "not_reported" : category.status,
  }));
  const opportunities = analysis.opportunities.map(({ targetAnchor: _anchor, ...opportunity }) => opportunity);
  const eligibleTaxBreaks = discoverEligibleTaxBreaks(data, result);
  const full = {
    taxYear: result.federal.taxYear,
    ...readiness,
    readinessNote: READINESS_NOTE,
    reviewQueue,
    confirmedWarnings: [
      ...confirmedWarnings,
      ...(reviewed && reviews.length > 0
        ? [{ code: EXTRACTION_REVIEW_CODE, message: `${reviews.length} extraction finding(s) reviewed.`, confirmable: true }]
        : []),
    ],
    clues: analysis.clues.map(({ targetAnchor: _anchor, ...clue }) => ({
      ...clue,
      title: sanitizeClue(clue.title),
      detail: sanitizeClue(clue.detail),
    })),
    ...((data.carryoverLedger || inventoryResolved.inventory !== undefined) && {
      expectedDocuments: reconcileInventory(data, merged),
      ...(data.carryoverLedger && {
        issuerLookup:
          "Index into carryoverLedger.expectedDocuments via workspace_status with includeInput. Match each issuer before filing.",
      }),
    }),
    missingDocRadar,
    itemizedGap: analysis.itemizedGap,
    opportunities,
    eligibleTaxBreaks,
    inferred: analysis.inferred,
  };
  if (args.detail === "full" || args.verbose === true) return toolResult(full);
  const { inferred: _inferred, ...compact } = full;
  return toolResult({
    ...compact,
    readinessNote: COMPACT_READINESS_NOTE,
    missingDocRadar: missingDocRadar.map(({ examples: _examples, ...category }) => category),
    eligibleTaxBreaks,
  });
}

export function complexityParts(name: string, rawArgs: unknown): unknown[] {
  if (name !== DIFF_RETURNS_TOOL.name || !isRecord(rawArgs)) return [rawArgs];
  const { before, after, ...rest } = rawArgs;
  return [rest, before, after];
}

export function dispatchReasoningTool(
  name: string,
  rawArgs: unknown,
  limits?: ComplexityLimits,
  includeLocalRecordIds = false,
): McpToolCallResult {
  if (complexityParts(name, rawArgs).some((part) => exceedsComplexityLimits(part, limits)))
    return toolResult({ error: "Input exceeds maximum allowed length or complexity limits." }, true);
  const args = isRecord(rawArgs) ? rawArgs : {};
  switch (name) {
    case EXPLAIN_LINE_TOOL.name:
      return explainLine(args, limits, includeLocalRecordIds);
    case DIFF_RETURNS_TOOL.name:
      return diffReturns(args, limits);
    case SCENARIO_PLAN_TOOL.name:
      return dispatchScenarioPlan(args, limits);
    case SECOND_OPINION_TOOL.name:
      return auditPacket(args, limits);
    case CHECK_GAPS_TOOL.name:
      return checkGaps(args, limits);
    default:
      if (INVESTOR_TOOL_NAMES.has(name)) return dispatchInvestorTool(name, args, limits);
      return toolResult({ error: "Unknown tool." }, true);
  }
}
