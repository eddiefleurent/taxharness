import { isRecord } from "../tax/core/guards.js";

const DROP_KEYS = new Set([
  "default",
  "minLength",
  "maxLength",
  "minimum",
  "maximum",
  "minItems",
  "maxItems",
  "format",
  "pattern",
  "title",
]);
const MAP_KEYS = new Set(["properties", "patternProperties", "$defs"]);

function prune(node: unknown, depth: number, keepDescriptions: boolean): unknown {
  if (Array.isArray(node)) return node.map((item) => prune(item, depth, keepDescriptions));
  if (!isRecord(node)) return node;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (DROP_KEYS.has(key)) continue;
    if (key === "description") {
      if (keepDescriptions || (depth <= 1 && typeof value === "string")) out[key] = value;
      continue;
    }
    if (MAP_KEYS.has(key) && isRecord(value)) {
      out[key] = Object.fromEntries(Object.entries(value).map(([name, child]) => [name, prune(child, depth + 1, keepDescriptions)]));
      continue;
    }
    out[key] = prune(value, depth + 1, keepDescriptions);
  }
  return out;
}

export function compactSearchSchema(schema: Record<string, unknown>, keepDescriptions = false): Record<string, unknown> {
  const pruned = prune(schema, 0, keepDescriptions);
  return isRecord(pruned) ? pruned : schema;
}
