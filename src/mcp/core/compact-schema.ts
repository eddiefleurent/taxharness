import { isRecord } from "../../tax/core/guards.js";

type JsonSchema = Record<string, unknown>;
type SchemaVisitor = (schema: JsonSchema) => JsonSchema;

const MIN_SHARED_ENUM_LENGTH = 5;
const MIN_COMPOSED_BASE_BYTES = 100;
const SCHEMA_MAP_KEYS = new Set(["properties", "patternProperties", "$defs"]);
const SCHEMA_KEYS = new Set([
  "items",
  "additionalProperties",
  "propertyNames",
  "contains",
  "not",
  "anyOf",
  "oneOf",
  "allOf",
  "prefixItems",
]);

export const COMPACT_SCHEMA_CONVENTIONS =
  "Integers with no stated minimum/maximum are limited to the JS safe-integer range; objects accept only listed properties unless additionalProperties is given; $ref points into $defs. Pass raw: true for unabridged JSON Schema.";

export const SIGNATURE_SCHEMA_CONVENTIONS =
  'Integers are integer cents unless noted; only listed properties are accepted; $ref points into $defs. Statutory notes, pitfall warnings, and string patterns are preserved; pass detail: "full" or raw: true for full descriptions, defaults and limits.';

const STATUTORY_DESCRIPTION_PATTERN =
  /FLSA|premium half|not gross overtime|statutory|IRC|§|U\.S\.C\.|O\.C\.G\.A\.|RCW|R&TC|M\.G\.L\.|Minn\. Stat|Wis\. Stat\.|Ind\. Code|NOT cents|micro-dollars|basis points|0-100|0-25|0-1 decimal|whole-percentage|>1 allowed|0\.\.1|Form 8949 (?:code [WB]|column \(g\))|Form 8606 Line [126]|(?:increases|decreases|subtracted from) AMTI/i;

const PITFALL_DESCRIPTION_PATTERN =
  /\bnot both\b|\bnever both\b|double-count|do not include|EXCLUD(?:ING|ED) (?:Box 3|from Box 1)|replaces full-year|Qualifying Surviving Spouse|withheld \(\$0\)|not automatically deducted|excluded from (?:taxable income|the 2% capital gains surtax)|excludes real estate\/property taxes|not counted in both|avoid counting them in both|Auto-summed from/i;

const NORMALIZED_INPUT_PATTERNS: ReadonlyMap<string, { raw: string; input: string }> = new Map([
  ["obbbDeductions.qualifyingVehicleVin", { raw: "^[A-Z0-9]{17}$", input: "^\\s*[A-Za-z0-9]{17}\\s*$" }],
  ["capitalLots.adjustmentCode", { raw: "^[A-Z](?:[ ,]*[A-Z])*$", input: "^\\s*[A-Za-z](?:[ ,]*[A-Za-z])*\\s*$" }],
]);

const SIGNATURE_DROP_KEYS = new Set([
  "default",
  "minLength",
  "maxLength",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "format",
  "minItems",
  "maxItems",
  "examples",
  "title",
]);
const SCHEMA_NAME_MAPS = new Set(["properties", "patternProperties", "$defs"]);

function signatureNode(node: unknown, path = ""): unknown {
  if (Array.isArray(node)) return node.map((item) => signatureNode(item, path));
  if (!isRecord(node)) return node;
  const out: JsonSchema = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === "description") {
      if (typeof value === "string" && (STATUTORY_DESCRIPTION_PATTERN.test(value) || PITFALL_DESCRIPTION_PATTERN.test(value))) {
        out[key] = value;
      }
      continue;
    }
    if (key === "pattern") {
      if (typeof value === "string") {
        const normalized = NORMALIZED_INPUT_PATTERNS.get(path);
        out[key] = normalized && normalized.raw === value ? normalized.input : value;
      }
      continue;
    }
    if (SIGNATURE_DROP_KEYS.has(key)) continue;
    if (key === "properties" && isRecord(value)) {
      out[key] = Object.fromEntries(
        Object.entries(value).map(([name, child]) => [name, signatureNode(child, path ? `${path}.${name}` : name)]),
      );
      continue;
    }
    if (SCHEMA_NAME_MAPS.has(key) && isRecord(value)) {
      out[key] = Object.fromEntries(Object.entries(value).map(([name, child]) => [name, signatureNode(child, "")]));
      continue;
    }
    out[key] = signatureNode(value, path);
  }
  return out;
}

function mapSchema(node: unknown, visit: SchemaVisitor): unknown {
  if (Array.isArray(node)) return node.map((item) => mapSchema(item, visit));
  if (!isRecord(node)) return node;
  return visit(
    Object.fromEntries(
      Object.entries(node).map(([key, value]) => {
        if (SCHEMA_KEYS.has(key)) return [key, mapSchema(value, visit)];
        if (SCHEMA_MAP_KEYS.has(key) && isRecord(value)) {
          return [key, Object.fromEntries(Object.entries(value).map(([name, child]) => [name, mapSchema(child, visit)]))];
        }
        return [key, value];
      }),
    ),
  );
}

