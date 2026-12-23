import { describe, expect, it } from "vitest";
import { detectBrokerDialect, parseBrokerCsv, parseCapitalCsv, parseExcel1099 } from "../../src/parsers/index.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { type FixtureSheet, makeXlsx } from "../helpers/excel-fixtures.js";
import { makeZip } from "../helpers/import-fixtures.js";
import {
  ALL_EIGHT_BROKERS,
  buildBrokerFixture,
  csvQuote,
  EXPECTED_DIALECT,
  fmtMoney,
  generateLotSpecs,
} from "../helpers/properties-broker-import-parity-helpers.js";
import { runAsyncProperty } from "../helpers/property-harness.js";

describe("Per-broker CSV / XLSX / 1099-DA import parity", () => {
  it.each(ALL_EIGHT_BROKERS)(
    "Property: %s CSV and XLSX conserve proceeds, cost basis, wash sales, coverage, and holding periods",
    async (broker) => {
      const digital = broker === "Coinbase" || broker === "Kraken";
      await runAsyncProperty({
        name: `${broker} CSV/XLSX parity and cent conservation`,
        runs: 25,
        baseSeed: 91_000 + ALL_EIGHT_BROKERS.indexOf(broker) * 100,
        generate: (rng) => generateLotSpecs(rng, rng.int(2, 8), digital),
        check: async (specs) => {
          const fixture = buildBrokerFixture(broker, specs);
          const fromCsv = parseCapitalCsv(fixture.csv, broker, `${broker.toLowerCase()}.csv`);
          const fromXlsx = await parseExcel1099(makeXlsx(fixture.sheets), { broker, filename: `${broker.toLowerCase()}.xlsx` });

          expect(fromCsv.dialect).toBe(EXPECTED_DIALECT[broker]);
          expect(fromCsv.capitalLots).toHaveLength(specs.length);
          expect(fromXlsx.capitalLots).toHaveLength(specs.length);

          for (const lots of [fromCsv.capitalLots, fromXlsx.capitalLots]) {
            expect(sumSafeCents(lots.map((l) => l.proceedsCents))).toBe(fixture.expectedProceedsCents);
            expect(sumSafeCents(lots.map((l) => l.costBasisCents))).toBe(fixture.expectedBasisCents);
            expect(sumSafeCents(lots.map((l) => l.washSaleDisallowedCents))).toBe(fixture.expectedWashCents);
            lots.forEach((lot, i) => {
              const spec = specs[i]!;
              expect(lot.source).toBe(digital ? "crypto" : "1099-b");
              expect(lot.term).toBe(spec.term);
              expect(lot.covered).toBe(spec.covered);
              expect(lot.dateAcquired).toBe(spec.acquired);
              expect(lot.dateSold).toBe(spec.sold);
              expect(lot.symbol).toBe(spec.symbol);
            });
            const tax = calculateReturn({ taxYear: 2025, capitalLots: lots });
            expect(tax.invariants).toEqual([]);
          }
        },
      });
    },
  );

  it("Property: 1099-DA Box G/H/I/J/K/L lots map coverage, holding periods, wash sales, and fees identically across CSV and XLSX", async () => {
    await runAsyncProperty({
      name: "Robinhood Crypto & 1099-DA Box G-L parity",
      runs: 60,
      baseSeed: 95_000,
      generate: (rng) => ({
        box: rng.pick(["G", "H", "I", "J", "K", "L"] as const),
        grossProceedsCents: rng.cents(100, 30_000),
        basisCents: rng.cents(100, 30_000),
        missingBasis: rng.bool(0.2),
        feeCents: rng.int(0, 5_000),
        feeIncludedInGain: rng.bool(),
        washCents: rng.bool(0.3) ? rng.int(1, 2_000) : 0,
      }),
      check: async ({ box, grossProceedsCents, basisCents, missingBasis, feeCents, feeIncludedInGain, washCents }) => {
        const expectedTerm = "GHI".includes(box) ? "short" : "long";
        const expectedCovered = !missingBasis && (box === "G" || box === "J");
        const expectedUnreported = box === "I" || box === "L";
        const netProceeds = sumSafeCents([grossProceedsCents, -feeCents]);
        const reportedProceeds = feeIncludedInGain ? netProceeds : grossProceedsCents;
        const reportedGain = missingBasis ? "" : fmtMoney(sumSafeCents([netProceeds, -basisCents, washCents]));

        const header = [
          "1a Code for digital asset",
          "1b Name of digital asset",
          "1d Date acquired",
          "1e Date sold or disposed",
          "1f Proceeds",
          "1g Cost or other basis",
          "1i Wash sale loss disallowed",
          "Transaction Fee",
          "Gain/Loss (USD)",
          "Form 8949 Box",
        ];
        const row = [
          "BTC",
          "Bitcoin",
          "2024-02-01T12:00:00Z",
          "2026-03-15T18:30:00Z",
          fmtMoney(reportedProceeds),
          missingBasis ? "Unknown" : fmtMoney(basisCents),
          washCents ? fmtMoney(washCents) : "$0.00",
          fmtMoney(feeCents),
          reportedGain,
          `1099-DA Box ${box}`,
        ];
        const csv = [header.join(","), row.map(csvQuote).join(",")].join("\n");
        const parsedCsv = parseCapitalCsv(csv, "Robinhood Crypto", "robinhood-crypto-1099-da.csv");
        expect(parsedCsv.dialect).toBe("robinhood_crypto");
        expect(parsedCsv.capitalLots).toHaveLength(1);

        const parsedXlsx = await parseExcel1099(makeXlsx([{ name: "Form 1099-DA", rows: [header, row] }]), {
          broker: "Robinhood Crypto",
          filename: "robinhood-crypto-1099-da.xlsx",
        });
        expect(parsedXlsx.capitalLots).toHaveLength(1);

        const expectedProceedsCents = missingBasis ? Math.max(0, sumSafeCents([reportedProceeds, -feeCents])) : Math.max(0, netProceeds);

        for (const lot of [parsedCsv.capitalLots[0]!, parsedXlsx.capitalLots[0]!]) {
          expect(lot.source).toBe("crypto");
          expect(lot.description).toBe("BTC - Bitcoin");
          expect(lot.symbol).toBe("BTC");
          expect(lot.term).toBe(expectedTerm);
          expect(lot.covered).toBe(expectedCovered);
          expect(lot.reportedOn1099B).toBe(expectedUnreported ? false : undefined);
          expect(lot.proceedsCents).toBe(expectedProceedsCents);
          expect(lot.costBasisCents).toBe(missingBasis ? 0 : basisCents);
          expect(lot.washSaleDisallowedCents).toBe(washCents);
        }
        if (missingBasis) {
          expect(parsedCsv.warnings.some((w) => w.includes("missing cost basis"))).toBe(true);
        }
      },
    });
  });

  it("handles sectioned 1099-DA XLSX sheets, namespace-prefixed OpenXML, and rejects conflicting box/term", async () => {
    const sectioned: FixtureSheet[] = [
      {
        name: "Form 1099-DA",
        rows: [
          ["Short-term digital asset transactions with basis reported to IRS"],
          ["1a Code for digital asset", "1d Date acquired", "1e Date sold or disposed", "1f Proceeds", "1g Cost or other basis"],
          ["ETH", "2026-01-05", "2026-06-10", 2500.5, 2000],
          [],
          ["Box J"],
          ["1a Code for digital asset", "1d Date acquired", "1e Date sold or disposed", "1f Proceeds", "1g Cost or other basis"],
          ["BTC", "2023-01-05", "2026-06-10", 9000, 4000],
        ],
      },
    ];
    const parsed = await parseExcel1099(makeXlsx(sectioned), { broker: "Coinbase" });
    expect(parsed.capitalLots.map((l) => [l.source, l.term, l.covered, l.proceedsCents, l.costBasisCents])).toEqual([
      ["crypto", "short", true, 250050, 200000],
      ["crypto", "long", true, 900000, 400000],
    ]);

    const prefixedZip = makeZip([
      {
        name: "xl/Workbook.xml",
        content: `<x:workbook xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><x:sheets><x:sheet name="1099-DA" sheetId="1" r:id="rId1"/></x:sheets></x:workbook>`,
      },
      {
        name: "xl/_rels/workbook.xml.rels",
        content: `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/Sheet1.xml"/></Relationships>`,
      },
      {
        name: "xl/SharedStrings.xml",
        content: `<x:sst xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><x:si><x:t>1a Code for digital asset</x:t></x:si><x:si><x:t>1f Proceeds</x:t></x:si><x:si><x:t>1g Cost or other basis</x:t></x:si><x:si><x:t>Form 8949 Box</x:t></x:si><x:si><x:t>SOL</x:t></x:si><x:si><x:t>G</x:t></x:si></x:sst>`,
      },
      {
        name: "xl/worksheets/sheet1.xml",
        content: `<x:worksheet xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><x:sheetData><x:row r="1"><x:c r="A1" t="s"><x:v>0</x:v></x:c><x:c r="B1" t="s"><x:v>1</x:v></x:c><x:c r="C1" t="s"><x:v>2</x:v></x:c><x:c r="D1" t="s"><x:v>3</x:v></x:c></x:row><x:row r="2"><x:c r="A2" t="s"><x:v>4</x:v></x:c><x:c r="B2"><x:v>500.25</x:v></x:c><x:c r="C2"><x:v>300.00</x:v></x:c><x:c r="D2" t="s"><x:v>5</x:v></x:c></x:row></x:sheetData></x:worksheet>`,
      },
    ]);
    const prefixed = await parseExcel1099(prefixedZip, { broker: "Coinbase" });
    expect(prefixed.capitalLots).toMatchObject([
      { source: "crypto", term: "short", covered: true, proceedsCents: 50025, costBasisCents: 30000 },
    ]);

    expect(() => parseBrokerCsv("Asset,1f Proceeds,1g Cost or other basis,Term,Form 8949 Box\nBTC,100,50,Long-term,G")).toThrow(
      "conflicts",
    );
    expect(detectBrokerDialect(["Symbol", "Cost Basis (CB)", "Wash Sale?", "Disallowed Loss"], "Broker", "export.csv")).toBe("schwab");
    expect(detectBrokerDialect(["Symbol", "Capital Gains Status", "Deferred Loss"], "Broker", "export.csv")).toBe("etrade");
  });
});
