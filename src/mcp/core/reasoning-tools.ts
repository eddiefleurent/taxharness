import { traceRelations } from "../../pipeline/line-provenance-graph.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import { buildReturnProvenance, calculateReturn, type LineProvenance, type ReturnProvenance } from "../../tax/engine.js";
import {
  analyzeReturnGaps,
  type Inventory,
  InventorySchema,
  MAX_PRIOR_1040_TEXT_CHARS,
  mergeInventory,
  normalizePriorSummary,
  type PriorReturnDiffContext,
  PriorSummaryInputSchema,
  parsePriorYear1040Text,
  priorSummaryToDiffContext,
  reconcileInventory,
} from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { filterByForm, resolveExplainLine } from "./explain-line-resolver.js";
import { partYearStateSupersessionWarning, readinessReport } from "./input-diagnostics.js";
import { INTENT_SCHEMA_PROPERTY } from "./intent.js";
import { dispatchInvestorTool, INVESTOR_TOOL_NAMES, INVESTOR_TOOLS } from "./investor-tools.js";
import { labelsFrom, parseTaxInput } from "./parse-input.js";
import type { McpToolCallResult, McpToolDefinition } from "./protocol.js";
import { isRecord, toolResult } from "./result.js";
import { diffLines, diffSnapshots, effectiveRateBasisPoints, type LineAmount, snapshotReturn } from "./return-diff.js";
import {
  buildMcpReviewQueue,
  EXTRACTION_REVIEW_CODE,
  extractionReviewsOf,
  isWarningReviewed,
  withConfirmable,
  withPendingExtractionReviews,
} from "./review-queue.js";
import {
  type ComplexityLimits,
  createDiagnosticSanitizer,
  exceedsComplexityLimits,
  sanitizeDiagnostics,
  sanitizeIssues,
} from "./sanitize.js";
import { auditPacket, SECOND_OPINION_TOOL } from "./second-opinion-tool.js";
import { discoverEligibleTaxBreaks } from "./tax-break-discovery.js";
import { COMPACT_TAX_INPUT_PROPERTY, READ_ONLY_ANNOTATIONS } from "./tool-schemas.js";

