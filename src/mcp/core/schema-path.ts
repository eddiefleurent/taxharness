import { isRecord } from "../../tax/core/guards.js";

type SchemaPathStep = { kind: "property"; name: string } | { kind: "index" };

interface ResolvedSchemaPath {
  canonicalPath: string;
  schema: unknown;
}

const BRACKETED_SEGMENT = /^([^[\]]+)((?:\[\d*\])+)$/;
const PLAIN_SEGMENT = /^[^[\]]+$/;
const INDEX_SEGMENT = /^\d+$/;
const BRACKET_TOKEN = /\[\d*\]/g;

export function parseSchemaPath(rawPath: string): SchemaPathStep[] | null {
  if (rawPath.length === 0) return null;
  const parts = rawPath.split(".");
  const steps: SchemaPathStep[] = [];
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    if (!part) return null;
    if (INDEX_SEGMENT.test(part)) {
      if (i === 0) return null;
      steps.push({ kind: "index" });
      continue;
    }
    const bracketed = BRACKETED_SEGMENT.exec(part);
    if (bracketed) {
      const name = bracketed[1];
      const brackets = bracketed[2];
      if (!name || !brackets || INDEX_SEGMENT.test(name)) return null;
      steps.push({ kind: "property", name });
      const tokens = brackets.match(BRACKET_TOKEN);
      if (!tokens || tokens.length === 0) return null;
      for (let j = 0; j < tokens.length; j += 1) steps.push({ kind: "index" });
      continue;
    }
    if (PLAIN_SEGMENT.test(part)) {
      steps.push({ kind: "property", name: part });
      continue;
    }
    return null;
  }
  return steps;
}

function branchSchemas(schema: Record<string, unknown>): Record<string, unknown>[] {
  const branches: Record<string, unknown>[] = [];
  if (Array.isArray(schema.anyOf)) {
    for (const item of schema.anyOf) {
      if (isRecord(item)) branches.push(item);
    }
  }
  if (Array.isArray(schema.oneOf)) {
    for (const item of schema.oneOf) {
      if (isRecord(item)) branches.push(item);
    }
  }
  return branches;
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

export function resolveSchemaPath(rootProps: Record<string, unknown>, rawPath: string): ResolvedSchemaPath | null {
  const steps = parseSchemaPath(rawPath);
  const first = steps?.[0];
  if (!steps || !first || first.kind !== "property" || !Object.hasOwn(rootProps, first.name)) return null;
  let node: unknown = rootProps[first.name];
  const canonicalParts: string[] = [first.name];
  let trailingIndexes = 0;

  for (const step of steps.slice(1)) {
    if (step.kind === "index") {
      const items = unwrapArrayItems(node);
      if (items === undefined) return null;
      node = items;
      trailingIndexes += 1;
      continue;
    }
    const items = unwrapArrayItems(node);
    const container = items !== undefined ? items : node;
    const child = childPropertySchema(container, step.name);
    if (child === undefined) return null;
    node = child;
    canonicalParts.push(step.name);
    trailingIndexes = 0;
  }

  const basePath = canonicalParts.join(".");
  const canonicalPath = trailingIndexes > 0 ? `${basePath}${"[]".repeat(trailingIndexes)}` : basePath;
  return { canonicalPath, schema: node };
}

export function resolveObjectKeysForPath(rootProps: Record<string, unknown>, rawPath: string): { label: string; keys: string[] } | null {
  const steps = parseSchemaPath(rawPath);
  const first = steps?.[0];
  if (!steps || !first || first.kind !== "property" || !Object.hasOwn(rootProps, first.name)) return null;
  let node: unknown = rootProps[first.name];
  const labelParts: string[] = [first.name];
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

  capture(node, first.name);
  for (const step of steps.slice(1)) {
    if (step.kind === "index") {
      const items = unwrapArrayItems(node);
      if (items === undefined) break;
      node = items;
      capture(node, labelParts.join("."));
      continue;
    }
    const items = unwrapArrayItems(node);
    const container = items !== undefined ? items : node;
    const child = childPropertySchema(container, step.name);
    if (child === undefined) break;
    node = child;
    labelParts.push(step.name);
    capture(node, labelParts.join("."));
  }
  return lastLabel !== null && lastKeys.length > 0 ? { label: lastLabel, keys: lastKeys } : null;
}
