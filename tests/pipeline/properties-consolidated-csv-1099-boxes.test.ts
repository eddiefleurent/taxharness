import { describe, expect, it } from "vitest";
import { parseBrokerCsv, parseCapitalCsv, parseCapitalRows, readCsv } from "../../src/parsers/broker-csv.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const dollars = (cents: number): string => `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;

const parseAllEntryPoints = (csv: string, broker = "Broker", filename = "consolidated.csv") => [
  parseCapitalCsv(csv, broker, filename),
  parseCapitalRows(readCsv(csv), broker, filename),
  parseBrokerCsv(csv, broker),
];

describe("consolidated CSV 1099 boxes, outflow normalization, and multi-section 1099-B detection", () => {
  it("property: maps 1099-DIV Boxes 2b, 2d, 3 and 1099-INT Box 6 with zero unmapped warnings, emits box-only rows, and feeds federal tax engine", () => {
    runProperty({
      name: "consolidated-csv-missing-1099-boxes",
      runs: 30,
      baseSeed: 0x1099_b0c5,
      generate: (rng) => {
        const box2b = rng.int(100, 100_000);
        const box2d = rng.int(100, 100_000);
        const box2a = box2b + box2d + rng.int(0, 50_000);
        const box3 = rng.int(100, 50_000);
        const box6 = rng.int(100, 20_000);
        const divHeader2b = rng.pick(["UNRECAP SEC 1250 GAIN", "Unrecaptured Section 1250 Gain", "Box 2b"]);
        const divHeader2d = rng.pick(["COLLECTIBLES 28%", "Collectibles (28%) Gain", "Box 2d"]);
        const divHeader3 = rng.pick(["NON DIVIDEND DIST", "Nondividend Distributions", "Box 3"]);
        const intHeader6 = rng.pick(["FOR TAX PD", "Foreign Tax Paid", "Box 6"]);
        return { box2a, box2b, box2d, box3, box6, divHeader2b, divHeader2d, divHeader3, intHeader6 };
      },
      check: ({ box2a, box2b, box2d, box3, box6, divHeader2b, divHeader2d, divHeader3, intHeader6 }) => {
        const csv = [
          `1099-DIV,PAYER NAME 1,ORDINARY DIV,TOTAL CAP GAIN,${divHeader2b},${divHeader2d},${divHeader3}`,
          `1099-DIV,Fund A,500.00,${dollars(box2a)},${dollars(box2b)},${dollars(box2d)},${dollars(box3)}`,
          `1099-DIV,Fund 2b Only,0.00,0.00,${dollars(box2b)},0.00,0.00`,
          `1099-DIV,Fund 2d Only,0.00,0.00,0.00,${dollars(box2d)},0.00`,
          `1099-DIV,Fund 3 Only,0.00,0.00,0.00,0.00,${dollars(box3)}`,
          `1099-INT,PAYER NAME 1,INT INCOME,${intHeader6}`,
          `1099-INT,Bank A,1000.00,${dollars(box6)}`,
          `1099-INT,Bank 6 Only,0.00,${dollars(box6)}`,
        ].join("\n");

        const streamed = parseCapitalCsv(csv, "Broker", "boxes.csv");
        const materialized = parseCapitalRows(readCsv(csv), "Broker", "boxes.csv");
        expect(streamed).toEqual(materialized);
        expect(streamed.warnings).toHaveLength(2);
        expect(streamed.warnings[0]).toMatch(/record 3.*exceed Box 2a/);
        expect(streamed.warnings[1]).toMatch(/record 4.*exceed Box 2a/);
        expect(streamed.form1099Divs).toHaveLength(4);
        expect(streamed.form1099Divs?.[0]).toMatchObject({
          payer: "Fund A",
          box2aCapitalGainDistCents: box2a,
          box2bUnrecap1250GainCents: box2b,
          box2dCollectiblesGainCents: box2d,
          box3NondividendDistributionsCents: box3,
        });
        expect(streamed.form1099Divs?.[1]).toMatchObject({ payer: "Fund 2b Only", box2bUnrecap1250GainCents: box2b });
        expect(streamed.form1099Divs?.[2]).toMatchObject({ payer: "Fund 2d Only", box2dCollectiblesGainCents: box2d });
        expect(streamed.form1099Divs?.[3]).toMatchObject({ payer: "Fund 3 Only", box3NondividendDistributionsCents: box3 });

        expect(streamed.form1099Ints).toHaveLength(2);
        expect(streamed.form1099Ints?.[0]).toMatchObject({ payer: "Bank A", box1InterestCents: 100_000, box6ForeignTaxPaidCents: box6 });
        expect(streamed.form1099Ints?.[1]).toMatchObject({ payer: "Bank 6 Only", box1InterestCents: 0, box6ForeignTaxPaidCents: box6 });

        const withAll = calculateReturn({
          taxYear: 2025,
          filingStatus: "single",
          w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 15_000_000, box2FedWithheldCents: 0 }],
          form1099Divs: streamed.form1099Divs?.slice(0, 1) ?? [],
          form1099Ints: streamed.form1099Ints?.slice(0, 1) ?? [],
        });
        expect(withAll.federal.foreignTaxCreditCents).toBe(Math.min(box6, 30_000));
        expect(withAll.warnings.some((w) => /nondividend|return of capital/i.test(w.message))).toBe(true);
      },
    });
  });

  it("property: normalizes negative outflow boxes on 1099-DIV and 1099-INT to positive cents identically to positive inputs", () => {
    runProperty({
      name: "consolidated-csv-negative-outflows",
      runs: 30,
      baseSeed: 0x0007_f100,
      generate: (rng) => ({
        divBox4: rng.int(100, 50_000),
        divBox7: rng.int(100, 20_000),
        divBox16: rng.int(100, 20_000),
        intBox2: rng.int(100, 15_000),
        intBox4: rng.int(100, 50_000),
        intBox6: rng.int(100, 20_000),
        intBox17: rng.int(100, 20_000),
        useParens: rng.bool(0.5),
      }),
      check: ({ divBox4, divBox7, divBox16, intBox2, intBox4, intBox6, intBox17, useParens }) => {
        const neg = (cents: number) => (useParens ? `(${dollars(cents)})` : `-${dollars(cents)}`);
        const build = (fmt: (cents: number) => string) =>
          [
            "1099-DIV,PAYER NAME 1,ORDINARY DIV,FED TAX WH,FOR TAX PD,STATE,STATE TAX WH",
            `1099-DIV,Broker,250.00,${fmt(divBox4)},${fmt(divBox7)},CA,${fmt(divBox16)}`,
            "1099-INT,PAYER NAME 1,INT INCOME,EARLY WITHDRAWAL PENALTY,FED TAX WH,FOR TAX PD,STATE,STATE TAX WH",
            `1099-INT,Bank,300.00,${fmt(intBox2)},${fmt(intBox4)},${fmt(intBox6)},NY,${fmt(intBox17)}`,
          ].join("\n");

        const negParsed = parseCapitalCsv(build(neg), "Broker", "neg-outflows.csv");
        const posParsed = parseCapitalCsv(build(dollars), "Broker", "pos-outflows.csv");
        const negRows = parseCapitalRows(readCsv(build(neg)), "Broker", "neg-outflows.csv");

        expect(negParsed).toEqual(posParsed);
        expect(negRows).toEqual(posParsed);
        expect(negParsed.warnings).toEqual([]);
        expect(negParsed.form1099Divs?.[0]).toMatchObject({
          box4FedWithheldCents: divBox4,
          box7ForeignTaxPaidCents: divBox7,
          box16StateWithholdingCents: divBox16,
        });
        expect(negParsed.form1099Ints?.[0]).toMatchObject({
          box2EarlyWithdrawalPenaltyCents: intBox2,
          box4FedWithheldCents: intBox4,
          box6ForeignTaxPaidCents: intBox6,
          box17StateWithholdingCents: intBox17,
        });
      },
    });
  });

  it("property: rejects negative income and distribution boxes on 1099-DIV and 1099-INT", () => {
    const divIncomeCols = [
      "ORDINARY DIV",
      "QUALIFIED DIV",
      "TOTAL CAP GAIN",
      "UNRECAP SEC 1250 GAIN",
      "COLLECTIBLES 28%",
      "NON DIVIDEND DIST",
      "SEC 199A",
      "EXEMPT INT DIV",
      "PAB INT DIV",
    ];
    const intIncomeCols = ["INT INCOME", "INT US BONDS", "TAX EXPMT INT", "PAB INT"];

    runProperty({
      name: "consolidated-csv-reject-negative-income",
      runs: 25,
      baseSeed: 0xbad1_0990,
      generate: (rng) => ({
        kind: rng.pick(["DIV", "INT"]),
        cents: rng.int(1, 50_000),
        divColIdx: rng.int(0, divIncomeCols.length - 1),
        intColIdx: rng.int(0, intIncomeCols.length - 1),
      }),
      check: ({ kind, cents, divColIdx, intColIdx }) => {
        if (kind === "DIV") {
          const col = divIncomeCols[divColIdx] ?? "ORDINARY DIV";
          const header =
            col === "ORDINARY DIV" ? "1099-DIV,PAYER NAME 1,ORDINARY DIV,STATE" : `1099-DIV,PAYER NAME 1,ORDINARY DIV,${col},STATE`;
          const row = col === "ORDINARY DIV" ? `1099-DIV,Broker,-${dollars(cents)},CA` : `1099-DIV,Broker,100.00,-${dollars(cents)},CA`;
          const csv = `${header}\n${row}`;
          expect(() => parseCapitalCsv(csv, "Broker", "neg-div.csv")).toThrow();
          expect(() => parseCapitalRows(readCsv(csv), "Broker", "neg-div.csv")).toThrow();
        } else {
          const col = intIncomeCols[intColIdx] ?? "INT INCOME";
          const header = col === "INT INCOME" ? "1099-INT,PAYER NAME 1,INT INCOME,STATE" : `1099-INT,PAYER NAME 1,INT INCOME,${col},STATE`;
          const row = col === "INT INCOME" ? `1099-INT,Bank,-${dollars(cents)},NY` : `1099-INT,Bank,100.00,-${dollars(cents)},NY`;
          const csv = `${header}\n${row}`;
          expect(() => parseCapitalCsv(csv, "Bank", "neg-int.csv")).toThrow();
          expect(() => parseCapitalRows(readCsv(csv), "Bank", "neg-int.csv")).toThrow();
        }
      },
    });
  });

  it("property: routes 1099-B paired with 1099-MISC or 1099-OID in either order into consolidated parsing across all entry points", () => {
    runProperty({
      name: "consolidated-csv-1099b-with-misc-or-oid",
      runs: 25,
      baseSeed: 0x1099_b15c,
      generate: (rng) => ({
        otherTag: rng.pick(["1099-MISC", "1099-OID"]),
        otherFirst: rng.bool(0.5),
        proceedsCents: rng.int(1_000, 500_000),
        basisCents: rng.int(1_000, 500_000),
        otherAmountCents: rng.int(100, 50_000),
      }),
      check: ({ otherTag, otherFirst, proceedsCents, basisCents, otherAmountCents }) => {
        const bLines = [
          "1099-B,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Term,Covered",
          `1099-B,AAPL,01/10/2025,06/10/2025,${dollars(proceedsCents)},${dollars(basisCents)},Short,Yes`,
        ];
        const otherLines =
          otherTag === "1099-MISC"
            ? [`1099-MISC,PAYER NAME 1,OTHER INCOME`, `1099-MISC,Broker,${dollars(otherAmountCents)}`]
            : [`1099-OID,PAYER NAME 1,OID`, `1099-OID,Broker,${dollars(otherAmountCents)}`];
        const csv = (otherFirst ? [...otherLines, ...bLines] : [...bLines, ...otherLines]).join("\n");

        const results = parseAllEntryPoints(csv, "Broker", "mixed-1099b.csv");
        for (const parsed of results) {
          expect(parsed.capitalLots).toHaveLength(1);
          expect(parsed.capitalLots[0]).toMatchObject({ description: "AAPL", proceedsCents, costBasisCents: basisCents });
          expect(parsed.warnings).toHaveLength(1);
          expect(parsed.warnings[0]).toContain(`unsupported ${otherTag} section ignored`);
        }
        expect(results[0]).toEqual(results[1]);
        expect(results[0]).toEqual(results[2]);
      },
    });
  });

  it("routes two distinct 1099-B headers without 1099-DIV or 1099-INT into consolidated parsing", () => {
    const csv = [
      "1099-B,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Term,Covered",
      "1099-B,AAPL,01/10/2025,06/10/2025,1200.00,1000.00,Short,Yes",
      "1099-B,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Wash Sale Loss Disallowed,Term,Covered",
      "1099-B,MSFT,02/01/2025,07/01/2025,2100.00,2200.00,50.00,Short,Yes",
    ].join("\n");

    const [streamed, materialized, broker] = parseAllEntryPoints(csv, "Broker", "multi-1099b.csv");
    for (const parsed of [streamed, materialized, broker]) {
      expect(parsed?.warnings).toEqual([]);
      expect(parsed?.capitalLots).toHaveLength(2);
      expect(parsed?.capitalLots[0]).toMatchObject({ description: "AAPL", proceedsCents: 120_000, costBasisCents: 100_000 });
      expect(parsed?.capitalLots[1]).toMatchObject({
        description: "MSFT",
        proceedsCents: 210_000,
        costBasisCents: 220_000,
        washSaleDisallowedCents: 5_000,
      });
    }
    expect(streamed).toEqual(materialized);
  });

  it("preserves IBKR 1099-B,Header multi-section parsing and standalone single-table 1099-B parsing", () => {
    const ibkrCsv = [
      "1099-B,Header,Symbol,Date Acquired,Date Sold,Net Proceeds,Cost Basis,Realized P/L",
      "1099-B,Data,PENNY,2025-01-10,2025-05-10,-15.00,25.00,-40.00",
      "1099-B,Header,ClientAccountID,Symbol,Open DateTime,Close DateTime,Net Proceeds,Cost Basis,Box",
      "1099-B,Data,U1234567,MSFT,2025-01-10;09:30:00,2025-05-10;15:00:00,1500.00,-1200.00,A",
    ].join("\n");

    for (const parsed of [
      parseCapitalCsv(ibkrCsv, "Interactive Brokers", "ibkr-1099b.csv"),
      parseCapitalRows(readCsv(ibkrCsv), "Interactive Brokers", "ibkr-1099b.csv"),
    ]) {
      expect(parsed.dialect).toBe("ibkr");
      expect(parsed.form1099Divs).toEqual([]);
      expect(parsed.form1099Ints).toEqual([]);
      expect(parsed.capitalLots).toHaveLength(2);
      expect(parsed.capitalLots[0]).toMatchObject({ description: "PENNY", proceedsCents: -1_500, costBasisCents: 2_500 });
      expect(parsed.capitalLots[1]).toMatchObject({ description: "MSFT", proceedsCents: 150_000, costBasisCents: 120_000 });
    }

    const standaloneCsv = [
      "1099-B,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Term,Covered",
      "1099-B,NVDA,01/15/2024,06/15/2025,3500.00,2000.00,Long,Yes",
    ].join("\n");

    for (const parsed of [
      parseCapitalCsv(standaloneCsv, "Broker", "standalone-1099b.csv"),
      parseCapitalRows(readCsv(standaloneCsv), "Broker", "standalone-1099b.csv"),
    ]) {
      expect(parsed.form1099Divs).toBeUndefined();
      expect(parsed.form1099Ints).toBeUndefined();
      expect(parsed.capitalLots).toHaveLength(1);
      expect(parsed.capitalLots[0]).toMatchObject({ description: "NVDA", proceedsCents: 350_000, costBasisCents: 200_000 });
    }
  });
});
