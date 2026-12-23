import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { divergence, type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const p2 = (path: string) => `topmostSubform[0].Page2[0].${path}`;

export const FORM_8801_FIELDS = {
  line16PriorYearAmt: p2("f2_1[0]"),
  line17ExclusionAmt: p2("f2_2[0]"),
  line18NetPriorAmt: p2("f2_3[0]"),
  line19PriorCarryforward: p2("f2_4[0]"),
  line20UnallowedEvCredit: p2("f2_5[0]"),
  line21AvailableCredit: p2("f2_6[0]"),
  line22RegularTaxMinusCredits: p2("f2_7[0]"),
  line23TentativeMinimumTax: p2("f2_8[0]"),
  line24CreditLimit: p2("f2_9[0]"),
  line25MinimumTaxCredit: p2("f2_10[0]"),
  line26CarryforwardOut: p2("f2_11[0]"),
} as const;

export function form8801Triggered(_input: TaxReturnInput, result: TaxCalculationResult): boolean {
  const f = result.federal;
  return (
    (f.form6251?.priorYearAmtCreditAvailableCents ?? 0) > 0 || f.priorYearAmtCreditUsedCents > 0 || f.amtCreditCarryforwardOutCents > 0
  );
}

export function mapForm8801Fields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const { federal } = result;
  const out = supportingFieldWriter(federal.roundingMode);
  if (!form8801Triggered(input, result) || !federal.form6251) return out.done();

  const f6251 = federal.form6251;
  const availableCents = f6251.priorYearAmtCreditAvailableCents;
  const netRegularTaxCents = Math.max(0, f6251.form8801NetRegularTaxCents ?? 0);
  const tmtCents = f6251.tentativeMinimumTaxCents;
  const line24LimitCents = Math.max(0, sumSafeCents([netRegularTaxCents, -tmtCents]));
  const line25CreditCents = Math.min(availableCents, line24LimitCents);
  const line26CarryforwardCents = sumSafeCents([availableCents, -line25CreditCents]);

  const F = FORM_8801_FIELDS;
  const priorYear = input.taxYear - 1;
  out.amount(F.line19PriorCarryforward, availableCents);
  out.amount(F.line21AvailableCredit, availableCents);
  out.amount(F.line22RegularTaxMinusCredits, netRegularTaxCents);
  out.amount(F.line23TentativeMinimumTax, tmtCents);
  out.amount(F.line24CreditLimit, line24LimitCents);
  out.amount(F.line25MinimumTaxCredit, line25CreditCents);
  out.amount(F.line26CarryforwardOut, line26CarryforwardCents);

  out.step({
    code: "FORM_8801_PRIOR_YEAR_PART_I",
    message: `Form 8801: if any portion of the prior-year minimum tax credit came from ${priorYear} AMT rather than a prior Form 8801 carryforward, complete Part I (lines 1–15) and Part II (lines 16–18) from your ${priorYear} Form 6251.`,
  });

  if (line25CreditCents !== federal.priorYearAmtCreditUsedCents || line26CarryforwardCents !== federal.amtCreditCarryforwardOutCents) {
    out.diverge(
      divergence("FORM_8801_MISMATCH", "Form 8801", "line 25 does not equal the prior-year minimum tax credit on Schedule 3, line 6b."),
    );
  }
  return out.done();
}
