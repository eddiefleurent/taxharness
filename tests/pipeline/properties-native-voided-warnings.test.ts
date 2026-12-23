import * as fc from "fast-check";
import { expect, it } from "vitest";
import { NativePageExtractionSchema, normalizePageToCents, verifyLotRowChecksums } from "../../src/ai/index.js";
import { collectNativePageWarnings } from "../../src/pipeline/native-pdf/native-page-warnings.js";

const envelope = { pageKind: "tax_form", taxYear: 2025, legibility: "clear" };

it("ignores voided native rows in page warnings and lot checksum verification", () => {
  fc.assert(
    fc.property(fc.integer({ min: 1, max: 50_000 }), (mismatch) => {
      const { page } = normalizePageToCents(
        NativePageExtractionSchema.parse({
          ...envelope,
          w2s: [
            {
              voided: true,
              box1Wages: "100.00",
              box2FedWithheld: "50.00",
              states: [
                { box15State: "CA", box17StateWithheld: "1.00" },
                { box15State: "NY", box17StateWithheld: "2.00" },
              ],
              locals: [{ box20LocalityName: "Philadelphia", box19LocalWithheld: "1.00" }],
              box14Items: [{ code: "125", amount: "50.00" }],
            },
          ],
          form1099Ints: [
            {
              voided: true,
              box1Interest: "10.00",
              state: "CA",
              box8StateWithheld: "1.00",
              states: [
                { state: "CA", stateTaxWithheld: "1.00" },
                { state: "NY", stateTaxWithheld: "2.00" },
              ],
            },
          ],
          capitalLots: [
            {
              voided: true,
              source: "1099-b",
              description: "Voided lot",
              term: "short",
              proceeds: "100.00",
              basis: "50.00",
              gainLoss: `${(mismatch / 100).toFixed(2)}`,
            },
          ],
        }),
      );
      expect(collectNativePageWarnings(page, 2025)).toEqual([]);
      expect(verifyLotRowChecksums(page.capitalLots ?? [])).toEqual({ failingIndices: [], checkedCount: 0, allRowsChecked: false });
      const passing = { proceedsCents: 10_000, basisCents: 5_000, gainLossCents: 5_000 };
      expect(verifyLotRowChecksums([...(page.capitalLots ?? []), passing])).toEqual({
        failingIndices: [],
        checkedCount: 1,
        allRowsChecked: true,
      });
    }),
    { numRuns: 25 },
  );
});
