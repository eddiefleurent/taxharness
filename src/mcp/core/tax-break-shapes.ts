import { isRecord } from "../../tax/core/guards.js";
import { taxInputJsonSchema } from "./input-diagnostics.js";

type JsonSchemaNode = Record<string, unknown>;

interface TaxBreakFieldHint {
  type: string;
  required?: readonly string[];
  requiredFields?: Readonly<Record<string, TaxBreakFieldHint>>;
  enum?: readonly string[];
}

export interface TaxBreakPatchHint {
  type: "object" | "array";
  required: readonly string[];
  requiredFields?: Readonly<Record<string, TaxBreakFieldHint>>;
  enums?: Readonly<Record<string, readonly string[]>>;
}

const MAX_DEPTH = 4;
const hintCache = new Map<string, TaxBreakPatchHint | null>();

const DEFAULTED_CLAIM_FIELDS: Readonly<Record<string, readonly string[]>> = {
  saversCredit: ["primary.contributionsCents"],
  hsa: ["coverage", "directContributionsCents"],
  nyRealPropertyTaxCredit: ["rentPaidCents", "propertyTaxesPaidCents"],
  seRetirement: ["planType", "employerContributionCents", "employeeDeferralCents"],
  seHealthInsurance: ["premiumsPaidCents"],
  homeOffice: ["squareFeet"],
  qcd: ["primary.distributionCents"],
};

const JOINT_EXTRA_CLAIM_FIELDS: Readonly<Record<string, readonly string[]>> = {
  saversCredit: ["spouse.contributionsCents"],
  qcd: ["spouse.distributionCents"],
};

function extractRequired(node: JsonSchemaNode): readonly string[] {
  return Array.isArray(node.required) ? node.required.filter((entry): entry is string => typeof entry === "string") : [];
}

function extractStringEnum(node: JsonSchemaNode): readonly string[] {
  return Array.isArray(node.enum) ? node.enum.filter((entry): entry is string => typeof entry === "string") : [];
}

function resolveSchemaPath(root: JsonSchemaNode, path: string): JsonSchemaNode | undefined {
  let current: JsonSchemaNode = root;
  for (const segment of path.split(".")) {
    if (!isRecord(current.properties) || !Object.hasOwn(current.properties, segment)) return undefined;
    const next = current.properties[segment];
    if (!isRecord(next)) return undefined;
    current = next;
  }
  return current;
}

