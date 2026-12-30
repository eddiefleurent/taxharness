import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { FORM_5329_FIELDS, type Form5329FieldMap, mapForm5329WithFields } from "./f5329-fields.js";
import type { SupportingFormFields } from "./supporting-kit.js";

const p1 = (n: number) => `topmostSubform[0].Page1[0].f1_${n}[0]`;

export const FORM_5329_2026_FIELDS = {
  ...FORM_5329_FIELDS,
  line1EarlyDistributions: p1(11),
  line2ExceptionCode: p1(12),
  line2ExcludedAmount: p1(13),
  line3SubjectToTax: p1(14),
  line4AdditionalTax: p1(15),
  line5EducationDistributions: p1(16),
  line6EducationExceptions: p1(17),
  line7EducationSubjectToTax: p1(18),
  line8EducationAdditionalTax: p1(19),
  line9PriorYearExcess: p1(20),
  line10UnusedLimit: p1(21),
  line11TaxableDistributions: p1(22),
  line12PriorExcessDistributions: p1(23),
  line13TotalReductions: p1(24),
  line14RemainingPriorExcess: p1(25),
  line15CurrentYearExcess: p1(26),
  line16TotalExcess: p1(27),
  line17AdditionalTax: p1(28),
  line18PriorYearExcess: p1(29),
  line19UnusedLimit: p1(30),
  line20RothDistributions: p1(31),
  line21TotalReductions: p1(32),
  line22RemainingPriorExcess: p1(33),
  line23CurrentYearExcess: p1(34),
  line24TotalExcess: p1(35),
  line25AdditionalTax: p1(36),
} as const satisfies Form5329FieldMap;

export function mapForm53292026Fields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  return mapForm5329WithFields(input, result, FORM_5329_2026_FIELDS, "Schedule 2, lines 5 and 18");
}
