import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { makeLineMath } from "../../tax/index.js";
import { divergence, type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const p1 = (n: number) => `topmostSubform[0].Page1[0].f1_${n}[0]`;
const c1 = (n: number, i: number) => `topmostSubform[0].Page1[0].c1_${n}[${i}]`;
const p2 = (n: number) => `topmostSubform[0].Page2[0].f2_${n}[0]`;
const c2 = (n: number, i: number) => `topmostSubform[0].Page2[0].c2_${n}[${i}]`;

export const SCHEDULE_H_FIELDS = {
  questionAYes: c1(1, 0),
  questionANo: c1(1, 1),
  questionBYes: c1(2, 0),
  questionBNo: c1(2, 1),
  questionCNo: c1(3, 0),
  questionCYes: c1(3, 1),
  line1SocialSecurityWages: p1(4),
  line2SocialSecurityTax: p1(5),
  line3MedicareWages: p1(6),
  line4MedicareTax: p1(7),
  line5AdditionalMedicareWages: p1(8),
  line6AdditionalMedicareWithholding: p1(9),
  line7FederalIncomeTaxWithheld: p1(10),
  line8TotalSocialSecurityMedicareAndFit: p1(11),
  line9No: c1(4, 1),
  line9Yes: c1(4, 0),
  line18TotalsColumnG: p2(23),
  line18TotalsColumnH: p2(24),
  line19ColumnsGPlusH: p2(25),
  line20FutaWages: p2(26),
  line21SixPercent: p2(27),
  line22FivePointFourPercent: p2(28),
  line23SmallerOf19Or22: p2(29),
  line24FutaTax: p2(30),
  line25FromLine8: p2(31),
  line26TotalTax: p2(32),
  line27Yes: c2(5, 0),
  line27No: c2(5, 1),
} as const;

export function scheduleHTriggered(_input: TaxReturnInput, result: TaxCalculationResult): boolean {
  return (result.federal.scheduleH?.totalTaxCents ?? 0) > 0;
}

export function mapScheduleHFields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const { federal } = result;
  const mode = federal.roundingMode;
  const out = supportingFieldWriter(mode);
  const F = SCHEDULE_H_FIELDS;
  const schH = federal.scheduleH;
  if (!schH) return out.done();
  const math = makeLineMath(mode);
  const employees = input.scheduleH?.employees;
  const anySubjectEmployee =
    employees && employees.length > 0
      ? employees.some((employee) => math.line(employee.cashWagesCents) >= schH.thresholdCents)
      : schH.cashWagesCents >= schH.thresholdCents;
  const fitWithheldCents = schH.federalIncomeTaxWithheldCents;
  const futaApplies = schH.futaTaxableWagesCents > 0;
  const line8Cents = sumSafeCents([schH.socialSecurityTaxCents, schH.medicareTaxCents, fitWithheldCents]);
  const employeeOverAdditionalMedicareThreshold = employees?.some((employee) => employee.cashWagesCents > 20_000_000) ?? false;
  const aggregateOverAdditionalMedicareThreshold =
    (!employees || employees.length === 0) && (input.scheduleH?.cashWagesCents ?? 0) > 20_000_000;
  if (employeeOverAdditionalMedicareThreshold || aggregateOverAdditionalMedicareThreshold) {
    out.diverge(
      divergence(
        "SCHEDULE_H_ADDITIONAL_MEDICARE_WITHHOLDING_REQUIRED",
        "Schedule H",
        aggregateOverAdditionalMedicareThreshold
          ? "more than $200,000 in cash wages was paid in aggregate, so Schedule H lines 5 and 6 (Additional Medicare Tax withholding) must be completed from payroll records."
          : "an employee was paid more than $200,000, so Schedule H lines 5 and 6 (Additional Medicare Tax withholding) must be completed from payroll records.",
      ),
    );
    return out.done();
  }
  let skipPart1 = false;
  if (anySubjectEmployee) {
    out.check(F.questionAYes);
  } else if (fitWithheldCents > 0) {
    out.check(F.questionANo);
    out.check(F.questionBYes);
  } else {
    out.check(F.questionANo);
    out.check(F.questionBNo);
    out.check(futaApplies ? F.questionCYes : F.questionCNo);
    skipPart1 = futaApplies;
  }
  if (!skipPart1) {
    if (anySubjectEmployee) {
      out.amount(F.line1SocialSecurityWages, schH.ssTaxableWagesCents);
      out.amount(F.line2SocialSecurityTax, schH.socialSecurityTaxCents);
      out.amount(F.line3MedicareWages, schH.medicareTaxableWagesCents);
      out.amount(F.line4MedicareTax, schH.medicareTaxCents);
    }
    out.nonZero(F.line7FederalIncomeTaxWithheld, fitWithheldCents);
    out.amount(F.line8TotalSocialSecurityMedicareAndFit, line8Cents);
    out.check(futaApplies ? F.line9Yes : F.line9No);
  }
  if (futaApplies) {
    let line21Cents = math.applyRationalRate(schH.futaTaxableWagesCents, 600n, 10_000n);
    const line22Cents = math.applyRationalRate(schH.futaTaxableWagesCents, 540n, 10_000n);
    let line23Cents = sumSafeCents([line21Cents, -schH.futaTaxCents]);
    const unitCents = mode === "wholeDollar" ? 100 : 1;
    if (line23Cents > line22Cents && sumSafeCents([line23Cents, -line22Cents]) <= unitCents) {
      line23Cents = line22Cents;
      line21Cents = sumSafeCents([line23Cents, schH.futaTaxCents]);
    } else if (line23Cents < 0 && -line23Cents <= unitCents) {
      line23Cents = 0;
      line21Cents = schH.futaTaxCents;
    }
    if (line23Cents < 0 || line23Cents > line22Cents) {
      out.diverge(
        divergence(
          "SCHEDULE_H_FUTA_CREDIT_MISMATCH",
          "Schedule H",
          "the FUTA tax in the calculation does not reconcile to Schedule H lines 19 through 24.",
        ),
      );
      return out.done();
    }
    out.amount(F.line18TotalsColumnG, line23Cents);
    out.amount(F.line18TotalsColumnH, 0);
    out.amount(F.line19ColumnsGPlusH, line23Cents);
    out.amount(F.line20FutaWages, schH.futaTaxableWagesCents);
    out.amount(F.line21SixPercent, line21Cents);
    out.amount(F.line22FivePointFourPercent, line22Cents);
    out.amount(F.line23SmallerOf19Or22, line23Cents);
    out.amount(F.line24FutaTax, schH.futaTaxCents);
    out.step({
      code: "SCHEDULE_H_FUTA_STATE_TABLE_REQUIRED",
      message:
        "Complete Schedule H lines 10 through 18 (state unemployment contributions and the Section B state table) from state payroll records; lines 19 through 24 are prefilled from the FUTA calculation.",
    });
  }
  const line25Cents = skipPart1 ? 0 : line8Cents;
  out.amount(F.line25FromLine8, line25Cents);
  out.amount(F.line26TotalTax, sumSafeCents([line25Cents, schH.futaTaxCents]));
  out.check(F.line27Yes);
  if (sumSafeCents([line25Cents, schH.futaTaxCents]) !== schH.totalTaxCents) {
    out.diverge(
      divergence("SCHEDULE_H_TOTAL_MISMATCH", "Schedule H", "line 26 does not equal the household employment tax on Schedule 2, line 9."),
    );
  }
  return out.done();
}
