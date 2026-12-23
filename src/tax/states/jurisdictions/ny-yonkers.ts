import type { LineMath } from "../../core/line-math.js";
import type { TaxReturnInput } from "../../core/schemas.js";

export function allocateYonkersIncome(input: TaxReturnInput, math: LineMath, net: number): number {
  const bps = input.nyLocalResidency?.yonkersIncomePercentageBps;
  return bps === undefined
    ? math.applyRationalRate(net, BigInt(input.nyLocalResidency?.yonkersMonthsResident ?? 12), 12n)
    : math.applyRationalRate(net, BigInt(bps), 10_000n);
}
