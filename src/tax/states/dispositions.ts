import { form8949AdjustmentCents, form8949GainLossCents } from "../core/index.js";
import type { LineMath } from "../core/line-math.js";
import { sumSafeCents } from "../core/money.js";
import type { TaxReturnInput } from "../core/schemas.js";

export function currentYearDispositionGainCents(input: TaxReturnInput, { line }: LineMath): number {
  const lotsCents = sumSafeCents(
    input.capitalLots.map((lot) => form8949GainLossCents(lot.proceedsCents, lot.costBasisCents, form8949AdjustmentCents(lot))),
  );
  return line(
    Math.max(
      0,
      sumSafeCents([
        lotsCents,
        input.form4797Section1231GainCents,
        input.k1ShortTermCapitalGainCents,
        input.k1LongTermCapitalGainCents,
        ...input.form1099Divs.map((form) => form.box2aCapitalGainDistCents),
      ]),
    ),
  );
}
