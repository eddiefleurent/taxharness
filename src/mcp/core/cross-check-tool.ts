import { z } from "zod";
import { calculateReturn } from "../../tax/engine.js";
import {
  compareAgainstFiled1040,
  FILED_1040_LINE_SPECS,
  type Filed1040LineKey,
  type Filed1040Lines,
  parseFiled1040LinesFromText,
} from "../../tax/index.js";
import { INTENT_SCHEMA_PROPERTY } from "./intent.js";
import { labelsFrom, parseTaxInput } from "./parse-input.js";
import type { McpToolCallResult, McpToolDefinition } from "./protocol.js";
import { isRecord, toolResult } from "./result.js";
import { type ComplexityLimits, sanitizeIssues } from "./sanitize.js";
import { COMPACT_TAX_INPUT_PROPERTY, READ_ONLY_ANNOTATIONS } from "./tool-schemas.js";

export const MAX_FILED_TEXT_CHARS = 128_000;

const LINE_KEY_BY_ALIAS = new Map<string, Filed1040LineKey>(
  FILED_1040_LINE_SPECS.flatMap((spec) => [
    [spec.key, spec.key],
    ...[spec.line, ...(spec.aliases ?? [])].flatMap((alias): [string, Filed1040LineKey][] => [
      [alias, spec.key],
      [alias.toLowerCase(), spec.key],
      [`line${alias}`, spec.key],
      [`line${alias}`.toLowerCase(), spec.key],
    ]),
  ]),
);

const ACCEPTED_LINES = FILED_1040_LINE_SPECS.map((spec) => ({
  line: spec.line,
  ...(spec.aliases ? { aliases: spec.aliases } : {}),
  key: spec.key,
  label: spec.label,
}));
const ACCEPTED_SUMMARY = ACCEPTED_LINES.map((entry) => `${[entry.line, ...(entry.aliases ?? [])].join("/")} (${entry.key})`).join(", ");
const FILED_TEXT_HINT =
  "No Form 1040 lines were found in filedText. Pass plain text such as `pdftotext -layout return.pdf -` output of the filed Form 1040 (lines like '1z Add lines 1a through 1h ... 85,000'), or pass structured filedLines keyed by Form 1040 line number or Filed1040Lines key.";
const SAFE_KEY = /^[A-Za-z0-9_]{1,40}$/;
const SSN_LIKE = /^\d{4,}$/;

const CrossCheckEnvelopeSchema = z.object({
  input: z.unknown().optional(),
  filedText: z.unknown().optional(),
  filedLines: z.unknown().optional(),
});

export const CROSS_CHECK_TOOL: McpToolDefinition = {
  name: "taxharness_cross_check",
  title: "Cross-check 1040",
  description: "Compare filed 1040 text or cent filedLines vs return",
  inputSchema: {
    type: "object",
    properties: {
      input: COMPACT_TAX_INPUT_PROPERTY,
      filedText: { type: "string", maxLength: MAX_FILED_TEXT_CHARS },
      filedLines: { type: "object", additionalProperties: { type: "integer" } },
      intent: INTENT_SCHEMA_PROPERTY,
    },
    required: ["input"],
    additionalProperties: false,
  },
  outputSchema: {
    type: "object",
    properties: {
      taxYear: { type: "integer" },
      matched: { type: "boolean" },
      summary: { type: "object" },
      rows: { type: "array" },
      hints: { type: "array", items: { type: "string" } },
    },
    additionalProperties: true,
  },
  annotations: READ_ONLY_ANNOTATIONS,
};

function keyLabel(key: string): string {
  return SAFE_KEY.test(key) && !SSN_LIKE.test(key) ? key : "<invalid key>";
}

