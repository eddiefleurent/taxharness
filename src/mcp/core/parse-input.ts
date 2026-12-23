import { labelsFrom, parseTaxInput, stripRootSchema } from "../../pipeline/input/parse-input.js";

export { labelsFrom, parseTaxInput, stripRootSchema };

import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { McpToolCallResult } from "./protocol.js";
import { isRecord, toolResult } from "./result.js";
import { type ComplexityLimits, sanitizeIssues } from "./sanitize.js";

export function prepare(
  rawArgs: unknown,
  limits?: ComplexityLimits,
): { ok: true; input: TaxReturnInput; labels: string[] } | { ok: false; result: McpToolCallResult } {
  const envelope = isRecord(rawArgs) ? rawArgs.input : undefined;
  const rawLabels = labelsFrom(envelope);
  const parsed = parseTaxInput(envelope, limits);
  if (!parsed.ok) {
    return { ok: false, result: toolResult({ error: "Invalid TaxReturnInput", issues: sanitizeIssues(parsed.issues, rawLabels) }, true) };
  }
  return { ok: true, input: parsed.data, labels: labelsFrom(parsed.data) };
}
