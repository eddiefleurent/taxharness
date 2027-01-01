import type { McpToolCallResult } from "./protocol.js";
import { toolResult } from "./result.js";

export const MAX_TOOL_NAME_LENGTH = 100;

export function unknownTaxharnessToolError(target: unknown, toolNames: readonly string[], discoveryGuidance: string): McpToolCallResult {
  if (typeof target === "string" && target.length <= MAX_TOOL_NAME_LENGTH) {
    const full = `taxharness_${target}`;
    if (toolNames.includes(full)) {
      return toolResult({ error: `Unknown TaxHarness tool "${target}". Did you mean "${full}"?` }, true);
    }
  }
  return toolResult({ error: `Unknown TaxHarness tool. ${discoveryGuidance}` }, true);
}