function parseFiledLinesMap(
  raw: unknown,
): { ok: true; lines: Filed1040Lines } | { ok: false; error: string; acceptedKeys?: typeof ACCEPTED_LINES } {
  if (!isRecord(raw))
    return { ok: false, error: "filedLines must be an object mapping Form 1040 line numbers or Filed1040Lines keys to integer cents." };
  const lines: Filed1040Lines = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value !== "number" || !Number.isSafeInteger(value)) {
      return { ok: false, error: `filedLines value for "${keyLabel(key)}" must be a safe integer (cents).` };
    }
    if (key === "taxYear") {
      lines.taxYear = value;
      continue;
    }
    const resolved = LINE_KEY_BY_ALIAS.get(key) ?? LINE_KEY_BY_ALIAS.get(key.toLowerCase());
    if (!resolved) {
      return {
        ok: false,
        error: `Unknown filedLines key "${keyLabel(key)}". Accepted keys: ${ACCEPTED_SUMMARY}, taxYear.`,
        acceptedKeys: ACCEPTED_LINES,
      };
    }
    lines[resolved] = value;
  }
  return { ok: true, lines };
}

export function dispatchCrossCheck(rawArgs: unknown, limits?: ComplexityLimits): McpToolCallResult {
  const env = CrossCheckEnvelopeSchema.safeParse(rawArgs);
  const rawInput = env.success ? env.data.input : undefined;
  const parsed = parseTaxInput(rawInput, limits);
  if (!parsed.ok) return toolResult({ error: "Invalid TaxReturnInput", issues: sanitizeIssues(parsed.issues, labelsFrom(rawInput)) }, true);
  if (!env.success || (env.data.filedText === undefined && env.data.filedLines === undefined)) {
    return toolResult({ error: "Provide either filedText or filedLines." }, true);
  }
  let filed: Filed1040Lines = {};
  const hints: string[] = [];
  let textLineCount = 0;
  if (env.data.filedText !== undefined) {
    const text = z.string().max(MAX_FILED_TEXT_CHARS).safeParse(env.data.filedText);
    if (!text.success) return toolResult({ error: `filedText must be a string of at most ${MAX_FILED_TEXT_CHARS} characters.` }, true);
    const fromText = parseFiled1040LinesFromText(text.data);
    textLineCount = Object.keys(fromText).filter((key) => key !== "taxYear").length;
    filed = { ...fromText };
  }
  if (env.data.filedLines !== undefined) {
    const parsedLines = parseFiledLinesMap(env.data.filedLines);
    if (!parsedLines.ok) {
      return toolResult(
        { error: parsedLines.error, ...(parsedLines.acceptedKeys ? { acceptedKeys: parsedLines.acceptedKeys } : {}) },
        true,
      );
    }
    filed = { ...filed, ...parsedLines.lines };
  }
  if (env.data.filedText !== undefined && textLineCount === 0) {
    if (env.data.filedLines === undefined) return toolResult({ error: "filedText parsed 0 Form 1040 lines.", hint: FILED_TEXT_HINT }, true);
    hints.push(FILED_TEXT_HINT);
  }
  let calculated: ReturnType<typeof calculateReturn>;
  try {
    calculated = calculateReturn(parsed.data);
  } catch {
    return toolResult({ error: "Calculation could not complete; resolve tax invariants first." }, true);
  }
  const report = compareAgainstFiled1040(calculated, filed);
  const comparedCount = report.summary.matchedCount + report.summary.roundingCount + report.summary.mismatchCount;
  if (comparedCount === 0 && hints.length === 0) {
    hints.push(
      `No Form 1040 line values were provided to compare. Pass at least one line in filedLines (${ACCEPTED_SUMMARY}) or filedText.`,
    );
  }
  return toolResult({
    taxYear: report.taxYear,
    filedTaxYear: report.filedTaxYear,
    taxYearMismatch: report.taxYearMismatch,
    filingStatus: report.filingStatus,
    matched: comparedCount > 0 && report.summary.mismatchCount === 0 && !report.taxYearMismatch,
    summary: report.summary,
    rows: report.rows,
    ...(hints.length > 0 ? { hints } : {}),
  });
}
