import { type ValidationIssue, validationHintFields } from "../core/validation-hints.js";

const PATCH_OP_EXAMPLES = {
  set: { op: "set", field: "hsa", value: {} },
  add: { op: "add", collection: "w2s", record: {} },
  update: { op: "update", collection: "w2s", id: "w2-1", changes: {} },
  remove: { op: "remove", collection: "w2s", id: "w2-1" },
} as const;

export function invalidOperationsExtra(issues: readonly ValidationIssue[], revision: number): Record<string, unknown> {
  return {
    issues,
    revision,
    opExamples: PATCH_OP_EXAMPLES,
    hint: "Select records with ids by id (use index only for collections without ids). Call taxharness_workspace_status with includeFields:true to list settableFields and collections.",
  };
}

export function applyFailureExtra(issues: readonly ValidationIssue[], revision: number): Record<string, unknown> {
  return {
    issues,
    revision,
    opExamples: PATCH_OP_EXAMPLES,
    hint: "Select records with ids by id (use index only for collections without ids). Add records with record; edit them with changes.",
  };
}

export function validationFailureExtra(issues: readonly ValidationIssue[], revision?: number): Record<string, unknown> {
  return { issues, ...(revision !== undefined ? { revision } : {}), ...validationHintFields(issues) };
}
