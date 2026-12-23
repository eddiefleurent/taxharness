import { describe, expect, it } from "vitest";
import { deleteRow } from "../../src/ui/review/review-edits.js";
import { makeRandomReturn, runProperty } from "../helpers/property-harness.js";

describe("Capital lot row deletion", () => {
  it("Property 222: deleting a single lot leaves every other lot object-identical and preserves order", () => {
    runProperty({
      name: "capital lot delete preserves siblings",
      runs: 60,
      baseSeed: 0x2220_0001,
      generate: (rng) => {
        const ret = makeRandomReturn(rng);
        const lots = ret.capitalLots ?? [];
        if (lots.length === 0) return null;
        return { input: ret, index: rng.int(0, lots.length - 1) };
      },
      check: (sample) => {
        if (!sample) return;
        const { input, index } = sample;
        const lots = input.capitalLots ?? [];
        const kept = deleteRow(input, "capitalLots", index).capitalLots ?? [];
        expect(kept).toHaveLength(lots.length - 1);
        expect(kept).toEqual(lots.filter((_, position) => position !== index));
        for (let position = 0, keptPosition = 0; position < lots.length; position += 1) {
          if (position === index) continue;
          expect(kept[keptPosition]).toBe(lots[position]);
          keptPosition += 1;
        }
      },
    });
  });
});
