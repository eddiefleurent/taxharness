import { z } from "zod";
import { form1040LineLabels } from "../../tax/core/index.js";
import { sumSafeCents } from "../../tax/core/money.js";
import { calculateReturn } from "../../tax/engine.js";
import { compareAgainstFiled1040, type Filed1040Lines, form1040CrossCheckLineSpecs, parseFiled1040LinesFromText } from "../../tax/index.js";
import { INTENT_SCHEMA_PROPERTY } from "./intent.js";
import { labelsFrom, parseTaxInput } from "./parse-input.js";
import type { McpToolCallResult, McpToolDefinition } from "./protocol.js";
import { isRecord, toolResult } from "./result.js";
import { type ComplexityLimits, sanitizeIssues } from "./sanitize.js";
import { COMPACT_TAX_INPUT_PROPERTY, READ_ONLY_ANNOTATIONS } from "./tool-schemas.js";

export const MAX_FILED_TEXT_CHARS = 128_000;
const ROUNDING_TOLERANCE_CENTS = 100;

const qualified = { key: "line3aQualifiedDividendsCents", line: "3a", label: "Qualified dividends" } as const;
type McpLines = Filed1040Lines & { line3aQualifiedDividendsCents?: number };
function lineLookupForYear(taxYear: number) {
  const specs = [...form1040CrossCheckLineSpecs(taxYear), { ...qualified, aliases: [] }];
  const keyByAlias = new Map<string, keyof McpLines>(
    specs.flatMap((spec) => [
      [spec.key, spec.key],
      ...[spec.line, ...(spec.aliases ?? [])].flatMap((alias): [string, keyof McpLines][] => [
        [alias, spec.key],
        [alias.toLowerCase(), spec.key],
        [`line${alias}`, spec.key],
        [`line${alias}`.toLowerCase(), spec.key],
      ]),
    ]),
  );
  for (const alias of ["line13bObbbDeductionsCents", "line13ObbbDeductionsCents", "line13aScheduleOneADeductionCents"]) {
    keyByAlias.set(alias, "line13ScheduleOneADeductionCents");
    keyByAlias.set(alias.toLowerCase(), "line13ScheduleOneADeductionCents");
  }
  const acceptedLines = specs.map((spec) => ({
    line: spec.line,
    ...(spec.aliases ? { aliases: spec.aliases } : {}),
    key: spec.key,
    label: spec.label,
  }));
  const acceptedSummary = acceptedLines.map((entry) => `${[entry.line, ...(entry.aliases ?? [])].join("/")} (${entry.key})`).join(", ");
  return { keyByAlias, acceptedLines, acceptedSummary };
}
const FILED_TEXT_HINT =
  "No Form 1040 lines were found in filedText. Pass plain text such as `pdftotext -layout return.pdf -` output of the filed Form 1040 (lines like '1z Add lines 1a through 1h ... 85,000'), or pass structured filedLines keyed by Form 1040 line number or Filed1040Lines key.";
const SAFE_KEY = /^[A-Za-z0-9_]{1,40}$/;
const SSN_LIKE = /^\d{4,}$/;

const CrossCheckEnvelopeSchema = z.object({
  input: z.unknown().optional(),
  filedText: z.unknown().optional(),
  filedLines: z.unknown().optional(),
  includeAll: z.unknown().optional(),
});

const FILED_LINE_SPECS = [2024, 2025, 2026].flatMap((taxYear) => form1040CrossCheckLineSpecs(taxYear));
const FILED_LINE_NUMBERS = [...new Set([qualified.line, ...FILED_LINE_SPECS.flatMap((spec) => [spec.line, ...(spec.aliases ?? [])])])];
const FILED_LINE_KEYS = [...new Set([qualified.key, ...FILED_LINE_SPECS.map((spec) => spec.key)])];
const FILED_LINES_SCHEMA = {
  type: "object",
  description: `Integer cents keyed by Form 1040 line (${FILED_LINE_NUMBERS.join(" ")}), taxYear, or ${FILED_LINE_KEYS.join(" ")}`,
  additionalProperties: { type: "integer" },
};

