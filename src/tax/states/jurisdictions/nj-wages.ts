import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import { normalizeBox12Code, type TaxReturnInput, type W2 } from "../../core/schemas.js";
import type { StateFederalContext } from "../types.js";

const NJ_TAXABLE_BOX12_CODES = new Set(["E", "F", "G", "S", "W"]);

export function njW2WagesCents(w2: W2): number {
  if (w2.state.trim().toUpperCase() === "NJ" && w2.box16StateWagesCents > 0) {
    return w2.box16StateWagesCents;
  }
  const taxableAddbacksCents = sumSafeCents(
    (w2.box12 ?? []).filter((entry) => NJ_TAXABLE_BOX12_CODES.has(normalizeBox12Code(entry.code))).map((entry) => entry.amountCents),
  );
  return sumSafeCents([w2.box1WagesCents, taxableAddbacksCents]);
}

export function njWagesCents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): number {
  if (input.w2s.length === 0) {
    return math.line(federal.wagesCents);
  }
  const federalBox1Cents = math.line(sumSafeCents(input.w2s.map((w2) => w2.box1WagesCents)));
  const nonW2FederalWagesCents = Math.max(0, sumSafeCents([federal.wagesCents, -federalBox1Cents]));
  const njW2TotalCents = math.line(sumSafeCents(input.w2s.map(njW2WagesCents)));
  return sumSafeCents([njW2TotalCents, nonW2FederalWagesCents]);
}
