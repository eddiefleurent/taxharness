import { describe, expect, it } from "vitest";
import { type BrokerDialect, IngestRowLimitError, parseCapitalCsv, parseExcel1099, type RowBudget } from "../../src/parsers/index.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { type FixtureSheet, makeXlsx } from "../helpers/excel-fixtures.js";
import { makeZip } from "../helpers/import-fixtures.js";
import { dollarText, runAsyncProperty, runProperty } from "../helpers/property-harness.js";

const EIGHT_BROKERS = [
  { name: "Fidelity", dialect: "fidelity" as BrokerDialect, digital: false },
  { name: "Charles Schwab", dialect: "schwab" as BrokerDialect, digital: false },
  { name: "Vanguard", dialect: "vanguard" as BrokerDialect, digital: false },
  { name: "Robinhood", dialect: "robinhood" as BrokerDialect, digital: false },
  { name: "Interactive Brokers", dialect: "ibkr" as BrokerDialect, digital: false },
  { name: "E*Trade", dialect: "etrade" as BrokerDialect, digital: false },
  { name: "Coinbase", dialect: "coinbase" as BrokerDialect, digital: true },
  { name: "Kraken", dialect: "kraken" as BrokerDialect, digital: true },
] as const;

const fmtUsd = (cents: number): string => (cents < 0 ? `-$${dollarText(cents, true)}` : `$${dollarText(cents, true)}`);
const q = (cell: string): string => `"${cell.replaceAll('"', '""')}"`;

