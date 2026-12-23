import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { appliedPtcCoordination, form7206DeductionCents } from "../../tax/index.js";
import { divergence, positive, type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const p1 = (n: number) => `topmostSubform[0].Page1[0].f1_${n}[0]`;

export const FORM_7206_FIELDS = {
  line1HealthInsurancePaid: p1(3),
  line2LongTermCare: p1(4),
  line3TotalPremiums: p1(5),
  line4NetProfit: p1(6),
  line5AllNetProfits: p1(7),
  line6Ratio: p1(8),
  line7HalfSeTax: p1(9),
  line8ProfitAfterHalfSe: p1(10),
  line9SeRetirement: p1(11),
  line10ProfitLimit: p1(12),
  line13NetLimit: p1(15),
  line14Deduction: p1(16),
} as const;

export function form7206Triggered(_input: TaxReturnInput, result: TaxCalculationResult): boolean {
  return form7206DeductionCents(result.federal.individualBreaks?.seHealthInsurance) > 0;
}

export function mapForm7206Fields(_input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const { federal } = result;
  const out = supportingFieldWriter(federal.roundingMode);
  const seHealth = federal.individualBreaks?.seHealthInsurance;
  const deductionCents = form7206DeductionCents(seHealth);
  if (!seHealth || deductionCents <= 0) return out.done();
  const premiumsCents = appliedPtcCoordination(seHealth)?.nonspecifiedPremiumsCents ?? seHealth.eligiblePremiumsCents;

  const F = FORM_7206_FIELDS;
  const ownerProfitCents = positive(seHealth.ownerSeProfitCents);
  const ownerHalfSeTaxCents = seHealth.ownerHalfSeTaxCents;
  const seRet = federal.individualBreaks?.seRetirement;
  const ownerSeRetirementCents = seRet && seRet.owner === seHealth.owner ? seRet.deductionCents : 0;
  const line8Cents = positive(sumSafeCents([ownerProfitCents, -ownerHalfSeTaxCents]));
  const line10Cents = positive(sumSafeCents([line8Cents, -ownerSeRetirementCents]));

  out.amount(F.line1HealthInsurancePaid, premiumsCents);
  out.amount(F.line3TotalPremiums, premiumsCents);
  out.amount(F.line4NetProfit, ownerProfitCents);
  out.amount(F.line5AllNetProfits, ownerProfitCents);
  out.note(F.line6Ratio, ownerProfitCents > 0 ? "1.0000" : "0.0000");
  out.nonZero(F.line7HalfSeTax, ownerHalfSeTaxCents);
  out.amount(F.line8ProfitAfterHalfSe, line8Cents);
  out.nonZero(F.line9SeRetirement, ownerSeRetirementCents);
  out.amount(F.line10ProfitLimit, line10Cents);
  out.amount(F.line13NetLimit, line10Cents);
  out.amount(F.line14Deduction, deductionCents);

  if (Math.min(premiumsCents, line10Cents) !== deductionCents) {
    out.diverge(
      divergence(
        "FORM_7206_MISMATCH",
        "Form 7206",
        "line 14 does not equal the self-employed health insurance deduction on Schedule 1, line 17.",
      ),
    );
  }
  return out.done();
}
