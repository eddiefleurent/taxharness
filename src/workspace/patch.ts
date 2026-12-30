import { z } from "zod";
import { deriveForm8962Coverage, reconcilePatchedForm1095As } from "../pipeline/return-merge.js";
import { isRecord } from "../tax/core/guards.js";
import { Form1095ASchema, TaxReturnInputSchema } from "../tax/core/schemas.js";
import {
  COLLECTION_NAMES,
  collectSchemaArrayPaths,
  dottedSetFieldIssue,
  initializeParentDefaults,
  knownCollection,
  OBJECT_COLLECTIONS,
  PRIMITIVE_COLLECTIONS,
  parseOperationIssue,
  resolveFieldSchema,
  setCollectionIssue,
  WORKSPACE_COLLECTIONS,
  type WorkspaceCollection,
} from "./collections.js";

export { collectSchemaArrayPaths, WORKSPACE_COLLECTIONS, type WorkspaceCollection };

const TOP_LEVEL_COLLECTIONS: ReadonlySet<string> = new Set(
  Object.values(WORKSPACE_COLLECTIONS)
    .filter((path) => path.length === 1)
    .map((path) => path[0]),
);
export const SETTABLE_FIELDS = Object.keys(TaxReturnInputSchema.shape)
  .filter((key) => !TOP_LEVEL_COLLECTIONS.has(key))
  .sort();
const SETTABLE_FIELD_SET: ReadonlySet<string> = new Set(SETTABLE_FIELDS);
const SET_FIELDS = [...SETTABLE_FIELDS, ...OBJECT_COLLECTIONS];

const ScalarSchema = z.union([z.string(), z.number().finite(), z.boolean()]);
const RecordSchema = z.record(z.string(), z.unknown());
const SelectorFields = { id: z.string().min(1).max(200).optional(), index: z.number().int().min(0).max(25_000).optional() };

const WorkspaceOperationSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("set"), field: z.enum(SET_FIELDS), value: z.unknown() }).strict(),
  z.object({ op: z.literal("merge"), field: z.enum(SETTABLE_FIELDS), value: RecordSchema }).strict(),
  z
    .object({
      op: z.literal("add"),
      collection: z.enum(COLLECTION_NAMES),
      record: z.union([RecordSchema, ScalarSchema]).optional(),
      value: ScalarSchema.optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal("update"),
      collection: z.enum(COLLECTION_NAMES),
      ...SelectorFields,
      changes: z.union([RecordSchema, ScalarSchema]).optional(),
      value: ScalarSchema.optional(),
    })
    .strict(),
  z.object({ op: z.literal("remove"), collection: z.enum(COLLECTION_NAMES), ...SelectorFields }).strict(),
]);
export type WorkspaceOperation = z.infer<typeof WorkspaceOperationSchema>;

const WorkspaceOperationsSchema = z.array(WorkspaceOperationSchema).min(1).max(500);

interface AppliedChange {
  op: WorkspaceOperation["op"];
  target: string;
  id?: string;
  index?: number;
}

type PatchOutcome =
  { ok: true; input: Record<string, unknown>; changes: AppliedChange[] } | { ok: false; issues: Array<{ path: string; message: string }> };

function isScalar(value: unknown): value is string | number | boolean {
  return typeof value === "string" || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value));
}

function cloneJson(value: Record<string, unknown>): Record<string, unknown> {
  const cloned: unknown = structuredClone(value);
  if (!isRecord(cloned)) throw new Error("Invalid workspace record.");
  return cloned;
}

function readCollection(input: Record<string, unknown>, path: readonly string[]): unknown[] {
  let node: unknown = input;
  for (const key of path) {
    if (!isRecord(node)) return [];
    node = node[key];
  }
  return Array.isArray(node) ? node : [];
}

function emptyAllowed(path: readonly string[]): boolean {
  const field = resolveFieldSchema(TaxReturnInputSchema, path);
  return field === undefined || field.safeParse([]).success;
}

