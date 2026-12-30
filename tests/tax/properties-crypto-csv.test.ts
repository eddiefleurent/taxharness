import { describe, expect, it } from "vitest";
import { parseCapitalCsv } from "../../src/parsers/index.js";
import type { CapitalLot } from "../../src/tax/core/schemas.js";

function parseCapitalLotsCsv(
  csvText: string,
  source: "crypto" | "1099-b",
  broker: string,
  onWarning: (message: string) => void = () => undefined,
): CapitalLot[] {
  if (!csvText.trim()) return [];
  const idPrefix = `${source}-${broker.toLowerCase().replace(/\W+/g, "-")}`;
  let lotNumber = 0;
  const { capitalLots, warnings } = parseCapitalCsv(csvText, broker, "", { source, lotId: () => `${idPrefix}-${++lotNumber}` });
  for (const message of warnings) onWarning(message);
  return capitalLots;
}

import { importStructuredDocument, type StructuredImportSink } from "../../src/pipeline/structured-import.js";
import { dollarText, runAsyncProperty } from "../helpers/property-harness.js";

const layouts = [
  {
    broker: "Coinbase",
    header: [
      "Asset",
      "Date Acquired",
      "Date Sold",
      "Proceeds (USD)",
      "Cost Basis (USD)",
      "Gain/Loss",
      "Holding Period",
      "Transaction Type",
    ],
    order: [0, 1, 2, 3, 4, 5, 6, 7],
  },
  {
    broker: "Kraken",
    header: [
      "Currency",
      "Date Received",
      "Date Disposed",
      "Gross Proceeds (USD)",
      "Basis (USD)",
      "Gain/Loss (USD)",
      "Term",
      "Transaction Type",
    ],
    order: [0, 1, 2, 3, 4, 5, 6, 7],
  },
  {
    broker: "CoinTracker",
    header: [
      "Description",
      "Date Acquired",
      "Date Sold or Disposed",
      "Sales Proceeds",
      "Cost or Other Basis",
      "Gain or Loss",
      "Term",
      "Type",
    ],
    order: [0, 1, 2, 3, 4, 5, 6, 7],
  },
  {
    broker: "Koinly",
    header: [
      "Date Sold",
      "Date Acquired",
      "Asset",
      "Cost (USD)",
      "Proceeds (USD)",
      "Gain / loss (USD)",
      "Holding Period",
      "Transaction Type",
    ],
    order: [2, 1, 0, 4, 3, 5, 6, 7],
  },
];

const quote = (cell: string) => `"${cell.replaceAll('"', '""')}"`;

describe("Crypto capital CSV properties", () => {
  it.each(layouts)("imports $broker-style disposals and reports excluded income and missing basis", async ({ broker, header, order }) => {
    await runAsyncProperty({
      name: `${broker} capital CSV`,
      baseSeed: 73_000,
      runs: 80,
      generate: (rng) => ({
        proceeds: rng.int(100_000, 99_999_999),
        basis: rng.int(100_000, 99_999_999),
        suffix: rng.int(1, 100_000),
        newline: rng.bool() ? "\r\n" : "\n",
        missing: rng.pick(["", "UNKNOWN", "N/A", "--"]),
        incomeHasAmount: rng.bool(),
        income: rng.pick(["staking", "ReWaRd", "airdrop", "interest", "mining", "income", "Staking Reward"]),
      }),
      check: async ({ proceeds, basis, suffix, newline, missing, incomeHasAmount, income }) => {
        const description = `Asset ${suffix}, "lot"${newline}detail`;
        const acquired = "2024-01-01";
        const sold = "2025-03-01";
        const row = (cost: string, type: string, proceedsText: string) => {
          const cells = [description, acquired, sold, proceedsText, cost, "", "Long Term", type];
          return order.map((index) => quote(cells[index]!)).join(",");
        };
        const proceedsText = `$${dollarText(proceeds, true)}`;
        const csv = [
          header.map(quote).join(","),
          "",
          row(`$${dollarText(basis, true)}`, "sell", proceedsText),
          row(missing, "sell", proceedsText),
          row("0.00", "sell", proceedsText),
          row("", income, incomeHasAmount ? proceedsText : ""),
        ].join(newline);
        const sink: StructuredImportSink = {
          capitalLots: [],
          structured1099Ints: [],
          structured1099Divs: [],
          importWarnings: [],
          txfRecordCounts: new Map(),
          duplicatesDropped: 0,
        };
        const filename = `${broker}-gains.csv`;
        expect(await importStructuredDocument({ filename, mimeType: "text/csv", content: csv, brokerHint: broker }, 0, sink)).toBe(true);

        const warnings: string[] = [];
        const lots = parseCapitalLotsCsv(csv, "crypto", broker, (message) => warnings.push(message));
        expect(lots.map((lot) => lot.id)).toEqual([1, 2, 3].map((n) => `crypto-${broker.toLowerCase()}-${n}`));
        const expected = [basis, 0, 0].map((costBasisCents) => ({
          source: "crypto",
          broker,
          covered: false,
          description,
          proceedsCents: proceeds,
          costBasisCents,
          dateAcquired: acquired,
          dateSold: sold,
          term: "long",
        }));
        expect(lots).toMatchObject(expected);
        expect(sink.capitalLots).toMatchObject(expected);
        expect(warnings).toEqual([
          expect.stringMatching(/CSV record 3: no 1099-DA\/1099-B reporting or coverage column found.*reportedOn1099B: false/i),
          expect.stringMatching(/CSV record 4: missing cost basis.*supply the acquisition cost/i),
          expect.stringMatching(/CSV record 6: skipped ordinary crypto income/i),
        ]);
        expect(sink.importWarnings).toEqual(warnings.map((message) => ({ filename, message })));
      },
    });
  });
});
