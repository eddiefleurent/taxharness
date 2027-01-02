import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { FORM_8995_FIELDS, type Form8995FieldLayout, mapForm8995WithFields } from "./f8995-fields.js";
import type { SupportingFormFields } from "./supporting-kit.js";

const p1 = (path: string) => `topmostSubform[0].Page1[0].${path}`;

export const FORM_8995_2026_FIELDS = {
  ...FORM_8995_FIELDS,
  line2TotalQbi: p1("f1_18[0]"),
  line6ReitDividends: p1("f1_22[0]"),
  line15QbiBeforeMinimum: p1("f1_31[0]"),
  line16MinimumQbiDeduction: p1("f1_32[0]"),
  line17QbiDeduction: p1("f1_33[0]"),
  line18QbiLossCarryforwardOut: p1("f1_34[0]"),
  line19ReitLossCarryforwardOut: p1("f1_35[0]"),
  line20EsbtCheckbox: p1("Checkbox8pt[0]"),
} as const;

const FORM_8995_2026_LAYOUT: Form8995FieldLayout = {
  ...FORM_8995_2026_FIELDS,
  line15QbiDeduction: FORM_8995_2026_FIELDS.line15QbiBeforeMinimum,
  line16QbiLossCarryforwardOut: FORM_8995_2026_FIELDS.line18QbiLossCarryforwardOut,
  line17ReitLossCarryforwardOut: FORM_8995_2026_FIELDS.line19ReitLossCarryforwardOut,
  minimumDeduction: FORM_8995_2026_FIELDS.line16MinimumQbiDeduction,
  totalDeduction: FORM_8995_2026_FIELDS.line17QbiDeduction,
};

const ROW_SUFFIXES_2026 = [
  ["Row1i", "3", "4", "5"],
  ["Row1ii", "6", "7", "8"],
  ["Row1iii", "9", "10", "11"],
  ["Row1iv", "12", "13", "14"],
  ["Row1v", "15", "16", "17"],
] as const;

export function form89952026TradeRowFields(index: number) {
  const suffixes = ROW_SUFFIXES_2026[index];
  if (!suffixes) throw new RangeError(`No Form 8995 row at index ${index}`);
  const [rowName, nameNum, tinNum, qbiNum] = suffixes;
  return {
    name: p1(`Table[0].${rowName}[0].f1_${nameNum}[0]`),
    tin: p1(`Table[0].${rowName}[0].f1_${tinNum}[0]`),
    qbi: p1(`Table[0].${rowName}[0].f1_${qbiNum}[0]`),
  };
}

export function mapForm89952026Fields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  return mapForm8995WithFields(input, result, FORM_8995_2026_LAYOUT, form89952026TradeRowFields);
}
