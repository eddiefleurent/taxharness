import { describe, expect, it } from "vitest";
import { parseCapitalCsv, parseCapitalRows, readCsv } from "../../src/parsers/broker-csv.js";
import { importStructuredDocument, type StructuredImportSink } from "../../src/pipeline/structured-import.js";
import { runAsyncProperty, runProperty } from "../helpers/property-harness.js";

const usd = (cents: number): string => {
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, "0");
  return `${cents < 0 ? "-" : ""}${whole}.${frac}`;
};

const q = (cell: string): string => `"${cell.replaceAll('"', '""')}"`;

function parseCsvBoth(csv: string, broker = "Brokerage", filename = "report.csv") {
  const streamed = parseCapitalCsv(csv, broker, filename);
  const materialized = parseCapitalRows(readCsv(csv), broker, filename);
  expect(materialized).toEqual(streamed);
  return streamed;
}

function emptySink(): StructuredImportSink {
  return {
    capitalLots: [],
    structured1099Ints: [],
    structured1099Divs: [],
    txfRecordCounts: new Map(),
    duplicatesDropped: 0,
    importWarnings: [],
  };
}

const INT_BOX3_HEADERS = [
  "US Savings Bonds and Treasury Interest",
  "U.S. Savings Bonds and Treasury Interest",
  "Interest on U.S. Savings Bonds and Treasury Obligations",
  "Interest on US Savings Bonds and Treasury Obligations",
  "Interest on U.S. Savings Bonds and Treas. Obligations",
  "US Savings Bonds & Treasury Interest",
  "US Savings Bonds and Treasury Obligations",
  "Box 3 Interest on U.S. Savings Bonds and Treasury Obligations",
  "Box 3 US Savings Bonds and Treasury Interest",
  "Box 3: Interest on U.S. Savings Bonds and Treasury Obligations",
  "Box 3",
  "3 Interest on U.S. Savings Bonds and Treasury Obligations",
  "3 US Savings Bonds and Treasury Interest",
  "U.S. Treasury Obligations",
  "US Treasury Interest",
  "INT US BONDS",
] as const;

const INT_BANNERS = ["Form 1099-INT", "2025 Form 1099-INT", "1099-INT Interest Income", ""] as const;
const DIV_BANNERS = ["Form 1099-DIV", "2025 Form 1099-DIV", "Dividends and Distributions", ""] as const;

