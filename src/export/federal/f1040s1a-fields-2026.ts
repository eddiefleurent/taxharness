import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { scheduleOneADeductionsCents } from "../../tax/index.js";
import { mapSchedule1AWithFields } from "./f1040s1a-fields.js";
import type { SupportingFormFields } from "./supporting-kit.js";

const p1 = (n: string) => `form1[0].Page1[0].f1_${n}[0]`;
const p2 = (n: string) => `form1[0].Page2[0].f2_${n}[0]`;
const p3 = (n: string) => `form1[0].Page3[0].f3_${n}[0]`;

export const SCHEDULE_1A_2026_FIELDS = {
  line1Agi: p1("03"),
  line2aPuertoRicoExclusion: p1("04"),
  line2bForm2555Exclusion: p1("05"),
  line2cForm2555HousingDeduction: p1("06"),
  line2dForm4563Exclusion: p1("07"),
  line2eTotalAdjustments: p1("08"),
  line3Magi: p1("09"),
  tips: {
    claimed: p1("35"),
    total: p1("102"),
    capped: p1("103"),
    magi: p1("104"),
    threshold: p1("105"),
    excess: p1("106"),
    steps: p1("107"),
    reduction: p1("108"),
    deduction: p1("109"),
  },
  overtime: {
    claimed: p2("16"),
    total: p2("38"),
    capped: p2("39"),
    magi: p2("40"),
    threshold: p2("41"),
    excess: p2("42"),
    steps: p2("43"),
    reduction: p2("44"),
    deduction: p2("45"),
  },
  autoLoan: {
    claimed: "form1[0].Page3[0].Table_Line28a[0].Line28a[0].f3_03[0]",
    total: p3("07"),
    capped: p3("08"),
    magi: p3("09"),
    threshold: p3("10"),
    excess: p3("11"),
    steps: p3("12"),
    reduction: p3("13"),
    deduction: p3("14"),
  },
  senior: {
    magi: p3("15"),
    threshold: p3("16"),
    excess: p3("17"),
    reduction: p3("18"),
    perPerson: p3("19"),
    primary: p3("20"),
    spouse: p3("21"),
    total: p3("22"),
  },
  line44Total: p3("23"),
} as const;

export function mapSchedule1A2026Fields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const mapped = mapSchedule1AWithFields(
    input,
    result,
    { ...SCHEDULE_1A_2026_FIELDS, totalLine: SCHEDULE_1A_2026_FIELDS.line44Total },
    {
      tipsLabel: "line 15 (tips)",
      overtimeLabel: "line 27 (overtime)",
      autoLoanLabel: "line 36 (car loan interest)",
      seniorLabel: "line 43 (seniors)",
      totalLabel: "line 44 (total)",
      form1040Line: "line 13a",
      expectedTotalCents: (federal) => scheduleOneADeductionsCents(federal),
      tipsStep: {
        code: "SCHEDULE_1A_TIPS_EMPLOYER_ROWS",
        message:
          "Schedule 1-A, lines 4a–4e and 6a–6e: enter each employer or business name, EIN, payer TIN, and qualified tip amount on the table rows, and move any self-employment tips from line 5 to line 7.",
      },
      overtimeStep: {
        code: "SCHEDULE_1A_OVERTIME_EMPLOYER_ROWS",
        message:
          "Schedule 1-A, lines 16a–16e and 18a–18e: enter each employer or business name, EIN, payer TIN, and qualified overtime amount on the table rows, and move any Form 1099 overtime from line 17 to line 19.",
      },
      autoLoanStep: {
        code: "SCHEDULE_1A_VEHICLE_VIN_2026",
        message:
          "Schedule 1-A, lines 28a–28b: enter each qualifying vehicle's VIN and answer the original-use and final-assembly questions, splitting interest between lines 28a and 28b if there are two vehicles.",
      },
    },
  );
  mapped.warnings = mapped.manualSteps.map((step) => step.message);
  return mapped;
}
