import type { McpToolAnnotations, McpToolDefinition } from "./protocol.js";

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function withoutSchemaDefaults(value: unknown, keepOpenHints: boolean): unknown {
  if (Array.isArray(value)) return value.map((item) => withoutSchemaDefaults(item, keepOpenHints));
  if (!isPlainRecord(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    if (key === "additionalProperties" && child === true && !(keepOpenHints && isPlainRecord(value.properties))) continue;
    if (key === "required" && Array.isArray(child) && child.length === 0) continue;
    out[key] = withoutSchemaDefaults(child, keepOpenHints);
  }
  return out;
}

function compactSchema(schema: Record<string, unknown>, keepOpenHints: boolean): Record<string, unknown> {
  const compacted = withoutSchemaDefaults(schema, keepOpenHints);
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
      inputSchema: compactSchema(tool.inputSchema, true),
      ...(outputSchema && { outputSchema }),
      annotations: compactAnnotations(tool.annotations),
    };
  });
}
