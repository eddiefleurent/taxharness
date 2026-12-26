import { describe, expect, it } from "vitest";
import { diffNativePages, parseNativeTranscription } from "../../src/ai/index.js";
import { pickAgreedNativeRead } from "../../src/ai/native-pdf/native-pdf-diff.js";
import { bank, dollars, envelope, page } from "../helpers/native-pdf-run.js";
import { runProperty } from "../helpers/property-harness.js";

describe("verifier-led native PDF diff", () => {
  it("treats a printed 0.00 as equivalent to an omitted box, but never collapses non-zero amounts", () => {
    runProperty({
      name: "zero ≡ omitted",
      runs: 60,
      baseSeed: 0x7a110,
      generate: (rng) => ({ main: rng.int(1, 9_999_999), other: rng.int(1, 9_999_999) }),
      check: ({ main, other }) => {
        const withZero = page({ form1099Ints: [{ ...bank, box1Interest: dollars(main), box4FedWithheld: "0.00" }] });
        const omitted = page({ form1099Ints: [{ ...bank, box1Interest: dollars(main) }] });
        expect(diffNativePages(withZero, omitted)).toEqual([]);
        const left = page({ form1099Ints: [{ ...bank, box1Interest: dollars(main), box4FedWithheld: dollars(other) }] });
        const right = page({ form1099Ints: [{ ...bank, box1Interest: dollars(main), box4FedWithheld: dollars(other + 1) }] });
        expect(diffNativePages(left, right)).toEqual(["form1099Ints (printed amounts)"]);
      },
    });
  });
  it("resolves taxYear null against a printed year deterministically, but still disputes conflicting years", () => {
    const rows = { form1099Ints: [{ ...bank, box1Interest: "12.50" }] };
    const printed = page(rows);
    const unprinted = parseNativeTranscription(JSON.stringify({ ...envelope, taxYear: null, ...rows })).page;
    expect(diffNativePages(printed, unprinted)).toEqual([]);
    expect(pickAgreedNativeRead(unprinted, printed).page.taxYear).toBe(2025);
    expect(pickAgreedNativeRead(printed, unprinted).page.taxYear).toBe(2025);
    const otherYear = parseNativeTranscription(JSON.stringify({ ...envelope, taxYear: 2024, ...rows })).page;
    expect(diffNativePages(printed, otherYear)).toEqual(["taxYear"]);
  });
  it("normalizes detectedPayers case, punctuation and whitespace before comparing prior-year 1040 reads", () => {
    const prior = (detectedPayers: string[]) =>
      page({ pageKind: "prior_year_return", priorYearForm1040: { variant: "1040", detectedPayers } });
    expect(diffNativePages(prior(["FIDELITY INVESTMENTS", "Ally Bank"]), prior(["ally  bank", "Fidelity Investments."]))).toEqual([]);
    expect(diffNativePages(prior(["Fidelity Investments"]), prior(["Vanguard"]))).toEqual(["priorYearForm1040 (printed fields)"]);
  });
  it("disputes unconfirmed amounts and zero-only extra records", () => {
    const rich = page({ form1099Ints: [{ ...bank, box1Interest: "12.50", box4FedWithheld: "3.00" }] });
    const partial = page({ form1099Ints: [{ ...bank, box1Interest: "12.50" }] });
    expect(diffNativePages(rich, partial)).toEqual(["form1099Ints (printed amounts)"]);

    const empty = page({ form1099Ints: [{ ...bank, box1Interest: "0.00" }] });
    expect(diffNativePages(rich, empty)).toEqual(["form1099Ints (printed amounts)"]);

    const withZeroCopy = page({
      form1099Ints: [
        { ...bank, box1Interest: "12.50" },
        { ...bank, box1Interest: "0.00" },
      ],
    });
    expect(diffNativePages(withZeroCopy, partial)).toEqual(["form1099Ints (record count)"]);

    const extraRealRow = page({
      form1099Ints: [
        { ...bank, box1Interest: "12.50" },
        { ...bank, box1Interest: "9.00" },
      ],
    });
    expect(diffNativePages(extraRealRow, partial)).toEqual(["form1099Ints (record count)"]);
    const contradicts = page({ form1099Ints: [{ ...bank, box1Interest: "12.50", box4FedWithheld: "4.00" }] });
    expect(diffNativePages(rich, contradicts)).toEqual(["form1099Ints (printed amounts)"]);
  });
});

describe("native PDF schema dates", () => {
  it("normalizes valid M/D/YYYY and MM/DD/YYYY to YYYY-MM-DD and rejects impossible dates", () => {
    const lot = (dateAcquired: string) =>
      parseNativeTranscription(
        JSON.stringify({
          ...envelope,
          capitalLots: [{ source: "1099-b", term: "long", proceeds: "10.00", dateAcquired, dateSold: "12/31/2025" }],
        }),
      ).page.capitalLots?.[0];
    expect(lot("3/5/2024")).toMatchObject({ dateAcquired: "2024-03-05", dateSold: "2025-12-31" });
    expect(lot("03/05/2024")?.dateAcquired).toBe("2024-03-05");
    expect(lot("2024-03-05")?.dateAcquired).toBe("2024-03-05");
    expect(lot("VARIOUS")?.dateAcquired).toBe("VARIOUS");
    for (const bad of ["13/01/2024", "02/30/2024", "0/5/2024", "3/5/24"]) expect(() => lot(bad)).toThrow();
  });
});