export const EXPLAIN_LINE_TOOL: McpToolDefinition = {
  name: "taxharness_explain_line",
  title: "Explain line",
  description: "Explain line: steps, citations, graph",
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
      before: { type: "object", properties: { input: COMPACT_TAX_INPUT_PROPERTY }, required: ["input"] },
      after: { type: "object", properties: { input: COMPACT_TAX_INPUT_PROPERTY }, required: ["input"] },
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
  description: "Find missing documents, deductions, credits",
  inputSchema: {
    type: "object",
    properties: {
      input: COMPACT_TAX_INPUT_PROPERTY,
      priorSummary: { type: "object" },
      prior1040Text: { type: "string", maxLength: MAX_PRIOR_1040_TEXT_CHARS },
      inventory: { type: "array", items: { type: "object" } },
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
  CHECK_GAPS_TOOL,
  SECOND_OPINION_TOOL,
  ...INVESTOR_TOOLS,
];
export const REASONING_TOOL_NAMES: ReadonlySet<string> = new Set(REASONING_TOOLS.map((tool) => tool.name));

type Computed = { data: TaxReturnInput; result: TaxCalculationResult; labels: string[] };

function compute(
  raw: unknown,
  limits: ComplexityLimits | undefined,
  where: string,
): { ok: true; value: Computed } | { ok: false; error: McpToolCallResult } {
  const parsed = parseTaxInput(raw, limits);
  const labels = labelsFrom(raw);
  if (!parsed.ok) {
    const issues = sanitizeIssues(parsed.issues, labels).map((issue) => ({
      ...issue,
      path: where ? `${where}.${issue.path}` : issue.path,
    }));
    return { ok: false, error: toolResult({ error: "Invalid TaxReturnInput", issues }, true) };
  }
  try {
    return { ok: true, value: { data: parsed.data, result: calculateReturn(parsed.data), labels } };
  } catch {
    return { ok: false, error: toolResult({ error: "Calculation could not complete; resolve tax invariants first." }, true) };
  }
}

function provenanceLines(provenance: ReturnProvenance): LineAmount[] {
  const toAmount = (scope: string) => (line: LineProvenance) => ({
    scope,
    form: line.form,
    line: line.line,
    label: line.label,
    amountCents: line.amountCents,
  });
  return [
    ...provenance.federal.map(toAmount("federal")),
    ...Object.entries(provenance.states).flatMap(([code, lines]) => lines.map(toAmount(code))),
  ];
}

function recordIdForSource(input: TaxReturnInput, source: string): string | undefined {
  const match = /^input\.([A-Za-z][A-Za-z0-9]*)\[(\d+)\]$/.exec(source);
  const key = match?.[1];
  if (!match || !key || !Object.hasOwn(input, key)) return undefined;
  const collection: unknown = Reflect.get(input, key);
  if (!Array.isArray(collection)) return undefined;
  const record: unknown = collection[Number(match[2])];
  return isRecord(record) && typeof record.id === "string" ? record.id : undefined;
}

function sanitizeFact(fact: LineProvenance["given"][number], sanitize: (message: string) => string, localInput?: TaxReturnInput) {
  const recordId = localInput && recordIdForSource(localInput, fact.source);
  const summary = fact.summary ? { summary: sanitize(fact.summary) } : undefined;
  return { ...fact, label: sanitize(fact.label), ...summary, ...(recordId !== undefined && { recordId }) };
}

function sanitizeLine(line: LineProvenance, sanitize: (message: string) => string, localInput?: TaxReturnInput) {
  return {
    ...line,
    label: sanitize(line.label),
    given: line.given.map((fact) => sanitizeFact(fact, sanitize, localInput)),
    assumed: line.assumed.map((item) => ({ ...item, statement: sanitize(item.statement), reason: sanitize(item.reason) })),
    steps: line.steps.map((step) => ({ ...step, statement: sanitize(step.statement) })),
  };
}

const MAX_TRANSITIVE_FACTS = 50;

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
  if (args.line === undefined) {
    const lines = filterByForm(available, args.form);
    return toolResult({ taxYear: provenance.taxYear, filingStatus: provenance.filingStatus, scope, lines });
  }
  if (typeof args.line !== "string" || args.line.trim().length === 0)
    return toolResult({ error: 'Pass line as a string, e.g. "16" or "16a".' }, true);
  const resolved = resolveExplainLine({ pool, available, result, provenance, stateCode, rawLine: args.line, rawForm: args.form, labels });
  if (!resolved.ok) return toolResult({ error: resolved.error, scope, available: resolved.available }, true);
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
  const supersession = partYearStateSupersessionWarning(data, result.warnings);
  return toolResult({
    taxYear: provenance.taxYear,
    filingStatus: provenance.filingStatus,
    scope,
    line: sanitizeLine(selected, sanitize, localInput),
    ...(note ? { note } : {}),
    ...(graph ? { graph } : {}),
    warnings: withConfirmable([
      ...sanitizeDiagnostics(result.warnings, sanitize),
      ...(supersession ? sanitizeDiagnostics([supersession], sanitize) : []),
    ]),
  });
}

function diffComputedReturns(before: Computed, after: Computed, includeUnchanged = false) {
  const a = snapshotReturn(before.result);
  const b = snapshotReturn(after.result);
  const sanitize = createDiagnosticSanitizer([...new Set([...before.labels, ...after.labels])].sort((x, y) => y.length - x.length));
  const lines = diffLines(
    provenanceLines(buildReturnProvenance(before.data, before.result)),
    provenanceLines(buildReturnProvenance(after.data, after.result)),
    includeUnchanged,
  ).map((entry) => ({ ...entry, label: sanitize(entry.label) }));
  const rateBefore = effectiveRateBasisPoints(a.federal.totalTaxCents, a.federal.agiCents);
  const rateAfter = effectiveRateBasisPoints(b.federal.totalTaxCents, b.federal.agiCents);
  return {
    taxYears: { before: a.taxYear, after: b.taxYear },
    filingStatus: { before: a.filingStatus, after: b.filingStatus },
    effectiveRateBasisPoints: {
      scope: "federal",
      before: rateBefore,
      after: rateAfter,
      delta: rateBefore === null || rateAfter === null ? null : rateAfter - rateBefore,
    },
    ...diffSnapshots(a, b),
    lines,
  };
}

function diffReturns(args: Record<string, unknown>, limits?: ComplexityLimits): McpToolCallResult {
  if (args.includeUnchanged !== undefined && typeof args.includeUnchanged !== "boolean") {
    return toolResult({ error: "includeUnchanged must be a boolean." }, true);
  }
  if (!isRecord(args.before) || !isRecord(args.after)) return toolResult({ error: "before and after must each be { input }." }, true);
  const before = compute(args.before.input, limits, "before.input");
  if (!before.ok) return before.error;
  const after = compute(args.after.input, limits, "after.input");
  if (!after.ok) return after.error;
  return toolResult(diffComputedReturns(before.value, after.value, args.includeUnchanged === true));
}

function resolvePriorContext(
  args: Record<string, unknown>,
): { ok: true; prior: PriorReturnDiffContext | null } | { ok: false; error: McpToolCallResult } {
  if (args.priorSummary !== undefined && args.prior1040Text !== undefined) {
    return { ok: false, error: toolResult({ error: "Provide either priorSummary or prior1040Text, not both." }, true) };
  }
  if (args.prior1040Text !== undefined) {
    if (typeof args.prior1040Text !== "string" || args.prior1040Text.length > MAX_PRIOR_1040_TEXT_CHARS) {
      return { ok: false, error: toolResult({ error: "Invalid prior1040Text: expected a Form 1040 text string." }, true) };
    }
    const parsed = parsePriorYear1040Text(args.prior1040Text);
    if (!parsed.ok) return { ok: false, error: toolResult({ error: parsed.error }, true) };
    return { ok: true, prior: priorSummaryToDiffContext(parsed.summary) };
  }
  if (args.priorSummary === undefined) return { ok: true, prior: null };
  const parsed = PriorSummaryInputSchema.safeParse(args.priorSummary);
  if (!parsed.success) {
    return { ok: false, error: toolResult({ error: "Invalid priorSummary." }, true) };
  }
  return { ok: true, prior: priorSummaryToDiffContext(normalizePriorSummary(parsed.data)) };
}

function resolveInventoryOverrides(raw: unknown): { ok: true; inventory: Inventory | undefined } | { ok: false; error: McpToolCallResult } {
  if (raw === undefined) return { ok: true, inventory: undefined };
  const parsed = InventorySchema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: toolResult({ error: "Invalid inventory." }, true) };
  return { ok: true, inventory: parsed.data };
}

