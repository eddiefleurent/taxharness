import {
  addR,
  clampUnit,
  cmpR,
  divR,
  maxR,
  minR,
  mulR,
  ONE,
  resolveRatio,
  roundRatioToFourDecimals,
  roundStateRatio,
  subR,
  truncateStateRatio,
} from "../../src/tax/states/apportionment-ratio.ts";

export function evalStateApportionmentRatioRow(vector) {
  if (vector.zeroDenominator) {
    const { num, den } = clampUnit({ num: 0n, den: 0n });
    return [Number(num), Number(den)];
  }
  if (vector.a) {
    const rational = ([num, den]) => ({ num: BigInt(num), den: BigInt(den) });
    const pair = ({ num, den }) => [Number(num), Number(den)];
    const a = rational(vector.a);
    const b = rational(vector.b);
    return {
      add: pair(addR(a, b)), sub: pair(subR(a, b)), mul: pair(mulR(a, b)), div: pair(divR(a, b)),
      cmp: cmpR(a, b), minimum: pair(minR(a, b)), maximum: pair(maxR(a, b)), clamp: pair(clampUnit(a)), canonicalOne: clampUnit(a) === ONE,
      rounded: pair(roundRatioToFourDecimals(a)), custom: pair(roundStateRatio(clampUnit(a), 100n)), truncated: pair(truncateStateRatio(a, 10_000n)),
    };
  }
  const entry = {
    stateSourceFederalAgiCents: vector.federalSource,
    state: vector.state,
    residency: vector.residency,
    ...(vector.explicitRatio !== null ? { apportionmentRatio: vector.explicitRatio } : {}),
    ...(vector.source !== null ? { stateSourceIncomeCents: vector.source } : {}),
  };
  const federal = { agiCents: vector.denominator };
  const base = {
    apportionment: {
      worldwideIncomeCents: () => vector.denominator,
      allowsAboveOne: vector.allowsAboveOne,
      ...(vector.scale !== null ? { ratioScale: BigInt(vector.scale) } : {}),
    },
  };
  const actual = resolveRatio(entry, federal, vector.noBase ? undefined : base);
  return actual ? { hasResult: 1, num: Number(actual.num), den: Number(actual.den) } : { hasResult: 0, num: 0, den: 1 };
}

if (import.meta.main) {
  const { rows } = await Bun.stdin.json();
  console.log(JSON.stringify(rows.map(({ vector }) => evalStateApportionmentRatioRow(vector))));
}
