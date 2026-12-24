import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { FORM_2441_FIELDS, type Form2441FieldMap, mapForm2441WithFields } from "./f2441-fields.js";
import type { SupportingFormFields } from "./supporting-kit.js";

const part1 = (path: string) => `topmostSubform[0].Page1[0].PartITable[0].${path}`;

export const FORM_2441_2026_PART1_PROVIDER_FIELDS = [
  {
    name: part1("Row1a[0].Provider1[0].f1_3[0]"),
    address: part1("Row1b[0].Provider1[0].f1_6[0]"),
    tin: part1("Row1c[0].f1_9[0]"),
    householdYes: part1("Row1d[0].Provider1[0].c1_4[0]"),
    householdNo: part1("Row1d[0].Provider1[0].c1_4[1]"),
    amountPaid: part1("Row1e[0].f1_12[0]"),
  },
  {
    name: part1("Row1a[0].Provider2[0].f1_4[0]"),
    address: part1("Row1b[0].Provider2[0].f1_7[0]"),
    tin: part1("Row1c[0].f1_10[0]"),
    householdYes: part1("Row1d[0].Provider2[0].c1_5[0]"),
    householdNo: part1("Row1d[0].Provider2[0].c1_5[1]"),
    amountPaid: part1("Row1e[0].f1_13[0]"),
  },
  {
    name: part1("Row1a[0].Provider3[0].f1_5[0]"),
    address: part1("Row1b[0].Provider3[0].f1_8[0]"),
    tin: part1("Row1c[0].f1_11[0]"),
    householdYes: part1("Row1d[0].Provider3[0].c1_6[0]"),
    householdNo: part1("Row1d[0].Provider3[0].c1_6[1]"),
    amountPaid: part1("Row1e[0].f1_14[0]"),
  },
] as const;

export const FORM_2441_2026_FIELDS = { ...FORM_2441_FIELDS } as const satisfies Form2441FieldMap;

export function mapForm24412026Fields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  return mapForm2441WithFields(input, result, FORM_2441_2026_FIELDS);
}