export const CROSS_CHECK_TOOL: McpToolDefinition = {
  name: "taxharness_cross_check",
  title: "Cross-check 1040",
  description: "Compare filed 1040 text or cent filedLines vs return",
  inputSchema: {
    type: "object",
    properties: {
      input: COMPACT_TAX_INPUT_PROPERTY,
      filedText: { type: "string", maxLength: MAX_FILED_TEXT_CHARS },
      filedLines: FILED_LINES_SCHEMA,
      includeAll: { type: "boolean" },
      intent: INTENT_SCHEMA_PROPERTY,
    },
    required: ["input"],
    additionalProperties: false,
  },
  outputSchema: {
    type: "object",
    properties: {
      taxYear: { type: "integer" },
      summary: { type: "object" },
      rows: { type: "array" },
      hints: { type: "array", items: { type: "string" } },
    },
    additionalProperties: true,
  },
  annotations: READ_ONLY_ANNOTATIONS,
};

const SCHEDULE_C_TEXT = /\bschedule c\b[^\n]*\bnet (?:profit|loss)\b|\bnet profit or \(?loss\)?/i;
const SCHEDULE_C_HINT =
  "Schedule C net profit is not a Form 1040 line. Compare it with taxharness_second_opinion (Schedule C line 31 or Schedule 1 line 3).";

function keyLabel(key: string): string {
  return SAFE_KEY.test(key) && !SSN_LIKE.test(key) ? key : "<invalid key>";
}

function parseFiledLinesMap(
  raw: unknown,
  lookup: ReturnType<typeof lineLookupForYear>,
): { ok: true; lines: McpLines } | { ok: false; error: string; acceptedKeys?: ReturnType<typeof lineLookupForYear>["acceptedLines"] } {
  if (!isRecord(raw))
    return { ok: false, error: "filedLines must be an object mapping Form 1040 line numbers or Filed1040Lines keys to integer cents." };
  const lines: McpLines = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value !== "number" || !Number.isSafeInteger(value)) {
      return { ok: false, error: `filedLines value for "${keyLabel(key)}" must be a safe integer (cents).` };
    }
    if (key === "taxYear") {
      lines.taxYear = value;
      continue;
    }
    const resolved = lookup.keyByAlias.get(key) ?? lookup.keyByAlias.get(key.toLowerCase());
    if (!resolved) {
      return {
        ok: false,
        error: `Unknown filedLines key "${keyLabel(key)}". Accepted keys: ${lookup.acceptedSummary}, taxYear.`,
        acceptedKeys: lookup.acceptedLines,
      };
    }
    lines[resolved] = value;
  }
  return { ok: true, lines };
}

function line13Hint(taxYear: number): string | undefined {
  if (taxYear < 2025) return undefined;
  const { qbi, scheduleOneA } = form1040LineLabels(taxYear);
  return `Tax year ${taxYear} Form 1040 numbering: line ${qbi} is the QBI deduction and line ${scheduleOneA} is Schedule 1-A. The two swap between 2025 and 2026, so confirm which one your filed value came from.`;
}

