import { labelsFrom, parseTaxInput, stripRootSchema } from "../../pipeline/input/parse-input.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { McpToolCallResult } from "./protocol.js";
import { isRecord, toolResult } from "./result.js";
import { type ComplexityLimits, sanitizeIssues } from "./sanitize.js";
import { type ValidationIssue, validationHintFields } from "./validation-hints.js";

export { labelsFrom, parseTaxInput, stripRootSchema, validationHintFields };

export function invalidTaxInputResult(
  rawIssues: readonly ValidationIssue[],
  labels: readonly string[],
  pathPrefix?: string,
): McpToolCallResult {
  const sanitized = sanitizeIssues(rawIssues, labels);
  const hints = validationHintFields(sanitized);
  const issues = pathPrefix
    ? sanitizeIssues(
        rawIssues.map((issue) => ({ ...issue, path: !issue.path || issue.path === "root" ? pathPrefix : `${pathPrefix}.${issue.path}` })),
        labels,
      )
    : sanitized;
  return toolResult({ error: "Invalid TaxReturnInput", issues, ...hints }, true);
}

export function prepare(
  rawArgs: unknown,
  limits?: ComplexityLimits,
): { ok: true; input: TaxReturnInput; labels: string[] } | { ok: false; result: McpToolCallResult } {
  const envelope = isRecord(rawArgs) ? rawArgs.input : undefined;
  const rawLabels = labelsFrom(envelope);
  const parsed = parseTaxInput(envelope, limits);
  if (!parsed.ok) {
    return { ok: false, result: invalidTaxInputResult(parsed.issues, rawLabels) };
  }
  return { ok: true, input: parsed.data, labels: labelsFrom(parsed.data) };
}
