import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { FORM_8839_FIELDS, type Form8839FieldMap, mapForm8839WithFields } from "./f8839-fields.js";
import type { SupportingFormFields } from "./supporting-kit.js";

const part1Row = (row: 1 | 2 | 3, field: string) => `topmostSubform[0].Page1[0].Table_PartI[0].Row${row}[0].${field}[0]`;

export const FORM_8839_2026_PART1_CHILD_FIELDS = [
  {
    firstName: part1Row(1, "f1_3"),
    lastName: part1Row(1, "f1_4"),
    birthYear: part1Row(1, "f1_5"),
    disabled: part1Row(1, "c1_1"),
    specialNeeds: part1Row(1, "c1_2"),
    foreignChild: part1Row(1, "c1_3"),
    tin: part1Row(1, "f1_6"),
    priorYear: part1Row(1, "c1_4"),
  },
  {
    firstName: part1Row(2, "f1_7"),
    lastName: part1Row(2, "f1_8"),
    birthYear: part1Row(2, "f1_9"),
    disabled: part1Row(2, "c1_5"),
    specialNeeds: part1Row(2, "c1_6"),
    foreignChild: part1Row(2, "c1_7"),
    tin: part1Row(2, "f1_10"),
    priorYear: part1Row(2, "c1_8"),
  },
  {
    firstName: part1Row(3, "f1_11"),
    lastName: part1Row(3, "f1_12"),
    birthYear: part1Row(3, "f1_13"),
    disabled: part1Row(3, "c1_9"),
    specialNeeds: part1Row(3, "c1_10"),
    foreignChild: part1Row(3, "c1_11"),
    tin: part1Row(3, "f1_14"),
    priorYear: part1Row(3, "c1_12"),
  },
] as const;

export const FORM_8839_2026_FIELDS = {
  ...FORM_8839_FIELDS,
  line18bCarryforwardOut: "topmostSubform[0].Page1[0].f1_51[0]",
} as const satisfies Form8839FieldMap;

export function mapForm88392026Fields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  return mapForm8839WithFields(input, result, FORM_8839_2026_FIELDS);
}
