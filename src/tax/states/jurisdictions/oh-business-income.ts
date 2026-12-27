import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput } from "../../core/schemas.js";
import { scheduleCProfitForOwner } from "../../core/self-employment.js";
import type { FarmProfit } from "../../core/state-types.js";

const isJointReturn = (input: TaxReturnInput): boolean => input.filingStatus === "mfj" && !input.qualifyingSurvivingSpouse;

export function ohOwnerBusinessIncomeCents(
  input: TaxReturnInput,
  farmProfit: FarmProfit | undefined,
  owner: "primary" | "spouse",
  math: LineMath,
): number {
  const joint = isJointReturn(input);
  return sumSafeCents([
    scheduleCProfitForOwner(input, owner, joint),
    farmProfit?.owner === owner ? farmProfit.line34NetFarmProfitCents : 0,
    owner === "primary" ? math.line(input.ohioScheduleEBusinessCents ?? 0) : 0,
  ]);
}

export function ohBusinessIncomeCents(input: TaxReturnInput, farmProfit: FarmProfit | undefined, math: LineMath): number {
  return Math.max(
    0,
    sumSafeCents([
      ohOwnerBusinessIncomeCents(input, farmProfit, "primary", math),
      ohOwnerBusinessIncomeCents(input, farmProfit, "spouse", math),
    ]),
  );
}
