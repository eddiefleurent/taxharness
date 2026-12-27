import {
  allocateProportionally,
  allocateProportionallyExact,
  allocateWholeDollarsCents,
  expectDefined,
  formatUsd,
  mulRateHalfUp,
  rateToRational,
  roundRationalHalfUpToCents,
  roundRationalToWholeDollarsCents,
  roundToWholeDollarsCents,
  sumSafeCents,
} from "../../src/tax/core/money.ts";

const ROW_STEP_BUDGET = 20_000;
const ROUND = { cents: roundRationalHalfUpToCents, wholeDollar: roundRationalToWholeDollarsCents };

function underStepBudget(evaluate) {
  const isSafeInteger = Number.isSafeInteger;
  const iterate = Array.prototype[Symbol.iterator];
  let steps = 0;
  const spend = () => {
    steps += 1;
    if (steps > ROW_STEP_BUDGET) throw new RangeError("replay row exceeded its step budget without converging");
  };
  Number.isSafeInteger = (value) => {
    spend();
    return isSafeInteger(value);
  };
  Array.prototype[Symbol.iterator] = function bounded() {
    spend();
    return iterate.call(this);
  };
  try {
    return evaluate();
  } finally {
    Number.isSafeInteger = isSafeInteger;
    Array.prototype[Symbol.iterator] = iterate;
  }
}

function rational(text) {
  const { num, den } = rateToRational(Number(text));
  return { num: String(num), den: String(den) };
}

const signed = (value) => ({ value, negativeZero: Object.is(value, -0) });

function lookup({ amounts, index }) {
  try {
    return expectDefined(amounts[index]);
  } catch (error) {
    return error instanceof RangeError ? "missing" : String(error);
  }
}

const KINDS = {
  lookup,
  sum: (c) => sumSafeCents(c.amounts),
  rate: (c) => rational(c.rate),
  round: (c) => signed(ROUND[c.mode](BigInt(c.num), BigInt(c.den))),
  wholeDollars: (c) => signed(roundToWholeDollarsCents(c.cents)),
  product: (c) => signed(mulRateHalfUp(c.cents, c.num, c.den)),
  usd: (c) => formatUsd(c.cents),
  proportional: (c) => allocateProportionally(c.total, c.weights, ROUND[c.mode]),
  proportionalExact: (c) => allocateProportionallyExact(c.total, c.weights, ROUND[c.mode]),
  dollarLines: (c) => allocateWholeDollarsCents(c.amounts, c.total),
};

export function run(c) {
  return underStepBudget(() => KINDS[c.kind](c));
}
