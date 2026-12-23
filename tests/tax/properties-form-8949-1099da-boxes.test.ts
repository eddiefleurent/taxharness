import { describe, expect, it } from "vitest";
import { mapScheduleDFields, SCHEDULE_D_FIELDS } from "../../src/export/federal/f1040sd-fields.js";
import { mapForm8949Sheets } from "../../src/export/federal/f8949-fields.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

describe("Form 8949 digital asset reporting", () => {
  it("routes each reporting status to its IRS box and Schedule D line", () => {
    const cases = [
      { term: "short", covered: true, reported: true, box: "G", field: SCHEDULE_D_FIELDS.line1bProceeds },
      { term: "short", covered: false, reported: true, box: "H", field: SCHEDULE_D_FIELDS.line2Proceeds },
      { term: "short", covered: false, reported: false, box: "I", field: SCHEDULE_D_FIELDS.line3Proceeds },
      { term: "long", covered: true, reported: true, box: "J", field: SCHEDULE_D_FIELDS.line8bProceeds },
      { term: "long", covered: false, reported: true, box: "K", field: SCHEDULE_D_FIELDS.line9Proceeds },
      { term: "long", covered: false, reported: false, box: "L", field: SCHEDULE_D_FIELDS.line10Proceeds },
    ] as const;
    runProperty({
      name: "1099-DA boxes and Schedule D",
      runs: 30,
      baseSeed: 0x8949,
      generate: (rng) => ({ proceeds: rng.int(100, 100_000) * 100 }),
      check: ({ proceeds }) => {
        for (const item of cases) {
          const draft: TaxReturnInputDraft = {
            taxYear: 2025,
            filingStatus: "single",
            state: "none",
            roundingMode: "cents",
            capitalLots: [
              {
                id: "lot",
                source: "crypto",
                broker: "Exchange",
                description: "BTC",
                term: item.term,
                covered: item.covered,
                reportedOn1099B: item.reported,
                proceedsCents: proceeds,
                costBasisCents: 0,
              },
            ],
          };
          const result = calculateReturn(draft);
          const sheet = mapForm8949Sheets(draft, result).sheets[0]!;
          expect((item.term === "short" ? sheet.part1 : sheet.part2)?.box).toBe(item.box);
          expect(Number(mapScheduleDFields(draft, result).text[item.field]?.replace(/[$,]/g, ""))).toBe(proceeds / 100);
        }
      },
    });
  });
});
