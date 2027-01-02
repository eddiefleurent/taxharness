import type { StateFieldRef, StateReconciliationDescriptor } from "./state-pdf-plan.js";

export function renameDelawareReconcileFields(
  descriptor: StateReconciliationDescriptor,
  rename: (field: string) => string,
): StateReconciliationDescriptor {
  const renameCheck = <T extends { field: string }>(check: T): T => ({ ...check, field: rename(check.field) });
  const renameRef = (ref: StateFieldRef): StateFieldRef => (typeof ref === "string" ? rename(ref) : ref);
  return {
    ...descriptor,
    fields: descriptor.fields?.map(renameCheck),
    radios: descriptor.radios?.map(renameCheck),
    checkboxes: descriptor.checkboxes?.map(renameCheck),
    arithmetic: descriptor.arithmetic?.map(({ add, subtract, equals, ...check }) => ({
      ...check,
      add: add.map(renameRef),
      subtract: subtract?.map(renameRef),
      equals:
        equals === undefined ? undefined : typeof equals !== "string" && "length" in equals ? equals.map(renameRef) : renameRef(equals),
    })),
  };
}