function buildRequiredFields(
  node: JsonSchemaNode,
  required: readonly string[],
  depth: number,
): Readonly<Record<string, TaxBreakFieldHint>> | undefined {
  if (required.length === 0 || !isRecord(node.properties)) return undefined;
  const out: Record<string, TaxBreakFieldHint> = {};
  for (const key of required) {
    if (!Object.hasOwn(node.properties, key)) continue;
    const child = node.properties[key];
    if (!isRecord(child)) continue;
    out[key] = describeField(child, depth);
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function describeField(node: JsonSchemaNode, depth: number): TaxBreakFieldHint {
  const type = typeof node.type === "string" ? node.type : "unknown";
  const enumValues = extractStringEnum(node);
  const hint: TaxBreakFieldHint = { type, ...(enumValues.length > 0 ? { enum: enumValues } : {}) };
  if (depth >= MAX_DEPTH) return hint;
  if (type === "object") {
    const required = extractRequired(node);
    const requiredFields = buildRequiredFields(node, required, depth + 1);
    return { ...hint, required, ...(requiredFields !== undefined ? { requiredFields } : {}) };
  }
  if (type === "array" && isRecord(node.items) && node.items.type === "object") {
    const required = extractRequired(node.items);
    const requiredFields = buildRequiredFields(node.items, required, depth + 1);
    return { ...hint, required, ...(requiredFields !== undefined ? { requiredFields } : {}) };
  }
  return hint;
}

function collectEnums(node: JsonSchemaNode, prefix: string, out: Record<string, readonly string[]>, depth: number): void {
  if (depth > MAX_DEPTH || !isRecord(node.properties)) return;
  for (const [key, child] of Object.entries(node.properties)) {
    if (!isRecord(child)) continue;
    const path = prefix ? `${prefix}.${key}` : key;
    const enumValues = extractStringEnum(child);
    if (enumValues.length > 0) {
      out[path] = enumValues;
      continue;
    }
    if (child.type === "object") {
      collectEnums(child, path, out, depth + 1);
    } else if (child.type === "array" && isRecord(child.items)) {
      collectEnums(child.items, path, out, depth + 1);
    }
  }
}

function collectAllEnums(node: JsonSchemaNode): Readonly<Record<string, readonly string[]>> | undefined {
  const out: Record<string, readonly string[]> = {};
  collectEnums(node, "", out, 0);
  return Object.keys(out).length > 0 ? out : undefined;
}

function mergeDefaultedFieldPath(node: JsonSchemaNode, target: TaxBreakFieldHint, segments: readonly string[], index: number): void {
  const key = segments[index];
  if (!key || !isRecord(node.properties) || !Object.hasOwn(node.properties, key)) return;
  const childNode = node.properties[key];
  if (!isRecord(childNode)) return;
  const existingReq = target.required ?? [];
  const nextReq = existingReq.includes(key) ? existingReq : [...existingReq, key];
  const existingFields = target.requiredFields ?? {};
  const existingChild = existingFields[key];
  const childType = typeof childNode.type === "string" ? childNode.type : "unknown";
  const enumValues = extractStringEnum(childNode);
  const childHint: TaxBreakFieldHint = existingChild
    ? { ...existingChild }
    : { type: childType, ...(enumValues.length > 0 ? { enum: enumValues } : {}) };
  if (index + 1 < segments.length) {
    mergeDefaultedFieldPath(childNode, childHint, segments, index + 1);
  }
  target.required = nextReq;
  target.requiredFields = { ...existingFields, [key]: childHint };
}

function applyDefaultedClaimFields(node: JsonSchemaNode, hint: TaxBreakPatchHint, inputField: string, joint: boolean): TaxBreakPatchHint {
  const basePaths = DEFAULTED_CLAIM_FIELDS[inputField] ?? [];
  const extraPaths = joint ? (JOINT_EXTRA_CLAIM_FIELDS[inputField] ?? []) : [];
  const paths = [...basePaths, ...extraPaths];
  if (paths.length === 0) return hint;
  const mutable: TaxBreakFieldHint = {
    type: hint.type,
    required: [...hint.required],
    ...(hint.requiredFields !== undefined ? { requiredFields: structuredClone(hint.requiredFields) } : {}),
  };
  for (const path of paths) {
    mergeDefaultedFieldPath(node, mutable, path.split("."), 0);
  }
  return {
    type: hint.type,
    required: mutable.required ?? hint.required,
    ...(mutable.requiredFields !== undefined ? { requiredFields: mutable.requiredFields } : {}),
    ...(hint.enums !== undefined ? { enums: hint.enums } : {}),
  };
}

export function deriveTaxBreakPatchHint(inputField: string, joint = false): TaxBreakPatchHint | undefined {
  const cacheKey = `${inputField}:${joint ? "joint" : "single"}`;
  const cached = hintCache.get(cacheKey);
  if (cached !== undefined) return cached ?? undefined;
  const resolved = resolveSchemaPath(taxInputJsonSchema(), inputField);
  if (!resolved) {
    hintCache.set(cacheKey, null);
    return undefined;
  }
  if (resolved.type === "array") {
    const itemSchema = isRecord(resolved.items) && resolved.items.type === "object" ? resolved.items : undefined;
    const required = itemSchema ? extractRequired(itemSchema) : [];
    const requiredFields = itemSchema ? buildRequiredFields(itemSchema, required, 0) : undefined;
    const enums = itemSchema ? collectAllEnums(itemSchema) : undefined;
    const baseHint: TaxBreakPatchHint = {
      type: "array",
      required,
      ...(requiredFields !== undefined ? { requiredFields } : {}),
      ...(enums !== undefined ? { enums } : {}),
    };
    const hint = itemSchema ? applyDefaultedClaimFields(itemSchema, baseHint, inputField, joint) : baseHint;
    hintCache.set(cacheKey, hint);
    return hint;
  }
  if (resolved.type === "object") {
    const required = extractRequired(resolved);
    const requiredFields = buildRequiredFields(resolved, required, 0);
    const enums = collectAllEnums(resolved);
    const baseHint: TaxBreakPatchHint = {
      type: "object",
      required,
      ...(requiredFields !== undefined ? { requiredFields } : {}),
      ...(enums !== undefined ? { enums } : {}),
    };
    const hint = applyDefaultedClaimFields(resolved, baseHint, inputField, joint);
    hintCache.set(cacheKey, hint);
    return hint;
  }
  hintCache.set(cacheKey, null);
  return undefined;
}
