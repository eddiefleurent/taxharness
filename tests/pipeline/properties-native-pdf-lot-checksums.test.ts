import { describe, expect, it } from "vitest";
import { verifyLotRowChecksums } from "../../src/ai/native-pdf/native-pdf-verifier.js";
import { runProperty } from "../helpers/property-harness.js";

describe("verifyLotRowChecksums Form 8949 adjustment semantics", () => {
  it("accepts exact code B, code BW, code B + wash, uncoded wash duplicate, and code W lots while flagging mismatches", () => {
    runProperty({
      name: "form 8949 adjusted lot row checksums",
      runs: 40,
      baseSeed: 91982,
      generate: (rng) => ({
        proceeds: rng.int(10_000, 100_000),
        basis: rng.int(10_000, 100_000),
        basisAdj: rng.int(100, 20_000) * (rng.bool() ? -1 : 1),
        wash: rng.int(100, 5_000),
        mismatch: rng.int(1, 500),
      }),
      check: ({ proceeds, basis, basisAdj, wash, mismatch }) => {
        const passingRows = [
          {
            proceedsCents: proceeds,
            costBasisCents: basis,
            adjustmentCode: "B",
            adjustmentCents: basisAdj,
            gainLossCents: proceeds - basis + basisAdj,
          },
          {
            proceedsCents: proceeds,
            costBasisCents: basis,
            washSaleDisallowedCents: wash,
            adjustmentCode: "BW",
            adjustmentCents: basisAdj + wash,
            gainLossCents: proceeds - basis + basisAdj + wash,
          },
          {
            proceedsCents: proceeds,
            costBasisCents: basis,
            washSaleDisallowedCents: wash,
            adjustmentCode: "B",
            adjustmentCents: basisAdj,
            gainLossCents: proceeds - basis + basisAdj + wash,
          },
          {
            proceedsCents: proceeds,
            costBasisCents: basis,
            washSaleDisallowedCents: wash,
            adjustmentCents: wash,
            gainLossCents: proceeds - basis + wash,
          },
          {
            proceedsCents: basis + 2_000,
            costBasisCents: basis,
            washSaleDisallowedCents: wash + 500,
            adjustmentCode: "W",
            adjustmentCents: wash,
            gainLossCents: 2_000 + wash,
          },
          { proceedsCents: proceeds, costBasisCents: basis, adjustmentCode: "W", adjustmentCents: -wash, gainLossCents: proceeds - basis },
        ];
        expect(verifyLotRowChecksums(passingRows)).toEqual({ failingIndices: [], checkedCount: passingRows.length, allRowsChecked: true });
        const failingRows = [
          {
            proceedsCents: proceeds,
            costBasisCents: basis,
            adjustmentCode: "B",
            adjustmentCents: basisAdj,
            gainLossCents: proceeds - basis + basisAdj + mismatch,
          },
          {
            proceedsCents: proceeds,
            costBasisCents: basis,
            washSaleDisallowedCents: wash,
            adjustmentCode: "BW",
            adjustmentCents: basisAdj + wash,
            gainLossCents: proceeds - basis + basisAdj + wash + wash,
          },
          {
            proceedsCents: proceeds,
            costBasisCents: basis,
            washSaleDisallowedCents: wash,
            adjustmentCents: wash,
            gainLossCents: proceeds - basis + wash + wash,
          },
          {
            proceedsCents: proceeds,
            costBasisCents: basis,
            adjustmentCode: "W",
            adjustmentCents: wash,
            gainLossCents: proceeds - basis + wash + mismatch,
          },
        ];
        expect(verifyLotRowChecksums(failingRows)).toEqual({
          failingIndices: [0, 1, 2, 3],
          checkedCount: failingRows.length,
          allRowsChecked: true,
        });
      },
    });
  });
});
