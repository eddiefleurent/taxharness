import { roundToWholeDollarsCents, sumSafeCents } from "./core/money.js";
import type { Federal1040Result } from "./results.js";

export function form1040Line1aCents(f: Federal1040Result): number {
  return sumSafeCents([
    f.wagesCents,
    -(f.form2441?.taxableEmployerBenefitsCents ?? 0),
    -(f.form4137?.unreportedTipsIncomeCents ?? 0),
    -(f.form8919?.totalWagesCents ?? 0),
    -(f.electiveDeferrals?.totalTaxableExcessAddBackCents ?? 0),
    -(f.clergyTax?.taxableExcessHousingAllowanceCents ?? 0),
  ]);
}

export function form1040Line38PenaltyCents(f: Federal1040Result): number {
  return f.form2210?.letIrsCalculatePenalty === true ? 0 : Math.max(0, f.form2210?.estimatedPenaltyCents ?? 0);
}

export function form1040NetBalanceCents(f: Federal1040Result): number {
  return sumSafeCents([f.refundOrOwedCents, -form1040Line38PenaltyCents(f)]);
}

export type Form1040BalanceLines = {
  balanceCents: number;
  overpaymentCents: number;
  refundCents: number;
  owedCents: number;
  penaltyCents: number;
};

export function form1040BalanceLines(
  f: Federal1040Result,
  letIrsCalculatePenalty = f.form2210?.letIrsCalculatePenalty === true,
): Form1040BalanceLines {
  const whole = (cents: number) => (f.roundingMode === "wholeDollar" ? roundToWholeDollarsCents(cents) : cents);
  const balanceCents = sumSafeCents([whole(f.totalPaymentsCents), -whole(f.totalTaxCents)]);
  const estimatedCents = f.form2210?.estimatedPenaltyCents ?? 0;
  const penaltyCents = estimatedCents > 0 && !letIrsCalculatePenalty ? whole(estimatedCents) : 0;
  const overpaymentCents = Math.max(0, balanceCents);
  return {
    balanceCents,
    overpaymentCents,
    refundCents: Math.max(0, sumSafeCents([overpaymentCents, -penaltyCents])),
    owedCents: Math.max(0, sumSafeCents([penaltyCents, -balanceCents])),
    penaltyCents,
  };
}
