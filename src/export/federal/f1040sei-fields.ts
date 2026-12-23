import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { isScheduleEicComplete } from "../../tax/index.js";
import { type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const root = "topmostSubform[0].Page1[0].";
const textField = (n: number) => `${root}f1_${String(n).padStart(2, "0")}[0]`;
const yearFields = ["Year1_ReadOrder[0].f1_", "Year2_ReadOrder[0].f1_", "f1_"];
const yes = [
  "Line4a_Child1_ReadOrder[0].Yes_ReadOrder[0].c1_1[0]",
  "Line4a_Child2_ReadOrder[0].Yes_ReadOrder[0].c1_2[0]",
  "Line4a_Child3_Yes_ReadOrder[0].c1_3[0]",
  "Line4b_Child1_ReadOrder[0].Yes_ReadOrder[0].c1_4[0]",
  "Line4b_Child2_ReadOrder[0].Yes_ReadOrder[0].c1_5[0]",
  "Line4b_Child3_Yes_ReadOrder[0].c1_6[0]",
];
const no = [
  "Line4a_Child1_ReadOrder[0].c1_1[0]",
  "Line4a_Child2_ReadOrder[0].c1_2[0]",
  "c1_3[0]",
  "Line4b_Child1_ReadOrder[0].c1_4[0]",
  "Line4b_Child2_ReadOrder[0].c1_5[0]",
  "c1_6[0]",
];
interface ScheduleEicChildFields {
  readonly name: string;
  readonly ssn: string;
  readonly birthYearDigits: readonly [string, string, string, string];
  readonly relationship: string;
  readonly monthsInUs: string;
  readonly studentYes: string;
  readonly studentNo: string;
  readonly disabledYes: string;
  readonly disabledNo: string;
}

export function scheduleEicChildFields(i: number): ScheduleEicChildFields {
  const yearPrefix = `${root}${yearFields[i]}`;
  return {
    name: textField(3 + i),
    ssn: textField(6 + i),
    birthYearDigits: [
      `${yearPrefix}${String(9 + i * 4).padStart(2, "0")}[0]`,
      `${yearPrefix}${String(10 + i * 4).padStart(2, "0")}[0]`,
      `${yearPrefix}${String(11 + i * 4).padStart(2, "0")}[0]`,
      `${yearPrefix}${String(12 + i * 4).padStart(2, "0")}[0]`,
    ],
    relationship: textField(21 + i),
    monthsInUs: `${root}${i < 2 ? `Line6_Child${i + 1}_ReadOrder[0].` : ""}f1_${24 + i}[0]`,
    studentYes: root + yes[i],
    studentNo: root + no[i],
    disabledYes: root + yes[i + 3],
    disabledNo: root + no[i + 3],
  };
}

export function scheduleEicTriggered(input: TaxReturnInput, result: TaxCalculationResult): boolean {
  return result.federal.earnedIncomeCreditCents > 0 && (input.earnedIncomeCredit?.qualifyingChildrenCount ?? 0) > 0;
}
export function mapScheduleEicFields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const out = supportingFieldWriter(result.federal.roundingMode);
  const qualifyingCount = input.earnedIncomeCredit?.qualifyingChildrenCount ?? 0;
  const count = Math.min(3, qualifyingCount);
  const children = (input.federalDependentCredits?.dependents ?? []).map((d) => d.eicDetails).filter((d) => d?.qualifyingForEic === true);
  children.slice(0, count).forEach((d, i) => {
    if (!d) return;
    if (d.firstName && d.lastName) out.note(textField(3 + i), `${d.firstName} ${d.lastName}`);
    if (d.ssn) out.note(textField(6 + i), d.ssn);
    if (d.birthYear !== undefined)
      [...String(d.birthYear)].forEach((digit, j) => {
        out.note(`${root}${yearFields[i]}${String(9 + i * 4 + j).padStart(2, "0")}[0]`, digit);
      });
    if (d.relationship) out.note(textField(21 + i), d.relationship);
    if (d.monthsInUs !== undefined)
      out.note(`${root}${i < 2 ? `Line6_Child${i + 1}_ReadOrder[0].` : ""}f1_${24 + i}[0]`, String(d.monthsInUs));
    if (d.youngerChild === false) {
      if (d.studentUnder24 !== undefined) out.check(root + (d.studentUnder24 ? yes[i] : no[i]));
      if (d.studentUnder24 === false && d.disabled !== undefined) out.check(root + (d.disabled ? yes[i + 3] : no[i + 3]));
    }
  });
  if (!isScheduleEicComplete(input, input.taxYear))
    out.step({
      code: "SCHEDULE_EIC_CHILD_DETAILS",
      message:
        "Schedule EIC: complete the qualifying children’s names, SSNs, birth years, relationships, residency and other questions before filing.",
    });
  return out.done();
}
