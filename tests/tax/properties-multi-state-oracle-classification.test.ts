import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { pe2025DivergenceReason } from "../../scripts/oracles/divergences-2025.js";
import {
  classifyMultiState,
  generateMultiStateVectors,
  type MultiStateOracleRow,
  oracleCasesFor,
} from "../../scripts/oracles/multi-state.js";

const vectors = generateMultiStateVectors();
const vector = (id: string) => {
  const found = vectors.find((entry) => entry.id === id);
  if (!found) throw new Error(`Missing multi-state vector ${id}`);
  return found;
};

const oracleRows = (...items: MultiStateOracleRow[]) => new Map(items.map((item) => [item.id, item]));

describe("multi-state oracle classification properties", () => {
  it("classifies 2025 DC Form D-40 tax-table deltas within $2.50 as inherited_baseline and rejects larger deltas", () => {
    const dcMover = vector("DC:mfj:mid_year_mover");
    fc.assert(
      fc.property(fc.integer({ min: 101, max: 250 }), fc.boolean(), (absCents, negative) => {
        const signed = (negative ? -absCents : absCents) / 100;
        const expected = 3_110;
        const actual = Math.round((expected + signed) * 100) / 100;
        const reason = pe2025DivergenceReason({
          stratum: { state: "DC", filingStatus: "mfj", taxYear: 2025, profile: "mid_year_mover" },
          taxharness: actual,
          externalOracle: expected,
          externalDelta: signed,
          tolerance: 1,
        });
        expect(reason).toContain("DC Form D-40 Tax Table");
        const result = classifyMultiState(
          dcMover,
          { stateNet: actual, residentNet: 6_050, federalUnchanged: true },
          oracleRows({ id: dcMover.id, resident: 6_050, expected }),
        );
        expect(result.category).toBe("inherited_baseline");
        expect(result.delta).toBe(signed);
      }),
      { numRuns: 40 },
    );

    fc.assert(
      fc.property(fc.integer({ min: 251, max: 5_000 }), fc.boolean(), (absCents, negative) => {
        const signed = (negative ? -absCents : absCents) / 100;
        const expected = 3_110;
        const actual = Math.round((expected + signed) * 100) / 100;
        const reason = pe2025DivergenceReason({
          stratum: { state: "DC", filingStatus: "mfj", taxYear: 2025, profile: "mid_year_mover" },
          taxharness: actual,
          externalOracle: expected,
          externalDelta: signed,
          tolerance: 1,
        });
        expect(reason).toBeUndefined();
        const result = classifyMultiState(
          dcMover,
          { stateNet: actual, residentNet: 6_050, federalUnchanged: true },
          oracleRows({ id: dcMover.id, resident: 6_050, expected }),
        );
        expect(result.category).toBe("unexplained");
      }),
      { numRuns: 40 },
    );
  });

  it("keeps PolicyEngine requests and dollar deltas for AR, KY, MD, and VA resident OSTC scope gaps", () => {
    const states = ["AR", "KY", "MD", "VA"] as const;
    for (const state of states) {
      const home = vector(`${state}:mfj:resident_two_work_states`);
      const cases = oracleCasesFor(home);
      expect(cases.map(({ state: code, ratio }) => [code, ratio])).toEqual([
        [state, 1],
        ["NY", 0.2],
        ["GA", 0.1],
      ]);

      const rows = oracleRows(
        { id: home.id, resident: 5_000, expected: 5_000 },
        { id: `${home.id}>NY`, resident: 0, expected: 1_000 },
        { id: `${home.id}>GA`, resident: 0, expected: 500 },
      );
      const exactMatch = classifyMultiState(home, { stateNet: 3_500, residentNet: 5_000, federalUnchanged: true }, rows);
      expect(exactMatch.category).toBe("match");
      expect(exactMatch.delta).toBe(0);

      const missingReplay = classifyMultiState(home, { stateNet: 3_500, residentNet: 5_000, federalUnchanged: true }, oracleRows());
      expect(missingReplay.category).toBe("scope_gap");
      expect(missingReplay.taxharness).toBe(3_500);
      expect(missingReplay.expected).toBeUndefined();

      fc.assert(
        fc.property(fc.integer({ min: 500, max: 50_000 }), fc.boolean(), (absCents, negative) => {
          const signed = (negative ? -absCents : absCents) / 100;
          const actual = Math.round((3_500 + signed) * 100) / 100;
          const gap = classifyMultiState(home, { stateNet: actual, residentNet: 5_000, federalUnchanged: true }, rows);
          expect(gap.category).toBe("scope_gap");
          expect(gap.taxharness).toBe(actual);
          expect(gap.expected).toBe(3_500);
          expect(gap.delta).toBe(signed);
          expect(gap.reason?.length ?? 0).toBeGreaterThan(20);
          expect(gap.citation.length).toBeGreaterThan(10);
        }),
        { numRuns: 15 },
      );
    }
  });
});
