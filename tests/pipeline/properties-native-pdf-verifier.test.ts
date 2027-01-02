import { describe, expect, it } from "vitest";
import { diffNativePages, parseNativeTranscription, verifyStatementTotals } from "../../src/ai/index.js";
import { pickAgreedNativeRead } from "../../src/ai/native-pdf/native-pdf-diff.js";
import { reconcileNativeBrokerSales } from "../../src/pipeline/native-pdf/native-1099-b.js";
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

describe("aggregate summary facet reconciliation", () => {
  it("propagates reportedOn1099B and corrected from a classification parent while letting child ownerHint and recipientName override", () => {
    runProperty({
      name: "reverse aggregate facet propagation and child override",
      runs: 20,
      baseSeed: 0x1099_b003,
      generate: (rng) => ({
        p1: rng.cents(1_000, 10_000),
        b1: rng.cents(500, 5_000),
        p2: rng.cents(1_000, 10_000),
        b2: rng.cents(500, 5_000),
      }),
      check: ({ p1, b1, p2, b2 }) => {
        const broker = "Vanguard Brokerage";
        const pages = [
          {
            pageIndex: 0,
            page: page({
              form1099BSummaries: [
                {
                  payerOrEmployerName: broker,
                  term: "long",
                  covered: false,
                  form8949Box: "F",
                  corrected: true,
                  ownerHint: "primary",
                  recipientName: "Pat Primary",
                  proceeds: dollars(p1 + p2),
                  basis: dollars(b1 + b2),
                },
              ],
            }),
          },
          {
            pageIndex: 1,
            page: page({
              form1099BSummaries: [
                {
                  payerOrEmployerName: broker,
                  accountLast4: "1111",
                  term: "unknown",
                  ownerHint: "spouse",
                  recipientName: "Sam Spouse",
                  proceeds: dollars(p1),
                  basis: dollars(b1),
                },
                { payerOrEmployerName: broker, accountLast4: "2222", term: "unknown", proceeds: dollars(p2), basis: dollars(b2) },
              ],
            }),
          },
        ];
        const verified = verifyStatementTotals(pages, undefined, false);
        expect(verified.mismatches.size).toBe(0);
        expect(verified.kept).toHaveLength(2);
        const child1 = verified.kept.find((row) => row.account === "1111");
        const child2 = verified.kept.find((row) => row.account === "2222");
        expect(child1).toMatchObject({
          account: "1111",
          term: "long",
          covered: false,
          reportedOn1099B: false,
          corrected: true,
          ownerHint: "spouse",
          recipientName: "Sam Spouse",
          proceedsCents: p1,
          basisCents: b1,
        });
        expect(child2).toMatchObject({
          account: "2222",
          term: "long",
          covered: false,
          reportedOn1099B: false,
          corrected: true,
          ownerHint: "primary",
          recipientName: "Pat Primary",
          proceedsCents: p2,
          basisCents: b2,
        });

        const sales = reconcileNativeBrokerSales(pages, 0, false);
        expect(sales.kept).toHaveLength(2);
        const lot1 = sales.kept.find((entry) => entry.lot.accountId === "****1111")?.lot;
        const lot2 = sales.kept.find((entry) => entry.lot.accountId === "****2222")?.lot;
        expect(lot1).toMatchObject({ reportedOn1099B: false, owner: "spouse", proceedsCents: p1, costBasisCents: b1 });
        expect(lot2).toMatchObject({ reportedOn1099B: false, owner: "primary", proceedsCents: p2, costBasisCents: b2 });
      },
    });
  });

  it("never overrides a child account spouse ownerHint with an aggregate primary recipientName", () => {
    runProperty({
      name: "aggregate reconciliation preserves coupled ownership signals",
      runs: 20,
      baseSeed: 0x1099_b004,
      generate: (rng) => ({
        p1: rng.cents(1_000, 10_000),
        b1: rng.cents(500, 5_000),
        p2: rng.cents(1_000, 10_000),
        b2: rng.cents(500, 5_000),
        includeParentHint: rng.bool(),
      }),
      check: ({ p1, b1, p2, b2, includeParentHint }) => {
        const broker = "Vanguard Brokerage";
        const hints = { primaryNames: ["Pat Primary"], spouseNames: ["Sam Spouse"] };
        const pages = [
          {
            pageIndex: 0,
            page: page({
              form1099BSummaries: [
                {
                  payerOrEmployerName: broker,
                  term: "long",
                  covered: false,
                  form8949Box: "F",
                  corrected: true,
                  ...(includeParentHint ? { ownerHint: "primary" } : {}),
                  recipientName: "Pat Primary",
                  proceeds: dollars(p1 + p2),
                  basis: dollars(b1 + b2),
                },
              ],
            }),
          },
          {
            pageIndex: 1,
            page: page({
              form1099BSummaries: [
                {
                  payerOrEmployerName: broker,
                  accountLast4: "1111",
                  term: "unknown",
                  ownerHint: "spouse",
                  proceeds: dollars(p1),
                  basis: dollars(b1),
                },
                { payerOrEmployerName: broker, accountLast4: "2222", term: "unknown", proceeds: dollars(p2), basis: dollars(b2) },
              ],
            }),
          },
        ];
        const verified = verifyStatementTotals(pages, undefined, false);
        const child1 = verified.kept.find((row) => row.account === "1111");
        const child2 = verified.kept.find((row) => row.account === "2222");
        expect(child1?.ownerHint).toBe("spouse");
        expect(child1?.recipientName).toBeUndefined();
        expect(child2?.recipientName).toBe("Pat Primary");

        const sales = reconcileNativeBrokerSales(pages, 0, false, hints);
        const lot1 = sales.kept.find((entry) => entry.lot.accountId === "****1111")?.lot;
        const lot2 = sales.kept.find((entry) => entry.lot.accountId === "****2222")?.lot;
        expect(lot1).toMatchObject({ reportedOn1099B: false, owner: "spouse", proceedsCents: p1, costBasisCents: b1 });
        expect(lot2).toMatchObject({ reportedOn1099B: false, owner: "primary", proceedsCents: p2, costBasisCents: b2 });
      },
    });
  });

  it("never overrides a child account recipientName with an aggregate ownerHint", () => {
    const broker = "Vanguard Brokerage";
    const hints = { primaryNames: ["Pat Primary"], spouseNames: ["Sam Spouse"] };
    const pages = [
      {
        pageIndex: 0,
        page: page({
          form1099BSummaries: [
            {
              payerOrEmployerName: broker,
              term: "long",
              covered: false,
              form8949Box: "F",
              ownerHint: "primary",
              proceeds: "30.00",
              basis: "10.00",
            },
          ],
        }),
      },
      {
        pageIndex: 1,
        page: page({
          form1099BSummaries: [
            {
              payerOrEmployerName: broker,
              accountLast4: "1111",
              term: "unknown",
              recipientName: "Unlisted Spouse",
              proceeds: "10.00",
              basis: "4.00",
            },
            { payerOrEmployerName: broker, accountLast4: "2222", term: "unknown", proceeds: "20.00", basis: "6.00" },
          ],
        }),
      },
    ];
    const verified = verifyStatementTotals(pages, undefined, false);
    const child1 = verified.kept.find((row) => row.account === "1111");
    expect(child1?.recipientName).toBe("Unlisted Spouse");
    expect(child1?.ownerHint).toBeUndefined();

    const sales = reconcileNativeBrokerSales(pages, 0, false, hints);
    const lot1 = sales.kept.find((entry) => entry.lot.accountId === "****1111")?.lot;
    const lot2 = sales.kept.find((entry) => entry.lot.accountId === "****2222")?.lot;
    expect(lot1?.owner).toBeUndefined();
    expect(lot2?.owner).toBe("primary");
  });
});
