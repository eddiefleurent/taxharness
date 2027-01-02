import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import type { FilingStatus } from "../../core/schemas.js";

const ME_PRINTED_BASES = { single: [1_589, 4_117], mfs: [1_589, 4_117], hoh: [2_384, 6_178], mfj: [3_181, 8_237] } as const;

export function mePrintedTax2026Cents(
  taxableCents: number,
  status: FilingStatus,
  [firstDollars, secondDollars]: readonly [number, number],
  surchargeExcessCents: number,
  math: LineMath,
): number {
  const first = d(firstDollars);
  const second = d(secondDollars);
  const [secondBase, thirdBase] = ME_PRINTED_BASES[status];
  const [base, floor, rate] =
    taxableCents >= second ? [d(thirdBase), second, 715n] : taxableCents >= first ? [d(secondBase), first, 675n] : [0, 0, 580n];
  return math.roundRational(BigInt(base) * 10_000n + BigInt(taxableCents - floor) * rate + BigInt(surchargeExcessCents) * 200n, 10_000n);
}
