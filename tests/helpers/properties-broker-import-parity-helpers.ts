import type { BrokerDialect } from "../../src/parsers/index.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import type { FixtureSheet } from "./excel-fixtures.js";
import { dollarText, type SeededRng } from "./property-harness.js";

export interface SyntheticLotSpec {
  symbol: string;
  name: string;
  cusip: string;
  acquired: string;
  sold: string;
  proceedsCents: number;
  basisCents: number;
  washCents: number;
  feeCents: number;
  term: "short" | "long";
  covered: boolean;
}

export type BrokerCase =
  "Fidelity" | "Charles Schwab" | "Vanguard" | "Robinhood" | "Interactive Brokers" | "E*Trade" | "Coinbase" | "Kraken";

export const ALL_EIGHT_BROKERS: readonly BrokerCase[] = [
  "Fidelity",
  "Charles Schwab",
  "Vanguard",
  "Robinhood",
  "Interactive Brokers",
  "E*Trade",
  "Coinbase",
  "Kraken",
];

export const EXPECTED_DIALECT: Record<BrokerCase, BrokerDialect> = {
  Fidelity: "fidelity",
  "Charles Schwab": "schwab",
  Vanguard: "vanguard",
  Robinhood: "robinhood",
  "Interactive Brokers": "ibkr",
  "E*Trade": "etrade",
  Coinbase: "coinbase",
  Kraken: "kraken",
};

export const csvQuote = (value: string): string => `"${value.replaceAll('"', '""')}"`;
export const csvRow = (cells: readonly string[]): string => cells.map(csvQuote).join(",");
export const fmtMoney = (cents: number): string => {
  const text = dollarText(cents, true);
  return cents < 0 ? `-$${text}` : `$${text}`;
};
export const box1099B = (l: SyntheticLotSpec) => (l.term === "short" ? (l.covered ? "A" : "B") : l.covered ? "D" : "E");
export const box1099Da = (l: SyntheticLotSpec) => (l.term === "short" ? (l.covered ? "G" : "H") : l.covered ? "J" : "K");

