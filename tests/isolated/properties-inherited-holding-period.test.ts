import { describe, expect, it } from "vitest";
import { NativePageExtractionSchema, normalizePageToCents, verifyStatementTotals } from "../../src/ai/index.js";
import { form8949PrintedDate, form8949RowFields, mapForm8949Sheets } from "../../src/export/federal/f8949-fields.js";
import { parseCapitalCsv, parseCapitalRows } from "../../src/parsers/broker-csv.js";
import { parseExcel1099 } from "../../src/parsers/excel.js";
import { parseTxf } from "../../src/parsers/txf.js";
import { saleDateKey } from "../../src/pipeline/dedupe-lots.js";
import { reconcileNativeBrokerSales } from "../../src/pipeline/native-pdf/native-1099-b.js";
import { capitalDateWarnings } from "../../src/tax/capital-warnings.js";
import { isInheritedDate } from "../../src/tax/core/guards.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { inferHoldingPeriod, parseHoldingPeriod } from "../../src/tax/holding-period.js";
import { filingReadiness } from "../../src/tax/index.js";
import { type FixtureSheet, makeXlsx } from "../helpers/excel-fixtures.js";
import { txfFile, txfRecord } from "../helpers/import-fixtures.js";
import { runProperty } from "../helpers/property-harness.js";

