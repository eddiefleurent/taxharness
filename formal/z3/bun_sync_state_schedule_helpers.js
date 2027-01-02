import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { ScheduleEPropertyInputSchema } from "../../src/tax/core/schemas-business.ts";
import { currentYearDispositionGainCents } from "../../src/tax/states/dispositions.ts";
import { isMfsMandatoryItemized, resolveStateDeduction } from "../../src/tax/states/mfs-deduction.ts";
import { structuredScheduleEStateAmounts } from "../../src/tax/states/schedule-e-structured.ts";

export function evalStateScheduleHelpersRow(vector) {
  const math = makeLineMath(vector.mode);
  const input = {
    filingStatus: vector.filing,
    spouseItemizes: vector.spouse ?? undefined,
    k1s: vector.k1s?.map(([entityType, nonpassiveIncomeCents, nonpassiveLossCents, section179Cents, passiveIncomeCents, passiveLossCents]) => ({
      entityType,
      nonpassiveIncomeCents,
      nonpassiveLossCents,
      section179Cents,
      passiveIncomeCents,
      passiveLossCents,
    })),
    scheduleEProperties: vector.rentals?.map(([rentsReceivedCents, royaltiesReceivedCents, expensesCents, depreciationCents]) =>
      ScheduleEPropertyInputSchema.parse({ rentsReceivedCents, royaltiesReceivedCents, expensesCents, depreciationCents }),
    ),
    capitalLots: vector.lots.map(([proceedsCents, costBasisCents, adjustmentCents]) => ({
      proceedsCents,
      costBasisCents,
      adjustmentCents,
      washSaleDisallowedCents: 0,
    })),
    form4797Section1231GainCents: vector.gains[0],
    k1ShortTermCapitalGainCents: vector.gains[1],
    k1LongTermCapitalGainCents: vector.gains[2],
    form1099Divs: vector.dividends.map((box2aCapitalGainDistCents) => ({ box2aCapitalGainDistCents })),
  };
  return {
    schedule: structuredScheduleEStateAmounts(input, math),
    mandatory: isMfsMandatoryItemized(input),
    deduction: resolveStateDeduction(input, vector.standard, vector.itemized),
    gain: currentYearDispositionGainCents(input, math),
  };
}

if (import.meta.main) {
  const { rows } = await Bun.stdin.json();
  console.log(JSON.stringify(rows.map(({ vector }) => evalStateScheduleHelpersRow(vector))));
}
