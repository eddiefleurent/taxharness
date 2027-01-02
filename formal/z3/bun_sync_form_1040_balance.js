import {
  form1040BalanceLines,
  form1040Line1aCents,
  form1040Line38PenaltyCents,
  form1040NetBalanceCents,
} from "../../src/tax/form-1040-balance.ts";

export function evalForm1040BalanceRow(c) {
  if (c.kind === "line1a") {
    const f = {
      wagesCents: c.wages,
      ...(c.f2441 !== null ? { form2441: { taxableEmployerBenefitsCents: c.f2441 } } : {}),
      ...(c.f4137 !== null ? { form4137: { unreportedTipsIncomeCents: c.f4137 } } : {}),
      ...(c.f8919 !== null ? { form8919: { totalWagesCents: c.f8919 } } : {}),
      ...(c.ed !== null ? { electiveDeferrals: { totalTaxableExcessAddBackCents: c.ed } } : {}),
      ...(c.cl !== null ? { clergyTax: { taxableExcessHousingAllowanceCents: c.cl } } : {}),
    };
    return { line1aCents: form1040Line1aCents(f) };
  }
  if (c.kind === "penaltyAndNet") {
    const f = {
      refundOrOwedCents: c.refundOrOwed,
      ...(c.penalty !== null
        ? { form2210: { estimatedPenaltyCents: c.penalty, letIrsCalculatePenalty: c.letIrs } }
        : {}),
    };
    return {
      penaltyCents: form1040Line38PenaltyCents(f),
      netBalanceCents: form1040NetBalanceCents(f),
    };
  }
  if (c.kind === "balanceLines") {
    const f = {
      roundingMode: c.mode,
      totalPaymentsCents: c.pay,
      totalTaxCents: c.tax,
      ...(c.pen !== null ? { form2210: { estimatedPenaltyCents: c.pen, letIrsCalculatePenalty: c.letIrs } } : {}),
    };
    return c.override === null ? form1040BalanceLines(f) : form1040BalanceLines(f, c.override);
  }
  return { unknownKind: c.kind };
}

if (import.meta.main) console.log(JSON.stringify((await Bun.stdin.json()).map(evalForm1040BalanceRow)));
