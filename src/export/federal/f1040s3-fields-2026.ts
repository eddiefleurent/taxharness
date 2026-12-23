import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { mapSchedule3WithFields, SCHEDULE_3_FIELDS } from "./f1040s3-fields.js";
import type { SupportingFormFields } from "./supporting-kit.js";

const p1 = (n: string) => `topmostSubform[0].Page1[0].f1_${n}[0]`;

export const SCHEDULE_3_2026_FIELDS = {
  line1ForeignTaxCredit: SCHEDULE_3_FIELDS.line1ForeignTaxCredit,
  line2DependentCareCredit: SCHEDULE_3_FIELDS.line2DependentCareCredit,
  line3EducationCredit: SCHEDULE_3_FIELDS.line3EducationCredit,
  line4RetirementSavingsCredit: SCHEDULE_3_FIELDS.line4RetirementSavingsCredit,
  line5aResidentialCleanEnergyCredit: SCHEDULE_3_FIELDS.line5aResidentialCleanEnergyCredit,
  line6bPriorYearMinimumTaxCredit: SCHEDULE_3_FIELDS.line6bPriorYearMinimumTaxCredit,
  line6cAdoptionCredit: SCHEDULE_3_FIELDS.line6cAdoptionCredit,
  line6dScheduleRCredit: SCHEDULE_3_FIELDS.line6dScheduleRCredit,
  line6gMortgageInterestCredit: SCHEDULE_3_FIELDS.line6gMortgageInterestCredit,
  line7OtherNonrefundableCredits: SCHEDULE_3_FIELDS.line7OtherNonrefundableCredits,
  line8NonrefundableCredits: SCHEDULE_3_FIELDS.line8NonrefundableCredits,
  line9NetPremiumTaxCredit: SCHEDULE_3_FIELDS.line9NetPremiumTaxCredit,
  line11ExcessSocialSecurity: SCHEDULE_3_FIELDS.line11ExcessSocialSecurity,
  line13bSection1341Credit: p1("31"),
  line13eForm1062: p1("34"),
  line13zDescription: "topmostSubform[0].Page1[0].Line13z_ReadOrder[0].f1_35[0]",
  line13zOtherPayments: p1("36"),
  line14TotalOtherPayments: p1("37"),
  line15OtherPayments: p1("38"),
} as const;

export function mapSchedule32026Fields(_input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  return mapSchedule3WithFields(result, SCHEDULE_3_2026_FIELDS);
}
