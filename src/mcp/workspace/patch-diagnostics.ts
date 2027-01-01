import { isRecord } from "../../tax/core/guards.js";
import { taxInputJsonSchema } from "../core/input-diagnostics.js";
import { parseSchemaPath, resolveObjectKeysForPath } from "../core/schema-path.js";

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

function leadingValidPath(rawPath: string): string | null {
  const parts = rawPath.split(".");
  let prefix: string | null = null;
  for (let count = 1; count <= parts.length; count += 1) {
    const candidate = parts.slice(0, count).join(".");
    if (parseSchemaPath(candidate) === null) break;
    prefix = candidate;
  }
  return prefix;
}

export function validationFailureExtra(issues: readonly PatchIssue[], revision: number): Record<string, unknown> {
  const schema = taxInputJsonSchema();
  const rootProps = isRecord(schema.properties) ? schema.properties : {};
  const failingFields: string[] = [];
  const seenFields = new Set<string>();
  const validKeys: Record<string, string[]> = {};

  for (const issue of issues) {
    const path = leadingValidPath(issue.path);
    if (path === null) continue;
    const steps = parseSchemaPath(path);
    const first = steps?.[0];
    if (first?.kind !== "property" || !Object.hasOwn(rootProps, first.name)) continue;
    const topField = first.name;
    if (!seenFields.has(topField) && failingFields.length < MAX_DIAGNOSTIC_FIELDS) {
      seenFields.add(topField);
      failingFields.push(topField);
    }
    const resolved = resolveObjectKeysForPath(rootProps, path);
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
