import { type FormSource, source } from "./acroform-packet-source-kit.js";
import { FORM_1040_FIELDS } from "./federal/f1040-fields.js";
import { FORM_1040_2026_FIELDS } from "./federal/f1040-fields-2026.js";
import { SCHEDULE_1_FIELDS, type Schedule1FieldMap } from "./federal/f1040s1-fields.js";
import { SCHEDULE_1_2026_FIELDS } from "./federal/f1040s1-fields-2026.js";
import { SCHEDULE_2_FIELDS } from "./federal/f1040s2-fields.js";
import { SCHEDULE_2_2026_FIELDS } from "./federal/f1040s2-fields-2026.js";
import { SCHEDULE_3_FIELDS } from "./federal/f1040s3-fields.js";
import { SCHEDULE_3_2026_FIELDS } from "./federal/f1040s3-fields-2026.js";
import { SCHEDULE_A_FIELDS } from "./federal/f1040sa-fields.js";
import {
  SCHEDULE_B_FIELDS,
  SCHEDULE_B_PART1_MAX_ROWS,
  SCHEDULE_B_PART2_MAX_ROWS,
  scheduleBDividendRowFields,
  scheduleBInterestRowFields,
} from "./federal/f1040sb-fields.js";
import { SCHEDULE_C_FIELDS } from "./federal/f1040sc-fields.js";
import { SCHEDULE_C_FIELDS_2026 } from "./federal/f1040sc-fields-2026.js";
import { SCHEDULE_D_FIELDS } from "./federal/f1040sd-fields.js";
import { scheduleEFieldsForYear } from "./federal/f1040se-field-defs.js";
import { scheduleSeFieldsForYear } from "./federal/f1040sse-fields.js";

const rowFields = (count: number, row: (index: number) => { payer: string; amount: string }): string[] =>
  Array.from({ length: count }, (_, index) => Object.values(row(index))).flat();

interface SharedFederalScheduleFieldMaps {
  readonly schedule1: Readonly<Schedule1FieldMap>;
  readonly scheduleC: typeof SCHEDULE_C_FIELDS | typeof SCHEDULE_C_FIELDS_2026;
  readonly scheduleE: ReturnType<typeof scheduleEFieldsForYear>;
  readonly scheduleSe: ReturnType<typeof scheduleSeFieldsForYear>;
}

function sharedFederalScheduleSources(fields: SharedFederalScheduleFieldMaps): readonly FormSource[] {
  return [
    source("f1040s1", "Schedule 1", fields.schedule1, [
      ["1", "line1TaxableStateTaxRefunds"],
      ["3", "line3BusinessIncome"],
      ["4", "line4OtherGainsLosses"],
      ["5", "line5RentalIncome"],
      ["7", "line7Unemployment"],
      ["8b", "line8bGambling"],
      ["10", "line10AdditionalIncome"],
      ["15", "line15HalfSeTax"],
      ["18", "line18EarlyWithdrawalPenalty"],
      ["26", "line26Adjustments"],
    ]),
    source("f1040sa", "Schedule A", SCHEDULE_A_FIELDS, [
      ["4", "line4MedicalDeduction"],
      ["5e", "line5eSaltDeduction"],
      ["9", "line9Interest"],
      ["17", "line17Total"],
    ]),
    source(
      "f1040sb",
      "Schedule B",
      SCHEDULE_B_FIELDS,
      [
        ["4", "part1Line4TaxableInterest"],
        ["6", "part2Line6TotalDividends"],
      ],
      {
        signature: [
          ...rowFields(SCHEDULE_B_PART1_MAX_ROWS, scheduleBInterestRowFields),
          ...rowFields(SCHEDULE_B_PART2_MAX_ROWS, scheduleBDividendRowFields),
        ],
      },
    ),
    source("f1040sc", "Schedule C", fields.scheduleC, [["31", "line31NetProfit"]], { copies: "sum" }),
    source("f1040sd", "Schedule D", SCHEDULE_D_FIELDS, [
      ["7", "line7NetShortTerm"],
      ["13", "line13CapGainDistributions"],
      ["15", "line15NetLongTerm"],
      ["16", "line16CombinedGainLoss"],
    ]),
    source("f1040se", "Schedule E", fields.scheduleE, [["41", "line41TotalIncomeOrLoss"]]),
    source(
      "f1040sse",
      "Schedule SE",
      fields.scheduleSe,
      [
        ["12", "line12SelfEmploymentTax"],
        ["13", "line13HalfSeTax"],
      ],
      { copies: "sum" },
    ),
  ];
}

const [SCH1, ...TAIL_SCHEDULES] = sharedFederalScheduleSources({
  schedule1: SCHEDULE_1_FIELDS,
  scheduleC: SCHEDULE_C_FIELDS,
  scheduleE: scheduleEFieldsForYear(2025),
  scheduleSe: scheduleSeFieldsForYear(2025),
});
const [SCH1_2026, ...TAIL_SCHEDULES_2026] = sharedFederalScheduleSources({
  schedule1: SCHEDULE_1_2026_FIELDS,
  scheduleC: SCHEDULE_C_FIELDS_2026,
  scheduleE: scheduleEFieldsForYear(2026),
  scheduleSe: scheduleSeFieldsForYear(2026),
});

