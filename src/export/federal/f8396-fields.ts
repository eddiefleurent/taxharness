import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { divergence, positive, type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const p1 = (path: string) => `topmostSubform[0].Page1[0].${path}`;

export const FORM_8396_FIELDS = {
  line1MortgageInterestPaid: p1("f1_7[0]"),
  line2CertificateCreditRatePercent: p1("f1_8[0]"),
  line3CurrentYearCredit: p1("f1_9[0]"),
  line4CarryforwardThreeYearsAgo: p1("f1_10[0]"),
  line5CarryforwardTwoYearsAgo: p1("f1_11[0]"),
  line6CarryforwardOneYearAgo: p1("f1_12[0]"),
  line7TentativeCredit: p1("f1_13[0]"),
  line8TaxLimit: p1("f1_14[0]"),
  line9Credit: p1("f1_15[0]"),
  line10CurrentYearPlusThreeYearsAgo: p1("f1_16[0]"),
  line11TentativeCreditAgain: p1("f1_17[0]"),
  line12LargerOfLine9OrLine10: p1("f1_18[0]"),
  line13RemainingCredit: p1("f1_19[0]"),
  line14CarryforwardOutOneYearAgo: p1("f1_20[0]"),
  line15RemainingAfterLine14: p1("f1_21[0]"),
  line16CarryforwardOutTwoYearsAgo: p1("f1_22[0]"),
  line17CarryforwardOutCurrentYear: p1("f1_23[0]"),
} as const;

export function form8396Triggered(_input: TaxReturnInput, result: TaxCalculationResult): boolean {
  const form = result.federal.individualBreaks?.form8396;
  return (form?.creditCents ?? 0) > 0 || (form?.carryforwardOutCents ?? 0) > 0;
}

export function mapForm8396Fields(_input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const { federal } = result;
  const out = supportingFieldWriter(federal.roundingMode);
  const form = federal.individualBreaks?.form8396;
  if (!form || !form8396Triggered(_input, result)) return out.done();

  const F = FORM_8396_FIELDS;
  out.amount(F.line1MortgageInterestPaid, form.mortgageInterestPaidCents);
  out.note(F.line2CertificateCreditRatePercent, String(form.certificateCreditRatePercent));
  out.amount(F.line3CurrentYearCredit, form.currentYearCreditCents);
  out.nonZero(F.line4CarryforwardThreeYearsAgo, form.carryforwardFromThreeYearsAgoCents);
  out.nonZero(F.line5CarryforwardTwoYearsAgo, form.carryforwardFromTwoYearsAgoCents);
  out.nonZero(F.line6CarryforwardOneYearAgo, form.carryforwardFromOneYearAgoCents);
  out.amount(F.line7TentativeCredit, form.tentativeCreditCents);
  out.amount(F.line8TaxLimit, form.taxLimitCents);
  out.amount(F.line9Credit, form.creditCents);

  if (form.creditCents < form.tentativeCreditCents) {
    const line10Cents = sumSafeCents([form.currentYearCreditCents, form.carryforwardFromThreeYearsAgoCents]);
    const line12Cents = Math.max(form.creditCents, line10Cents);
    const line13Cents = positive(sumSafeCents([form.tentativeCreditCents, -line12Cents]));
    const line15Cents = positive(sumSafeCents([line13Cents, -form.carryforwardOutFromOneYearAgoCents]));
    out.amount(F.line10CurrentYearPlusThreeYearsAgo, line10Cents);
    out.amount(F.line11TentativeCreditAgain, form.tentativeCreditCents);
    out.amount(F.line12LargerOfLine9OrLine10, line12Cents);
    out.amount(F.line13RemainingCredit, line13Cents);
    out.nonZero(F.line14CarryforwardOutOneYearAgo, form.carryforwardOutFromOneYearAgoCents);
    out.amount(F.line15RemainingAfterLine14, line15Cents);
    out.nonZero(F.line16CarryforwardOutTwoYearsAgo, form.carryforwardOutFromTwoYearsAgoCents);
    out.nonZero(F.line17CarryforwardOutCurrentYear, form.carryforwardOutFromCurrentYearCents);
  }

  const carryforwardOutCents = sumSafeCents([
    form.carryforwardOutFromTwoYearsAgoCents,
    form.carryforwardOutFromOneYearAgoCents,
    form.carryforwardOutFromCurrentYearCents,
  ]);
  if (
    form.tentativeCreditCents !== sumSafeCents([form.currentYearCreditCents, form.carryforwardInCents]) ||
    form.creditCents !== Math.min(form.tentativeCreditCents, form.taxLimitCents) ||
    carryforwardOutCents !== form.carryforwardOutCents
  ) {
    out.diverge(
      divergence("FORM_8396_MISMATCH", "Form 8396", "line 9 does not match the mortgage interest credit on Schedule 3, line 6g."),
    );
  }
  return out.done();
}
