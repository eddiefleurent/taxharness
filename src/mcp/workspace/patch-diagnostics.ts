import { isRecord } from "../../tax/core/guards.js";
import { taxInputJsonSchema } from "../core/input-diagnostics.js";

interface PatchIssue {
  path: string;
  message: string;
}

const PATCH_OP_EXAMPLES = {
  set: { op: "set", field: "hsa", value: {} },
  add: { op: "add", collection: "w2s", record: {} },
  update: { op: "update", collection: "w2s", id: "w2-1", changes: {} },
  remove: { op: "remove", collection: "w2s", id: "w2-1" },
} as const;

const MAX_DIAGNOSTIC_FIELDS = 10;

function branchSchemas(schema: Record<string, unknown>): Record<string, unknown>[] {
  const raw = Array.isArray(schema.anyOf) ? schema.anyOf : Array.isArray(schema.oneOf) ? schema.oneOf : [];
  return raw.filter(isRecord);
}

function unwrapArrayItems(schema: unknown): unknown {
  if (!isRecord(schema)) return undefined;
  if (schema.type === "array" && isRecord(schema.items)) return schema.items;
  for (const branch of branchSchemas(schema)) {
    if (branch.type === "array" && isRecord(branch.items)) return branch.items;
  }
  return undefined;
}

function objectPropertyKeys(schema: unknown): string[] {
  if (!isRecord(schema)) return [];
  if (isRecord(schema.properties)) return Object.keys(schema.properties);
  const keys = new Set<string>();
  for (const branch of branchSchemas(schema)) {
    if (isRecord(branch.properties)) {
      for (const key of Object.keys(branch.properties)) keys.add(key);
    }
  }
  return [...keys];
}

function childPropertySchema(schema: unknown, key: string): unknown {
  if (!isRecord(schema)) return undefined;
  if (isRecord(schema.properties) && Object.hasOwn(schema.properties, key)) return schema.properties[key];
  for (const branch of branchSchemas(schema)) {
    if (isRecord(branch.properties) && Object.hasOwn(branch.properties, key)) return branch.properties[key];
  }
  return undefined;
}

function resolveObjectKeysForPath(
  rootProps: Record<string, unknown>,
  segments: readonly string[],
): { label: string; keys: string[] } | null {
  const topField = segments[0];
  if (!topField || !Object.hasOwn(rootProps, topField)) return null;
  let node: unknown = rootProps[topField];
  const labelParts: string[] = [topField];
  let lastLabel: string | null = null;
  let lastKeys: string[] = [];

  const capture = (current: unknown, label: string) => {
    const items = unwrapArrayItems(current);
    const keys = items !== undefined ? objectPropertyKeys(items) : objectPropertyKeys(current);
    if (keys.length > 0) {
      lastLabel = label;
      lastKeys = keys;
    }
  };

  capture(node, topField);
  for (const segment of segments.slice(1)) {
    if (/^\d+$/.test(segment)) {
      const items = unwrapArrayItems(node);
      if (items === undefined) break;
      node = items;
      capture(node, labelParts.join("."));
      continue;
    }
    const items = unwrapArrayItems(node);
    const container = items !== undefined ? items : node;
    const child = childPropertySchema(container, segment);
    if (child === undefined) break;
    node = child;
    labelParts.push(segment);
    capture(node, labelParts.join("."));
  }
  return lastLabel !== null && lastKeys.length > 0 ? { label: lastLabel, keys: lastKeys } : null;
}

export function invalidOperationsExtra(issues: readonly PatchIssue[], revision: number): Record<string, unknown> {
  return {
    issues,
    revision,
    opExamples: PATCH_OP_EXAMPLES,
    hint: "Select records with ids by id (use index only for collections without ids). Call taxharness_workspace_status with includeFields:true to list settableFields and collections.",
  };
}

export function applyFailureExtra(issues: readonly PatchIssue[], revision: number): Record<string, unknown> {
  return {
    issues,
    revision,
    opExamples: PATCH_OP_EXAMPLES,
    hint: "Select records with ids by id (use index only for collections without ids). Add records with record; edit them with changes.",
  };
}

export function validationFailureExtra(issues: readonly PatchIssue[], revision: number): Record<string, unknown> {
  const schema = taxInputJsonSchema();
  const rootProps = isRecord(schema.properties) ? schema.properties : {};
  const failingFields: string[] = [];
  const seenFields = new Set<string>();
  const validKeys: Record<string, string[]> = {};

  for (const issue of issues) {
    const segments = issue.path.split(".").filter((segment) => segment.length > 0);
    const topField = segments[0];
    if (!topField || !Object.hasOwn(rootProps, topField)) continue;
    if (!seenFields.has(topField) && failingFields.length < MAX_DIAGNOSTIC_FIELDS) {
      seenFields.add(topField);
      failingFields.push(topField);
    }
    const resolved = resolveObjectKeysForPath(rootProps, segments);
    if (resolved && !Object.hasOwn(validKeys, resolved.label) && Object.keys(validKeys).length < MAX_DIAGNOSTIC_FIELDS) {
      validKeys[resolved.label] = resolved.keys;
    }
  }

  return {
    issues,
    revision,
    ...(Object.keys(validKeys).length > 0 ? { validKeys } : {}),
    ...(failingFields.length > 0
      ? { hint: `Inspect exact field shapes with taxharness_template({ fields: ${JSON.stringify(failingFields)} }).` }
      : {}),
  };
}
