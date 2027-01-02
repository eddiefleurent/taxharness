import { describe, expect, it } from "vitest";
import { parseCapitalCsv, parseCapitalRows, readCsv } from "../../src/parsers/broker-csv.js";
import { parseExcel1099 } from "../../src/parsers/excel.js";
import { detectBrokerDialect, isCapitalHeaderRow, validateBrokerCsv } from "../../src/parsers/index.js";
import { form8949Box } from "../../src/tax/form-8949-boxes.js";
import { makeXlsx } from "../helpers/excel-fixtures.js";
import { runAsyncProperty, runProperty } from "../helpers/property-harness.js";

const usd = (cents: number): string => {
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100).toLocaleString("en-US");
  const frac = String(abs % 100).padStart(2, "0");
  return cents < 0 ? `($${whole}.${frac})` : `$${whole}.${frac}`;
};

const q = (cell: string): string => `"${cell.replaceAll('"', '""')}"`;

function oracleDigitalBox(term: "short" | "long", brokerReported: boolean, covered: boolean): string {
  if (!brokerReported) return term === "short" ? "I" : "L";
  if (covered) return term === "short" ? "G" : "J";
  return term === "short" ? "H" : "K";
}

function parseCsvBoth(csv: string, broker = "Brokerage", filename = "report.csv") {
  const streamed = parseCapitalCsv(csv, broker, filename);
  const materialized = parseCapitalRows(readCsv(csv), broker, filename);
  expect(materialized).toEqual(streamed);
  return streamed;
}

