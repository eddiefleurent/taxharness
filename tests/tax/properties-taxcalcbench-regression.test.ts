import { expect, it } from "vitest";
import { Baseline, lineReport, regressions } from "../../scripts/eval/taxcalcbench/regression.js";

const id = "ty25-us-001";
const first = { label: "wages", actual: 12345, published: 0, corrected: 12345 };
const second = { label: "refund", actual: 0, published: 0, corrected: 500 };
const prior = Baseline.parse({ [id]: lineReport([first, second]) });

it("rejects offsetting regressions and unavailable values even at an unchanged exact count", () => {
  expect(prior[id]).toEqual({ scored: ["refund", "wages"], exact: ["wages"] });
  for (const actual of [0, undefined, 12344]) {
    const current = lineReport([
      { ...second, actual: 500 },
      { ...first, actual },
    ]);
    expect(regressions(prior, { [id]: current })).toEqual(["ty25-us-001 lost exact match on wages"]);
  }
  expect(regressions(prior, { [id]: lineReport([{ ...second, actual: 500 }, first]) })).toEqual([]);
});

it("rejects missing or extra households and changes in line coverage", () => {
  expect(regressions(prior, {})).toHaveLength(1);
  expect(regressions({}, prior)).toHaveLength(1);
  expect(regressions(prior, { [id]: lineReport([first]) })).toEqual(["ty25-us-001 scored fields changed"]);
  for (const row of [
    { scored: ["a"], exact: ["b"] },
    { scored: ["a", "a"], exact: [] },
    { scored: [], exact: [] },
  ])
    expect(Baseline.safeParse({ [id]: row }).success).toBe(false);
});
