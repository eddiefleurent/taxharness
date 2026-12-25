import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import {
  applyMillionths,
  computeBracketTaxCents,
  computeFlatTaxCents,
  computeScheduledTaxCents,
  federalSaltCapCents,
  scaledBrackets,
} from "../../src/tax/states/brackets.ts";

const { rows } = await Bun.stdin.json();
let checked = 0;

for (const { vector, expected } of rows) {
  const brackets = [
    { upToCents: vector.e1, rateMillionths: vector.r1 },
    { upToCents: vector.e2, rateMillionths: vector.r2 },
    { upToCents: Number.POSITIVE_INFINITY, rateMillionths: vector.r3 },
  ];
  const bands = [
    { upToCents: vector.e1, rateMillionths: vector.r1, baseTaxCents: vector.b1 },
    { upToCents: vector.e2, rateMillionths: vector.r2, baseTaxCents: vector.b2 },
    { upToCents: Number.POSITIVE_INFINITY, rateMillionths: vector.r3, baseTaxCents: vector.b3 },
  ];
  const scaled = scaledBrackets(brackets, vector.scaleNum, vector.scaleDen);
  const actual = {
    bracketTaxCents: computeBracketTaxCents(vector.income, brackets, vector.mode),
    scheduledTaxCents: computeScheduledTaxCents(vector.income, bands),
    scaledEdge1: scaled[0]?.upToCents,
    scaledEdge2: scaled[1]?.upToCents,
  };
  if (vector.mode === "cents" || vector.mode === "wholeDollar") {
    actual.flatTaxCents = computeFlatTaxCents(vector.income, vector.r1, vector.mode);
    actual.appliedMillionths = applyMillionths(vector.income, vector.r1, makeLineMath(vector.mode));
  }
  if (scaled[2]?.upToCents !== Number.POSITIVE_INFINITY) {
    throw new Error(`State brackets scaled top edge not Infinity for ${JSON.stringify(vector)}`);
  }
  for (const [key, value] of Object.entries(expected)) {
    if (actual[key] !== value) {
      throw new Error(`State brackets ${JSON.stringify(vector)}: ${key} got ${actual[key]}, expected ${value}`);
    }
  }
  checked++;
}

const saltCapParsed = TaxReturnInputSchema.parse({
  taxYear: 2025,
  filingStatus: "single",
  roundingMode: "cents",
  federalDependentCredits: { dependents: [], puertoRicoExcludedIncomeCents: 5_000_000 },
  scheduleA: { stateAndLocalTaxesCents: 4_000_000 },
});
const saltCapActual = federalSaltCapCents(saltCapParsed, 50_000_000, makeLineMath("cents"));
if (saltCapActual !== 2_500_000) {
  throw new Error(`federalSaltCapCents territory MAGI mismatch: got ${saltCapActual}, expected 2500000`);
}

console.log(checked);