describe("standalone untagged 1099-INT and 1099-DIV CSVs and Box 3 IRS column aliases", () => {
  it("parses standalone untagged 1099-INT CSVs across bannered tables, bannerless tables, and box rows with stream/row and ingest parity", async () => {
    await runAsyncProperty({
      name: "standalone untagged 1099-int csv parity and ingest",
      runs: 40,
      baseSeed: 0x2027_0101,
      generate: (rng) => ({
        banner: rng.pick(INT_BANNERS),
        layout: rng.pick(["table", "box_rows"] as const),
        box3Header: rng.pick(INT_BOX3_HEADERS),
        payer: rng.pick(["Fidelity", "Vanguard", "TreasuryDirect", "Charles Schwab"] as const),
        box1: rng.cents(100, 500_000),
        box3: rng.cents(100, 500_000),
        box4: rng.bool(0.5) ? rng.cents(10, 50_000) : 0,
        box8: rng.bool(0.4) ? rng.cents(10, 100_000) : 0,
      }),
      check: async ({ banner, layout, box3Header, payer, box1, box3, box4, box8 }) => {
        const useBoxRows = layout === "box_rows" && banner !== "";
        const lines: string[] = [];
        if (banner) lines.push(q(banner));
        if (useBoxRows) {
          lines.push(`Payer Name,${q(payer)}`);
          lines.push(`Interest Income,${q(usd(box1))}`);
          lines.push(
            `${q(box3Header === "INT US BONDS" ? "Box 3 Interest on U.S. Savings Bonds and Treasury Obligations" : box3Header)},${q(usd(box3))}`,
          );
          if (box4 > 0) lines.push(`Federal Income Tax Withheld,${q(usd(box4))}`);
          if (box8 > 0) lines.push(`Tax-Exempt Interest,${q(usd(box8))}`);
        } else {
          lines.push(["Payer", "Interest Income", box3Header, "Federal Income Tax Withheld", "Tax-Exempt Interest"].map(q).join(","));
          lines.push([payer, usd(box1), usd(box3), usd(box4), usd(box8)].map(q).join(","));
        }
        const csv = `${lines.join("\n")}\n`;
        const parsed = parseCsvBoth(csv, "Fallback Broker", "standalone-int.csv");
        expect(parsed.capitalLots).toEqual([]);
        expect(parsed.form1099Ints).toHaveLength(1);
        expect(parsed.form1099Ints?.[0]).toMatchObject({
          payer,
          box1InterestCents: box1,
          box3UsTreasuryInterestCents: box3,
          box4FedWithheldCents: box4,
          box8TaxExemptInterestCents: box8,
        });
        expect(parsed.warnings).toEqual([]);

        const sink = emptySink();
        const handled = await importStructuredDocument({ filename: "standalone-int.csv", mimeType: "text/csv", content: csv }, 0, sink);
        expect(handled).toBe(true);
        expect(sink.capitalLots).toEqual([]);
        expect(sink.structured1099Ints).toHaveLength(1);
        expect(sink.structured1099Ints[0]?.box1InterestCents).toBe(box1);
        expect(sink.structured1099Ints[0]?.box3UsTreasuryInterestCents).toBe(box3);
      },
    });
  });

  it("parses standalone untagged 1099-DIV CSVs across bannered tables, bannerless tables, box rows, and combined INT+DIV CSVs", async () => {
    await runAsyncProperty({
      name: "standalone untagged 1099-div and combined income csv",
      runs: 40,
      baseSeed: 0x2027_0102,
      generate: (rng) => ({
        banner: rng.pick(DIV_BANNERS),
        layout: rng.pick(["table", "box_rows", "combined_int_div"] as const),
        payer: rng.pick(["Vanguard", "Fidelity", "Charles Schwab"] as const),
        box1a: rng.cents(500, 500_000),
        box1b: rng.cents(100, 400_000),
        box2a: rng.bool(0.5) ? rng.cents(100, 100_000) : 0,
        box4: rng.bool(0.5) ? rng.cents(10, 50_000) : 0,
        intBox1: rng.cents(100, 200_000),
        intBox3: rng.cents(100, 200_000),
      }),
      check: async ({ banner, layout, payer, box1a, box1b, box2a, box4, intBox1, intBox3 }) => {
        const qualified = Math.min(box1a, box1b);
        if (layout === "combined_int_div") {
          const csv = [
            "Form 1099-INT",
            "Payer,Interest Income,Interest on U.S. Savings Bonds and Treasury Obligations",
            `${q(payer)},${usd(intBox1)},${usd(intBox3)}`,
            "Form 1099-DIV",
            "Payer,Ordinary Dividends,Qualified Dividends,Capital Gain Distributions,Federal Income Tax Withheld",
            `${q(payer)},${usd(box1a)},${usd(qualified)},${usd(box2a)},${usd(box4)}`,
          ].join("\n");
          const parsed = parseCsvBoth(csv, "Brokerage", "income-only.csv");
          expect(parsed.capitalLots).toEqual([]);
          expect(parsed.form1099Ints).toHaveLength(1);
          expect(parsed.form1099Divs).toHaveLength(1);
          expect(parsed.form1099Ints?.[0]?.box1InterestCents).toBe(intBox1);
          expect(parsed.form1099Ints?.[0]?.box3UsTreasuryInterestCents).toBe(intBox3);
          expect(parsed.form1099Divs?.[0]?.box1aOrdinaryDividendsCents).toBe(box1a);
          expect(parsed.form1099Divs?.[0]?.box1bQualifiedDividendsCents).toBe(qualified);
          expect(parsed.form1099Divs?.[0]?.box2aCapitalGainDistCents).toBe(box2a);
          expect(parsed.form1099Divs?.[0]?.box4FedWithheldCents).toBe(box4);
          expect(parsed.warnings).toEqual([]);
          return;
        }
        const useBoxRows = layout === "box_rows" && banner !== "";
        const lines: string[] = [];
        if (banner) lines.push(q(banner));
        if (useBoxRows) {
          lines.push(`Payer Name,${q(payer)}`);
          lines.push(`1a Total Ordinary Dividends,${q(usd(box1a))}`);
          lines.push(`1b Qualified Dividends,${q(usd(qualified))}`);
          if (box2a > 0) lines.push(`2a Total Capital Gain Distributions,${q(usd(box2a))}`);
          if (box4 > 0) lines.push(`4 Federal Income Tax Withheld,${q(usd(box4))}`);
        } else {
          lines.push(
            ["Payer", "Ordinary Dividends", "Qualified Dividends", "Capital Gain Distributions", "Federal Income Tax Withheld"]
              .map(q)
              .join(","),
          );
          lines.push([payer, usd(box1a), usd(qualified), usd(box2a), usd(box4)].map(q).join(","));
        }
        const csv = `${lines.join("\n")}\n`;
        const parsed = parseCsvBoth(csv, "Fallback Broker", "standalone-div.csv");
        expect(parsed.capitalLots).toEqual([]);
        expect(parsed.form1099Divs).toHaveLength(1);
        expect(parsed.form1099Divs?.[0]).toMatchObject({
          payer,
          box1aOrdinaryDividendsCents: box1a,
          box1bQualifiedDividendsCents: qualified,
          box2aCapitalGainDistCents: box2a,
          box4FedWithheldCents: box4,
        });
        expect(parsed.warnings).toEqual([]);
      },
    });
  });

  it("maps official IRS 1099-INT Box 3 column aliases in tagged consolidated CSVs without unsupported-column warnings", () => {
    runProperty({
      name: "tagged consolidated 1099-int box3 official aliases",
      runs: 40,
      baseSeed: 0x2027_0103,
      generate: (rng) => ({ box3Header: rng.pick(INT_BOX3_HEADERS), box1: rng.cents(100, 500_000), box3: rng.cents(100, 500_000) }),
      check: ({ box3Header, box1, box3 }) => {
        const csv = [
          ["1099-INT", "PAYER NAME 1", "INTEREST INCOME", box3Header, "FEDERAL INCOME TAX WITHHELD"].map(q).join(","),
          ["1099-INT", "TreasuryDirect", usd(box1), usd(box3), "0.00"].map(q).join(","),
        ].join("\n");
        const parsed = parseCsvBoth(csv, "Brokerage", "consolidated-int.csv");
        expect(parsed.form1099Ints).toHaveLength(1);
        expect(parsed.form1099Ints?.[0]?.box1InterestCents).toBe(box1);
        expect(parsed.form1099Ints?.[0]?.box3UsTreasuryInterestCents).toBe(box3);
        expect(parsed.warnings).toEqual([]);
      },
    });
  });

  it("still throws missing required columns for non-income, unsupported-only, and malformed capital CSVs while accepting zero-amount standalone 1099-INT", () => {
    const zeroInt = parseCsvBoth("Form 1099-INT\nPayer,Interest Income\nBank,0.00\n", "Bank", "zero-int.csv");
    expect(zeroInt.capitalLots).toEqual([]);
    expect(zeroInt.form1099Ints ?? []).toEqual([]);
    expect(zeroInt.warnings).toEqual([]);

    for (const badCsv of [
      "hello\nworld\n",
      "Description,Date Sold,Proceeds\nAAPL,2025-05-01,100.00\n",
      "Form 1099-MISC\nPayer,Rents\nAcme,5000.00\n",
      "Form 1099-INT\nFoo,Bar\nBaz,Qux\n",
      "Payer,Federal Income Tax Withheld,State\nAcme,500.00,CA\n",
    ]) {
      expect(() => parseCapitalCsv(badCsv, "Brokerage", "bad.csv")).toThrow("missing required columns");
      expect(() => parseCapitalRows(readCsv(badCsv), "Brokerage", "bad.csv")).toThrow("missing required columns");
    }
  });
});
