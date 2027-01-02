import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { evaluateEducationAndEicCredits, evaluateForm8962Credits } from "../../src/tax/household-credits.ts";

export function evalHouseholdCreditsRow(c) {
  const input = TaxReturnInputSchema.parse({
    taxYear: c.year,
    filingStatus: c.status,
    roundingMode: c.mode,
    ...(c.input ?? {}),
  });
  const params = taxParamsFor(c.year, c.status);
  const math = makeLineMath(c.mode);
  if (c.kind === "ptc") {
    const out = evaluateForm8962Credits(input, params, c.adj, c.taxExemptInterestCents, math);
    return {
      hasForm8962: out.form8962 !== undefined,
      householdIncomeCents: out.form8962?.householdIncomeCents ?? null,
      netPremiumTaxCreditCents: out.netPremiumTaxCreditCents,
      excessAptcRepaymentCents: out.excessAptcRepaymentCents,
      warningCodes: out.warnings.map((w) => w.code),
      warningHasRepay: out.warnings.some((w) => w.message.includes("repay any excess APTC")),
    };
  }
  if (c.kind === "edAndEic") {
    const out = evaluateEducationAndEicCredits(input, params, c.taxAfterCareCreditCents, c.ctx, math);
    return {
      hasForm8863: out.form8863 !== undefined,
      edMagiCents: out.form8863?.magiCents ?? null,
      edSection911Cents: out.form8863?.section911AddBackCents ?? null,
      educationNonrefundableCreditCents: out.educationNonrefundableCreditCents,
      educationRefundableCreditCents: out.educationRefundableCreditCents,
      hasEic: out.earnedIncomeCredit !== undefined,
      eicCreditCents: out.earnedIncomeCreditCents,
      eicEffectiveEarnedIncomeCents: out.earnedIncomeCredit?.effectiveEarnedIncomeCents ?? null,
      eicDisqualReason: out.earnedIncomeCredit?.disqualifiedReason ?? null,
      warningCodes: out.warnings.map((w) => w.code),
    };
  }
  return { unknownKind: c.kind };
}

if (import.meta.main) console.log(JSON.stringify((await Bun.stdin.json()).map(evalHouseholdCreditsRow)));
