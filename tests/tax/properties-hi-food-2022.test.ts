import { expect, it } from "vitest";
import { calculateReturn } from "../../src/tax/engine.js";

const n311 = [
  [0, 110, 110],
  [5_000, 100, 100],
  [10_000, 85, 85],
  [15_000, 70, 70],
  [20_000, 55, 55],
  [30_000, 0, 45],
  [40_000, 0, 35],
  [50_000, 0, 0],
] as const;

for (const roundingMode of ["cents", "wholeDollar"] as const) {
  it(`matches both 2022 Hawaii N-311 tables across each income band in ${roundingMode}`, () => {
    for (const [index, [start, single, other]] of n311.entries()) {
      const end = n311[index + 1]?.[0] ?? 60_000;
      for (const wages of [start * 100, (start + end) * 50, end * 100 - (roundingMode === "cents" ? 1 : 100)]) {
        for (const filingStatus of ["single", "mfj", "mfs", "hoh"] as const) {
          const result = calculateReturn({
            taxYear: 2022,
            state: "HI",
            filingStatus,
            roundingMode,
            w2s: [{ id: "w", employer: "Synthetic", owner: "primary", box1WagesCents: wages, box2FedWithheldCents: 0 }],
          });
          const expected = filingStatus === "single" ? single : filingStatus === "mfj" ? other * 2 : other;
          expect(result.state.lines.find((line) => line.line === "FE")?.amountCents).toBe(expected * 100);
        }
      }
    }
  });
}
