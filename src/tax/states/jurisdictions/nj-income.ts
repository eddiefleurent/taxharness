import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput } from "../../core/schemas.js";
import { resolveStateScheduleAComponents } from "../brackets.js";
import type { StateFederalContext } from "../types.js";

export function njNetProfitsFromBusinessCents(federal: StateFederalContext, scheduleCNetProfitCents: number): number {
  return Math.max(0, sumSafeCents([scheduleCNetProfitCents, federal.farmProfit?.line34NetFarmProfitCents ?? 0]));
}

export function njTaxableOtherIncomeCents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): number {
  const { line } = math;
  const winningsCents = Math.max(0, line(federal.gamblingWinningsCents ?? 0));
  const nettedLossesCents = Math.min(winningsCents, Math.max(0, line(input.scheduleA?.gamblingLossesCents ?? 0)));
  return line(
    Math.max(
      0,
      sumSafeCents([
        federal.otherIncomeCents ?? 0,
        -(federal.taxableStateTaxRefundCents ?? 0),
        -(federal.unemploymentCompensationCents ?? 0),
        -(federal.taxableCanceledDebtCents ?? 0),
        -nettedLossesCents,
      ]),
    ),
  );
}

export interface NjMedicalExpenses {
  unreimbursedCents: number;
  selfEmployedHealthInsuranceCents: number;
}

export function njMedicalExpenses(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): NjMedicalExpenses {
  return {
    unreimbursedCents: Math.max(0, resolveStateScheduleAComponents(input, federal.agiCents, math, federal)?.grossMedicalCents ?? 0),
    selfEmployedHealthInsuranceCents: sumSafeCents([
      federal.primarySeHealthInsuranceDeductionCents ?? 0,
      federal.spouseSeHealthInsuranceDeductionCents ?? 0,
    ]),
  };
}

export function njMedicalDeductionCents(expenses: NjMedicalExpenses, line29Cents: number, math: LineMath): number {
  const floorCents = math.applyRationalRate(Math.max(0, line29Cents), 2n, 100n);
  return sumSafeCents([
    Math.max(0, sumSafeCents([expenses.unreimbursedCents, -floorCents])),
    Math.max(0, expenses.selfEmployedHealthInsuranceCents),
  ]);
}