export function generateLotSpecs(rng: SeededRng, count: number, digital: boolean): SyntheticLotSpec[] {
  const tickers = digital ? ["BTC", "ETH", "SOL", "ADA", "AVAX"] : ["VTI", "MSFT", "SCHB", "NVDA", "VXUS"];
  return Array.from({ length: count }, (_, i) => {
    const symbol = tickers[i % tickers.length]!;
    const term = rng.pick(["short", "long"] as const);
    const acquiredYear = term === "long" ? rng.int(2020, 2023) : 2025;
    const acquiredMonth = term === "long" ? rng.int(1, 12) : rng.int(1, 5);
    const soldMonth = term === "long" ? rng.int(1, 12) : rng.int(6, 12);
    const day = rng.int(1, 27);
    const acquired = `${acquiredYear}-${String(acquiredMonth).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    const sold = `2025-${String(soldMonth).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    const feeCents = digital ? rng.int(0, 2_500) : 0;
    const netProceedsCents = rng.cents(50, 25_000);
    const basisCents = rng.cents(50, 25_000);
    const rawLoss = Math.max(0, basisCents - netProceedsCents);
    const washCents = !digital && rawLoss > 0 && rng.bool(0.4) ? rng.int(1, rawLoss) : 0;
    return {
      symbol,
      name: `${symbol} Synthetic ${i + 1}`,
      cusip: `00000${String(1000 + i)}`,
      acquired,
      sold,
      proceedsCents: sumSafeCents([netProceedsCents, feeCents]),
      basisCents,
      washCents,
      feeCents,
      term,
      covered: rng.bool(0.65),
    };
  });
}

export function buildBrokerFixture(
  broker: BrokerCase,
  lots: readonly SyntheticLotSpec[],
): { csv: string; sheets: FixtureSheet[]; expectedProceedsCents: number; expectedBasisCents: number; expectedWashCents: number } {
  const expectedProceedsCents = sumSafeCents(lots.map((l) => sumSafeCents([l.proceedsCents, -l.feeCents])));
  const expectedBasisCents = sumSafeCents(lots.map((l) => l.basisCents));
  const expectedWashCents = sumSafeCents(lots.map((l) => l.washCents));
  const finish = (csv: string, name: string, rows: string[][]) => ({
    csv,
    sheets: [{ name, rows }],
    expectedProceedsCents,
    expectedBasisCents,
    expectedWashCents,
  });

  if (broker === "Fidelity") {
    const header = [
      "Account",
      "Security Description",
      "Symbol",
      "CUSIP",
      "Date Acquired",
      "Date Sold",
      "Proceeds",
      "Cost Basis",
      "Wash Sale Loss Disallowed",
      "Term",
      "Covered",
    ];
    const body = lots.map((l) => [
      "ACCT-FID-001",
      l.name,
      l.symbol,
      l.cusip,
      l.acquired,
      l.sold,
      fmtMoney(l.proceedsCents),
      fmtMoney(l.basisCents),
      l.washCents ? fmtMoney(l.washCents) : "--",
      l.term === "short" ? "Short Term" : "Long Term",
      l.covered ? "Yes" : "No",
    ]);
    const csv = [
      header.join(","),
      ...body.map(csvRow),
      csvRow([
        "",
        "Short-Term Total",
        "",
        "",
        "",
        "",
        fmtMoney(expectedProceedsCents),
        fmtMoney(expectedBasisCents),
        fmtMoney(expectedWashCents),
        "",
        "",
      ]),
      csvQuote("The data and information in this spreadsheet are provided for informational purposes only."),
    ].join("\r\n");
    return finish(csv, "Realized Gain Loss", [header, ...body]);
  }

  if (broker === "Charles Schwab") {
    const header = [
      "Symbol",
      "Name",
      "Opened Date",
      "Closed Date",
      "Proceeds",
      "Cost Basis (CB)",
      "Wash Sale?",
      "Disallowed Loss",
      "Term",
      "8949 Code",
    ];
    const body = lots.map((l) => [
      l.symbol,
      l.name,
      l.acquired,
      l.sold,
      fmtMoney(l.proceedsCents),
      fmtMoney(l.basisCents),
      l.washCents > 0 ? "Yes" : "No",
      l.washCents ? fmtMoney(l.washCents) : "$0.00",
      l.term === "short" ? "Short Term" : "Long Term",
      `Box ${box1099B(l)}`,
    ]);
    const csv = [
      "Realized Gain/Loss - Lot Details,2025",
      header.join(","),
      ...body.map(csvRow),
      csvRow(["Total", "", "", "", fmtMoney(expectedProceedsCents), fmtMoney(expectedBasisCents), "", fmtMoney(expectedWashCents), "", ""]),
    ].join("\n");
    return finish(csv, "Realized Gain Loss", [["Realized Gain/Loss - Lot Details"], header, ...body]);
  }

  if (broker === "Vanguard") {
    const header = [
      "Account Number",
      "Investment Name",
      "Symbol",
      "CUSIP",
      "Acquisition Date",
      "Sale Date",
      "Net Proceeds",
      "Cost or Other Basis",
      "Commission",
      "Wash Sale Loss Disallowed",
      "Cost Basis Reported to IRS",
      "Holding Period",
    ];
    const body = lots.map((l) => [
      "VGD-1001",
      l.name,
      l.symbol,
      l.cusip,
      l.acquired,
      l.sold,
      fmtMoney(l.proceedsCents),
      fmtMoney(l.basisCents),
      "$4.95",
      l.washCents ? fmtMoney(l.washCents) : "$0.00",
      l.covered ? "Yes" : "No",
      l.term === "short" ? "Short-term" : "Long-term",
    ]);
    return finish(`\uFEFF${[header.join(","), ...body.map(csvRow)].join("\n")}`, "1099-B", [header, ...body]);
  }

  if (broker === "Robinhood") {
    const header = [
      "Description of property",
      "Symbol",
      "1b Date acquired",
      "1c Date sold or disposed",
      "1d Proceeds",
      "1e Cost or other basis",
      "1f Code(s)",
      "1g Wash sale loss disallowed",
      "Form 8949 Category",
    ];
    const body = lots.map((l) => [
      l.name,
      l.symbol,
      l.acquired,
      l.sold,
      fmtMoney(l.proceedsCents),
      fmtMoney(l.basisCents),
      l.washCents > 0 ? "W" : "",
      l.washCents ? fmtMoney(l.washCents) : "0.00",
      box1099B(l),
    ]);
    return finish([header.join(","), ...body.map(csvRow)].join("\r\n"), "1099-B", [header, ...body]);
  }

  if (broker === "Interactive Brokers") {
    const header = [
      "1099-B",
      "Header",
      "ClientAccountID",
      "Symbol",
      "Description",
      "CUSIP",
      "Open DateTime",
      "Close DateTime",
      "Proceeds",
      "Cost Basis",
      "Comm/Fee",
      "Wash Sale Disallowed",
      "Term",
      "Box",
    ];
    const commCents = 150;
    const body = lots.map((l) => [
      "1099-B",
      "Data",
      "U9990001",
      l.symbol,
      l.name,
      l.cusip,
      `${l.acquired};09:35:00`,
      `${l.sold};15:50:00`,
      dollarText(sumSafeCents([l.proceedsCents, commCents]), false),
      dollarText(l.basisCents, false),
      `-${dollarText(commCents, false)}`,
      dollarText(l.washCents, false),
      l.term === "short" ? "ST" : "LT",
      box1099B(l),
    ]);
    const csv = [
      "Statement,Header,Field Name,Field Value",
      "Statement,Data,BrokerName,Interactive Brokers",
      header.join(","),
      ...body.map(csvRow),
      [
        "1099-B",
        "Total",
        "",
        "",
        "",
        "",
        "",
        "",
        dollarText(expectedProceedsCents, false),
        dollarText(expectedBasisCents, false),
        "0.00",
        dollarText(expectedWashCents, false),
        "",
        "",
      ].join(","),
      "Dividends,Header,Currency,Date,Description,Amount",
      "Dividends,Data,USD,2025-06-15,Synthetic Div,12.50",
    ].join("\n");
    return finish(csv, "1099-B", [header, ...body]);
  }

  if (broker === "E*Trade") {
    const header = [
      "Record Type",
      "Symbol",
      "Security Description",
      "Date Acquired",
      "Date Sold",
      "Total Proceeds",
      "Total Cost",
      "Deferred Loss",
      "Adjustments Code",
      "Adjustment Amount",
      "Adjusted Gain/Loss",
      "Capital Gains Status",
      "Covered",
    ];
    const body = lots.map((l) => [
      "Sell",
      l.symbol,
      l.name,
      l.acquired,
      l.sold,
      fmtMoney(l.proceedsCents),
      fmtMoney(l.basisCents),
      l.washCents ? fmtMoney(l.washCents) : "$0.00",
      l.washCents > 0 ? "W" : "",
      l.washCents ? fmtMoney(l.washCents) : "$0.00",
      fmtMoney(sumSafeCents([l.proceedsCents, -l.basisCents, l.washCents])),
      l.term === "short" ? "Short Term" : "Long Term",
      l.covered ? "Covered" : "Non-Covered",
    ]);
    const csv = [
      header.join(","),
      ...body.map(csvRow),
      csvRow([
        "Summary",
        "",
        "",
        "",
        "",
        fmtMoney(expectedProceedsCents),
        fmtMoney(expectedBasisCents),
        fmtMoney(expectedWashCents),
        "",
        "",
        "",
        "",
        "",
      ]),
    ].join("\n");
    return finish(csv, "Gains and Losses", [header, ...body]);
  }

  if (broker === "Coinbase") {
    const header = [
      "1a Code for digital asset",
      "1b Name of digital asset",
      "1d Date acquired",
      "1e Date sold or disposed",
      "1f Proceeds",
      "1g Cost or other basis",
      "Fee (USD)",
      "Form 8949 Box",
      "Transaction Type",
    ];
    const body = lots.map((l) => [
      l.symbol,
      l.name,
      `${l.acquired}T10:15:00Z`,
      `${l.sold}T16:40:00Z`,
      fmtMoney(l.proceedsCents),
      fmtMoney(l.basisCents),
      fmtMoney(l.feeCents),
      box1099Da(l),
      "Sell",
    ]);
    const csv = [
      header.join(","),
      ...body.map(csvRow),
      csvRow(["ETH", "Ethereum", "", "", "$45.00", "", "$0.00", "", "Staking Income"]),
      csvRow(["Total", "", "", "", fmtMoney(expectedProceedsCents), fmtMoney(expectedBasisCents), "$0.00", "", ""]),
    ].join("\n");
    return finish(csv, "Form 1099-DA", [header, ...body]);
  }

  const header = [
    "Currency",
    "Date Received",
    "Date Disposed",
    "Gross Proceeds (USD)",
    "Basis (USD)",
    "Trading Fee (USD)",
    "Term",
    "Transaction Type",
    "1099-DA Box",
  ];
  const body = lots.map((l) => [
    l.symbol,
    `${l.acquired} 08:00:00 UTC`,
    `${l.sold} 19:20:00 UTC`,
    fmtMoney(l.proceedsCents),
    fmtMoney(l.basisCents),
    fmtMoney(l.feeCents),
    l.term === "short" ? "Short-term" : "Long-term",
    "Trade",
    box1099Da(l),
  ]);
  return finish([header.join(","), ...body.map(csvRow)].join("\n"), "Form 1099-DA", [header, ...body]);
}
