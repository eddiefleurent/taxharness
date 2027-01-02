import { canonicalFederalLineKey } from "../../tax/core/index.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import { buildReturnProvenance, calculateReturn, type LineProvenance, type ReturnProvenance } from "../../tax/engine.js";
import {
  type Inventory,
  InventorySchema,
  MAX_PRIOR_1040_TEXT_CHARS,
  normalizePriorSummary,
  type PriorReturnDiffContext,
  PriorSummaryInputSchema,
  parsePriorYear1040Text,
  priorSummaryToDiffContext,
} from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { invalidTaxInputResult, labelsFrom, parseTaxInput } from "./parse-input.js";
import type { McpToolCallResult } from "./protocol.js";
import { isRecord, toolResult } from "./result.js";
import { diffLines, diffSnapshots, effectiveRateBasisPoints, type LineAmount, snapshotReturn } from "./return-diff.js";
import { type ComplexityLimits, createDiagnosticSanitizer } from "./sanitize.js";

type Computed = { data: TaxReturnInput; result: TaxCalculationResult; labels: string[] };

export function compute(
  raw: unknown,
  limits: ComplexityLimits | undefined,
  where: string,
): { ok: true; value: Computed } | { ok: false; error: McpToolCallResult } {
  const parsed = parseTaxInput(raw, limits);
  const labels = labelsFrom(raw);
  if (!parsed.ok) {
    return { ok: false, error: invalidTaxInputResult(parsed.issues, labels, where) };
  }
  try {
    return { ok: true, value: { data: parsed.data, result: calculateReturn(parsed.data), labels } };
  } catch {
    return { ok: false, error: toolResult({ error: "Calculation could not complete; resolve tax invariants first." }, true) };
  }
}

function provenanceLines(provenance: ReturnProvenance): LineAmount[] {
  const toAmount =
    (scope: string) =>
    (line: LineProvenance): LineAmount => ({
      scope,
      form: line.form,
      line: line.line,
      label: line.label,
      amountCents: line.amountCents,
      ...(scope === "federal" ? { canonicalLine: canonicalFederalLineKey(provenance.taxYear, line.form, line.line) } : {}),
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

export function sanitizeFact(fact: LineProvenance["given"][number], sanitize: (message: string) => string, localInput?: TaxReturnInput) {
  const recordId = localInput && recordIdForSource(localInput, fact.source);
  const summary = fact.summary ? { summary: sanitize(fact.summary) } : undefined;
  return { ...fact, label: sanitize(fact.label), ...summary, ...(recordId !== undefined && { recordId }) };
}

export function sanitizeLine(line: LineProvenance, sanitize: (message: string) => string, localInput?: TaxReturnInput) {
  return {
    ...line,
    label: sanitize(line.label),
    given: line.given.map((fact) => sanitizeFact(fact, sanitize, localInput)),
    assumed: line.assumed.map((item) => ({ ...item, statement: sanitize(item.statement), reason: sanitize(item.reason) })),
    steps: line.steps.map((step) => ({ ...step, statement: sanitize(step.statement) })),
  };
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

export function diffReturns(args: Record<string, unknown>, limits?: ComplexityLimits): McpToolCallResult {
  if (args.includeUnchanged !== undefined && typeof args.includeUnchanged !== "boolean") {
    return toolResult({ error: "includeUnchanged must be a boolean." }, true);
  }
  if (!isRecord(args.before) || !isRecord(args.after)) return toolResult({ error: "before and after must each be { input }." }, true);
  if (Object.keys(args.before).some((key) => key !== "input")) return toolResult({ error: "before accepts only input." }, true);
  if (Object.keys(args.after).some((key) => key !== "input")) return toolResult({ error: "after accepts only input." }, true);
  const before = compute(args.before.input, limits, "before.input");
  if (!before.ok) return before.error;
  const after = compute(args.after.input, limits, "after.input");
  if (!after.ok) return after.error;
  return toolResult(diffComputedReturns(before.value, after.value, args.includeUnchanged === true));
}

export function resolvePriorContext(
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

export function resolveInventoryOverrides(
  raw: unknown,
): { ok: true; inventory: Inventory | undefined } | { ok: false; error: McpToolCallResult } {
  if (raw === undefined) return { ok: true, inventory: undefined };
  const parsed = InventorySchema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: toolResult({ error: "Invalid inventory." }, true) };
  return { ok: true, inventory: parsed.data };
}
