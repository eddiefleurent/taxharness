import type { McpToolAnnotations, McpToolDefinition } from "./protocol.js";

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const OMITTED_LIST_KEYS = new Set(["maxLength", "minLength", "minimum", "maximum", "maxItems", "minItems", "pattern", "format"]);
export const SCHEMA_DESCRIPTION_TOOLS: ReadonlySet<string> = new Set([
  "taxharness_template",
  "taxharness_cross_check",
  "taxharness_filing_packet",
  "taxharness_workspace_open",
  "taxharness_workspace_patch",
]);

function withoutSchemaDefaults(value: unknown, keepOpenHints: boolean, stripDescriptions = false): unknown {
  if (Array.isArray(value)) return value.map((item) => withoutSchemaDefaults(item, keepOpenHints, stripDescriptions));
  if (!isPlainRecord(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    if (key === "additionalProperties" && child === true && !(keepOpenHints && isPlainRecord(value.properties))) continue;
    if (key === "required" && Array.isArray(child) && child.length === 0) continue;
    if (keepOpenHints && OMITTED_LIST_KEYS.has(key)) continue;
    if (stripDescriptions && key === "description") continue;
    out[key] = withoutSchemaDefaults(child, keepOpenHints, stripDescriptions);
  }
  return out;
}

function compactSchema(schema: Record<string, unknown>, keepOpenHints: boolean, stripDescriptions = false): Record<string, unknown> {
  const compacted = withoutSchemaDefaults(schema, keepOpenHints, stripDescriptions);
  return isPlainRecord(compacted) ? compacted : schema;
}

function isBareType(value: unknown): boolean {
  return isPlainRecord(value) && Object.keys(value).length === 1 && typeof value.type === "string";
}

function compactOutputSchema(schema: Record<string, unknown>): Record<string, unknown> | undefined {
  const compacted = compactSchema(schema, false);
  const properties = compacted.properties;
  let result = compacted;
  if (isPlainRecord(properties)) {
    const required = new Set(Array.isArray(compacted.required) ? compacted.required : []);
    const kept = Object.entries(properties).filter(([key, value]) => required.has(key) || !isBareType(value));
    if (kept.length !== Object.keys(properties).length) {
      const { properties: _all, ...rest } = compacted;
      result = kept.length === 0 ? rest : { ...rest, properties: Object.fromEntries(kept) };
    }
  }
  return isBareType(result) && result.type === "object" ? undefined : result;
}

function compactAnnotations(annotations: McpToolAnnotations): McpToolAnnotations {
  const out: McpToolAnnotations = {};
  if (annotations.title !== undefined) out.title = annotations.title;
  if (annotations.readOnlyHint === true) out.readOnlyHint = true;
  else {
    if (annotations.destructiveHint === false) out.destructiveHint = false;
    if (annotations.idempotentHint === true) out.idempotentHint = true;
  }
  if (annotations.openWorldHint === false) out.openWorldHint = false;
  return out;
}

export function compactToolDefinitions(tools: readonly McpToolDefinition[]): McpToolDefinition[] {
  return tools.map(({ outputSchema: rawOutput, ...tool }) => {
    const outputSchema = rawOutput ? compactOutputSchema(rawOutput) : undefined;
    return {
      ...tool,
      inputSchema: compactSchema(tool.inputSchema, true, !SCHEMA_DESCRIPTION_TOOLS.has(tool.name)),
      ...(outputSchema && { outputSchema }),
      annotations: compactAnnotations(tool.annotations),
    };
  });
}