export function dispatchCrossCheck(rawArgs: unknown, limits?: ComplexityLimits): McpToolCallResult {
  const env = CrossCheckEnvelopeSchema.safeParse(rawArgs);
  if (env.success && env.data.includeAll !== undefined && typeof env.data.includeAll !== "boolean") {
    return toolResult({ error: "includeAll must be a boolean." }, true);
  }
  const rawInput = env.success ? env.data.input : undefined;
  const parsed = parseTaxInput(rawInput, limits);
  if (!parsed.ok) return toolResult({ error: "Invalid TaxReturnInput", issues: sanitizeIssues(parsed.issues, labelsFrom(rawInput)) }, true);
  if (!env.success || (env.data.filedText === undefined && env.data.filedLines === undefined)) {
    return toolResult({ error: "Provide either filedText or filedLines." }, true);
  }
  let filed: McpLines = {};
  const hints: string[] = [];
  let textLineCount = 0;
  const text = env.data.filedText === undefined ? undefined : z.string().max(MAX_FILED_TEXT_CHARS).safeParse(env.data.filedText);
  if (text !== undefined && !text.success) {
    return toolResult({ error: `filedText must be a string of at most ${MAX_FILED_TEXT_CHARS} characters.` }, true);
  }
  const validText = text?.success ? text.data : undefined;
  const scheduleCHints = validText !== undefined && SCHEDULE_C_TEXT.test(validText) ? [SCHEDULE_C_HINT] : [];
  if (validText !== undefined) {
    const fromText = parseFiled1040LinesFromText(validText);
    textLineCount = Object.keys(fromText).filter((key) => key !== "taxYear").length;
    filed = { ...fromText };
  }
  const lookup = lineLookupForYear(parsed.data.taxYear);
  if (env.data.filedLines !== undefined) {
    const parsedLines = parseFiledLinesMap(env.data.filedLines, lookup);
    if (!parsedLines.ok) {
      return toolResult(
        { error: parsedLines.error, ...(parsedLines.acceptedKeys ? { acceptedKeys: parsedLines.acceptedKeys } : {}) },
        true,
      );
    }
    filed = { ...filed, ...parsedLines.lines };
  }
  if (env.data.filedText !== undefined && textLineCount === 0) {
    if (env.data.filedLines === undefined) {
      return toolResult(
        {
          error: "filedText parsed 0 Form 1040 lines.",
          hint: FILED_TEXT_HINT,
          ...(scheduleCHints.length > 0 ? { hints: scheduleCHints } : {}),
        },
        true,
      );
    }
    hints.push(FILED_TEXT_HINT);
  }
  let calculated: ReturnType<typeof calculateReturn>;
  try {
    calculated = calculateReturn(parsed.data);
  } catch {
    return toolResult({ error: "Calculation could not complete; resolve tax invariants first." }, true);
  }
  const report = compareAgainstFiled1040(calculated, filed);
  const filedCents = filed[qualified.key];
  const rows: Array<Omit<(typeof report.rows)[number], "key"> & { key: keyof McpLines }> = [...report.rows];
  const taxHarnessCents = calculated.federal.qualifiedDividendsCents;
  const summary = report.summary;
  const diffCents = filedCents === undefined ? null : sumSafeCents([taxHarnessCents, -filedCents]);
  let status: (typeof rows)[number]["status"] = "missing";
  if (diffCents !== null) {
    const magnitude = Math.abs(diffCents);
    status = magnitude === 0 ? "match" : magnitude <= ROUNDING_TOLERANCE_CENTS ? "rounding" : "mismatch";
    summary.maxAbsDiffCents = Math.max(summary.maxAbsDiffCents, magnitude);
  }
  summary[`${status === "match" ? "matched" : status}Count`]++;
  rows.splice(
    rows.findIndex((row) => row.line === "3b"),
    0,
    { ...qualified, taxHarnessCents, filedCents: filedCents ?? null, diffCents, status },
  );
  if (filed.line13QbiDeductionCents !== undefined || filed.line13ScheduleOneADeductionCents !== undefined) {
    const hint = line13Hint(report.taxYear);
    if (hint) hints.push(hint);
  }
  if (filed.line13ScheduleOneADeductionCents !== undefined && report.taxYear < 2025) {
    hints.push(`Schedule 1-A does not apply to tax year ${report.taxYear}, so that filed value was not compared.`);
  }
  hints.push(...scheduleCHints);
  const comparedCount = report.summary.matchedCount + report.summary.roundingCount + report.summary.mismatchCount;
  if (comparedCount === 0 && hints.length === 0) {
    hints.push(
      `No Form 1040 line values were provided to compare. Pass at least one line in filedLines (${lookup.acceptedSummary}) or filedText.`,
    );
  }
  return toolResult({
    taxYear: report.taxYear,
    filedTaxYear: report.filedTaxYear,
    taxYearMismatch: report.taxYearMismatch,
    filingStatus: report.filingStatus,
    matched: comparedCount > 0 && report.summary.mismatchCount === 0 && !report.taxYearMismatch,
    summary: report.summary,
    rows: env.data.includeAll ? rows : rows.filter((row) => row.status !== "missing"),
    missingLines: rows.filter((row) => row.status === "missing").map((row) => row.line),
    ...(hints.length > 0 ? { hints } : {}),
  });
}