function checkGaps(args: Record<string, unknown>, limits?: ComplexityLimits): McpToolCallResult {
  const computed = compute(args.input, limits, "input");
  if (!computed.ok) return computed.error;
  const priorResolved = resolvePriorContext(args);
  if (!priorResolved.ok) return priorResolved.error;
  const inventoryResolved = resolveInventoryOverrides(args.inventory);
  if (!inventoryResolved.ok) return inventoryResolved.error;
  const { data, result, labels } = computed.value;
  const sanitize = createDiagnosticSanitizer(labels);
  const analysis = analyzeReturnGaps(data, result, priorResolved.prior);
  const reviews = extractionReviewsOf(args.input);
  const reviewed = isWarningReviewed(data, EXTRACTION_REVIEW_CODE);
  const readiness = withPendingExtractionReviews(readinessReport(data, result, sanitize), reviewed ? [] : reviews);
  const { reviewQueue, confirmedWarnings } = buildMcpReviewQueue(data, result, readiness, sanitize);
  const { merged } = mergeInventory(data, inventoryResolved.inventory ?? []);
  return toolResult({
    taxYear: result.federal.taxYear,
    ...readiness,
    reviewQueue,
    confirmedWarnings: [
      ...confirmedWarnings,
      ...(reviewed && reviews.length > 0
        ? [{ code: EXTRACTION_REVIEW_CODE, message: `${reviews.length} extraction finding(s) reviewed.`, confirmable: true }]
        : []),
    ],
    clues: analysis.clues.map(({ targetAnchor: _anchor, ...clue }) => ({
      ...clue,
      title: sanitize(clue.title),
      detail: sanitize(clue.detail),
    })),
    ...((data.carryoverLedger || inventoryResolved.inventory !== undefined) && {
      expectedDocuments: reconcileInventory(data, merged),
      ...(data.carryoverLedger && {
        issuerLookup:
          "Index into carryoverLedger.expectedDocuments via workspace_status with includeInput. Match each issuer before filing.",
      }),
    }),
    missingDocRadar: analysis.missingDocRadar.map((category) => ({
      ...category,
      status: category.status === "missing" ? "not_reported" : category.status,
    })),
    itemizedGap: analysis.itemizedGap,
    opportunities: analysis.opportunities.map(({ targetAnchor: _anchor, ...opportunity }) => opportunity),
    eligibleTaxBreaks: discoverEligibleTaxBreaks(data, result),
    inferred: analysis.inferred,
  });
}

function complexityParts(name: string, rawArgs: unknown): unknown[] {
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
    case SECOND_OPINION_TOOL.name:
      return auditPacket(args, limits);
    case CHECK_GAPS_TOOL.name:
      return checkGaps(args, limits);
    default:
      if (INVESTOR_TOOL_NAMES.has(name)) return dispatchInvestorTool(name, args, limits);
      return toolResult({ error: "Unknown tool." }, true);
  }
}
