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

function propertyKeys(schema: Record<string, unknown>): string {
  if (!isRecord(schema.properties)) return "object";
  const required = new Set(Array.isArray(schema.required) ? schema.required : []);
  return `{${Object.keys(schema.properties)
    .map((key) => (required.has(key) ? key : `${key}?`))
    .join(",")}}`;
}

function typeSummary(schema: unknown, defs?: Record<string, unknown>, seen: ReadonlySet<string> = new Set()): string {
  if (!isRecord(schema)) return "any";
  if (typeof schema.$ref === "string" && defs && schema.$ref.startsWith("#/$defs/") && !seen.has(schema.$ref)) {
    const target = defs[schema.$ref.slice("#/$defs/".length)];
    if (target !== undefined) return typeSummary(target, defs, new Set([...seen, schema.$ref]));
  }
  if (Array.isArray(schema.enum)) return schema.enum.map(String).join("|");
  const variants = [schema.oneOf, schema.anyOf].find(Array.isArray);
  if (variants) return [...new Set(variants.map((variant) => typeSummary(variant, defs, seen)))].join("|");
  if (schema.type === "array") {
    const item = typeSummary(schema.items, defs, seen);
    return item.includes("|") ? `(${item})[]` : `${item}[]`;
  }
  if (schema.type === "object") return propertyKeys(schema);
  if (Array.isArray(schema.type)) return schema.type.join("|");
  return typeof schema.type === "string" ? schema.type : "any";
}

function requiredOneOfGroups(schema: Record<string, unknown>): string[][] | undefined {
  if (!Array.isArray(schema.allOf)) return undefined;
  const groups: string[][] = [];
  for (const branch of schema.allOf) {
    if (!isRecord(branch) || !Array.isArray(branch.oneOf)) continue;
    const group: string[] = [];
    let valid = true;
    for (const choice of branch.oneOf) {
      if (!isRecord(choice) || !Array.isArray(choice.required) || choice.required.length !== 1 || typeof choice.required[0] !== "string") {
        valid = false;
        break;
      }
      group.push(choice.required[0]);
    }
    if (valid && group.length > 0) groups.push(group);
  }
  return groups.length > 0 ? groups : undefined;
}

export function argumentSummary(schema: Record<string, unknown>): {
  required: string[];
  requiredOneOf?: string[][];
  argKeys: Record<string, string>;
} {
  const properties = isRecord(schema.properties) ? schema.properties : {};
  const defs = isRecord(schema.$defs) ? schema.$defs : undefined;
  const requiredOneOf = requiredOneOfGroups(schema);
  return {
    required: Array.isArray(schema.required) ? schema.required.map(String) : [],
    ...(requiredOneOf !== undefined && { requiredOneOf }),
    argKeys: Object.fromEntries(Object.entries(properties).map(([key, child]) => [key, typeSummary(child, defs)])),
  };
}

export function compactSearchSchema(schema: Record<string, unknown>, keepDescriptions = false): Record<string, unknown> {
  const pruned = prune(schema, 0, keepDescriptions);
  return isRecord(pruned) ? pruned : schema;
}