describe("8-Broker dialect parity and parser hardening properties", () => {
  it("Property BP-1: preserves explicit 1099-DA Box G/J covered categories in CSV and sectioned XLSX without collapsing to Box I", async () => {
    await runAsyncProperty({
      name: "1099-DA Box G/J preservation across CSV and XLSX",
      runs: 40,
      baseSeed: 0x8b00_0001,
      generate: (rng) => ({
        box: rng.pick(["G", "J"] as const),
        boxLabelStyle: rng.pick(["short_paren", "prefixed", "bare"] as const),
        proceedsCents: rng.cents(100, 40_000),
        basisCents: rng.cents(100, 40_000),
      }),
      check: async ({ box, boxLabelStyle, proceedsCents, basisCents }) => {
        const expectedTerm = box === "G" ? "short" : "long";
        const boxText =
          boxLabelStyle === "short_paren"
            ? `${expectedTerm === "short" ? "Short-Term" : "Long-Term"} Covered (Box ${box})`
            : boxLabelStyle === "prefixed"
              ? `1099-DA Box ${box}`
              : box;

        const csvHeader = [
          "1a Code for digital asset",
          "1b Name of digital asset",
          "1d Date acquired",
          "1e Date sold or disposed",
          "1f Proceeds",
          "1g Cost or other basis",
          "1099-DA Box",
        ];
        const csvRow = [
          "BTC",
          "Bitcoin",
          expectedTerm === "short" ? "2025-02-01" : "2023-02-01",
          "2025-08-15",
          fmtUsd(proceedsCents),
          fmtUsd(basisCents),
          boxText,
        ];
        const csvRes = parseCapitalCsv([csvHeader.join(","), csvRow.map(q).join(",")].join("\n"), "Coinbase", "coinbase-1099-da.csv");
        expect(csvRes.dialect).toBe("coinbase");
        expect(csvRes.capitalLots).toHaveLength(1);
        const csvLot = csvRes.capitalLots[0]!;
        expect(csvLot.source).toBe("crypto");
        expect(csvLot.term).toBe(expectedTerm);
        expect(csvLot.covered).toBe(true);
        expect(csvLot.reportedOn1099B).toBeUndefined();

        const sheetBanner = expectedTerm === "short" ? "Short-Term Covered" : "Long-Term Covered";
        const sheets: FixtureSheet[] = [
          {
            name: "Form 1099-DA",
            rows: [
              [sheetBanner],
              [
                "1a Code for digital asset",
                "1d Date acquired",
                "1e Date sold or disposed",
                "1f Proceeds",
                "1g Cost or other basis",
                "Transaction Category",
              ],
              ["BTC", expectedTerm === "short" ? "2025-02-01" : "2023-02-01", "2025-08-15", proceedsCents / 100, basisCents / 100, "Sale"],
            ],
          },
        ];
        const xlsxRes = await parseExcel1099(makeXlsx(sheets), { broker: "Coinbase", filename: "coinbase-1099-da.xlsx" });
        expect(xlsxRes.capitalLots).toHaveLength(1);
        const xlsxLot = xlsxRes.capitalLots[0]!;
        expect(xlsxLot.source).toBe("crypto");
        expect(xlsxLot.term).toBe(expectedTerm);
        expect(xlsxLot.covered).toBe(true);
        expect(xlsxLot.reportedOn1099B).toBeUndefined();
      },
    });
  });

  it("Property BP-2: preserves signed negative proceeds (never clamping negative crypto or brokerage proceeds to $0)", () => {
    runProperty({
      name: "signed proceeds preservation",
      runs: 40,
      baseSeed: 0x8b00_0002,
      generate: (rng) => ({
        grossCents: rng.int(10, 500),
        extraFeeCents: rng.int(1, 2_000),
        basisCents: rng.cents(10, 5_000),
        explicitNegative: rng.bool(0.5),
      }),
      check: ({ grossCents, extraFeeCents, basisCents, explicitNegative }) => {
        const feeCents = explicitNegative ? 0 : grossCents + extraFeeCents;
        const reportedProceeds = explicitNegative ? -extraFeeCents : grossCents;
        const expectedProceeds = explicitNegative ? -extraFeeCents : sumSafeCents([grossCents, -feeCents]);
        expect(expectedProceeds).toBeLessThan(0);

        const csv = [
          "Currency,Date Received,Date Disposed,Gross Proceeds (USD),Basis (USD),Trading Fee (USD),Term,1099-DA Box",
          ["ETH", "2025-01-10", "2025-06-15", fmtUsd(reportedProceeds), fmtUsd(basisCents), fmtUsd(feeCents), "Short-term", "G"]
            .map(q)
            .join(","),
        ].join("\n");
        const parsed = parseCapitalCsv(csv, "Kraken", "kraken-1099-da.csv");
        expect(parsed.dialect).toBe("kraken");
        expect(parsed.capitalLots).toHaveLength(1);
        expect(parsed.capitalLots[0]!.proceedsCents).toBe(expectedProceeds);
      },
    });
  });

  it("Property BP-3: never double-subtracts fees when proceeds column is explicitly net or gain already reflects net proceeds", () => {
    const netHeaders = [
      "Net Proceeds",
      "Net Proceeds (USD)",
      "Net Sale Proceeds",
      "Proceeds (Net)",
      "Proceeds Net of Fees",
      "1f Net Proceeds",
    ] as const;

    runProperty({
      name: "no double fee subtraction",
      runs: 40,
      baseSeed: 0x8b00_0003,
      generate: (rng) => ({
        netHeader: rng.pick(netHeaders),
        netProceedsCents: rng.cents(50, 20_000),
        basisCents: rng.cents(50, 20_000),
        feeCents: rng.int(50, 5_000),
        roundingDrift: rng.pick([-1, 0, 1] as const),
      }),
      check: ({ netHeader, netProceedsCents, basisCents, feeCents, roundingDrift }) => {
        const csvNetHeader = [
          `Asset,Date Acquired,Date Sold,${netHeader},Cost Basis,Fee (USD),Term`,
          ["SOL", "2025-01-01", "2025-07-01", fmtUsd(netProceedsCents), fmtUsd(basisCents), fmtUsd(feeCents), "Short-term"]
            .map(q)
            .join(","),
        ].join("\n");
        const resNet = parseCapitalCsv(csvNetHeader, "Coinbase", "coinbase.csv");
        expect(resNet.capitalLots[0]!.proceedsCents).toBe(netProceedsCents);

        const reportedGain = sumSafeCents([netProceedsCents, -basisCents, roundingDrift]);
        const csvGainAligned = [
          "1a Code for digital asset,1d Date acquired,1e Date sold or disposed,1f Proceeds,1g Cost or other basis,Transaction Fee,Gain/Loss (USD),1099-DA Box",
          ["BTC", "2025-01-01", "2025-07-01", fmtUsd(netProceedsCents), fmtUsd(basisCents), fmtUsd(feeCents), fmtUsd(reportedGain), "G"]
            .map(q)
            .join(","),
        ].join("\n");
        const resGain = parseCapitalCsv(csvGainAligned, "Robinhood Crypto", "rh-crypto.csv");
        expect(resGain.capitalLots[0]!.proceedsCents).toBe(netProceedsCents);
      },
    });
  });

  it("Property BP-4: parses multiple valid capital-lot sections in IBKR-style multi-section CSVs without dropping later sections", () => {
    runProperty({
      name: "IBKR multi-section CSV parsing",
      runs: 30,
      baseSeed: 0x8b00_0004,
      generate: (rng) => ({
        stProceeds: rng.cents(100, 15_000),
        stBasis: rng.cents(100, 15_000),
        ltProceeds: rng.cents(100, 15_000),
        ltBasis: rng.cents(100, 15_000),
        comm: rng.int(50, 500),
      }),
      check: ({ stProceeds, stBasis, ltProceeds, ltBasis, comm }) => {
        const csv = [
          "Statement,Header,Field Name,Field Value",
          "Statement,Data,BrokerName,Interactive Brokers",
          "1099-B Short-Term,Header,ClientAccountID,Symbol,Description,Open DateTime,Close DateTime,Proceeds,Cost Basis,Comm/Fee,Box",
          `1099-B Short-Term,Data,U1001,NVDA,NVIDIA Corp,2025-01-10;09:30:00,2025-06-10;15:00:00,${dollarText(sumSafeCents([stProceeds, comm]), false)},${dollarText(stBasis, false)},-${dollarText(comm, false)},A`,
          `1099-B Short-Term,Total,U1001,,,,,,${dollarText(stProceeds, false)},${dollarText(stBasis, false)},0.00,`,
          "Dividends,Header,Currency,Date,Description,Amount",
          "Dividends,Data,USD,2025-03-15,MSFT Dividend,42.10",
          "1099-B Long-Term,Header,ClientAccountID,Symbol,Description,Open DateTime,Close DateTime,Proceeds,Cost Basis,Comm/Fee,Box",
          `1099-B Long-Term,Data,U1001,MSFT,Microsoft Corp,2022-01-10;09:30:00,2025-07-10;15:00:00,${dollarText(sumSafeCents([ltProceeds, comm]), false)},${dollarText(ltBasis, false)},-${dollarText(comm, false)},D`,
          `1099-B Long-Term,Total,U1001,,,,,,${dollarText(ltProceeds, false)},${dollarText(ltBasis, false)},0.00,`,
        ].join("\n");

        const parsed = parseCapitalCsv(csv, "Interactive Brokers", "ibkr-activity.csv");
        expect(parsed.dialect).toBe("ibkr");
        expect(parsed.capitalLots).toHaveLength(2);
        expect(sumSafeCents(parsed.capitalLots.map((l) => l.proceedsCents))).toBe(sumSafeCents([stProceeds, ltProceeds]));
        expect(sumSafeCents(parsed.capitalLots.map((l) => l.costBasisCents))).toBe(sumSafeCents([stBasis, ltBasis]));
        expect(parsed.capitalLots.map((l) => [l.symbol, l.term, l.covered])).toEqual([
          ["NVDA", "short", true],
          ["MSFT", "long", true],
        ]);
      },
    });
  });

  it("Property BP-5: enforces the shared row budget DURING XLSX decoding for dense rows, sparse high row indices, and multi-file budgets", async () => {
    await runAsyncProperty({
      name: "XLSX mid-decode row budget enforcement",
      runs: 15,
      baseSeed: 0x8b00_0005,
      generate: (rng) => ({ maxRows: rng.int(5, 20), excessRows: rng.int(2, 15), sparseAttack: rng.bool(0.5) }),
      check: async ({ maxRows, excessRows, sparseAttack }) => {
        if (sparseAttack) {
          const hugeRow = maxRows + excessRows + 50;
          const sparseZip = makeZip([
            {
              name: "xl/workbook.xml",
              content: `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="1099-B" sheetId="1" r:id="rId1"/></sheets></workbook>`,
            },
            {
              name: "xl/_rels/workbook.xml.rels",
              content: `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
            },
            {
              name: "xl/worksheets/sheet1.xml",
              content: `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Description</t></is></c><c r="B1" t="inlineStr"><is><t>Proceeds</t></is></c><c r="C1" t="inlineStr"><is><t>Cost Basis</t></is></c></row><row r="${hugeRow}"><c r="A${hugeRow}" t="inlineStr"><is><t>INVALID_TAIL</t></is></c><c r="B${hugeRow}" t="s"><v>999999</v></c></row></sheetData></worksheet>`,
            },
          ]);
          const budget: RowBudget = { max: maxRows, used: 0 };
          await expect(parseExcel1099(sparseZip, { broker: "Broker", rowBudget: budget })).rejects.toBeInstanceOf(IngestRowLimitError);
        } else {
          const totalRows = maxRows + excessRows;
          const rows: Array<Array<string | number>> = [
            ["Description", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis"],
            ...Array.from({ length: totalRows }, (_, i) => [`LOT-${i}`, "2025-01-01", "2025-05-01", 100, 90]),
          ];
          const bytes = makeXlsx([{ name: "1099-B", rows }]);
          const budget: RowBudget = { max: maxRows, used: 0 };
          await expect(parseExcel1099(bytes, { broker: "Broker", rowBudget: budget })).rejects.toBeInstanceOf(IngestRowLimitError);
          expect(budget.used).toBeLessThanOrEqual(maxRows + 1);
        }
      },
    });
  });

  it("Property BP-6: covers dialect detection and CSV/XLSX cent conservation across all 8 supported brokers", async () => {
    for (const broker of EIGHT_BROKERS) {
      const csvHeader = broker.digital
        ? [
            "1a Code for digital asset",
            "1d Date acquired",
            "1e Date sold or disposed",
            "1f Proceeds",
            "1g Cost or other basis",
            "1099-DA Box",
          ]
        : ["Description", "Symbol", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Form 8949 Box"];
      const csvRow = broker.digital
        ? ["BTC", "2025-01-05", "2025-06-15", "$1,250.50", "$1,000.25", "G"]
        : ["VTI ETF", "VTI", "2025-01-05", "2025-06-15", "$1,250.50", "$1,000.25", "A"];
      const csv = parseCapitalCsv([csvHeader.join(","), csvRow.map(q).join(",")].join("\n"), broker.name, `${broker.dialect}.csv`);
      const xlsx = await parseExcel1099(makeXlsx([{ name: broker.digital ? "Form 1099-DA" : "1099-B", rows: [csvHeader, csvRow] }]), {
        broker: broker.name,
        filename: `${broker.dialect}.xlsx`,
      });
      expect(csv.dialect).toBe(broker.dialect);
      expect(csv.capitalLots).toHaveLength(1);
      expect(xlsx.capitalLots).toHaveLength(1);
      expect(csv.capitalLots[0]!.proceedsCents).toBe(125_050);
      expect(xlsx.capitalLots[0]!.proceedsCents).toBe(125_050);
      expect(csv.capitalLots[0]!.costBasisCents).toBe(100_025);
      expect(xlsx.capitalLots[0]!.costBasisCents).toBe(100_025);
      expect(csv.capitalLots[0]!.covered).toBe(true);
      expect(xlsx.capitalLots[0]!.covered).toBe(true);
    }
  });
});
