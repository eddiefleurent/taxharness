import { calculateForm8863 } from "../../src/tax/core/form-8863.ts";
import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";

function assertEq(actual, expected, label) {
  if (actual !== expected) {
    throw new RangeError(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function form8863Checks() {
  const math = makeLineMath("cents");
  const p25 = taxParamsFor(2025, "single");
  const edu = calculateForm8863(
    {
      students: [{ id: "s1", creditType: "aotc", qualifiedExpensesCents: 500_000, meetsAotcEligibility: true }],
      underAge24KiddieTaxIneligible: false,
    },
    p25,
    5_000_000,
    1_000_000,
    math,
  );
  assertEq(edu.result.tentativeAotcCents, 250_000, "f8863 AOTC second tier cap 200k");
}

export function runAstMutationChecks10() {
  form8863Checks();
}