function stripImplied(schema: JsonSchema): JsonSchema {
  return Object.fromEntries(
    Object.entries(schema).filter(
      ([key, value]) =>
        !(key === "minimum" && value === Number.MIN_SAFE_INTEGER) &&
        !(key === "maximum" && value === Number.MAX_SAFE_INTEGER) &&
        !(key === "additionalProperties" && value === false),
    ),
  );
}

function sharedEnumValues(schema: JsonSchema): unknown[] | null {
  return Array.isArray(schema.enum) && schema.enum.length >= MIN_SHARED_ENUM_LENGTH ? schema.enum : null;
}

interface EnumUse {
  values: unknown[];
  uses: number;
  base?: string;
}

function addSharedBases(found: Map<string, EnumUse>): void {
  const entries = [...found.values()];
  for (let i = 0; i < entries.length; i += 1) {
    const left = entries[i];
    if (!left) continue;
    for (let j = i + 1; j < entries.length; j += 1) {
      const right = entries[j];
      if (!right) continue;
      const rightMembers = new Set(right.values);
      const shared = [...new Set(left.values.filter((value) => rightMembers.has(value)))];
      if (shared.length < MIN_SHARED_ENUM_LENGTH || shared.length === left.values.length || shared.length === right.values.length) {
        continue;
      }
      const key = JSON.stringify(shared);
      if (key.length < MIN_COMPOSED_BASE_BYTES || found.has(key)) continue;
      found.set(key, { values: shared, uses: 0 });
    }
  }
}

function collectEnumUses(schemas: readonly unknown[]): Map<string, EnumUse> {
  const found = new Map<string, EnumUse>();
  for (const schema of schemas) {
    mapSchema(schema, (node) => {
      const values = sharedEnumValues(node);
      if (values) {
        const key = JSON.stringify(values);
        found.set(key, { values, uses: (found.get(key)?.uses ?? 0) + 1 });
      }
      return node;
    });
  }
  addSharedBases(found);
  const largestFirst = [...found].sort((a, b) => b[1].values.length - a[1].values.length);
  for (const [, entry] of largestFirst) {
    const members = new Set(entry.values);
    const match = largestFirst.find(
      ([key, other]) =>
        key.length >= MIN_COMPOSED_BASE_BYTES &&
        other.values.length < entry.values.length &&
        other.values.every((value) => members.has(value)),
    );
    if (!match) continue;
    entry.base = match[0];
    match[1].uses += entry.uses;
  }
  return found;
}

export function compactFieldSchemas(fieldSchemas: JsonSchema): { fieldSchemas: JsonSchema; $defs: JsonSchema } {
  const stripped = Object.entries(fieldSchemas).map(([name, schema]) => [name, mapSchema(schema, stripImplied)] as const);
  const enumUses = collectEnumUses(stripped.map(([, schema]) => schema));
  const $defs: JsonSchema = {};
  const names = new Map<string, string>();

  const reference = (values: unknown[]): JsonSchema => {
    const key = JSON.stringify(values);
    const entry = enumUses.get(key);
    const base = entry?.base === undefined ? undefined : enumUses.get(entry.base);
    if (!base && (entry?.uses ?? 0) < 2) return { enum: values };
    let name = names.get(key);
    if (name === undefined) {
      const covered = new Set(base?.values);
      const body = base ? { anyOf: [reference(base.values), { enum: values.filter((value) => !covered.has(value)) }] } : { enum: values };
      name = `enum${names.size + 1}`;
      names.set(key, name);
      $defs[name] = body;
    }
    return { $ref: `#/$defs/${name}` };
  };

  const compacted = stripped.map(([name, schema]) => [
    name,
    mapSchema(schema, (node) => {
      const values = sharedEnumValues(node);
      if (!values) return node;
      const { enum: _inline, ...rest } = node;
      return { ...rest, ...reference(values) };
    }),
  ]);
  return { fieldSchemas: Object.fromEntries(compacted), $defs };
}

export function signatureFieldSchemas(fieldSchemas: JsonSchema): { fieldSchemas: JsonSchema; $defs: JsonSchema } {
  const compact = compactFieldSchemas(fieldSchemas);
  const prunedFields = Object.fromEntries(
    Object.entries(compact.fieldSchemas).map(([name, schema]) => [name, signatureNode(schema, name.replace(/\[\]/g, ""))]),
  );
  const prunedDefs = signatureNode(compact.$defs);
  return { fieldSchemas: prunedFields, $defs: isRecord(prunedDefs) ? prunedDefs : {} };
}
