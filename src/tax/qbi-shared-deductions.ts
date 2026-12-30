import type { LineMath } from "./core/line-math.js";
import { expectDefined, sumSafeCents } from "./core/money.js";
import type { QbiTradeInput } from "./core/schemas.js";
import { zip } from "./core/zip.js";
import type { QbiInputs } from "./qbi-inputs.js";

function allocatePool(
  totalCents: number,
  eligible: readonly boolean[],
  qbiByTrade: readonly number[],
  unitCents: number,
  tieKeys: readonly string[],
): number[] {
  if (!eligible.some(Boolean)) return qbiByTrade.map(() => 0);
  const positive = qbiByTrade.map((qbi, index) => (eligible[index] ? Math.max(0, qbi) : 0));
  const weights = positive.some((weight) => weight > 0) ? positive : eligible.map((isEligible) => (isEligible ? 1 : 0));
  return allocateCentsByBigIntWeights(totalCents, weights, unitCents, tieKeys);
}

function compareTieKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function allocateCentsByBigIntWeights(
  totalCents: number,
  weights: readonly number[],
  unitCents = 1,
  tieKeys: readonly string[] = [],
): number[] {
  if (!Number.isSafeInteger(totalCents) || totalCents < 0) throw new RangeError(`Expected nonnegative safe cents, received ${totalCents}`);
  if (!Number.isSafeInteger(unitCents) || unitCents <= 0) throw new RangeError(`Expected positive safe unit, received ${unitCents}`);
  for (const weight of weights) {
    if (!Number.isSafeInteger(weight) || weight < 0) throw new RangeError(`Expected nonnegative safe weight, received ${weight}`);
  }
  const totalWeight = weights.reduce((acc, weight) => acc + BigInt(weight), 0n);
  if (totalCents === 0 || totalWeight === 0n) return weights.map(() => 0);
  const unit = BigInt(totalCents % unitCents === 0 ? unitCents : 1);
  const totalUnits = BigInt(totalCents) / unit;
  const quotas = weights.map((weight) => totalUnits * BigInt(weight));
  const units = quotas.map((quota) => quota / totalWeight);
  const leftover = Number(totalUnits - units.reduce((acc, share) => acc + share, 0n));
  const order = weights
    .map((weight, index) => ({ index, weight, remainder: expectDefined(quotas[index]) % totalWeight, key: tieKeys[index] ?? "" }))
    .filter(({ weight }) => weight > 0)
    .sort(
      (a, b) => (a.remainder === b.remainder ? 0 : a.remainder > b.remainder ? -1 : 1) || compareTieKeys(a.key, b.key) || a.index - b.index,
    );
  for (const { index } of order.slice(0, leftover)) units[index] = expectDefined(units[index]) + 1n;
  return units.map((share) => Number(share * unit));
}

export function tradeTieKey(trade: QbiTradeInput): string {
  return [
    trade.id ?? "",
    trade.name ?? "",
    trade.qbiCents,
    trade.w2WagesCents,
    trade.ubiaCents,
    trade.isSstb ? 1 : 0,
    trade.materialParticipation ? 1 : 0,
  ].join("\u0000");
}

interface SharedSePool {
  cents: number;
  eligible: boolean[];
}

function sharedSePools(trades: readonly QbiTradeInput[], q: QbiInputs, { line }: LineMath): SharedSePool[] {
  const sharing = (owner: QbiTradeInput["seOwner"]) =>
    trades.map((trade) => trade.sharesSeDeductions === true && (trade.seOwner === undefined || trade.seOwner === owner));
  const retirement = q.businessDeductions ?? [
    { id: q.seRetirementBusinessId, owner: q.seRetirementOwner, deductionCents: q.seRetirementDeductionCents ?? 0 },
  ];
  const pools: SharedSePool[] = [
    {
      cents: line(Math.max(0, q.deductibleHalfSeTaxCents)),
      eligible: trades.map((trade) => trade.sharesSeDeductions === true && trade.sharesHalfSeTax !== false),
    },
    ...retirement.map(({ id, owner, deductionCents }) => {
      const matches = id ? trades.map((trade) => trade.sourceId === id || trade.id === id) : undefined;
      return { cents: line(Math.max(0, deductionCents)), eligible: matches?.some(Boolean) ? matches : sharing(owner) };
    }),
    { cents: line(Math.max(0, q.seHealthInsuranceDeductionCents ?? 0)), eligible: sharing(q.seHealthInsuranceOwner) },
  ];
  const merged: SharedSePool[] = [];
  for (const pool of pools) {
    const match = merged.find(({ eligible }) => eligible.every((flag, index) => flag === pool.eligible[index]));
    if (match) match.cents = sumSafeCents([match.cents, pool.cents]);
    else merged.push(pool);
  }
  return merged;
}

export function allocateSharedSeDeductions(trades: readonly QbiTradeInput[], q: QbiInputs, math: LineMath): number[] {
  const baseQbi = trades.map((trade) => math.line(trade.qbiCents));
  const unitCents = math.wholeDollar ? 100 : 1;
  const tieKeys = trades.map(tradeTieKey);
  return sharedSePools(trades, q, math).reduce(
    (shares, { cents, eligible }) => {
      const remaining = zip(baseQbi, shares).map(([qbi, share]) => sumSafeCents([qbi, -share]));
      const poolShares = allocatePool(cents, eligible, remaining, unitCents, tieKeys);
      return zip(shares, poolShares).map(([share, poolShare]) => sumSafeCents([share, poolShare]));
    },
    trades.map(() => 0),
  );
}
