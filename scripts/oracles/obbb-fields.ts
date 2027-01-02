import { z } from "zod";
import { sumSafeCents } from "../../src/tax/core/money.js";
import type { TaxCalculationResult } from "../../src/tax/results.js";
import { normalizeTaxHarness } from "./compare.js";

const money = z
  .number()
  .finite()
  .refine((value) => Number.isSafeInteger(Math.round(value * 100)));

export const obbbAmounts = z.object({
  fiitax: money,
  eitc: money,
  additionalMedicareTax: money,
  amt: money,
  amtExemption: money,
  charitableDeduction: money,
  itemizedDeductionReduction: money,
  cdcc: money,
  educationNonrefundable: money,
  educationRefundable: money,
  saversCredit: money,
  ptc: money,
  taxableSocialSecurity: money,
  seniorDeduction: money,
  scheduleE: money,
  niit: money,
});

export type ObbbField = keyof z.infer<typeof obbbAmounts>;

export const obbbFields = obbbAmounts.keyof().options;

export function normalizeTaxHarnessObbb(result: TaxCalculationResult): z.infer<typeof obbbAmounts> {
  const { federal } = result;
  return {
    fiitax: sumSafeCents([Math.round(normalizeTaxHarness(result).fiitax * 100), -federal.educationRefundableCreditCents]) / 100,
    eitc: federal.earnedIncomeCreditCents / 100,
    additionalMedicareTax: federal.additionalMedicareTaxCents / 100,
    amt: federal.amtCents / 100,
    amtExemption: (federal.form6251?.exemptionCents ?? 0) / 100,
    charitableDeduction: (federal.scheduleA?.charitableCashDeductibleCents ?? 0) / 100,
    itemizedDeductionReduction: (federal.scheduleA?.section68ReductionCents ?? 0) / 100,
    cdcc: federal.childAndDependentCareCreditCents / 100,
    educationNonrefundable: federal.educationNonrefundableCreditCents / 100,
    educationRefundable: federal.educationRefundableCreditCents / 100,
    saversCredit: (federal.individualBreaks?.saversCredit?.creditCents ?? 0) / 100,
    ptc: (federal.form8962?.totalPtcCents ?? 0) / 100,
    taxableSocialSecurity: (federal.socialSecurityTaxableCents ?? 0) / 100,
    seniorDeduction: (federal.obbbDeductions?.seniorDeductionCents ?? 0) / 100,
    scheduleE: federal.scheduleEOrdinaryIncomeCents / 100,
    niit: federal.niitCents / 100,
  };
}
