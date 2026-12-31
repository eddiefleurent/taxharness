import { sumSafeCents } from "../../tax/core/money.js";
import type { RoundingMode, TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { form2555PersonResult, makeLineMath } from "../../tax/index.js";
import type { FormFieldValues } from "../field-format.js";
import { divergence, minus, type SupportingFieldWriter, type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const p1 = (path: string) => `topmostSubform[0].Page1[0].${path}`;
const p2 = (n: number) => `topmostSubform[0].Page2[0].f2_${n}[0]`;
const p3 = (path: string) => `topmostSubform[0].Page3[0].${path}`;

export const FORM_2555_FIELDS = {
  line5cSelfEmployed: p1("c1_3[0]"),
  line19Wages: p2(28),
  line20aBusinessIncome: p2(29),
  line24TotalIncome: p2(51),
  line26ForeignEarnedIncome: p2(53),
  line27ForeignEarnedIncome: p3("Line27TagCorrectingSubform[0].f3_1[0]"),
  housingClaimYes: p3("c3_1[0]"),
  housingClaimNo: p3("c3_1[1]"),
  line28HousingExpenses: p3("Line28TagCorrectingSubform[0].f3_2[0]"),
  line29bHousingLimit: p3("f3_4[0]"),
  line30AllowedExpenses: p3("f3_5[0]"),
  line31QualifyingDays: p3("f3_6[0]"),
  line32BaseHousingAmount: p3("f3_7[0]"),
  line33HousingAmount: p3("f3_8[0]"),
  line34EmployerAmounts: p3("f3_9[0]"),
  line35RatioWhole: p3("f3_10[0]"),
  line35RatioDecimal: p3("f3_11[0]"),
  line36HousingExclusion: p3("f3_12[0]"),
  line37MaximumExclusion: p3("f3_13[0]"),
  line38QualifyingDays: p3("f3_14[0]"),
  line39RatioWhole: p3("f3_15[0]"),
  line39RatioDecimal: p3("f3_16[0]"),
  line40ProratedMaximum: p3("f3_17[0]"),
  line41IncomeAfterHousing: p3("f3_18[0]"),
  line42ForeignEarnedIncomeExclusion: p3("f3_19[0]"),
  line43TotalExclusion: p3("f3_20[0]"),
  line44AllocableDeductions: p3("f3_21[0]"),
  line45NetExclusion: p3("f3_22[0]"),
  line46UnexcludedHousing: p3("f3_23[0]"),
  line47IncomeAfterExclusions: p3("f3_24[0]"),
  line48CurrentHousingDeduction: p3("f3_25[0]"),
  line49HousingCarryover: p3("f3_26[0]"),
  line50HousingDeduction: p3("f3_27[0]"),
} as const;

type Form2555PersonInput = NonNullable<TaxReturnInput["foreignEarnedIncome"]>[number];
type Form2555Person = NonNullable<TaxCalculationResult["federal"]["form2555"]>["people"][number];

export function claimsForm2555(person: Form2555Person): boolean {
  return person.totalExclusionCents > 0 || person.housingDeductionCents > 0 || person.housingDeductionCarryforwardOutCents > 0;
}

export function form2555Triggered(_input: TaxReturnInput, result: TaxCalculationResult): boolean {
  return (result.federal.form2555?.people ?? []).some(claimsForm2555);
}

function writeRatio(out: SupportingFieldWriter, whole: string, decimal: string, numerator: number, denominator: number): void {
  const thousandths = numerator >= denominator ? 1000n : (BigInt(numerator) * 2000n + BigInt(denominator)) / (BigInt(denominator) * 2n);
  out.note(whole, (thousandths / 1000n).toString());
  out.note(decimal, (thousandths % 1000n).toString().padStart(3, "0"));
}

function mapPerson(
  entry: Form2555PersonInput,
  person: Form2555Person,
  taxYear: TaxReturnInput["taxYear"],
  mode: RoundingMode,
): { values: FormFieldValues; withheldHousingCents: number } {
  const out = supportingFieldWriter(mode);
  const math = makeLineMath(mode);
  const F = FORM_2555_FIELDS;
  const wagesCents = math.line(entry.foreignEarnedWagesCents);
  const selfEmploymentCents = math.line(entry.foreignSelfEmploymentIncomeCents);
  const incomeCents = person.foreignEarnedIncomeCents;
  const daysInYear = taxYear % 4 === 0 ? 366 : 365;
  const hasHousingDeductionOrCarryforward = person.housingDeductionCents > 0 || person.housingDeductionCarryforwardOutCents > 0;
  const claimsHousing = person.housingExclusionCents > 0 || hasHousingDeductionOrCarryforward;

  if (selfEmploymentCents > 0) out.check(F.line5cSelfEmployed);
  out.nonZero(F.line19Wages, wagesCents);
  out.nonZero(F.line20aBusinessIncome, selfEmploymentCents);
  out.amount(F.line24TotalIncome, incomeCents);
  out.amount(F.line26ForeignEarnedIncome, incomeCents);
  out.amount(F.line27ForeignEarnedIncome, incomeCents);
  out.check(claimsHousing ? F.housingClaimYes : F.housingClaimNo);

  if (claimsHousing) {
    const expensesCents = math.line(entry.housingExpensesCents);
    out.amount(F.line28HousingExpenses, expensesCents);
    out.amount(F.line29bHousingLimit, person.housingLimitCents);
    out.amount(F.line30AllowedExpenses, Math.min(expensesCents, person.housingLimitCents));
    out.note(F.line31QualifyingDays, String(person.qualifyingDays));
    out.amount(F.line32BaseHousingAmount, person.housingBaseCents);
    out.amount(F.line33HousingAmount, person.housingAmountCents);
    if (person.housingExclusionCents > 0) {
      out.amount(F.line34EmployerAmounts, wagesCents);
      writeRatio(out, F.line35RatioWhole, F.line35RatioDecimal, wagesCents, incomeCents);
    }
    out.amount(F.line36HousingExclusion, person.housingExclusionCents);
  }

  if (person.foreignEarnedIncomeExclusionCents > 0) {
    const fullYear = form2555PersonResult({ ...entry, qualifyingTest: "bona_fide_residence", qualifyingDays: daysInYear }, taxYear, math);
    out.amount(F.line37MaximumExclusion, fullYear.exclusionLimitCents);
    out.note(F.line38QualifyingDays, String(person.qualifyingDays));
    writeRatio(out, F.line39RatioWhole, F.line39RatioDecimal, person.qualifyingDays, daysInYear);
    out.amount(F.line40ProratedMaximum, person.exclusionLimitCents);
    out.amount(F.line41IncomeAfterHousing, minus(incomeCents, person.housingExclusionCents));
    out.amount(F.line42ForeignEarnedIncomeExclusion, person.foreignEarnedIncomeExclusionCents);
  }

  if (person.totalExclusionCents > 0) {
    out.amount(F.line43TotalExclusion, person.totalExclusionCents);
    out.amount(F.line44AllocableDeductions, person.deductionsAllocableCents);
    out.amount(F.line45NetExclusion, person.netExclusionCents);
  }

  let withheldHousingCents = 0;
  if (hasHousingDeductionOrCarryforward) {
    const incomeLimitCents = minus(incomeCents, person.totalExclusionCents);
    const unexcludedCents = minus(person.housingAmountCents, person.housingExclusionCents);
    const deductibleCents =
      selfEmploymentCents > 0
        ? minus(
            person.housingAmountCents,
            form2555PersonResult({ ...entry, electHousingExclusion: true }, taxYear, math).housingExclusionCents,
          )
        : 0;
    const currentCents = Math.min(deductibleCents, incomeLimitCents);
    withheldHousingCents = minus(unexcludedCents, deductibleCents);
    out.amount(F.line46UnexcludedHousing, deductibleCents);
    out.amount(F.line47IncomeAfterExclusions, incomeLimitCents);
    out.amount(F.line48CurrentHousingDeduction, currentCents);
    out.amount(F.line49HousingCarryover, minus(person.housingDeductionCents, currentCents));
    out.amount(F.line50HousingDeduction, person.housingDeductionCents);
  }
  const { text, checkboxes, warnings } = out.done();
  return { values: { text, checkboxes, warnings }, withheldHousingCents };
}

export function mapForm2555Fields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const { roundingMode, form2555 } = result.federal;
  const out = supportingFieldWriter(roundingMode);
  const claimants = (form2555?.people ?? [])
    .filter(claimsForm2555)
    .sort((a, b) => Number(a.owner === "spouse") - Number(b.owner === "spouse"))
    .flatMap((person) => {
      const entry = input.foreignEarnedIncome?.find((candidate) => candidate.owner === person.owner);
      return entry ? [{ person, ...mapPerson(entry, person, input.taxYear, roundingMode) }] : [];
    });
  const [first, second] = claimants;
  if (!first) return out.done();

  if (claimants.some(({ person }) => !person.qualifies))
    out.diverge(
      divergence(
        "FORM_2555_UNQUALIFIED_CARRYOVER",
        "Form 2555",
        "a housing deduction carryover is claimed by a person who does not meet the bona fide residence or physical presence test.",
      ),
    );
  if (sumSafeCents(claimants.map(({ person }) => person.netExclusionCents)) !== form2555?.netExclusionCents)
    out.diverge(divergence("FORM_2555_LINE_45_MISMATCH", "Form 2555", "line 45 does not reconcile with Schedule 1, line 8d."));
  if (sumSafeCents(claimants.map(({ person }) => person.deductionsAllocableCents)) > 0)
    out.step({
      code: "FORM_2555_LINE_44_COMPUTATION",
      message: "Form 2555, line 44: attach the computation of the deductions allocable to the excluded income.",
    });
  if (claimants.some(({ withheldHousingCents }) => withheldHousingCents > 0))
    out.step({
      code: "FORM_2555_LINE_46_COMPUTATION",
      message:
        "Form 2555, line 46: attach a computation. The housing amount tied to employer-provided amounts is not deductible, so line 46 is less than line 33 minus line 36.",
    });
  if (second)
    out.step({
      code: "FORM_2555_SPOUSE_IDENTITY",
      message:
        "Form 2555: enter the primary taxpayer's name and SSN on the first Form 2555 and the spouse's name and SSN on the second Form 2555.",
    });
  else if (first.person.owner === "spouse")
    out.step({ code: "FORM_2555_SPOUSE_IDENTITY", message: "Form 2555: enter the spouse's name and SSN on the attached Form 2555." });
  if (second) out.addCopy({ suffix: "spouse", label: "Form 2555 (Spouse)", values: second.values });
  return { ...out.done(), text: first.values.text, checkboxes: first.values.checkboxes };
}
