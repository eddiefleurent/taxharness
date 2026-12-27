import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxReturnInput } from "../../core/schemas.js";
import { scheduleCProfitForOwner } from "../../core/self-employment.js";
import type { FarmProfit } from "../../core/state-types.js";

const BUSINESS_INCOME_CAP: Record<FilingStatus, number> = { single: d(250_000), mfj: d(250_000), hoh: d(250_000), mfs: d(125_000) };

const isJointReturn = (input: TaxReturnInput): boolean => input.filingStatus === "mfj" && !input.qualifyingSurvivingSpouse;

const ohScheduleEBusinessCents = (input: TaxReturnInput, math: LineMath): number => math.line(input.ohioScheduleEBusinessCents ?? 0);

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
    owner === "primary" ? ohScheduleEBusinessCents(input, math) : 0,
  ]);
}

export interface OhBusinessIncome {
  readonly scheduleCCents: number;
  readonly scheduleECents: number;
  readonly scheduleFCents: number;
  readonly totalCents: number;
  readonly deductibleBaseCents: number;
  readonly capCents: number;
  readonly deductionCents: number;
  readonly excessCents: number;
}

export function ohBusinessIncome(
  input: TaxReturnInput,
  farmProfit: FarmProfit | undefined,
  federalAgiCents: number,
  math: LineMath,
): OhBusinessIncome {
  const totalCents = sumSafeCents([
    ohOwnerBusinessIncomeCents(input, farmProfit, "primary", math),
    ohOwnerBusinessIncomeCents(input, farmProfit, "spouse", math),
  ]);
  const joint = isJointReturn(input);
  const scheduleCCents = sumSafeCents([scheduleCProfitForOwner(input, "primary", joint), scheduleCProfitForOwner(input, "spouse", joint)]);
  const scheduleECents = ohScheduleEBusinessCents(input, math);
  const deductibleBaseCents = Math.max(0, Math.min(totalCents, federalAgiCents));
  const capCents = BUSINESS_INCOME_CAP[input.filingStatus];
  const deductionCents = Math.min(deductibleBaseCents, capCents);
  return {
    scheduleCCents,
    scheduleECents,
    scheduleFCents: sumSafeCents([totalCents, -scheduleCCents, -scheduleECents]),
    totalCents,
    deductibleBaseCents,
    capCents,
    deductionCents,
    excessCents: sumSafeCents([deductibleBaseCents, -deductionCents]),
  };
}

export function ohApportionedIncomeCents(
  sourceIncomeCents: number,
  apportionedBusinessCents: number,
  businessDeductionCents: number,
): number {
  const taxableApportionedBusinessCents =
    apportionedBusinessCents <= 0
      ? apportionedBusinessCents
      : Math.max(0, sumSafeCents([apportionedBusinessCents, -businessDeductionCents]));
  return Math.max(0, sumSafeCents([sourceIncomeCents, -apportionedBusinessCents, taxableApportionedBusinessCents]));
}
