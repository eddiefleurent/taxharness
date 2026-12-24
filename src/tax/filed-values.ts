import { z } from "zod";
import { sumSafeCents } from "./core/money.js";
import { FEDERAL_YEAR_TABLES } from "./core/params.js";
import { StateCodeSchema, type TaxYear, TaxYearSchema } from "./core/schemas.js";
import { scheduleThreeCreditsCents, scheduleTwoPartTwoTaxCents } from "./family-filing-readiness.js";
import { individualBreakAmounts } from "./individual-breaks.js";
import type { TaxCalculationResult } from "./results.js";
export function hasSchedule1ADeductions(taxYear: TaxYear): boolean {
  return FEDERAL_YEAR_TABLES[taxYear].obbbDeductions !== undefined;
}
function projection({ federal: f, invariants }: TaxCalculationResult) {
  if (invariants.length || !TaxYearSchema.safeParse(f.taxYear).success)
    throw new Error("Only reconciled calculations for supported tax years are supported.");
  const third = sumSafeCents([f.agiCents, -f.deductionCents]);
  const fourB = hasSchedule1ADeductions(f.taxYear) ? f.obbbDeductionsCents : 0;
  const six = sumSafeCents([f.incomeTaxCents, f.amtCents, f.excessAptcRepaymentCents]);
  const seven = sumSafeCents([f.childTaxCreditAndOdcCents, scheduleThreeCreditsCents(f)]);
  const eight = Math.max(0, sumSafeCents([six, -seven]));
  const ten = scheduleTwoPartTwoTaxCents(f);
  const twelve = sumSafeCents([f.totalWithheldCents, f.excessSocialSecurityCreditCents]);
  const fifteen = sumSafeCents([f.totalPaymentsCents, -twelve, -f.estimatedPaymentsCents, -f.earnedIncomeCreditCents]);
  const rawTaxable = sumSafeCents([third, -f.qbiDeductionCents, -fourB]);
  if (Math.max(0, rawTaxable) !== f.taxableIncomeCents || sumSafeCents([eight, ten]) !== f.totalTaxCents || fifteen < 0)
    throw new Error("Tax components do not reconcile; manual amendment required.");
  return {
    "1": f.agiCents,
    "2": f.deductionCents,
    "3": third,
    "4a": f.qbiDeductionCents,
    "4b": fourB,
    "5": f.taxableIncomeCents,
    "6": six,
    "7": seven,
    "8": eight,
    "10": ten,
    "11": f.totalTaxCents,
    "12": twelve,
    "13": f.estimatedPaymentsCents,
    "14": f.earnedIncomeCreditCents,
    "15": fifteen,
  };
}

export const lines = ["1", "2", "3", "4a", "4b", "5", "6", "7", "8", "10", "11", "12", "13", "14", "15"] as const;

export const FiledValuesSchema = z.strictObject({
  lines: z.record(z.enum(lines), z.int()),
  states: z.array(
    z.object({
      code: StateCodeSchema,
      status: z.enum(["calculated", "coming_soon", "no_income_tax", "federal_only"]),
      totalTaxCents: z.int(),
      refundCents: z.int(),
      amountOwedCents: z.int(),
      lines: z.array(z.object({ line: z.string(), label: z.string(), amountCents: z.int() })),
    }),
  ),
  hasWarnings: z.boolean(),
  classes: z.array(z.string()),
  adoption: z.int(),
  additionalChildTaxCreditCents: z.int(),
  educationRefundableCreditCents: z.int(),
  netPremiumTaxCreditCents: z.int(),
  irc1341CreditCents: z.int().default(0),
});
export type FiledValues = z.infer<typeof FiledValuesSchema>;
export function freezeValues(result: TaxCalculationResult): FiledValues {
  const f = result.federal;
  return {
    lines: projection(result),
    states: (result.stateReturns?.length ? result.stateReturns : [result.state]).filter((s) => s.code !== "none"),
    hasWarnings: result.warnings.length > 0,
    classes: f.dependentCredits.dependentClasses,
    adoption: individualBreakAmounts(f.individualBreaks).adoptionRefundableCreditCents,
    additionalChildTaxCreditCents: f.additionalChildTaxCreditCents,
    educationRefundableCreditCents: f.educationRefundableCreditCents,
    netPremiumTaxCreditCents: f.netPremiumTaxCreditCents,
    irc1341CreditCents: f.irc1341?.schedule3Line13zCreditCents ?? 0,
  };
}
