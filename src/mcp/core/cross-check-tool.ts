import { z } from "zod";
import { form1040LineLabels } from "../../tax/core/index.js";
import { sumSafeCents } from "../../tax/core/money.js";
import { calculateReturn } from "../../tax/engine.js";
import { compareAgainstFiled1040, parseFiled1040LinesFromText } from "../../tax/index.js";
import { FILED_LINES_SCHEMA, lineLookupForYear, type McpLines, parseFiledLinesMap, qualified } from "./cross-check-filed-lines.js";
import { supplementalCrossCheckAmounts } from "./cross-check-transfer-lines.js";
import { INTENT_SCHEMA_PROPERTY } from "./intent.js";
import { invalidTaxInputResult, labelsFrom, parseTaxInput } from "./parse-input.js";
import type { McpToolCallResult, McpToolDefinition } from "./protocol.js";
import { toolResult } from "./result.js";
import type { ComplexityLimits } from "./sanitize.js";
import { COMPACT_TAX_INPUT_PROPERTY, READ_ONLY_ANNOTATIONS } from "./tool-schemas.js";

export const MAX_FILED_TEXT_CHARS = 128_000;
const ROUNDING_TOLERANCE_CENTS = 100;

type OutputRow = Omit<ReturnType<typeof compareAgainstFiled1040>["rows"][number], "key"> & {
  key: string;
  taxHarnessChecked?: boolean;
  filedChecked?: boolean;
};

const FILED_TEXT_HINT =
  "No Form 1040 lines were found in filedText. Pass plain text such as `pdftotext -layout return.pdf -` output of the filed Form 1040 (lines like '1z Add lines 1a through 1h ... 85,000'), or pass structured filedLines keyed by Form 1040 line number or Filed1040Lines key.";

const CrossCheckEnvelopeSchema = z.object({
  input: z.unknown().optional(),
  filedText: z.unknown().optional(),
  filedLines: z.unknown().optional(),
  includeAll: z.unknown().optional(),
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

function recordRowStatus(
  summary: ReturnType<typeof compareAgainstFiled1040>["summary"],
  status: OutputRow["status"],
  diffCents: number | null,
) {
  if (status === "match") summary.matchedCount++;
  else if (status === "rounding") summary.roundingCount++;
  else if (status === "mismatch") summary.mismatchCount++;
  else summary.missingCount++;
  if (diffCents !== null) summary.maxAbsDiffCents = Math.max(summary.maxAbsDiffCents, Math.abs(diffCents));
}

function statusForDiff(diffCents: number): Exclude<OutputRow["status"], "missing"> {
  const magnitude = Math.abs(diffCents);
  if (magnitude === 0) return "match";
  return magnitude <= ROUNDING_TOLERANCE_CENTS ? "rounding" : "mismatch";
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
  if (!parsed.ok) return invalidTaxInputResult(parsed.issues, labelsFrom(rawInput));
  if (!env.success || (env.data.filedText === undefined && env.data.filedLines === undefined)) {
    return toolResult({ error: "Provide either filedText or filedLines." }, true);
  }
  let filed: McpLines = {};
  let supplementalFiled: Record<string, number> = {};
  let ignoredNonForm1040Count = 0;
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
  let calculated: ReturnType<typeof calculateReturn>;
  try {
    calculated = calculateReturn(parsed.data);
  } catch {
    return toolResult({ error: "Calculation could not complete; resolve tax invariants first." }, true);
  }
  const supplementalAmounts = supplementalCrossCheckAmounts(calculated.federal);
  const lookup = lineLookupForYear(parsed.data.taxYear, supplementalAmounts);
  if (env.data.filedLines !== undefined) {
    const parsedLines = parseFiledLinesMap(env.data.filedLines, lookup);
    if (!parsedLines.ok) {
      return toolResult(
        { error: parsedLines.error, ...(parsedLines.acceptedKeys ? { acceptedKeys: parsedLines.acceptedKeys } : {}) },
        true,
      );
    }
    filed = { ...filed, ...parsedLines.lines };
    supplementalFiled = parsedLines.supplementalLines;
    ignoredNonForm1040Count = parsedLines.ignoredNonForm1040Count;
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
  const report = compareAgainstFiled1040(calculated, filed);
  const filedCents = filed[qualified.key];
  const rows: OutputRow[] = [...report.rows];
  const taxHarnessCents = calculated.federal.qualifiedDividendsCents;
  const summary = report.summary;
  const diffCents = filedCents === undefined ? null : sumSafeCents([taxHarnessCents, -filedCents]);
  let status: (typeof rows)[number]["status"] = "missing";
  if (diffCents !== null) status = statusForDiff(diffCents);
  recordRowStatus(summary, status, diffCents);
  rows.splice(
    rows.findIndex((row) => row.line === "3b"),
    0,
    { ...qualified, taxHarnessCents, filedCents: filedCents ?? null, diffCents, status },
  );
  for (const line of supplementalAmounts) {
    const supplementalFiledCents = supplementalFiled[line.key];
    if (supplementalFiledCents === undefined) continue;
    let supplementalDiffCents: number | null;
    let supplementalStatus: OutputRow["status"];
    if (line.checkboxExpected === undefined) {
      supplementalDiffCents = sumSafeCents([line.amountCents, -supplementalFiledCents]);
      supplementalStatus = statusForDiff(supplementalDiffCents);
    } else {
      supplementalDiffCents = null;
      supplementalStatus = line.checkboxExpected ? "match" : "mismatch";
    }
    rows.push({
      key: line.key,
      line: line.line,
      label: line.label,
      taxHarnessCents: line.amountCents,
      filedCents: supplementalFiledCents,
      diffCents: supplementalDiffCents,
      status: supplementalStatus,
      ...(line.checkboxExpected === undefined ? {} : { taxHarnessChecked: line.checkboxExpected, filedChecked: true }),
    });
    recordRowStatus(summary, supplementalStatus, supplementalDiffCents);
  }
  if (ignoredNonForm1040Count > 0) {
    hints.push(`Ignored ${ignoredNonForm1040Count} non-Form 1040 transfer-sheet entries; cross_check compares federal Form 1040 lines.`);
  }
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