function writeCollection(input: Record<string, unknown>, path: readonly string[], items: unknown[]): void {
  const last = path[path.length - 1];
  if (last === undefined) return;
  if (items.length === 0 && !emptyAllowed(path)) {
    const chain: Array<{ parent: Record<string, unknown>; key: string; subPath: string[] }> = [];
    let current: unknown = input;
    for (let i = 0; i < path.length; i += 1) {
      const key = path[i];
      if (key === undefined || !isRecord(current)) return;
      chain.push({ parent: current, key, subPath: path.slice(0, i + 1) });
      current = current[key];
    }
    const leaf = chain.pop();
    if (leaf) delete leaf.parent[leaf.key];
    while (chain.length > 0) {
      const step = chain.pop();
      if (!step) break;
      const schema = resolveFieldSchema(TaxReturnInputSchema, step.subPath);
      if (schema !== undefined && !schema.safeParse(step.parent[step.key]).success) {
        delete step.parent[step.key];
      } else {
        break;
      }
    }
    return;
  }
  let node = input;
  const prefix: string[] = [];
  for (const key of path.slice(0, -1)) {
    const child = node[key];
    const next = isRecord(child) ? child : {};
    node[key] = next;
    prefix.push(key);
    initializeParentDefaults(next, prefix, input);
    node = next;
  }
  node[last] = items;
}

function locate(
  items: readonly unknown[],
  selector: { id?: string; index?: number },
  where: string,
): { ok: true; index: number } | { ok: false; issue: { path: string; message: string } } {
  if ((selector.id === undefined) === (selector.index === undefined)) {
    return { ok: false, issue: { path: where, message: "Select exactly one record with id or index." } };
  }
  if (selector.index !== undefined) {
    if (selector.index >= items.length) return { ok: false, issue: { path: where, message: "Record index is out of range." } };
    const picked = items[selector.index];
    if (isRecord(picked) && typeof picked.id === "string" && picked.id.length > 0) {
      const hasDuplicateId = items.some((item, index) => index !== selector.index && isRecord(item) && item.id === picked.id);
      if (!hasDuplicateId) {
        return {
          ok: false,
          issue: { path: where, message: "That record has an id; select it by id so a reordered list cannot hit the wrong record." },
        };
      }
    }
    return { ok: true, index: selector.index };
  }
  let match = -1;
  for (const [index, item] of items.entries()) {
    if (!isRecord(item) || item.id !== selector.id) continue;
    if (match !== -1)
      return {
        ok: false,
        issue: { path: where, message: "Multiple records share that id; resolve duplicate ids before editing this collection." },
      };
    match = index;
  }
  if (match === -1) return { ok: false, issue: { path: where, message: "No record with that id exists in this collection." } };
  return { ok: true, index: match };
}

function mergeChanges(record: Record<string, unknown>, changes: Record<string, unknown>): Record<string, unknown> {
  const next = { ...record };
  for (const [key, value] of Object.entries(changes)) {
    if (value === null) delete next[key];
    else next[key] = value;
  }
  return next;
}

function pickScalar(
  primary: unknown,
  fallback: unknown,
  where: string,
  fieldName: "record" | "changes",
): { ok: true; value: string | number | boolean } | { ok: false; issue: { path: string; message: string } } {
  if (primary !== undefined && fallback !== undefined) {
    return { ok: false, issue: { path: where, message: `Provide either value or ${fieldName}, not both.` } };
  }
  const chosen = primary !== undefined ? primary : fallback;
  if (!isScalar(chosen)) {
    return { ok: false, issue: { path: where, message: "Primitive collections require a scalar value." } };
  }
  return { ok: true, value: chosen };
}

function applySetCollection(
  input: Record<string, unknown>,
  col: WorkspaceCollection,
  value: unknown,
  where: string,
): AppliedChange | { path: string; message: string } {
  const path = WORKSPACE_COLLECTIONS[col];
  const existingCount = readCollection(input, path).length;
  if (existingCount > 0 || !Array.isArray(value)) return setCollectionIssue(col, `${where}.field`, existingCount);
  const items: unknown[] = [];
  const seenIds = new Set<string>();
  for (const [idx, item] of value.entries()) {
    if (!isRecord(item)) {
      return { path: `${where}.value.${idx}`, message: `op "set" on collection "${col}" requires each element to be a record object.` };
    }
    const id = item.id;
    if (typeof id === "string") {
      if (seenIds.has(id)) {
        return { path: `${where}.value.${idx}.id`, message: "A record with that id already exists in this collection." };
      }
      seenIds.add(id);
    }
    items.push(cloneJson(item));
  }
  writeCollection(input, path, items);
  return { op: "set", target: col };
}