describe("inherited capital lot holding-period inference (IRC 1223(9))", () => {
  it("infers long term for INHERITED, INHERIT, and INH regardless of casing, padding, or sale date while rejecting VARIOUS and non-inherited tokens", () => {
    for (const acquired of [
      "INHERITED",
      "Inherited",
      "inherited",
      " INHERITED ",
      "\tInherited\n",
      "INHERIT",
      "Inherit",
      " inherit ",
      "INH",
      "inh",
      " Inh ",
    ]) {
      expect(isInheritedDate(acquired)).toBe(true);
      expect(inferHoldingPeriod(acquired, "2025-06-15")).toBe("long");
      expect(inferHoldingPeriod(acquired, "06/15/2025")).toBe("long");
      expect(inferHoldingPeriod(acquired, "")).toBe("long");
      expect(inferHoldingPeriod(acquired, "not-a-date")).toBe("long");
      expect(parseHoldingPeriod(acquired)).toBe("long");
      expect(form8949PrintedDate(acquired)).toBe("INHERITED");
      expect(saleDateKey(acquired)).toBe("inherited");
    }

    for (const acquired of ["VARIOUS", "Various", " UNKNOWN ", "", "not-a-date", "INHERITED 2020", "INHERITANCE"]) {
      expect(isInheritedDate(acquired)).toBe(false);
      expect(inferHoldingPeriod(acquired, "2025-06-15")).toBeUndefined();
      expect(parseHoldingPeriod(acquired)).toBeUndefined();
    }
    expect(saleDateKey("VARIOUS")).toBe("various");
    expect(form8949PrintedDate("VARIOUS")).toBe("VARIOUS");
  });

  it("classifies INHERITED, INHERIT, and INH lots as long term across CSV, rows, Excel, consolidated CSV, and IBKR CSV without unknown-term or invalid-date warnings", async () => {
    const header = ["Description", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Covered"];
    const rows = [
      header,
      ["VTI", "INHERITED", "2025-06-15", "1500.00", "1000.00", "No"],
      ["VXUS", " Inherit ", "06/20/2025", "2000.00", "1800.00", "No"],
      ["SCHD", "inh", "2025-07-01", "1200.00", "900.00", "No"],
      ["BND", "VARIOUS", "2025-06-15", "500.00", "450.00", "No"],
    ];
    const csv = rows.map((row) => row.join(",")).join("\n");
    const sheet: FixtureSheet = { name: "Inherited", rows };

    const fromCsv = parseCapitalCsv(csv, "Fidelity", "lots.csv");
    const fromRows = parseCapitalRows(rows, "Fidelity", "lots.csv");
    const fromXlsx = await parseExcel1099(makeXlsx([sheet]), { broker: "Fidelity" });

    for (const result of [fromCsv, fromRows, fromXlsx]) {
      expect(result.capitalLots.map((lot) => [lot.description, lot.term, lot.dateAcquired])).toEqual([
        ["VTI", "long", "INHERITED"],
        ["VXUS", "long", "Inherit"],
        ["SCHD", "long", "inh"],
        ["BND", "short", "VARIOUS"],
      ]);
      expect(result.warnings.filter((w) => w.includes("unknown holding period"))).toHaveLength(1);
      expect(result.warnings.some((w) => w.includes("invalid acquired date"))).toBe(false);
    }

    const consolidatedCsv = [
      "1099-INT,PAYER NAME 1,INT INCOME,FED TAX WH",
      "1099-INT,Robinhood,10.00,0.00",
      "1099-B,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Covered",
      "1099-B,VTI,INH,2025-06-15,1500.00,1000.00,No",
      "1099-B,BND,VARIOUS,2025-06-15,500.00,450.00,No",
    ].join("\n");
    const fromConsolidated = parseCapitalCsv(consolidatedCsv, "Robinhood", "consolidated.csv");
    expect(fromConsolidated.capitalLots.map((lot) => [lot.description, lot.term])).toEqual([
      ["VTI", "long"],
      ["BND", "short"],
    ]);
    expect(fromConsolidated.warnings.filter((w) => w.includes("unknown holding period"))).toHaveLength(1);
    expect(fromConsolidated.warnings.some((w) => w.includes("invalid acquired date"))).toBe(false);

    const ibkrCsv = [
      "Trades,Header,DataDiscriminator,Currency,Symbol,Date Acquired,Date Sold,Proceeds,Cost Basis,Covered",
      "Trades,Data,Lot,USD,VTI,INHERIT,2025-06-15,1500.00,1000.00,No",
      "Trades,Data,Lot,USD,BND,VARIOUS,2025-06-15,500.00,450.00,No",
    ].join("\n");
    const fromIbkr = parseCapitalCsv(ibkrCsv, "Interactive Brokers", "ibkr.csv");
    expect(fromIbkr.capitalLots.map((lot) => [lot.description, lot.term])).toEqual([
      ["VTI", "long"],
      ["BND", "short"],
    ]);
    expect(fromIbkr.warnings.filter((w) => w.includes("unknown holding period"))).toHaveLength(1);
    expect(fromIbkr.warnings.some((w) => w.includes("invalid acquired date"))).toBe(false);
  });

  it("handles explicit Form 8949 boxes, explicit terms, box X, and invalid sale dates consistently for inherited lots", () => {
    const explicitCsv = [
      "Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Form 8949 Box,Term",
      "BOX_A,INHERITED,2025-06-15,100.00,80.00,A,",
      "BOX_D,INH,2025-06-15,100.00,80.00,D,",
      "BOX_E,INHERIT,2025-06-15,100.00,80.00,E,",
      "BOX_F,INHERITED,2025-06-15,100.00,80.00,F,",
      "BOX_X,INH,2025-06-15,100.00,80.00,X,",
      "TERM_SHORT,INHERITED,2025-06-15,100.00,80.00,,Short-term",
      "TERM_INH,2025-05-01,2025-06-15,100.00,80.00,,Inherited",
      "BAD_SOLD,INH,not-a-date,100.00,80.00,,",
      "INH_SOLD,2025-01-01,INHERITED,100.00,80.00,,Long-term",
    ].join("\n");

    const parsed = parseCapitalCsv(explicitCsv, "Broker", "explicit.csv");
    expect(parsed.capitalLots.map((lot) => [lot.description, lot.term, lot.covered, lot.reportedOn1099B])).toEqual([
      ["BOX_A", "short", true, undefined],
      ["BOX_D", "long", true, undefined],
      ["BOX_E", "long", false, undefined],
      ["BOX_F", "long", false, false],
      ["BOX_X", "long", false, undefined],
      ["TERM_SHORT", "short", true, undefined],
      ["TERM_INH", "long", true, undefined],
      ["BAD_SOLD", "long", true, undefined],
      ["INH_SOLD", "long", true, undefined],
    ]);
    expect(parsed.warnings.some((w) => w.includes("unknown holding period"))).toBe(false);
    expect(parsed.warnings.some((w) => w.includes("invalid acquired date"))).toBe(false);
    expect(parsed.warnings.filter((w) => w.includes("invalid sold date"))).toHaveLength(2);

    const badSoldLot = parsed.capitalLots[7];
    const inhSoldLot = parsed.capitalLots[8];
    expect(badSoldLot === undefined).toBe(false);
    expect(inhSoldLot === undefined).toBe(false);
    expect(capitalDateWarnings(badSoldLot as NonNullable<typeof badSoldLot>).map((w) => w.code)).toEqual(["CAPITAL_LOT_INVALID_DATE"]);
    expect(capitalDateWarnings(inhSoldLot as NonNullable<typeof inhSoldLot>).map((w) => w.message)).toEqual([
      "Capital lot (1099-b-broker-10): invalid sold date; correct before filing.",
    ]);
  });

  it("imports CSV and Excel rows without aborting when Form 8949 Box B accompanies Inherited in the holding-period column", async () => {
    const header = ["Description", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Form 8949 Box", "Term"];
    const rows = [
      header,
      ["VTI", "INHERITED", "2025-06-15", "1500.00", "1000.00", "B", "Inherited"],
      ["VXUS", "2025-05-01", "2025-06-15", "2000.00", "1800.00", "B", "INH"],
      ["SCHD", "2025-05-01", "2025-06-15", "1200.00", "900.00", "", "Inherit"],
      ["BND", "INHERITED", "2025-06-15", "500.00", "450.00", "E", "Inherited"],
    ];
    const csv = rows.map((row) => row.join(",")).join("\n");
    const sheet: FixtureSheet = { name: "1099-B", rows };

    const fromCsv = parseCapitalCsv(csv, "Fidelity", "box-b-inherited.csv");
    const fromXlsx = await parseExcel1099(makeXlsx([sheet]), { broker: "Fidelity" });

    for (const result of [fromCsv, fromXlsx]) {
      expect(result.capitalLots.map((lot) => [lot.description, lot.term, lot.covered])).toEqual([
        ["VTI", "short", false],
        ["VXUS", "short", false],
        ["SCHD", "long", true],
        ["BND", "long", false],
      ]);
      expect(result.warnings.filter((w) => w.includes("inherited holding period conflicts with Form 8949 box B"))).toHaveLength(2);
    }

    const nonInheritedConflictCsv = [
      "Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Form 8949 Box,Term",
      "AAPL,2020-01-01,2025-06-15,1500.00,1000.00,B,Long-term",
    ].join("\n");
    expect(() => parseCapitalCsv(nonInheritedConflictCsv, "Fidelity", "conflict.csv")).toThrow(
      "Reporting box conflicts with the holding period",
    );
  });

  it("classifies INHERITED, INHERIT, and INH lots as long term for term-less TXF codes while preserving explicit TXF term codes and VARIOUS fallback", () => {
    const records = [
      txfRecord(673, ["PFund 673", "DINHERITED", "D06/15/2025", "$100.00", "$150.00", "$0.00"]),
      txfRecord(682, ["PFund 682", "D Inherit ", "D06/15/2025", "$100.00", "$150.00"]),
      txfRecord(715, ["PFund 715", "Dinh", "D06/15/2025", "$100.00", "$150.00"]),
      txfRecord(716, ["PFund 716", "DINHERITED", "D", "$100.00", "$150.00"]),
      txfRecord(321, ["PExplicit ST", "DINHERITED", "D06/15/2025", "$100.00", "$150.00"]),
      txfRecord(711, ["PExplicit ST NC", "DINHERIT", "D06/15/2025", "$100.00", "$150.00"]),
      txfRecord(712, ["PExplicit ST Unrep", "DINH", "D06/15/2025", "$100.00", "$150.00"]),
      txfRecord(323, ["PExplicit LT", "DINHERITED", "D06/15/2025", "$100.00", "$150.00"]),
      txfRecord(713, ["PExplicit LT NC", "DINHERIT", "D06/15/2025", "$100.00", "$150.00"]),
      txfRecord(714, ["PExplicit LT Unrep", "DINH", "D06/15/2025", "$100.00", "$150.00"]),
      txfRecord(673, ["PVarious Fallback", "DVARIOUS", "D06/15/2025", "$100.00", "$150.00"]),
    ];

    const result = parseTxf(txfFile(records));
    expect(result.capitalLots.map((lot) => [lot.description, lot.term])).toEqual([
      ["Fund 673", "long"],
      ["Fund 682", "long"],
      ["Fund 715", "long"],
      ["Fund 716", "long"],
      ["Explicit ST", "short"],
      ["Explicit ST NC", "short"],
      ["Explicit ST Unrep", "short"],
      ["Explicit LT", "long"],
      ["Explicit LT NC", "long"],
      ["Explicit LT Unrep", "long"],
      ["Various Fallback", "short"],
    ]);
    expect(result.warnings).toEqual(["TXF record 11 (N673): unknown holding period, uses short term"]);
  });

  it("classifies INHERITED, INHERIT, and INH detail lots as long term in native PDF extraction and statement reconciliation while keeping VARIOUS unknown", () => {
    const parsedPage = NativePageExtractionSchema.parse({
      pageKind: "tax_form",
      taxYear: 2025,
      legibility: "clear",
      formTypes: ["1099-B"],
      form1099BSummaries: [
        {
          payerOrEmployerName: "Fidelity",
          accountLast4: "4321",
          source: "1099-b",
          form8949Box: "E",
          term: "long",
          covered: false,
          proceeds: "3000.00",
          basis: "2100.00",
        },
      ],
      capitalLots: [
        {
          payerOrEmployerName: "Fidelity",
          accountLast4: "4321",
          source: "1099-b",
          term: "unknown",
          covered: false,
          reportedOn1099B: true,
          description: "VTI",
          dateAcquired: "INHERITED",
          dateSold: "2025-06-15",
          proceeds: "1000.00",
          basis: "700.00",
        },
        {
          payerOrEmployerName: "Fidelity",
          accountLast4: "4321",
          source: "1099-b",
          term: "unknown",
          covered: false,
          reportedOn1099B: true,
          description: "VXUS",
          dateAcquired: " Inherit ",
          dateSold: "2025-06-15",
          proceeds: "1000.00",
          basis: "700.00",
        },
        {
          payerOrEmployerName: "Fidelity",
          accountLast4: "4321",
          source: "1099-b",
          term: "unknown",
          covered: false,
          reportedOn1099B: true,
          description: "SCHD",
          dateAcquired: "inh",
          proceeds: "1000.00",
          basis: "700.00",
        },
      ],
    });
    const normalized = normalizePageToCents(parsedPage);
    expect(normalized.issues).toEqual([]);

    const verified = verifyStatementTotals([{ pageIndex: 0, page: normalized.page }]);
    expect([...verified.mismatches]).toEqual([]);
    expect([...verified.verifiedPages]).toEqual([0]);

    const reconciled = reconcileNativeBrokerSales([{ pageIndex: 0, page: normalized.page }], 0);
    expect(reconciled.kept.map((entry) => [entry.lot.description, entry.lot.term, entry.needsTerm])).toEqual([
      ["VTI", "long", false],
      ["VXUS", "long", false],
      ["SCHD", "long", false],
    ]);

    const variousPage = normalizePageToCents(
      NativePageExtractionSchema.parse({
        pageKind: "tax_form",
        taxYear: 2025,
        legibility: "clear",
        formTypes: ["1099-B"],
        capitalLots: [
          {
            payerOrEmployerName: "Fidelity",
            accountLast4: "4321",
            source: "1099-b",
            term: "unknown",
            covered: true,
            description: "BND",
            dateAcquired: "VARIOUS",
            dateSold: "2025-06-15",
            proceeds: "500.00",
            basis: "450.00",
          },
        ],
      }),
    ).page;
    const variousSales = reconcileNativeBrokerSales([{ pageIndex: 0, page: variousPage }], 1);
    expect(variousSales.kept.map((entry) => [entry.lot.description, entry.lot.term, entry.needsTerm])).toEqual([["BND", "short", true]]);

    const contradictoryShortPage = normalizePageToCents(
      NativePageExtractionSchema.parse({
        pageKind: "tax_form",
        taxYear: 2025,
        legibility: "clear",
        formTypes: ["1099-B"],
        form1099BSummaries: [
          {
            payerOrEmployerName: "Fidelity",
            accountLast4: "4321",
            source: "1099-b",
            form8949Box: "B",
            term: "short",
            covered: false,
            proceeds: "1000.00",
            basis: "700.00",
          },
        ],
        capitalLots: [
          {
            payerOrEmployerName: "Fidelity",
            accountLast4: "4321",
            source: "1099-b",
            form8949Box: "B",
            term: "short",
            covered: false,
            reportedOn1099B: true,
            description: "VTI",
            dateAcquired: "INHERITED",
            dateSold: "2025-06-15",
            proceeds: "1000.00",
            basis: "700.00",
          },
        ],
      }),
    ).page;
    const contradictoryVerified = verifyStatementTotals([{ pageIndex: 0, page: contradictoryShortPage }]);
    expect([...contradictoryVerified.verifiedPages]).toEqual([]);
  });

  it("satisfies the IRC 1223(9) property end-to-end across parsers, Schedule D, and Form 8949", () => {
    const tokens = ["inherited", "inherit", "inh"] as const;
    runProperty({
      name: "INHERITED/INHERIT/INH always route to long-term Schedule D and Form 8949 Part II with INHERITED printed",
      runs: 45,
      baseSeed: 0x1223_0009,
      generate: (rng) => {
        const baseWord = rng.pick(tokens);
        const cased = baseWord
          .split("")
          .map((ch) => (rng.bool() ? ch.toUpperCase() : ch))
          .join("");
        const leftPad = " ".repeat(rng.int(0, 2));
        const rightPad = " ".repeat(rng.int(0, 2));
        const month = String(rng.int(1, 12)).padStart(2, "0");
        const day = String(rng.int(1, 28)).padStart(2, "0");
        const sold = rng.bool() ? `2025-${month}-${day}` : `${month}/${day}/2025`;
        const txfCode = rng.pick([673, 682, 715, 716] as const);
        const basisDollars = rng.int(100, 5_000);
        const gainDollars = rng.int(10, 2_000);
        return { acquired: `${leftPad}${cased}${rightPad}`, sold, txfCode, basisDollars, proceedsDollars: basisDollars + gainDollars };
      },
      check: ({ acquired, sold, txfCode, basisDollars, proceedsDollars }) => {
        expect(inferHoldingPeriod(acquired, sold)).toBe("long");

        const rows = [
          ["Description", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Covered"],
          ["PROP", acquired, sold, `${proceedsDollars}.00`, `${basisDollars}.00`, "No"],
        ];
        const fromRows = parseCapitalRows(rows, "Broker", "prop.csv");
        expect(fromRows.capitalLots[0]?.term).toBe("long");
        expect(fromRows.warnings).toEqual([]);

        const fromTxf = parseTxf(
          txfFile([txfRecord(txfCode, ["PPROP", `D${acquired}`, `D${sold}`, `$${basisDollars}.00`, `$${proceedsDollars}.00`])]),
        );
        expect(fromTxf.capitalLots[0]?.term).toBe("long");
        expect(fromTxf.warnings).toEqual([]);

        const input = {
          taxYear: 2025 as const,
          filingStatus: "single" as const,
          state: "none" as const,
          roundingMode: "wholeDollar" as const,
          federalDependentCredits: { dependents: [] },
          capitalLots: fromRows.capitalLots,
        };
        const calculated = calculateReturn(input);
        expect(calculated.federal.scheduleD.netShortTermGainLossCents).toBe(0);
        expect(calculated.federal.scheduleD.netLongTermGainLossCents).toBe((proceedsDollars - basisDollars) * 100);
        expect(calculated.warnings.map((w) => w.code)).toEqual([]);
        expect(calculated.invariants).toEqual([]);
        expect(filingReadiness(input, calculated).status).toBe("ready");

        const mapped = mapForm8949Sheets(input, calculated);
        expect(mapped.warnings).toEqual([]);
        expect(mapped.sheets).toHaveLength(1);
        expect(mapped.sheets[0]?.part1).toBeUndefined();
        expect(mapped.sheets[0]?.part2?.box).toBe("E");
        expect(mapped.sheets[0]?.part2?.fields.text[form8949RowFields(2, 0).dateAcquired]).toBe("INHERITED");
      },
    });
  });
});
