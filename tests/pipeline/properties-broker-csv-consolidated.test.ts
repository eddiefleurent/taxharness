import { describe, expect, it } from "vitest";
import { parseBrokerCsv, parseCapitalCsv, parseCapitalRows } from "../../src/parsers/broker-csv.js";
import type { IncomeIdentities } from "../../src/parsers/income-identity.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

describe("consolidated CSV 1099-DIV and 1099-INT state mapping and unmapped warnings", () => {
  it("maps state and state withholding for 1099-DIV and 1099-INT, emits state-only rows, and feeds state tax calculation", () => {
    const csv = [
      "1099-DIV,TAX YEAR,PAYER NAME 1,ACCOUNT NUMBER,ORDINARY DIV,QUALIFIED DIV,STATE,STATE TAX WH,STATE ID NO",
      "1099-DIV,2025,Robinhood Markets,12345678,250.00,100.00, ca ,12.50,99-1234567",
      "1099-DIV,2025,Robinhood Markets,12345678,0.00,0.00,ny,$7.25,11-2223333",
      "1099-DIV,2025,Robinhood Markets,12345678,50.00,0.00,--,0.00,",
      "1099-INT,TAX YEAR,PAYER NAME 1,ACCOUNT NUMBER,INT INCOME,INT US BONDS,STATE,STATE TAX WH,STATE ID",
      "1099-INT,2025,Robinhood Markets,12345678,80.00,20.00, ca ,4.10,99-1234567",
      "1099-INT,2025,Robinhood Markets,12345678,0.00,0.00,nc,3.40,44-5556666",
      "1099-INT,2025,Robinhood Markets,12345678,10.00,0.00,N/A,--,",
    ].join("\n");

    const identities: IncomeIdentities = new WeakMap();
    const parsed = parseCapitalCsv(csv, "Robinhood", "consolidated.csv", { incomeIdentities: identities });

    expect(parsed.warnings).toEqual([]);
    expect(parsed.form1099Divs).toEqual([
      {
        id: "csv-div-2",
        payer: "Robinhood Markets",
        box1aOrdinaryDividendsCents: 25000,
        box1bQualifiedDividendsCents: 10000,
        box2aCapitalGainDistCents: 0,
        box4FedWithheldCents: 0,
        section199aDividendsCents: 0,
        box7ForeignTaxPaidCents: 0,
        exemptInterestDividendsCents: 0,
        box13SpecifiedPrivateActivityBondInterestCents: 0,
        usTreasuryDividendCents: 0,
        box16StateWithholdingCents: 1250,
        state: "CA",
      },
      {
        id: "csv-div-3",
        payer: "Robinhood Markets",
        box1aOrdinaryDividendsCents: 0,
        box1bQualifiedDividendsCents: 0,
        box2aCapitalGainDistCents: 0,
        box4FedWithheldCents: 0,
        section199aDividendsCents: 0,
        box7ForeignTaxPaidCents: 0,
        exemptInterestDividendsCents: 0,
        box13SpecifiedPrivateActivityBondInterestCents: 0,
        usTreasuryDividendCents: 0,
        box16StateWithholdingCents: 725,
        state: "NY",
      },
      {
        id: "csv-div-4",
        payer: "Robinhood Markets",
        box1aOrdinaryDividendsCents: 5000,
        box1bQualifiedDividendsCents: 0,
        box2aCapitalGainDistCents: 0,
        box4FedWithheldCents: 0,
        section199aDividendsCents: 0,
        box7ForeignTaxPaidCents: 0,
        exemptInterestDividendsCents: 0,
        box13SpecifiedPrivateActivityBondInterestCents: 0,
        usTreasuryDividendCents: 0,
      },
    ]);
    expect(parsed.form1099Ints).toEqual([
      {
        id: "csv-int-6",
        payer: "Robinhood Markets",
        box1InterestCents: 8000,
        box3UsTreasuryInterestCents: 2000,
        box4FedWithheldCents: 0,
        box8TaxExemptInterestCents: 0,
        box17StateWithholdingCents: 410,
        state: "CA",
      },
      {
        id: "csv-int-7",
        payer: "Robinhood Markets",
        box1InterestCents: 0,
        box3UsTreasuryInterestCents: 0,
        box4FedWithheldCents: 0,
        box8TaxExemptInterestCents: 0,
        box17StateWithholdingCents: 340,
        state: "NC",
      },
      {
        id: "csv-int-8",
        payer: "Robinhood Markets",
        box1InterestCents: 1000,
        box3UsTreasuryInterestCents: 0,
        box4FedWithheldCents: 0,
        box8TaxExemptInterestCents: 0,
      },
    ]);

    const firstDiv = parsed.form1099Divs?.[0];
    const firstInt = parsed.form1099Ints?.[0];
    expect(firstDiv ? identities.get(firstDiv) : undefined).toEqual({ account: "12345678", payer: "robinhood markets", taxYear: 2025 });
    expect(firstInt ? identities.get(firstInt) : undefined).toEqual({ account: "12345678", payer: "robinhood markets", taxYear: 2025 });

    const caReturn = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "CA",
      form1099Divs: parsed.form1099Divs,
      form1099Ints: parsed.form1099Ints,
    });
    expect(caReturn.state?.withholdingCents).toBe(1660);
  });

  it("warns on non-zero unmapped columns and skipped rows while preserving 1099-B parsing", () => {
    const csv = [
      "1099-DIV,PAYER NAME 1,ORDINARY DIV,STATE,STATE TAX WH,NON DIVIDEND DIST,COLLECTIBLES 28%,FOREIGN COUNTRY,FATCA",
      "1099-DIV,Apex,100.00,CA,5.00,15.25,0.00,US,X",
      "1099-DIV,Apex,0.00,,0.00,22.00,9.50,GB,N",
      "1099-INT,PAYER NAME 1,INT INCOME,STATE,STATE TAX WH,FOR TAX PD,MKT DISC,BOND PREM",
      "1099-INT,Apex,40.00,NY,2.00,3.15,0.00,0.00",
      "1099-INT,Apex,0.00,,0.00,0.00,11.00,4.50",
      "1099-B,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Term,Covered",
      "1099-B,AAPL,01/10/2025,06/10/2025,1200.00,1000.00,Short,Yes",
    ].join("\n");

    const parsed = parseCapitalCsv(csv, "Apex", "apex-consolidated.csv");

    expect(parsed.form1099Divs).toHaveLength(1);
    expect(parsed.form1099Divs?.[0]).toMatchObject({ box1aOrdinaryDividendsCents: 10000, state: "CA", box16StateWithholdingCents: 500 });
    expect(parsed.form1099Ints).toHaveLength(1);
    expect(parsed.form1099Ints?.[0]).toMatchObject({ box1InterestCents: 4000, state: "NY", box17StateWithholdingCents: 200 });
    expect(parsed.capitalLots).toHaveLength(1);
    expect(parsed.capitalLots[0]).toMatchObject({ description: "AAPL", proceedsCents: 120000, costBasisCents: 100000 });
    expect(parsed.warnings).toEqual([
      'CSV record 2: unsupported 1099-DIV column "NON DIVIDEND DIST" has non-zero amount and requires review',
      'CSV record 3: unsupported 1099-DIV column "NON DIVIDEND DIST" has non-zero amount and requires review',
      'CSV record 3: unsupported 1099-DIV column "COLLECTIBLES 28%" has non-zero amount and requires review',
      "CSV record 3: skipped 1099-DIV row with no mapped non-zero boxes; unmapped columns (NON DIVIDEND DIST, COLLECTIBLES 28%) require review",
      'CSV record 5: unsupported 1099-INT column "FOR TAX PD" has non-zero amount and requires review',
      'CSV record 6: unsupported 1099-INT column "MKT DISC" has non-zero amount and requires review',
      'CSV record 6: unsupported 1099-INT column "BOND PREM" has non-zero amount and requires review',
      "CSV record 6: skipped 1099-INT row with no mapped non-zero boxes; unmapped columns (MKT DISC, BOND PREM) require review",
    ]);
  });

  it("emits zero warnings when extra columns are blank, placeholder, zero, or non-numeric text", () => {
    const csv = [
      "1099-DIV,TAX YEAR,PAYER NAME 1,ACCOUNT NUMBER,ORDINARY DIV,STATE,STATE TAX WH,NON DIVIDEND DIST,COLLECTIBLES 28%,FOREIGN COUNTRY,FATCA,CUSIP",
      "1099-DIV,2025,Broker,987654321,125.00,TX,0.00,0.00,--,CA,Y,037833100",
      "1099-DIV,2025,Broker,987654321,0.00,,-, ,N/A,US,N,037833100",
      "1099-INT,TAX YEAR,PAYER NAME 1,ACCOUNT NUMBER,INT INCOME,STATE,STATE TAX WH,MKT DISC,BOND PREM,FOREIGN COUNTRY,FATCA",
      "1099-INT,2025,Broker,987654321,75.00,FL,$0.00,$0.00,none,US,NO",
      "1099-INT,2025,Broker,987654321,0.00,,--,0,0.00,,",
    ].join("\n");

    const parsed = parseCapitalCsv(csv, "Broker");
    expect(parsed.warnings).toEqual([]);
    expect(parsed.form1099Divs).toHaveLength(1);
    expect(parsed.form1099Ints).toHaveLength(1);
  });

  it("warns when a second state withholding column holds a non-zero amount", () => {
    const csv = [
      "1099-DIV,PAYER NAME 1,ORDINARY DIV,STATE,STATE TAX WH,STATE 2,STATE TAX WH 2",
      "1099-DIV,Broker,100.00,CA,10.00,NY,4.50",
      "1099-DIV,Broker,100.00,CA,10.00,NY,0.00",
      "1099-INT,PAYER NAME 1,INT INCOME,STATE,STATE TAX WH,STATE,STATE TAX WH",
      "1099-INT,Broker,50.00,CA,3.00,OR,1.25",
    ].join("\n");

    const parsed = parseCapitalCsv(csv, "Broker");
    expect(parsed.form1099Divs).toHaveLength(2);
    expect(parsed.form1099Divs?.[0]).toMatchObject({ state: "CA", box16StateWithholdingCents: 1000 });
    expect(parsed.form1099Ints).toHaveLength(1);
    expect(parsed.form1099Ints?.[0]).toMatchObject({ state: "CA", box17StateWithholdingCents: 300 });
    expect(parsed.warnings).toEqual([
      'CSV record 2: unsupported 1099-DIV column "STATE TAX WH 2" has non-zero amount and requires review',
      'CSV record 5: unsupported 1099-INT column "STATE TAX WH" has non-zero amount and requires review',
    ]);
  });

  it("still throws strictly on malformed mapped dollar amounts including state withholding", () => {
    const badDiv = ["1099-DIV,PAYER NAME 1,ORDINARY DIV,STATE,STATE TAX WH", "1099-DIV,Broker,100.00,CA,not-a-number"].join("\n");
    expect(() => parseCapitalCsv(badDiv, "Broker")).toThrow("Invalid dollar amount");

    const badInt = ["1099-INT,PAYER NAME 1,INT INCOME,STATE,STATE TAX WH", "1099-INT,Broker,50.00,NY,bad-amt"].join("\n");
    expect(() => parseCapitalCsv(badInt, "Broker")).toThrow("Invalid dollar amount");
  });

  it("property: state withholding always preserves exact cents and unmapped non-zero boxes always warn", () => {
    const dollars = (cents: number) => `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
    runProperty({
      name: "consolidated csv state and unmapped warnings",
      runs: 25,
      baseSeed: 0xc5_1099,
      generate: (rng) => ({
        kind: rng.pick(["DIV", "INT"] as const),
        state: rng.pick(["ca", "NY", "nc", "or"] as const),
        mappedCents: rng.bool(0.5) ? rng.int(1, 50_000) : 0,
        stateWhCents: rng.bool(0.5) ? rng.int(1, 5_000) : 0,
        unmappedCents: rng.bool(0.6) ? rng.int(1, 9_000) : 0,
      }),
      check: ({ kind, state, mappedCents, stateWhCents, unmappedCents }) => {
        const mappedHeader = kind === "DIV" ? "ORDINARY DIV" : "INT INCOME";
        const unmappedHeader = kind === "DIV" ? "NON DIVIDEND DIST" : "MKT DISC";
        const csv = [
          `1099-${kind},PAYER NAME 1,${mappedHeader},STATE,STATE TAX WH,${unmappedHeader}`,
          `1099-${kind},Test Broker,${dollars(mappedCents)},${state},${dollars(stateWhCents)},${dollars(unmappedCents)}`,
        ].join("\n");
        const parsed = parseCapitalCsv(csv, "Test Broker");
        const records = kind === "DIV" ? (parsed.form1099Divs ?? []) : (parsed.form1099Ints ?? []);
        const hasMapped = mappedCents > 0 || stateWhCents > 0;

        expect(records).toHaveLength(hasMapped ? 1 : 0);
        if (hasMapped) {
          const rec = records[0];
          expect(rec?.state).toBe(state.toUpperCase());
          if (kind === "DIV") {
            expect(parsed.form1099Divs?.[0]?.box16StateWithholdingCents).toBe(stateWhCents > 0 ? stateWhCents : undefined);
          } else {
            expect(parsed.form1099Ints?.[0]?.box17StateWithholdingCents).toBe(stateWhCents > 0 ? stateWhCents : undefined);
          }
        }

        if (unmappedCents === 0) {
          expect(parsed.warnings).toEqual([]);
        } else if (hasMapped) {
          expect(parsed.warnings).toHaveLength(1);
          expect(parsed.warnings[0]).toContain(unmappedHeader);
        } else {
          expect(parsed.warnings).toHaveLength(2);
          expect(parsed.warnings[0]).toContain(unmappedHeader);
          expect(parsed.warnings[1]).toContain("skipped");
        }
      },
    });
  });
});

describe("broker CSV proceeds header priority", () => {
  it("keeps the pre-extraction proceeds alias ordering across per-unit, generic, and total headers", () => {
    const perUnit = "Symbol,1d Net Proceeds,Net Proceeds,Date Sold,Cost Basis\nXYZ,100.00,250.00,1/2/2025,50.00";
    const total = "Symbol,Sales Price,Total Net Proceeds,Date Sold,Cost Basis\nXYZ,100.00,250.00,1/2/2025,50.00";
    expect(parseBrokerCsv(perUnit).capitalLots[0]?.proceedsCents).toBe(10_000);
    expect(parseBrokerCsv(total).capitalLots[0]?.proceedsCents).toBe(10_000);
  });
});

describe("consolidated CSV multi-schema 1099-B sections", () => {
  const parseBoth = (lines: string[], broker = "Broker", filename = "consolidated.csv") => {
    const csv = lines.join("\n");
    const rows = lines.map((line) => line.split(","));
    return [parseCapitalCsv(csv, broker, filename), parseCapitalRows(rows, broker, filename)] as const;
  };

  it("re-activates 1099-B sections across added, omitted, reordered, aliased, and identical schemas", () => {
    const cases: Array<{
      name: string;
      lines: string[];
      expectedLots: Array<{ description: string; proceedsCents: number; costBasisCents: number; washSaleDisallowedCents?: number }>;
    }> = [
      {
        name: "interleaved with added column",
        lines: [
          "1099-DIV,TAX YEAR,PAYER NAME 1,ORDINARY DIV",
          "1099-DIV,2025,Broker,120.00",
          "1099-B,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Term,Covered",
          "1099-B,AAPL,01/10/2025,06/10/2025,1200.00,1000.00,Short,Yes",
          "1099-INT,TAX YEAR,PAYER NAME 1,INT INCOME",
          "1099-INT,2025,Broker,45.00",
          "1099-B,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Wash Sale Loss Disallowed,Term,Covered",
          "1099-B,MSFT,02/01/2025,07/01/2025,2100.00,2200.00,50.00,Short,Yes",
        ],
        expectedLots: [
          { description: "AAPL", proceedsCents: 120_000, costBasisCents: 100_000, washSaleDisallowedCents: 0 },
          { description: "MSFT", proceedsCents: 210_000, costBasisCents: 220_000, washSaleDisallowedCents: 5_000 },
        ],
      },
      {
        name: "consecutive with omitted column",
        lines: [
          "1099-DIV,TAX YEAR,PAYER NAME 1,ORDINARY DIV",
          "1099-DIV,2025,Broker,120.00",
          "1099-INT,TAX YEAR,PAYER NAME 1,INT INCOME",
          "1099-INT,2025,Broker,45.00",
          "1099-B,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Wash Sale Loss Disallowed,Term,Covered",
          "1099-B,AAPL,01/10/2025,06/10/2025,1200.00,1300.00,25.00,Short,Yes",
          "1099-B,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Term,Covered",
          "1099-B,NVDA,01/15/2024,06/15/2025,3500.00,2000.00,Long,Yes",
        ],
        expectedLots: [
          { description: "AAPL", proceedsCents: 120_000, costBasisCents: 130_000, washSaleDisallowedCents: 2_500 },
          { description: "NVDA", proceedsCents: 350_000, costBasisCents: 200_000, washSaleDisallowedCents: 0 },
        ],
      },
      {
        name: "interleaved with reordered columns",
        lines: [
          "1099-DIV,TAX YEAR,PAYER NAME 1,ORDINARY DIV",
          "1099-DIV,2025,Broker,120.00",
          "1099-B,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Term,Covered",
          "1099-B,AAPL,01/10/2025,06/10/2025,1200.00,1000.00,Short,Yes",
          "1099-INT,TAX YEAR,PAYER NAME 1,INT INCOME",
          "1099-INT,2025,Broker,45.00",
          "1099-B,Cost Basis,Proceeds,Date Sold,Date Acquired,Description,Covered,Term",
          "1099-B,1500.00,1800.00,08/01/2025,01/02/2024,GOOG,Yes,Long",
        ],
        expectedLots: [
          { description: "AAPL", proceedsCents: 120_000, costBasisCents: 100_000 },
          { description: "GOOG", proceedsCents: 180_000, costBasisCents: 150_000 },
        ],
      },
      {
        name: "consecutive with aliased columns",
        lines: [
          "1099-DIV,TAX YEAR,PAYER NAME 1,ORDINARY DIV",
          "1099-DIV,2025,Broker,120.00",
          "1099-INT,TAX YEAR,PAYER NAME 1,INT INCOME",
          "1099-INT,2025,Broker,45.00",
          "1099-B,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Term,Covered",
          "1099-B,AAPL,01/10/2025,06/10/2025,1200.00,1000.00,Short,Yes",
          "1099-B,Security Name,Acquired Date,Sold Date,Sales Price,Basis,Holding Period,Covered",
          "1099-B,AMZN,03/01/2024,09/01/2025,2400.00,1900.00,Long,Yes",
        ],
        expectedLots: [
          { description: "AAPL", proceedsCents: 120_000, costBasisCents: 100_000 },
          { description: "AMZN", proceedsCents: 240_000, costBasisCents: 190_000 },
        ],
      },
      {
        name: "interleaved and consecutive with identical columns",
        lines: [
          "1099-DIV,TAX YEAR,PAYER NAME 1,ORDINARY DIV",
          "1099-DIV,2025,Broker,120.00",
          "1099-B,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Term,Covered",
          "1099-B,AAPL,01/10/2025,06/10/2025,1200.00,1000.00,Short,Yes",
          "1099-B,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Term,Covered",
          "1099-B,META,02/10/2025,07/10/2025,1500.00,1100.00,Short,Yes",
          "1099-INT,TAX YEAR,PAYER NAME 1,INT INCOME",
          "1099-INT,2025,Broker,45.00",
          "1099-B,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Term,Covered",
          "1099-B,NFLX,01/05/2024,08/05/2025,2600.00,2000.00,Long,Yes",
        ],
        expectedLots: [
          { description: "AAPL", proceedsCents: 120_000, costBasisCents: 100_000 },
          { description: "META", proceedsCents: 150_000, costBasisCents: 110_000 },
          { description: "NFLX", proceedsCents: 260_000, costBasisCents: 200_000 },
        ],
      },
    ];

    for (const testCase of cases) {
      for (const parsed of parseBoth(testCase.lines)) {
        expect(parsed.warnings, testCase.name).toEqual([]);
        expect(parsed.form1099Divs, testCase.name).toHaveLength(1);
        expect(parsed.form1099Divs?.[0]?.box1aOrdinaryDividendsCents, testCase.name).toBe(12_000);
        expect(parsed.form1099Ints, testCase.name).toHaveLength(1);
        expect(parsed.form1099Ints?.[0]?.box1InterestCents, testCase.name).toBe(4_500);
        expect(parsed.capitalLots, testCase.name).toHaveLength(testCase.expectedLots.length);
        for (let idx = 0; idx < testCase.expectedLots.length; idx++) {
          expect(parsed.capitalLots[idx], `${testCase.name} lot ${idx}`).toMatchObject(testCase.expectedLots[idx] ?? {});
        }
      }
    }
  });

  it("reuses active bSection on identical repeated headers without duplicating missing-coverage warnings", () => {
    const lines = [
      "1099-DIV,TAX YEAR,PAYER NAME 1,ORDINARY DIV",
      "1099-DIV,2025,Broker,50.00",
      "1099-B,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Term",
      "1099-B,AAPL,01/10/2025,06/10/2025,1200.00,1000.00,Short",
      "1099-INT,TAX YEAR,PAYER NAME 1,INT INCOME",
      "1099-INT,2025,Broker,15.00",
      "1099-B,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Term",
      "1099-B,MSFT,02/10/2025,07/10/2025,1500.00,1100.00,Short",
    ];

    for (const parsed of parseBoth(lines)) {
      expect(parsed.capitalLots).toHaveLength(2);
      const coverageWarnings = parsed.warnings.filter((warning) => warning.includes("no coverage column found"));
      expect(coverageWarnings).toHaveLength(1);
    }
  });

  it("rejects a split-gains summary in a second 1099-B section", () => {
    const lines = [
      "1099-DIV,TAX YEAR,PAYER NAME 1,ORDINARY DIV",
      "1099-DIV,2025,Broker,50.00",
      "1099-B,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Term,Covered",
      "1099-B,AAPL,01/10/2025,06/10/2025,1200.00,1000.00,Short,Yes",
      "1099-B,Description,Proceeds,Cost Basis,Short-Term Gain/Loss,Long-Term Gain/Loss",
      "1099-B,MSFT,2000.00,1500.00,300.00,200.00",
    ];

    const csv = lines.join("\n");
    const rows = lines.map((line) => line.split(","));
    expect(() => parseCapitalCsv(csv, "Broker", "consolidated.csv")).toThrow("contains position totals");
    expect(() => parseCapitalRows(rows, "Broker", "consolidated.csv")).toThrow("contains position totals");
  });

  it("rejects a stray 1099-B data row outside a 1099-B section", () => {
    const lines = [
      "1099-DIV,TAX YEAR,PAYER NAME 1,ORDINARY DIV",
      "1099-DIV,2025,Broker,50.00",
      "1099-B,AAPL,01/10/2025,06/10/2025,1200.00,1000.00,Short,Yes",
    ];

    const csv = lines.join("\n");
    const rows = lines.map((line) => line.split(","));
    expect(() => parseCapitalCsv(csv, "Broker", "consolidated.csv")).toThrow("unrecognized 1099-B header or row outside a 1099-B section");
    expect(() => parseCapitalRows(rows, "Broker", "consolidated.csv")).toThrow(
      "unrecognized 1099-B header or row outside a 1099-B section",
    );
  });

  it("triggers crypto retry when an earlier non-crypto 1099-B section sees a DA box before a later crypto 1099-B section", () => {
    const lines = [
      "1099-DIV,TAX YEAR,PAYER NAME 1,ORDINARY DIV",
      "1099-DIV,2025,Broker,10.00",
      "1099-B,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Box,Term,Covered",
      "1099-B,BTC,01/10/2025,06/10/2025,1200.00,1000.00,,Short,Yes",
      "1099-B,ETH,01/12/2025,06/12/2025,900.00,800.00,G,Short,Yes",
      "1099-B,1b Name of Digital Asset,Date Acquired,Date Sold,Proceeds,Cost Basis,Term,Covered",
      "1099-B,SOL,02/01/2025,07/01/2025,500.00,400.00,Short,Yes",
    ];

    for (const parsed of parseBoth(lines)) {
      expect(parsed.capitalLots).toHaveLength(3);
      expect(parsed.capitalLots.map((lot) => lot.source)).toEqual(["crypto", "crypto", "crypto"]);
    }
  });

  it("property: multi-schema 1099-B consolidated CSVs parse identically across parseCapitalCsv and parseCapitalRows", () => {
    const dollars = (cents: number) => `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
    const schemas = [
      {
        header: "1099-B,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Term,Covered",
        row: (sym: string, proceeds: string, basis: string, _wash: string) =>
          `1099-B,${sym},01/10/2025,06/10/2025,${proceeds},${basis},Short,Yes`,
        usesWash: false,
      },
      {
        header: "1099-B,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Wash Sale Loss Disallowed,Term,Covered",
        row: (sym: string, proceeds: string, basis: string, wash: string) =>
          `1099-B,${sym},01/10/2025,06/10/2025,${proceeds},${basis},${wash},Short,Yes`,
        usesWash: true,
      },
      {
        header: "1099-B,Cost Basis,Proceeds,Date Sold,Date Acquired,Description,Covered,Term",
        row: (sym: string, proceeds: string, basis: string, _wash: string) =>
          `1099-B,${basis},${proceeds},06/10/2025,01/10/2025,${sym},Yes,Short`,
        usesWash: false,
      },
      {
        header: "1099-B,Security Name,Acquired Date,Sold Date,Sales Price,Basis,Holding Period,Covered",
        row: (sym: string, proceeds: string, basis: string, _wash: string) =>
          `1099-B,${sym},01/10/2025,06/10/2025,${proceeds},${basis},Short,Yes`,
        usesWash: false,
      },
    ];

    runProperty({
      name: "consolidated csv multi-schema 1099-b",
      runs: 25,
      baseSeed: 0xb1_1099,
      generate: (rng) => {
        const sectionCount = rng.int(2, 3);
        const sections = Array.from({ length: sectionCount }, (_, idx) => {
          const schemaIndex = rng.int(0, schemas.length - 1);
          const proceedsCents = rng.int(100, 500_000);
          const basisCents = rng.int(100, 500_000);
          const washCents = rng.bool(0.5) ? rng.int(0, 10_000) : 0;
          return { schemaIndex, symbol: `SYM${idx + 1}`, proceedsCents, basisCents, washCents };
        });
        return { divCents: rng.int(100, 50_000), intCents: rng.int(100, 50_000), interleave: rng.bool(0.5), sections };
      },
      check: ({ divCents, intCents, interleave, sections }) => {
        const lines: string[] = ["1099-DIV,TAX YEAR,PAYER NAME 1,ORDINARY DIV", `1099-DIV,2025,Broker,${dollars(divCents)}`];
        if (!interleave) {
          lines.push("1099-INT,TAX YEAR,PAYER NAME 1,INT INCOME", `1099-INT,2025,Broker,${dollars(intCents)}`);
        }
        sections.forEach((sec, idx) => {
          if (interleave && idx === 1) {
            lines.push("1099-INT,TAX YEAR,PAYER NAME 1,INT INCOME", `1099-INT,2025,Broker,${dollars(intCents)}`);
          }
          const schema = schemas[sec.schemaIndex] ?? schemas[0];
          if (!schema) return;
          lines.push(schema.header);
          lines.push(schema.row(sec.symbol, dollars(sec.proceedsCents), dollars(sec.basisCents), dollars(sec.washCents)));
        });

        for (const parsed of parseBoth(lines)) {
          expect(parsed.warnings).toEqual([]);
          expect(parsed.form1099Divs).toHaveLength(1);
          expect(parsed.form1099Divs?.[0]?.box1aOrdinaryDividendsCents).toBe(divCents);
          expect(parsed.form1099Ints).toHaveLength(1);
          expect(parsed.form1099Ints?.[0]?.box1InterestCents).toBe(intCents);
          expect(parsed.capitalLots).toHaveLength(sections.length);
          for (let idx = 0; idx < sections.length; idx++) {
            const sec = sections[idx];
            const schema = sec ? schemas[sec.schemaIndex] : undefined;
            expect(parsed.capitalLots[idx]).toMatchObject({
              description: sec?.symbol,
              proceedsCents: sec?.proceedsCents,
              costBasisCents: sec?.basisCents,
              washSaleDisallowedCents: schema?.usesWash ? sec?.washCents : 0,
            });
          }
        }
      },
    });
  });
});
