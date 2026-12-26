import { describe, expect, it } from "vitest";
import { lostDisputedRecords } from "../../src/ai/native-pdf/native-pdf-guards.js";
import { page } from "../helpers/native-pdf-run.js";

describe("judge count resolution and disputed record loss", () => {
  it("still flags a dropped prior-year return", () => {
    const prior = page({ pageKind: "prior_year_return", priorYearForm1040: { variant: "1040", adjustedGrossIncome: "1.00" } });
    expect(lostDisputedRecords({ ...prior, priorYearForm1040: undefined }, {}, ["priorYearForm1040"])).toBe(true);
  });
});
