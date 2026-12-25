import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseTxf } from "../../src/parsers/index.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturnWithState } from "../../src/tax/index.js";

function centsToTxf(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `$${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

function txfRecord(code: number, cents: number, options: { payer?: string; copy?: string; line?: string; type?: "D" | "S" } = {}): string {
  const fields = [
    `T${options.type ?? "D"}`,
    `N${code}`,
    `C${options.copy ?? "1"}`,
    `L${options.line ?? "1"}`,
    centsToTxf(cents),
    ...(options.payer ? [`P${options.payer}`] : []),
    "^",
  ];
  return fields.join("\n");
}

function txfDocument(records: readonly string[], exporter = "Test Brokerage"): string {
  return ["V042", `A${exporter}`, "D01/15/2026", "^", ...records, ""].join("\n");
}

function computeFederalTax(parsed: ReturnType<typeof parseTxf>) {
  const input = TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 95_000_00, box2FedWithheldCents: 15_000_00 }],
    form1099Ints: parsed.form1099Ints,
    form1099Divs: parsed.form1099Divs,
  });
  return calculateReturnWithState(input);
}

describe("TXF box-description memos and named secondary payers", () => {
  it("treats box-description P memos as unnamed so qualified dividends keep the preferential rate", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1_000, max: 500_000 }),
        fc.integer({ min: 1, max: 100 }),
        fc.constantFrom("Qualified Dividends", "  QUALIFIED   DIVIDENDS ", "qualified dividends"),
        fc.boolean(),
        (ordinaryCents, qualPct, memo, secondaryFirst) => {
          const qualifiedCents = Math.floor((ordinaryCents * qualPct) / 100);
          const records = [
            txfRecord(286, ordinaryCents, { payer: "Vanguard Equity Fund" }),
            txfRecord(683, qualifiedCents, { payer: memo }),
          ];
          const parsed = parseTxf(txfDocument(secondaryFirst ? [...records].reverse() : records, "Header Broker"));

          expect(parsed.warnings).toEqual([]);
          expect(parsed.form1099Divs).toHaveLength(1);
          expect(parsed.form1099Divs[0]).toMatchObject({
            payer: "Vanguard Equity Fund",
            box1aOrdinaryDividendsCents: ordinaryCents,
            box1bQualifiedDividendsCents: qualifiedCents,
          });
          expect(computeFederalTax(parsed).federal.qualifiedDividendsCents).toBe(qualifiedCents);
        },
      ),
      { numRuns: 40 },
    );

    const example = parseTxf(
      txfDocument([txfRecord(286, 100_000, { payer: "Vanguard Equity Fund" }), txfRecord(683, 60_000, { payer: "Qualified Dividends" })]),
    );
    expect(example.form1099Divs).toHaveLength(1);
    expect(computeFederalTax(example).federal.qualifiedDividendsCents).toBe(60_000);
  });

  it("never names a standalone form after a box-description memo", () => {
    const parsed = parseTxf(
      txfDocument(
        [txfRecord(288, 9_000, { payer: "U.S. Treasury Interest" }), txfRecord(645, 7_000, { payer: "Unrecaptured Section 1250 Gain" })],
        "Header Broker",
      ),
    );
    expect(parsed.form1099Ints.map((f) => f.payer)).toEqual(["Header Broker"]);
    expect(parsed.form1099Divs.map((f) => f.payer)).toEqual(["Header Broker"]);
    expect(parsed.warnings).toHaveLength(2);
  });

  it("keeps a named secondary out of an unnamed primary and warns about the ambiguity", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1_000, max: 300_000 }),
        fc.integer({ min: 1_000, max: 300_000 }),
        fc.integer({ min: 1, max: 300_000 }),
        fc.shuffledSubarray([0, 1, 2], { minLength: 3, maxLength: 3 }),
        (namedCents, unnamedCents, fundCCents, order) => {
          const records = [
            txfRecord(286, namedCents, { payer: "Second Fund" }),
            txfRecord(286, unnamedCents),
            txfRecord(683, fundCCents, { payer: "Fund C" }),
          ];
          const parsed = parseTxf(
            txfDocument(
              order.map((i) => records[i] ?? ""),
              "Header Broker",
            ),
          );

          const boxes = Object.fromEntries(
            parsed.form1099Divs.map((f) => [f.payer, [f.box1aOrdinaryDividendsCents, f.box1bQualifiedDividendsCents]]),
          );
          expect(boxes).toEqual({ "Second Fund": [namedCents, 0], "Header Broker": [unnamedCents, 0], "Fund C": [0, fundCCents] });
          expect(parsed.warnings).toHaveLength(1);
          expect(parsed.warnings[0]).toContain("qualified");
          expect(parsed.warnings[0]).toContain("multiple primary forms");
        },
      ),
      { numRuns: 30 },
    );
  });

  it("warns instead of merging a named secondary into a lone unnamed primary", () => {
    const parsed = parseTxf(txfDocument([txfRecord(287, 40_000), txfRecord(288, 25_000, { payer: "Bank C" })], "Header Bank"));
    expect(parsed.form1099Ints.map((f) => [f.payer, f.box1InterestCents, f.box3UsTreasuryInterestCents])).toEqual([
      ["Header Bank", 40_000, 0],
      ["Bank C", 0, 25_000],
    ]);
    expect(parsed.warnings).toHaveLength(1);
    expect(parsed.warnings[0]).toContain("no matching primary form");
  });
});