function applyOne(
  input: Record<string, unknown>,
  operation: WorkspaceOperation,
  where: string,
): AppliedChange | { path: string; message: string } {
  if (operation.op === "set") {
    if (!Object.hasOwn(operation, "value")) return { path: `${where}.value`, message: "set needs a value; pass null to clear the field." };
    const col = knownCollection(operation.field);
    if (
      col !== undefined &&
      !PRIMITIVE_COLLECTIONS.has(col) &&
      (!SETTABLE_FIELD_SET.has(operation.field) || Array.isArray(operation.value))
    ) {
      return applySetCollection(input, col, operation.value, where);
    }
    if (operation.value === null || operation.value === undefined) delete input[operation.field];
    else input[operation.field] = cloneJson({ value: operation.value }).value;
    return { op: "set", target: operation.field };
  }
  if (operation.op === "merge") {
    const current = input[operation.field];
    if (current !== undefined && !isRecord(current)) {
      return { path: `${where}.field`, message: `merge requires "${operation.field}" to be an object; use set instead.` };
    }
    const base = isRecord(current) ? cloneJson(current) : {};
    input[operation.field] = mergeChanges(base, cloneJson(operation.value));
    return { op: "merge", target: operation.field };
  }
  const path = WORKSPACE_COLLECTIONS[operation.collection];
  const primitive = PRIMITIVE_COLLECTIONS.has(operation.collection);
  const items = [...readCollection(input, path)];
  if (operation.op === "add") {
    if (primitive) {
      const picked = pickScalar(operation.value, operation.record, where, "record");
      if (!picked.ok) return picked.issue;
      items.push(picked.value);
      writeCollection(input, path, items);
      return { op: "add", target: operation.collection, index: items.length - 1 };
    }
    if (operation.value !== undefined) {
      return {
        path: `${where}.record`,
        message: `op "add" on collection "${operation.collection}" requires "record" (object), not "value". Use { op: "add", collection: "${operation.collection}", record: { ... } }.`,
      };
    }
    if (!isRecord(operation.record)) {
      return { path: `${where}.record`, message: `op "add" on collection "${operation.collection}" requires a "record" object.` };
    }
    const id = operation.record.id;
    if (typeof id === "string" && items.some((item) => isRecord(item) && item.id === id)) {
      return { path: `${where}.record.id`, message: "A record with that id already exists in this collection." };
    }
    items.push(cloneJson(operation.record));
    writeCollection(input, path, items);
    return { op: "add", target: operation.collection, ...(typeof id === "string" ? { id } : { index: items.length - 1 }) };
  }
  if (primitive && operation.id !== undefined) {
    return { path: `${where}.id`, message: "Primitive collections do not have ids; select an element by index." };
  }
  const found = locate(items, operation, where);
  if (!found.ok) return found.issue;
  const current = items[found.index];
  const selector = operation.id !== undefined ? { id: operation.id } : { index: found.index };
  if (operation.op === "remove") {
    items.splice(found.index, 1);
    writeCollection(input, path, items);
    return { op: "remove", target: operation.collection, ...selector };
  }
  if (primitive) {
    const picked = pickScalar(operation.value, operation.changes, where, "changes");
    if (!picked.ok) return picked.issue;
    items[found.index] = picked.value;
    writeCollection(input, path, items);
    return { op: "update", target: operation.collection, index: found.index };
  }
  if (operation.value !== undefined) {
    return {
      path: `${where}.changes`,
      message: `op "update" on collection "${operation.collection}" requires "changes" (object), not "value". Use { op: "update", collection: "${operation.collection}", id, changes: { ... } }.`,
    };
  }
  if (!isRecord(operation.changes)) {
    return { path: `${where}.changes`, message: `op "update" on collection "${operation.collection}" requires a "changes" object.` };
  }
  if (!isRecord(current)) return { path: where, message: "Selected record is not an object." };
  const merged = mergeChanges(current, cloneJson(operation.changes));
  if (typeof merged.id === "string" && merged.id !== current.id) {
    const clash = items.some((item, index) => index !== found.index && isRecord(item) && item.id === merged.id);
    if (clash) return { path: `${where}.changes.id`, message: "A record with that id already exists in this collection." };
  }
  items[found.index] = merged;
  writeCollection(input, path, items);
  return { op: "update", target: operation.collection, ...selector };
}

