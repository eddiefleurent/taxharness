import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { FORM_8995A_FIELDS, type Form8995AFieldLayout, mapForm8995AWithFields } from "./f8995a-fields.js";
import type { SupportingFormFields } from "./supporting-kit.js";

const p2 = (path: string) => `topmostSubform[0].Page2[0].${path}`;

export const FORM_8995A_2026_FIELDS = {
  ...FORM_8995A_FIELDS,
  line39QbiBeforeMinimum: p2("f2_48[0]"),
  line40MinimumQbiDeduction: p2("f2_49[0]"),
  line41TotalQbiDeduction: p2("f2_50[0]"),
  line42ReitLossCarryforwardOut: p2("f2_51[0]"),
  line43EsbtCheckbox: p2("c2_1[0]"),
} as const;

const FORM_8995A_2026_LAYOUT: Form8995AFieldLayout = {
  ...FORM_8995A_2026_FIELDS,
  line39TotalQbiDeduction: FORM_8995A_2026_FIELDS.line39QbiBeforeMinimum,
  line40ReitLossCarryforwardOut: FORM_8995A_2026_FIELDS.line42ReitLossCarryforwardOut,
  minimumDeduction: FORM_8995A_2026_FIELDS.line40MinimumQbiDeduction,
  totalDeduction: FORM_8995A_2026_FIELDS.line41TotalQbiDeduction,
};

export function mapForm8995A2026Fields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  return mapForm8995AWithFields(input, result, FORM_8995A_2026_LAYOUT);
}