describe("PR #1128 review findings: Form 1099-DA and multi-broker parser regressions", () => {
  it("skips capital subtotal rows like Total Equities, Total in USD, Grand Total Proceeds, and Total Cost Basis without double-counting while keeping Total-prefixed dividend payers", async () => {
    const subtotalLabels = [
      "Total Equities",
      "Total in USD",
      "Grand Total Proceeds",
      "Total Cost Basis",
      "Subtotal Equities",
      "Grand Total",
    ] as const;

    await runAsyncProperty({
      name: "capital subtotals skipped in csv and xlsx",
      runs: 24,
      baseSeed: 0x1128_0001,
      generate: (rng) => ({
        label: rng.pick(subtotalLabels),
        proceeds: rng.cents(500, 100_000),
        basis: rng.cents(500, 100_000),
        divCents: rng.cents(100, 50_000),
      }),
      check: async ({ label, proceeds, basis, divCents }) => {
        const header = ["Description", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Covered"];
        const saleRow = ["10 AAPL", "2025-02-01", "2026-06-15", usd(proceeds), usd(basis), "Yes"];
        const totalRow = [label, "", "", usd(proceeds), usd(basis), ""];
        const csv = [header.map(q).join(","), saleRow.map(q).join(","), totalRow.map(q).join(",")].join("\n");

        const csvResult = parseCsvBoth(csv, "Brokerage", "subtotals.csv");
        const xlsxResult = await parseExcel1099(makeXlsx([{ name: "1099-B", rows: [header, saleRow, totalRow] }]), {
          broker: "Brokerage",
          filename: "subtotals.xlsx",
        });

        for (const res of [csvResult, xlsxResult]) {
          expect(res.capitalLots).toHaveLength(1);
          expect(res.capitalLots[0]?.proceedsCents).toBe(proceeds);
          expect(res.capitalLots[0]?.costBasisCents).toBe(basis);
          expect(res.warnings.some((w) => /skipped a total row/i.test(w))).toBe(true);
        }

        const divCsv = [
          "1099-DIV,PAYER NAME 1,ORDINARY DIV,QUALIFIED DIV,STATE",
          `1099-DIV,Total Energies,${q(usd(divCents))},${q(usd(divCents))},CA`,
          `1099-DIV,Grand Total Proceeds,${q(usd(divCents))},${q(usd(divCents))},`,
        ].join("\n");
        const divRes = parseCsvBoth(divCsv, "Brokerage", "consolidated.csv");
        expect(divRes.form1099Divs).toHaveLength(1);
        expect(divRes.form1099Divs?.[0]?.payer).toBe("Total Energies");
        expect(divRes.form1099Divs?.[0]?.box1aOrdinaryDividendsCents).toBe(divCents);
      },
    });
  });

  it("never silently drops untagged 1099-DIV or 1099-INT sections following a capital-lot table in CSV", () => {
    runProperty({
      name: "untagged income section after capital table warns or imports",
      runs: 20,
      baseSeed: 0x1128_0002,
      generate: (rng) => ({
        form: rng.pick(["DIV", "INT"] as const),
        layout: rng.pick(["box_rows", "two_col_table"] as const),
        proceeds: rng.cents(1000, 100_000),
        basis: rng.cents(1000, 100_000),
        income: rng.cents(100, 50_000),
      }),
      check: ({ form, layout, proceeds, basis, income }) => {
        const lines = [
          "Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Covered",
          `10 MSFT,2025-01-10,2026-04-20,${q(usd(proceeds))},${q(usd(basis))},Yes`,
          `Form 1099-${form}`,
        ];
        if (layout === "box_rows") {
          lines.push(form === "DIV" ? `Ordinary Dividends,${q(usd(income))}` : `Interest Income,${q(usd(income))}`);
        } else {
          lines.push(form === "DIV" ? "Payer,Ordinary Div" : "Payer,Interest Income");
          lines.push(`Vanguard,${q(usd(income))}`);
        }
        const res = parseCsvBoth(lines.join("\n"), "Brokerage", "mixed.csv");
        expect(res.capitalLots).toHaveLength(1);
        expect(res.capitalLots[0]?.proceedsCents).toBe(proceeds);
        const importedIncome = form === "DIV" ? (res.form1099Divs?.length ?? 0) : (res.form1099Ints?.length ?? 0);
        const warned = res.warnings.some((w) => new RegExp(`1099-${form}`, "i").test(w) && /unsupported|ignored/i.test(w));
        expect(importedIncome > 0 || warned).toBe(true);
      },
    });
  });

  it("aligns CSV prescan and section processor boundaries across repeated pagination headers and form banners", () => {
    runProperty({
      name: "csv logical block boundaries across pagination and form banners",
      runs: 20,
      baseSeed: 0x1128_0003,
      generate: (rng) => ({
        proceeds1: rng.cents(1000, 80_000),
        basis1: rng.cents(1000, 80_000),
        proceeds2: rng.cents(1000, 80_000),
        basis2: rng.cents(1000, 80_000),
      }),
      check: ({ proceeds1, basis1, proceeds2, basis2 }) => {
        const ibkrHeader = "Asset Category,Symbol,Date/Time,Quantity,Proceeds,Basis,Realized P/L,Code,DataDiscriminator";
        const ibkrCsv = [
          ibkrHeader,
          `Stocks,AAPL,2026-05-10,-10,${(proceeds1 / 100).toFixed(2)},${(-basis1 / 100).toFixed(2)},${((proceeds1 - basis1) / 100).toFixed(2)},C,Trade`,
          ibkrHeader,
          `Stocks,AAPL,2026-05-10,-10,${(proceeds1 / 100).toFixed(2)},${(-basis1 / 100).toFixed(2)},${((proceeds1 - basis1) / 100).toFixed(2)},C,Order`,
        ].join("\n");
        const ibkrRes = parseCsvBoth(ibkrCsv, "Interactive Brokers", "ibkr-paginated.csv");
        expect(ibkrRes.capitalLots).toHaveLength(1);
        expect(ibkrRes.capitalLots[0]?.proceedsCents).toBe(proceeds1);
        expect(ibkrRes.capitalLots[0]?.costBasisCents).toBe(basis1);

        const sharedHeader = "Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Box";
        const mixedCsv = [
          "Form 1099-B",
          sharedHeader,
          `10 AAPL,2025-01-10,2026-05-10,${q(usd(proceeds1))},${q(usd(basis1))},`,
          "Form 1099-DA",
          `0.5 BTC,2024-01-10,2026-06-15,${q(usd(proceeds2))},${q(usd(basis2))},K`,
        ].join("\n");
        const mixedRes = parseCsvBoth(mixedCsv, "Brokerage", "mixed-forms.csv");
        expect(mixedRes.capitalLots).toHaveLength(2);
        expect(mixedRes.capitalLots[0]?.source).toBe("1099-b");
        expect(mixedRes.capitalLots[1]?.source).toBe("crypto");
        expect(form8949Box(mixedRes.capitalLots[1]!)).toBe("K");

        const paginatedCryptoCsv = [
          sharedHeader,
          `0.25 ETH,2024-01-10,2026-05-10,${q(usd(proceeds1))},${q(usd(basis1))},`,
          sharedHeader,
          `0.5 BTC,2024-01-10,2026-06-15,${q(usd(proceeds2))},${q(usd(basis2))},K`,
        ].join("\n");
        const cryptoRes = parseCsvBoth(paginatedCryptoCsv, "Brokerage", "paginated-crypto.csv");
        expect(cryptoRes.capitalLots).toHaveLength(2);
        expect(cryptoRes.capitalLots[0]?.source).toBe("crypto");
        expect(cryptoRes.capitalLots[1]?.source).toBe("crypto");
      },
    });
  });

  it("discards incompatible stock reporting box banners when a distinct 1099-DA table opens while preserving compatible banners in CSV and XLSX", async () => {
    await runAsyncProperty({
      name: "distinct 1099-da header reconciles prior stock banner",
      runs: 20,
      baseSeed: 0x1128_0004,
      generate: (rng) => ({
        stockProceeds: rng.cents(1000, 100_000),
        stockBasis: rng.cents(1000, 100_000),
        cryptoProceeds: rng.cents(1000, 100_000),
      }),
      check: async ({ stockProceeds, stockBasis, cryptoProceeds }) => {
        const rows = [
          ["Short-Term Transactions — Code A"],
          ["Description", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis"],
          ["10 AAPL", "2026-01-10", "2026-04-15", usd(stockProceeds), usd(stockBasis)],
          ["DTI", "Box 1d Date Acquired", "Box 1e Date Sold", "Box 1f Proceeds"],
          ["4H95J0R2X", "2024-01-10", "2026-06-15", usd(cryptoProceeds)],
        ];
        const csv = rows.map((r) => r.map(q).join(",")).join("\n");
        const csvRes = parseCsvBoth(csv, "Brokerage", "stock-then-da.csv");
        const xlsxRes = await parseExcel1099(makeXlsx([{ name: "Transactions", rows }]), {
          broker: "Brokerage",
          filename: "stock-then-da.xlsx",
        });

        for (const res of [csvRes, xlsxRes]) {
          expect(res.capitalLots).toHaveLength(2);
          const stockLot = res.capitalLots[0]!;
          const cryptoLot = res.capitalLots[1]!;
          expect(stockLot.source).toBe("1099-b");
          expect(stockLot.term).toBe("short");
          expect(form8949Box(stockLot)).toBe("A");
          expect(cryptoLot.source).toBe("crypto");
          expect(cryptoLot.term).toBe("long");
          expect(cryptoLot.covered).toBe(false);
          expect(form8949Box(cryptoLot)).toBe("K");
        }

        const compatRows = [
          ["Form 1099-DA — Long-Term Noncovered"],
          ["DTI", "Box 1d Date Acquired", "Box 1e Date Sold", "Box 1f Proceeds"],
          ["4H95J0R2X", "Various", "2026-06-15", usd(cryptoProceeds)],
        ];
        const compatCsv = parseCsvBoth(compatRows.map((r) => r.map(q).join(",")).join("\n"), "Brokerage", "compat-da.csv");
        const compatXlsx = await parseExcel1099(makeXlsx([{ name: "Transactions", rows: compatRows }]), {
          broker: "Brokerage",
          filename: "compat-da.xlsx",
        });
        for (const res of [compatCsv, compatXlsx]) {
          expect(res.capitalLots).toHaveLength(1);
          expect(res.capitalLots[0]?.source).toBe("crypto");
          expect(res.capitalLots[0]?.term).toBe("long");
          expect(res.capitalLots[0]?.covered).toBe(false);
          expect(form8949Box(res.capitalLots[0]!)).toBe("K");
        }
      },
    });
  });

  it("retains Not Reported to You on Form 1099-DA banner status when Covered is No or blank, while explicit reporting flags or boxes override in CSV and XLSX", async () => {
    await runAsyncProperty({
      name: "not-reported banner preserved with covered=no in csv and xlsx",
      runs: 24,
      baseSeed: 0x1128_0005,
      generate: (rng) => ({
        longTerm: rng.bool(0.5),
        coveredCell: rng.pick(["No", "Noncovered", ""] as const),
        proceeds: rng.cents(1000, 100_000),
        basis: rng.cents(1000, 100_000),
      }),
      check: async ({ longTerm, coveredCell, proceeds, basis }) => {
        const termHeading = longTerm ? "Long-Term" : "Short-Term";
        const acq = longTerm ? "2024-01-10" : "2026-02-10";
        const rows = [
          [`Form 1099-DA — ${termHeading} Transactions Not Reported to You on Form 1099-DA`],
          ["Description", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Covered"],
          ["0.5 BTC", acq, "2026-07-15", usd(proceeds), usd(basis), coveredCell],
        ];
        const csv = rows.map((r) => r.map(q).join(",")).join("\n");
        const csvRes = parseCsvBoth(csv, "Brokerage", "nonbroker-da.csv");
        const xlsxRes = await parseExcel1099(makeXlsx([{ name: "Sheet1", rows }]), { broker: "Brokerage", filename: "nonbroker-da.xlsx" });

        const expectedBox = oracleDigitalBox(longTerm ? "long" : "short", false, false);
        for (const res of [csvRes, xlsxRes]) {
          expect(res.capitalLots).toHaveLength(1);
          const lot = res.capitalLots[0]!;
          expect(lot.source).toBe("crypto");
          expect(lot.reportedOn1099B).toBe(false);
          expect(lot.covered).toBe(false);
          expect(form8949Box(lot)).toBe(expectedBox);
        }

        const overrideRows = [
          [`Form 1099-DA — ${termHeading} Transactions Not Reported to You on Form 1099-DA`],
          ["Description", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Covered", "Reported on 1099-DA"],
          ["0.5 BTC", acq, "2026-07-15", usd(proceeds), usd(basis), "No", "Yes"],
        ];
        const overrideCsv = parseCsvBoth(overrideRows.map((r) => r.map(q).join(",")).join("\n"), "Brokerage", "override-da.csv");
        const overrideXlsx = await parseExcel1099(makeXlsx([{ name: "Sheet1", rows: overrideRows }]), {
          broker: "Brokerage",
          filename: "override-da.xlsx",
        });
        const expectedOverrideBox = oracleDigitalBox(longTerm ? "long" : "short", true, false);
        for (const res of [overrideCsv, overrideXlsx]) {
          expect(res.capitalLots).toHaveLength(1);
          expect(res.capitalLots[0]?.reportedOn1099B).toBe(true);
          expect(form8949Box(res.capitalLots[0]!)).toBe(expectedOverrideBox);
        }
      },
    });
  });

  it("validates gross-proceeds-only 1099-DA CSV exports with a preceding title row and preserves broker identity", () => {
    runProperty({
      name: "gross-proceeds 1099-da validation and dialect identity",
      runs: 20,
      baseSeed: 0x1128_0006,
      generate: (rng) => ({
        title: rng.pick(["2025 Form 1099-DA Digital Asset Proceeds", "Tax Year 2025 Statement", "Robinhood Crypto 1099-DA"] as const),
        proceeds: rng.cents(1000, 100_000),
      }),
      check: ({ title, proceeds }) => {
        const csv = [
          q(title),
          "1a Code for Digital Asset,1b Name of Digital Asset,1d Date Acquired,1e Date Sold,1f Proceeds,9 Noncovered Security",
          `4H95J0R2X,Bitcoin,2024-01-10,2025-11-15,${q(usd(proceeds))},Yes`,
        ].join("\n");
        const validation = validateBrokerCsv(csv, "robinhood", "export.csv");
        expect(validation.ok).toBe(true);
        expect(validation.missingColumns).toEqual([]);
        expect(validation.lotCount).toBe(1);
        expect(validation.detectedDialect).toBe("robinhood_crypto");

        const headerRow = readCsv(csv).find(isCapitalHeaderRow);
        expect(headerRow?.[0]).toBe("1a Code for Digital Asset");
        expect(detectBrokerDialect(headerRow ?? [], "", "")).toBe("coinbase");
      },
    });
  });

  it("recognizes standalone Form 1099-DA Summary banners on generic XLSX sheets with generic headers", async () => {
    await runAsyncProperty({
      name: "form 1099-da summary banner sets crypto context",
      runs: 20,
      baseSeed: 0x1128_0007,
      generate: (rng) => ({ proceeds: rng.cents(1000, 100_000), basis: rng.cents(1000, 100_000) }),
      check: async ({ proceeds, basis }) => {
        const rows = [
          ["Form 1099-DA Summary"],
          ["Description", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis"],
          ["0.5 BTC", "2024-01-10", "2026-06-15", usd(proceeds), usd(basis)],
        ];
        const xlsxRes = await parseExcel1099(makeXlsx([{ name: "Sheet1", rows }]), { broker: "Brokerage", filename: "statement.xlsx" });
        expect(xlsxRes.capitalLots).toHaveLength(1);
        expect(xlsxRes.capitalLots[0]?.source).toBe("crypto");

        const csvRes = parseCsvBoth(rows.map((r) => r.map(q).join(",")).join("\n"), "Brokerage", "statement.csv");
        expect(csvRes.capitalLots).toHaveLength(1);
        expect(csvRes.capitalLots[0]?.source).toBe("crypto");
      },
    });
  });

  it("imports crypto purchase-history CSVs containing a DTI column as capital acquisitions", () => {
    runProperty({
      name: "purchase-history csv with dti column imports acquisitions",
      runs: 20,
      baseSeed: 0x1128_0008,
      generate: (rng) => ({
        asset: rng.pick(["BTC", "ETH", "SOL"] as const),
        dti: rng.pick(["4H95J0R2X", "X9J9K872S", "20J63Z4N3"] as const),
        basis: rng.cents(500, 200_000),
      }),
      check: ({ asset, dti, basis }) => {
        const csv = ["Date Acquired,Asset,Quantity,Cost Basis,DTI", `2026-01-15,${asset},0.5,${q(usd(basis))},${dti}`].join("\n");
        const res = parseCsvBoth(csv, "Coinbase", "purchases.csv");
        expect(res.capitalLots).toHaveLength(0);
        expect(res.capitalAcquisitions).toHaveLength(1);
        expect(res.capitalAcquisitions?.[0]?.costBasisCents).toBe(basis);
        expect(res.capitalAcquisitions?.[0]?.quantity).toBe(0.5);
        expect(res.capitalAcquisitions?.[0]?.dateAcquired).toBe("2026-01-15");
      },
    });
  });

  it("preserves covered Form 1099-DA banner coverage when only a reporting column is present while honoring row-level reporting overrides in CSV and XLSX", async () => {
    await runAsyncProperty({
      name: "covered 1099-da banner with reporting-only column routes to G/J/I/L/H/K",
      runs: 24,
      baseSeed: 0x1128_0009,
      generate: (rng) => ({
        longTerm: rng.bool(0.5),
        headerCol: rng.pick(["Reported on 1099-DA", "Non-Broker Transaction"] as const),
        brokerReported: rng.pick([true, false, undefined] as const),
        hasBasis: rng.bool(0.75),
        proceeds: rng.cents(1000, 100_000),
        basis: rng.cents(1000, 100_000),
      }),
      check: async ({ longTerm, headerCol, brokerReported, hasBasis, proceeds, basis }) => {
        const termHeading = longTerm ? "Long-Term" : "Short-Term";
        const acq = longTerm ? "2024-01-10" : "2026-02-10";
        const flagCell =
          brokerReported === undefined
            ? ""
            : headerCol === "Reported on 1099-DA"
              ? brokerReported
                ? "Broker-Reported"
                : "Non-Broker"
              : brokerReported
                ? "No"
                : "Yes";
        const basisCell = hasBasis ? usd(basis) : "";
        const rows = [
          [`Form 1099-DA — ${termHeading} Covered`],
          ["Description", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", headerCol],
          ["0.5 BTC", acq, "2026-07-15", usd(proceeds), basisCell, flagCell],
        ];
        const csvRes = parseCsvBoth(rows.map((r) => r.map(q).join(",")).join("\n"), "Brokerage", "covered-reporting-only.csv");
        const xlsxRes = await parseExcel1099(makeXlsx([{ name: "Sheet1", rows }]), {
          broker: "Brokerage",
          filename: "covered-reporting-only.xlsx",
        });

        const expectedReported = brokerReported ?? true;
        const expectedCovered = expectedReported && hasBasis;
        const expectedBox = oracleDigitalBox(longTerm ? "long" : "short", expectedReported, expectedCovered);
        for (const res of [csvRes, xlsxRes]) {
          expect(res.capitalLots).toHaveLength(1);
          const lot = res.capitalLots[0]!;
          expect(lot.source).toBe("crypto");
          expect(lot.covered).toBe(expectedCovered);
          expect(lot.reportedOn1099B).toBe(brokerReported);
          expect(form8949Box(lot)).toBe(expectedBox);
        }
      },
    });
  });

  it("lets explicit Reported on 1099-DA values override a Not Reported banner when no coverage column exists", async () => {
    await runAsyncProperty({
      name: "not-reported 1099-da banner with reporting-only column honors explicit Yes/No/blank",
      runs: 24,
      baseSeed: 0x1128_000a,
      generate: (rng) => ({
        longTerm: rng.bool(0.5),
        flag: rng.pick(["Yes", "No", ""] as const),
        proceeds: rng.cents(1000, 100_000),
        basis: rng.cents(1000, 100_000),
      }),
      check: async ({ longTerm, flag, proceeds, basis }) => {
        const termHeading = longTerm ? "Long-Term" : "Short-Term";
        const acq = longTerm ? "2024-01-10" : "2026-02-10";
        const rows = [
          [`Form 1099-DA — ${termHeading} Transactions Not Reported to You on Form 1099-DA`],
          ["Description", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Reported on 1099-DA"],
          ["0.5 BTC", acq, "2026-07-15", usd(proceeds), usd(basis), flag],
        ];
        const csvRes = parseCsvBoth(rows.map((r) => r.map(q).join(",")).join("\n"), "Brokerage", "not-reported-reporting-only.csv");
        const xlsxRes = await parseExcel1099(makeXlsx([{ name: "Sheet1", rows }]), {
          broker: "Brokerage",
          filename: "not-reported-reporting-only.xlsx",
        });

        const expectedReported = flag === "Yes";
        const expectedBox = oracleDigitalBox(longTerm ? "long" : "short", expectedReported, false);
        for (const res of [csvRes, xlsxRes]) {
          expect(res.capitalLots).toHaveLength(1);
          const lot = res.capitalLots[0]!;
          expect(lot.source).toBe("crypto");
          expect(lot.covered).toBe(false);
          expect(lot.reportedOn1099B).toBe(expectedReported);
          expect(form8949Box(lot)).toBe(expectedBox);
        }
      },
    });
  });
});
