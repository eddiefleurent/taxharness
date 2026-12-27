import {
  addR,
  clampUnit,
  cmpR,
  divR,
  maxR,
  minR,
  mulR,
  resolveRatio,
  roundRatioToFourDecimals,
  roundStateRatio,
  subR,
  truncateStateRatio,
} from "../../src/tax/states/apportionment-ratio.ts";

const { rows } = await Bun.stdin.json();

// Verify exact rational operator identities on concrete rationals.
const a = { num: 3n, den: 8n };
const b = { num: 5n, den: 12n };
const sum = addR(a, b);
const backAdd = subR(sum, b);
if (backAdd.num * a.den !== a.num * backAdd.den) throw new Error("addR/subR inverse mismatch");
const prod = mulR(a, b);
const backMul = divR(prod, b);
if (backMul.num * a.den !== a.num * backMul.den) throw new Error("mulR/divR inverse mismatch");
if (cmpR(a, b) !== -cmpR(b, a) || cmpR(minR(a, b), a) !== 0 || cmpR(maxR(a, b), b) !== 0) {
  throw new Error("cmpR/minR/maxR mismatch");
}
if (clampUnit({ num: -3n, den: 5n }).num !== 0n || clampUnit({ num: 7n, den: 5n }).num !== 1n) {
  throw new Error("clampUnit boundary mismatch");
}
const tie = roundRatioToFourDecimals({ num: 1n, den: 20_000n });
if (tie.num !== 1n || tie.den !== 10_000n) throw new Error(`roundRatioToFourDecimals tie mismatch: ${tie.num}/${tie.den}`);
const custom = roundStateRatio({ num: 3n, den: 8n }, 100n);
if (custom.num !== 38n || custom.den !== 100n) throw new Error(`roundStateRatio mismatch: ${custom.num}/${custom.den}`);

const cut = truncateStateRatio({ num: 6n, den: 7n }, 10_000n);
if (cut.num !== 8_571n || cut.den !== 10_000n) throw new Error(`truncateStateRatio mismatch: ${cut.num}/${cut.den}`);
const whole = truncateStateRatio({ num: 7n, den: 7n }, 100n);
if (whole.num !== 100n || whole.den !== 100n) throw new Error(`truncateStateRatio unit mismatch: ${whole.num}/${whole.den}`);

let checked = 0;
for (const { vector, expected } of rows) {
  const entry = {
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
      calculate: () => {
        throw new Error("not used");
      },
    },
  };
  const actual = resolveRatio(entry, federal, base);
  if (expected.hasResult === 0) {
    if (actual !== undefined) throw new Error(`Expected undefined for ${JSON.stringify(vector)}, got ${actual.num}/${actual.den}`);
  } else {
    if (actual === undefined) throw new Error(`Expected rational for ${JSON.stringify(vector)}, got undefined`);
    // Compare cross-multiplied value (and exact denominator when scaled or edge-cased).
    if (actual.num * BigInt(expected.den) !== BigInt(expected.num) * actual.den) {
      throw new Error(`Value mismatch for ${JSON.stringify(vector)}: got ${actual.num}/${actual.den}, expected ${expected.num}/${expected.den}`);
    }
    if (vector.scale !== null && vector.residency !== "full_year" && !(vector.state === "NY" && vector.denominator <= 0 && (vector.source ?? 0) > 0)) {
      if (actual.den !== BigInt(vector.scale)) {
        throw new Error(`Scale mismatch for ${JSON.stringify(vector)}: got den ${actual.den}, expected ${vector.scale}`);
      }
    }
  }
  checked++;
}

console.log(checked);
