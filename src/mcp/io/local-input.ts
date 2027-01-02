import { parseReturnJson } from "../../security/json-guard.js";
import { isRecord } from "../../tax/core/guards.js";
import { readFileRegularNoFollow } from "../../workspace/fs-safe.js";
import { LOCAL_STDIO_MAX_FILE_BYTES } from "../../workspace/local-limits.js";
import { parseSnapshot, type ReturnSnapshot, SNAPSHOT_FORMAT } from "../../workspace/return-snapshot.js";
import type { McpToolDefinition } from "../core/protocol.js";
import { attachExtractionReviews, type ExtractionReview } from "../core/review-queue.js";
import { validateLocalFilePath } from "./local-fs.js";

const REVIEW_ENTRY_CODE = /^nr:([0-9a-f]{64}|-):(s?)(\d{1,6}|-):(.+)$/;
const OVERFLOW_ENTRY_CODE = /^nr:-:-:review_overflow:(\d{1,15})$/;

function decodeSnapshotExtractionReviews(snapshot: ReturnSnapshot): ExtractionReview[] {
  return (snapshot.ingestWarnings ?? []).flatMap((entry): ExtractionReview[] => {
    const overflowCount = Number(OVERFLOW_ENTRY_CODE.exec(entry.code ?? "")?.[1] ?? 0);
    if (overflowCount > 0) return [{ code: "review_overflow", message: entry.message, pathDigest: null, overflowCount }];
    const [, digest, , page, code] = REVIEW_ENTRY_CODE.exec(entry.code ?? "") ?? [];
    if (digest === undefined || page === undefined || code === undefined) return [];
    return [
      { code, message: entry.message, pathDigest: digest === "-" ? null : digest, ...(page === "-" ? {} : { pageNumber: Number(page) }) },
    ];
  });
}

export const LOCAL_STDIO_MAX_BYTES = 32 * 1024 * 1024;

export const INPUT_PATH_TOOLS: ReadonlySet<string> = new Set([
  "taxharness_validate",
  "taxharness_calculate",
  "taxharness_receipts",
  "taxharness_transfer_sheet",
  "taxharness_txf",
  "taxharness_filing_plan",
  "taxharness_reconcile_external",
  "taxharness_filing_packet",
  "taxharness_cross_check",
  "taxharness_interview",
  "taxharness_explain_line",
  "taxharness_scenario_plan",
  "taxharness_check_gaps",
  "taxharness_second_opinion",
  "taxharness_amend_return",
  "taxharness_reconcile_equity_comp",
  "taxharness_fill_wallet_basis",
  "taxharness_inspect_wash_sales",
]);

export function withLocalInputPathSchema(tool: McpToolDefinition): McpToolDefinition {
  if (!INPUT_PATH_TOOLS.has(tool.name)) return tool;
  const schema = tool.inputSchema;
  const properties = isRecord(schema.properties) ? schema.properties : null;
  if (!properties || !("input" in properties)) return tool;
  const required = Array.isArray(schema.required) ? schema.required.filter((entry) => entry !== "input") : [];
  return { ...tool, inputSchema: { ...schema, properties: { ...properties, inputPath: { type: "string" } }, required } };
}

export async function readLocalTaxInputFile(
  rawPath: unknown,
): Promise<{ ok: true; input: unknown; snapshot?: ReturnSnapshot } | { ok: false; error: string }> {
  const checked = validateLocalFilePath(rawPath, "inputPath");
  if (!checked.ok) return checked;
  const read = readFileRegularNoFollow(checked.path, LOCAL_STDIO_MAX_FILE_BYTES, "inputPath");
  if (!read.ok) return { ok: false, error: read.error };
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(read.bytes);
    const parsed: unknown = parseReturnJson(text, LOCAL_STDIO_MAX_FILE_BYTES);
    if (!isRecord(parsed)) return { ok: false, error: "Invalid inputPath: JSON file must contain an object." };
    if (parsed.format === SNAPSHOT_FORMAT) {
      const snapshot = await parseSnapshot(text);
      if (!snapshot.ok) return { ok: false, error: `Invalid inputPath: ${snapshot.error}` };
      return { ok: true, input: snapshot.value.taxInput, snapshot: snapshot.value };
    }
    if (isRecord(parsed.input)) return { ok: true, input: parsed.input };
    if ("taxYear" in parsed) return { ok: true, input: parsed };
    return { ok: false, error: "Invalid inputPath: JSON file must contain a TaxReturnInput object." };
  } catch (err) {
    if (err instanceof SyntaxError) return { ok: false, error: "Invalid inputPath: file is not valid JSON." };
    return { ok: false, error: "Invalid inputPath: unable to read file." };
  }
}

export async function resolveLocalInputPathArgs(
  toolName: string,
  rawArgs: unknown,
): Promise<{ ok: true; args: Record<string, unknown> } | { ok: false; error: string }> {
  if (!isRecord(rawArgs)) return { ok: true, args: {} };
  if (!INPUT_PATH_TOOLS.has(toolName) || !("inputPath" in rawArgs)) return { ok: true, args: rawArgs };
  if ("input" in rawArgs && rawArgs.input !== undefined) {
    return { ok: false, error: "Provide either input or inputPath, not both." };
  }
  const read = await readLocalTaxInputFile(rawArgs.inputPath);
  if (!read.ok) return read;
  if (read.snapshot && isRecord(read.input)) {
    attachExtractionReviews(read.input, decodeSnapshotExtractionReviews(read.snapshot));
  }
  const { inputPath: _inputPath, ...rest } = rawArgs;
  return { ok: true, args: { ...rest, input: read.input } };
}