export function parseOperations(
  raw: unknown,
): { ok: true; operations: WorkspaceOperation[] } | { ok: false; issues: Array<{ path: string; message: string }> } {
  if (Array.isArray(raw)) {
    for (const [index, entry] of raw.entries()) {
      const dotted = dottedSetFieldIssue(entry, index);
      if (dotted) return { ok: false, issues: [dotted] };
    }
  }
  const parsed = WorkspaceOperationsSchema.safeParse(raw);
  if (parsed.success) return { ok: true, operations: parsed.data };
  return { ok: false, issues: parsed.error.issues.slice(0, 50).map((issue) => parseOperationIssue(issue, raw)) };
}

function form8962CoverageChanged(before: unknown, after: unknown): boolean {
  const beforeRec = isRecord(before) ? before : undefined;
  const afterRec = isRecord(after) ? after : undefined;
  if (beforeRec === undefined && afterRec === undefined) return false;
  if ((beforeRec === undefined) !== (afterRec === undefined)) return true;
  return (
    JSON.stringify(beforeRec?.months ?? null) !== JSON.stringify(afterRec?.months ?? null) ||
    JSON.stringify(beforeRec?.annual ?? null) !== JSON.stringify(afterRec?.annual ?? null)
  );
}

function hasManualForm8962Elections(form8962: Record<string, unknown>): boolean {
  return (
    form8962.sharedPolicyAllocation === true ||
    (Array.isArray(form8962.sharedPolicyAllocations) && form8962.sharedPolicyAllocations.length > 0) ||
    form8962.alternativeMarriageCalculation === true ||
    form8962.alternativeMarriageYear !== undefined ||
    form8962.mfsDomesticAbuseOrAbandonmentException === true ||
    (typeof form8962.dependentModifiedAgiCents === "number" && form8962.dependentModifiedAgiCents > 0)
  );
}

function syncForm8962FromPatched1095As(base: Record<string, unknown>, input: Record<string, unknown>): void {
  const existing8962 = isRecord(input.form8962) ? input.form8962 : undefined;
  const parsed = z.array(Form1095ASchema).safeParse(input.form1095As ?? []);
  if (!parsed.success) return;
  const baseParsed = z.array(Form1095ASchema).safeParse(base.form1095As ?? []);
  const reconciled = reconcilePatchedForm1095As(baseParsed.success ? baseParsed.data : [], parsed.data);
  if (Array.isArray(input.form1095As) && reconciled.length !== parsed.data.length) input.form1095As = reconciled;
  const coverage = deriveForm8962Coverage(reconciled, () => undefined);
  if (coverage) {
    const defaults: Record<string, unknown> = {
      familySize: input.filingStatus === "mfj" || input.filingStatus === "hoh" ? 2 : 1,
      region: input.state === "AK" ? "alaska" : input.state === "HI" ? "hawaii" : "contiguous",
    };
    const { months: _months, annual: _annual, ...preserved } = existing8962 ?? defaults;
    input.form8962 = { ...preserved, ...coverage };
    return;
  }
  if (!existing8962) return;
  if (hasManualForm8962Elections(existing8962)) {
    const { months: _months, annual: _annual, ...preserved } = existing8962;
    input.form8962 = preserved;
  } else delete input.form8962;
}

export function applyOperations(base: Record<string, unknown>, operations: readonly WorkspaceOperation[]): PatchOutcome {
  const input = cloneJson(base);
  const changes: AppliedChange[] = [];
  for (const [index, operation] of operations.entries()) {
    const applied = applyOne(input, operation, `operations.${index}`);
    if ("message" in applied) return { ok: false, issues: [applied] };
    changes.push(applied);
  }
  const touched1095As = operations.some(
    (op) => (op.op === "set" && op.field === "form1095As") || ("collection" in op && op.collection === "form1095As"),
  );
  const coverageChanged = form8962CoverageChanged(base.form8962, input.form8962);
  if (!touched1095As && Array.isArray(input.form1095As) && coverageChanged) delete input.form1095As;
  else if (touched1095As && !coverageChanged) syncForm8962FromPatched1095As(base, input);
  return { ok: true, input, changes };
}
