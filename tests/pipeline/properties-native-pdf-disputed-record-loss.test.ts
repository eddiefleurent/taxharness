import { describe, expect, it } from "vitest";
import { lostDisputedRecords } from "../../src/ai/native-pdf/native-pdf-guards.js";
import { bank, dollars, employer, envelope, page, run } from "../helpers/native-pdf-run.js";
import { runAsyncProperty } from "../helpers/property-harness.js";

const interest = (cents: number, label = "Synthetic Bank") => ({ ...bank, payerOrEmployerName: label, box1Interest: dollars(cents) });

describe("judge count resolution and disputed record loss", () => {
  it("flags a one-sided substantive interest row dropped by an empty judge patch for review", async () => {
    await runAsyncProperty({
      name: "one-sided substantive row dropped",
      runs: 12,
      baseSeed: 0x1057,
      generate: (rng) => ({ stray: rng.int(1, 9_999_999), strayOnA: rng.bool() }),
      check: async ({ stray, strayOnA }) => {
        const withRow = { ...envelope, form1099Ints: [interest(stray)] };
        const without = { ...envelope };
        const { read } = await run({ a: [strayOnA ? withRow : without], b: [strayOnA ? without : withRow], judge: [{ form1099Ints: [] }] });
        expect(read.page?.legibility).toBe("illegible");
        expect(read.page?.form1099Ints ?? []).toHaveLength(0);
      },
    });
  });

  it("still flags the page illegible when both readers saw disputed rows and the judge drops them", async () => {
    await runAsyncProperty({
      name: "two-sided disputed rows dropped",
      runs: 12,
      baseSeed: 0x2057,
      generate: (rng) => ({ left: rng.int(1, 4_999_999), right: rng.int(5_000_000, 9_999_999) }),
      check: async ({ left, right }) => {
        const { read } = await run({
          a: [{ ...envelope, form1099Ints: [interest(left)] }],
          b: [{ ...envelope, form1099Ints: [interest(right)] }],
          judge: [{ form1099Ints: [] }],
        });
        expect(read.page?.legibility).toBe("illegible");
      },
    });
  });

  it("retains the agreed W-2 and flags illegible when the judge drops a second one-sided W-2", async () => {
    const second = { payerOrEmployerName: "Second Employer", employeeName: "Other Person", box1Wages: "1234.56" };
    const { read } = await run({
      a: [{ ...envelope, w2s: [employer, second] }],
      b: [{ ...envelope, w2s: [employer] }],
      judge: [{ w2s: [] }],
    });
    expect(read.page?.legibility).toBe("illegible");
    expect(read.page?.w2s).toHaveLength(1);
    expect(read.page?.w2s?.[0]?.box1WagesCents).toBe(515_094);
  });

  it("retains zero rows and stays clear when the judge drops a one-sided summary dividend row", async () => {
    const summary = { ...bank, isSummary: true, box1aOrdinaryDividends: "77.77" };
    const { read } = await run({ a: [{ ...envelope, form1099Divs: [summary] }], b: [{ ...envelope }], judge: [{ form1099Divs: [] }] });
    expect(read.page?.legibility).toBe("clear");
    expect(read.page?.form1099Divs ?? []).toHaveLength(0);
  });

  it("still flags a dropped prior-year return", () => {
    const prior = page({ pageKind: "prior_year_return", priorYearForm1040: { variant: "1040", adjustedGrossIncome: "1.00" } });
    expect(lostDisputedRecords({ ...prior, priorYearForm1040: undefined }, {}, ["priorYearForm1040"])).toBe(true);
  });
});