export const FEDERAL_FORM_SOURCES: readonly FormSource[] = [
  source("f1040", "Form 1040", FORM_1040_FIELDS, [
    ["1z", "line1zTotalWages"],
    ["2a", "line2aTaxExemptInterest"],
    ["2b", "line2bTaxableInterest"],
    ["3a", "line3aQualifiedDividends"],
    ["3b", "line3bOrdinaryDividends"],
    ["6a", "line6aSocialSecurityBenefits"],
    ["6b", "line6bSocialSecurityTaxable"],
    ["7", "line7aCapitalGainLoss"],
    ["8", "line8OtherIncome"],
    ["9", "line9TotalIncome"],
    ["10", "line10Adjustments"],
    ["11", "line11aAgi"],
    ["12", "line12eDeduction"],
    ["15", "line15TaxableIncome"],
    ["16", "line16Tax"],
    ["20", "line20Schedule3Credits"],
    ["23", "line23OtherTaxes"],
    ["24", "line24TotalTax"],
    ["25d", "line25dTotalWithholding"],
    ["26", "line26EstimatedPayments"],
    ["28", "line28AdditionalChildTaxCredit"],
    ["31", "line31Schedule3Payments"],
    ["33", "line33TotalPayments"],
    ["34", "line34Overpayment"],
    ["37", "line37AmountOwed"],
    ["38", "line38EstimatedTaxPenalty"],
  ]),
  ...(SCH1 ? [SCH1] : []),
  source("f1040s2", "Schedule 2", SCHEDULE_2_FIELDS, [
    ["1a", "line1aExcessAptc"],
    ["2", "line2Amt"],
    ["4", "line4SelfEmploymentTax"],
    ["11", "line11AdditionalMedicareTax"],
    ["12", "line12NetInvestmentIncomeTax"],
    ["13", "line13UncollectedFicaTax"],
    ["21", "line21TotalOtherTaxes"],
  ]),
  source("f1040s3", "Schedule 3", SCHEDULE_3_FIELDS, [
    ["1", "line1ForeignTaxCredit"],
    ["2", "line2DependentCareCredit"],
    ["3", "line3EducationCredit"],
    ["8", "line8NonrefundableCredits"],
    ["9", "line9NetPremiumTaxCredit"],
    ["11", "line11ExcessSocialSecurity"],
    ["15", "line15OtherPayments"],
  ]),
  ...TAIL_SCHEDULES,
];

const FEDERAL_FORM_SOURCES_2026: readonly FormSource[] = [
  source("f1040", "Form 1040", FORM_1040_2026_FIELDS, [
    ["1z", "line1zTotalWages"],
    ["2a", "line2aTaxExemptInterest"],
    ["2b", "line2bTaxableInterest"],
    ["3a", "line3aQualifiedDividends"],
    ["3b", "line3bOrdinaryDividends"],
    ["6a", "line6aSocialSecurityBenefits"],
    ["6b", "line6bSocialSecurityTaxable"],
    ["7", "line7aCapitalGainLoss"],
    ["8", "line8OtherIncome"],
    ["9", "line9TotalIncome"],
    ["10", "line10Adjustments"],
    ["11", "line11aAgi"],
    ["12", "line12eDeduction"],
    ["15", "line15TaxableIncome"],
    ["16", "line16Tax"],
    ["20", "line20Schedule3Credits"],
    ["23", "line23OtherTaxes"],
    ["24", "line24cTotalTaxWith1062"],
    ["25d", "line25dTotalWithholding"],
    ["26", "line26EstimatedPayments"],
    ["28", "line28AdditionalChildTaxCredit"],
    ["31", "line31Schedule3Payments"],
    ["33", "line33TotalPayments"],
    ["34", "line34Overpayment"],
    ["37", "line37AmountOwed"],
    ["38", "line38EstimatedTaxPenalty"],
  ]),
  ...(SCH1_2026 ? [SCH1_2026] : []),
  source("f1040s2", "Schedule 2", SCHEDULE_2_2026_FIELDS, [
    ["1a", "line1aExcessAptc"],
    ["2", "line2Amt"],
    ["4", "line4SelfEmploymentTax"],
    ["6", "line6NetInvestmentIncomeTax"],
    ["11", "line11AdditionalMedicareSeTax"],
    ["17b", "line17bAdditionalMedicareWageTax"],
    ["17c", "line17cUncollectedFicaTax"],
    ["21", "line21TotalOtherTaxes"],
  ]),
  source("f1040s3", "Schedule 3", SCHEDULE_3_2026_FIELDS, [
    ["1", "line1ForeignTaxCredit"],
    ["2", "line2DependentCareCredit"],
    ["3", "line3EducationCredit"],
    ["8", "line8NonrefundableCredits"],
    ["9", "line9NetPremiumTaxCredit"],
    ["11", "line11ExcessSocialSecurity"],
    ["15", "line15OtherPayments"],
  ]),
  ...TAIL_SCHEDULES_2026,
];

export const FEDERAL_FORM_SOURCES_BY_YEAR: Readonly<Record<number, readonly FormSource[]>> = {
  2025: FEDERAL_FORM_SOURCES,
  2026: FEDERAL_FORM_SOURCES_2026,
};

export const REGISTERED_FEDERAL_SOURCE_YEARS: readonly number[] = Object.keys(FEDERAL_FORM_SOURCES_BY_YEAR)
  .map(Number)
  .sort((a, b) => a - b);

export function federalFormSourcesForYear(taxYear: number): readonly FormSource[] {
  return FEDERAL_FORM_SOURCES_BY_YEAR[taxYear] ?? FEDERAL_FORM_SOURCES;
}
