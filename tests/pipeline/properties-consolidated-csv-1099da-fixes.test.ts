import { describe, expect, it } from "vitest";
import { parseBrokerCsv, parseCapitalCsv, parseCapitalRows, readCsv } from "../../src/parsers/broker-csv.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { form8949Box } from "../../src/tax/form-8949-boxes.js";
import { runProperty } from "../helpers/property-harness.js";

const dollars = (cents: number): string => `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;

const parseAllEntryPoints = (csv: string, broker = "Broker", filename = "mixed-da.csv") => {
  const streamed = parseCapitalCsv(csv, broker, filename);
  const materialized = parseCapitalRows(readCsv(csv), broker, filename);
  const brokerResult = parseBrokerCsv(csv, broker);
  expect(materialized).toEqual(streamed);
  expect(brokerResult).toEqual(streamed);
  return streamed;
};

const withoutIds = (lots: readonly { id: string }[]) => lots.map(({ id: _id, ...lot }) => lot);

describe("consolidated CSV Form 1099-DA review fixes", () => {
  it("property: generic-header 1099-DA sections default to broker-reported Box H/K while honoring explicit coverage and Box I/L", () => {
    runProperty({
      name: "consolidated-1099da-broker-reported-default",
      runs: 30,
      baseSeed: 0x1099_da11,
      generate: (rng) => ({
        isShort: rng.bool(0.5),
        mode: rng.pick(["generic", "coveredYes", "coveredNo", "boxI", "boxL"] as const),
        proceeds: rng.int(10_000, 400_000),
        basis: rng.int(10_000, 400_000),
        includeDiv: rng.bool(0.5),
        divCents: rng.int(100, 100_000),
      }),
      check: ({ isShort, mode, proceeds, basis, includeDiv, divCents }) => {
        const effectiveShort = mode === "boxI" ? true : mode === "boxL" ? false : isShort;
        const acquired = effectiveShort ? "02/01/2025" : "02/01/2023";
        const daHeader =
          mode === "generic"
            ? "1099-DA,Description,Date Acquired,Date Sold,Proceeds,Cost Basis"
            : mode === "boxI" || mode === "boxL"
              ? "1099-DA,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Box"
              : "1099-DA,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Covered";
        const extra =
          mode === "generic" ? "" : mode === "coveredYes" ? ",Yes" : mode === "coveredNo" ? ",No" : mode === "boxI" ? ",I" : ",L";
        const lines = [
          ...(includeDiv ? ["1099-DIV,PAYER NAME 1,ORDINARY DIV,STATE", `1099-DIV,Fund,${dollars(divCents)},CA`] : []),
          daHeader,
          `1099-DA,0.25 BTC,${acquired},08/15/2025,${dollars(proceeds)},${dollars(basis)}${extra}`,
        ];

        const parsed = parseAllEntryPoints(lines.join("\n"));
        expect(parsed.capitalLots).toHaveLength(1);
        const lot = parsed.capitalLots[0]!;
        const expectedReported = mode !== "boxI" && mode !== "boxL";
        const expectedCovered = mode === "coveredYes";
        const expectedBox = !expectedReported
          ? effectiveShort
            ? "I"
            : "L"
          : expectedCovered
            ? effectiveShort
              ? "G"
              : "J"
            : effectiveShort
              ? "H"
              : "K";

        expect(lot.source).toBe("crypto");
        expect(lot.covered).toBe(expectedCovered);
        expect(lot.reportedOn1099B).toBe(expectedReported);
        expect(lot.proceedsCents).toBe(proceeds);
        expect(lot.costBasisCents).toBe(basis);
        expect(form8949Box(lot)).toBe(expectedBox);
        expect(parsed.warnings.some((w) => w.includes("reportedOn1099B: false"))).toBe(false);
        if (includeDiv) expect(parsed.form1099Divs?.[0]?.box1aOrdinaryDividendsCents).toBe(divCents);

        const ret = calculateReturn({ taxYear: 2025, filingStatus: "single", capitalLots: parsed.capitalLots });
        expect(ret.federal.scheduleD.combinedCapitalGainLossCents).toBe(proceeds - basis);
      },
    });
  });

  it("property: IBKR-style 1099-DA,Header sections import identically beside 1099-DIV as alone and default to broker-reported crypto", () => {
    runProperty({
      name: "consolidated-ibkr-style-1099da-with-div",
      runs: 25,
      baseSeed: 0x1099_da12,
      generate: (rng) => ({
        divCents: rng.int(100, 300_000),
        proceeds: rng.int(1_000, 500_000),
        basis: rng.int(1_000, 500_000),
        divFirst: rng.bool(0.5),
        nestedTrade: rng.bool(0.5),
        isShort: rng.bool(0.5),
        explicitBox: rng.pick([undefined, "G", "H", "J", "K"] as const),
      }),
      check: ({ divCents, proceeds, basis, divFirst, nestedTrade, isShort, explicitBox }) => {
        const effectiveShort = explicitBox ? explicitBox === "G" || explicitBox === "H" : isShort;
        const acquired = effectiveShort ? "01/10/2025" : "01/10/2023";
        const boxHeader = explicitBox ? ",Box" : "";
        const boxCell = explicitBox ? `,${explicitBox}` : "";
        const tail = `0.5 BTC,${acquired},06/10/2025,${dollars(proceeds)},-${dollars(basis)}${boxCell}`;
        const daLines = [
          `1099-DA,Header,DataDiscriminator,Description,Date Acquired,Date Sold,Proceeds,Cost Basis${boxHeader}`,
          ...(nestedTrade ? [`1099-DA,Data,Order,${tail}`] : []),
          `1099-DA,Data,Trade,${tail}`,
          `1099-DA,Total,,,,,${dollars(proceeds)},-${dollars(basis)}${explicitBox ? "," : ""}`,
        ];
        const divLines = ["1099-DIV,PAYER NAME 1,ORDINARY DIV,STATE", `1099-DIV,Fund,${dollars(divCents)},CA`];

        const alone = parseAllEntryPoints(daLines.join("\n"));
        const mixed = parseAllEntryPoints((divFirst ? [...divLines, ...daLines] : [...daLines, ...divLines]).join("\n"));

        expect(alone.capitalLots).toHaveLength(1);
        const expectedBox = explicitBox ?? (effectiveShort ? "H" : "K");
        expect(alone.capitalLots[0]).toMatchObject({
          source: "crypto",
          reportedOn1099B: true,
          covered: explicitBox === "G" || explicitBox === "J",
          proceedsCents: proceeds,
          costBasisCents: basis,
        });
        expect(form8949Box(alone.capitalLots[0]!)).toBe(expectedBox);
        expect(withoutIds(mixed.capitalLots)).toEqual(withoutIds(alone.capitalLots));
        expect(mixed.warnings).toHaveLength(alone.warnings.length);
        expect(mixed.warnings.some((w) => w.includes("reportedOn1099B: false"))).toBe(false);
        expect(mixed.form1099Divs).toHaveLength(1);
        expect(mixed.form1099Divs?.[0]?.box1aOrdinaryDividendsCents).toBe(divCents);
      },
    });
  });

  it("property: native IBKR Trades files containing a plain 1099-DA section preserve both Trades and 1099-DA lots in either order", () => {
    runProperty({
      name: "native-ibkr-trades-with-plain-1099da",
      runs: 25,
      baseSeed: 0x1099_da13,
      generate: (rng) => ({
        tradesFirst: rng.bool(0.5),
        stockProceeds: rng.int(10_000, 400_000),
        stockBasis: rng.int(10_000, 400_000),
        cryptoProceeds: rng.int(10_000, 400_000),
        cryptoBasis: rng.int(10_000, 400_000),
        omitDaBasis: rng.bool(0.5),
        daShort: rng.bool(0.5),
        nestedOrder: rng.bool(0.5),
      }),
      check: ({ tradesFirst, stockProceeds, stockBasis, cryptoProceeds, cryptoBasis, omitDaBasis, daShort, nestedOrder }) => {
        const tradeTail = `Stocks,USD,AAPL,2025-01-10,2025-06-10,${dollars(stockProceeds)},-${dollars(stockBasis)}`;
        const tradeLines = [
          "Trades,Header,DataDiscriminator,Asset Category,Currency,Symbol,Date Acquired,Date Sold,Proceeds,Cost Basis",
          ...(nestedOrder ? [`Trades,Data,Order,${tradeTail}`] : []),
          `Trades,Data,Trade,${tradeTail}`,
        ];
        const daAcquired = daShort ? "02/01/2025" : "02/01/2023";
        const daLines = omitDaBasis
          ? ["1099-DA,Description,Date Acquired,Date Sold,Proceeds", `1099-DA,0.25 BTC,${daAcquired},08/01/2025,${dollars(cryptoProceeds)}`]
          : [
              "1099-DA,Description,Date Acquired,Date Sold,Proceeds,Cost Basis",
              `1099-DA,0.25 BTC,${daAcquired},08/01/2025,${dollars(cryptoProceeds)},${dollars(cryptoBasis)}`,
            ];
        const csv = (tradesFirst ? [...tradeLines, ...daLines] : [...daLines, ...tradeLines]).join("\n");

        const parsed = parseAllEntryPoints(csv);
        expect(parsed.capitalLots).toHaveLength(2);
        const aapl = parsed.capitalLots.find((lot) => lot.description === "AAPL");
        const btc = parsed.capitalLots.find((lot) => lot.description === "0.25 BTC");
        const expectedCryptoBasis = omitDaBasis ? 0 : cryptoBasis;

        expect(aapl).toMatchObject({ source: "1099-b", proceedsCents: stockProceeds, costBasisCents: stockBasis });
        expect(btc).toMatchObject({
          source: "crypto",
          reportedOn1099B: true,
          covered: false,
          proceedsCents: cryptoProceeds,
          costBasisCents: expectedCryptoBasis,
        });
        expect(btc ? form8949Box(btc) : "").toBe(daShort ? "H" : "K");

        const ret = calculateReturn({ taxYear: 2025, filingStatus: "single", capitalLots: parsed.capitalLots });
        expect(ret.federal.scheduleD.combinedCapitalGainLossCents).toBe(
          stockProceeds - stockBasis + (cryptoProceeds - expectedCryptoBasis),
        );
      },
    });
  });

  it("property: rejects a headerless 1099-DA sale row under a lone 1099-B header instead of classifying it as stock", () => {
    runProperty({
      name: "lone-1099b-rejects-headerless-1099da",
      runs: 20,
      baseSeed: 0x1099_da14,
      generate: (rng) => ({
        ibkrB: rng.bool(0.5),
        daBeforeB: rng.bool(0.5),
        stockProceeds: rng.int(10_000, 300_000),
        stockBasis: rng.int(10_000, 300_000),
        cryptoProceeds: rng.int(10_000, 300_000),
        cryptoBasis: rng.int(10_000, 300_000),
      }),
      check: ({ ibkrB, daBeforeB, stockProceeds, stockBasis, cryptoProceeds, cryptoBasis }) => {
        const bLines = ibkrB
          ? [
              "1099-B,Header,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Box",
              `1099-B,Data,AAPL,01/10/2025,06/10/2025,${dollars(stockProceeds)},-${dollars(stockBasis)},A`,
            ]
          : [
              "1099-B,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Term,Covered",
              `1099-B,AAPL,01/10/2025,06/10/2025,${dollars(stockProceeds)},${dollars(stockBasis)},Short,Yes`,
            ];
        const daRow = `1099-DA,0.25 BTC,01/10/2025,06/10/2025,${dollars(cryptoProceeds)},${dollars(cryptoBasis)},Short,No`;
        const csv = (daBeforeB ? [daRow, ...bLines] : [...bLines, daRow]).join("\n");

        expect(() => parseCapitalCsv(csv, "Broker", "stray-da.csv")).toThrow(
          "unrecognized 1099-DA header or row outside a 1099-DA section",
        );
        expect(() => parseCapitalRows(readCsv(csv), "Broker", "stray-da.csv")).toThrow(
          "unrecognized 1099-DA header or row outside a 1099-DA section",
        );
        expect(() => parseBrokerCsv(csv, "Broker")).toThrow("unrecognized 1099-DA header or row outside a 1099-DA section");
      },
    });
  });

  it("property: 1099-DA sections omitting the Cost Basis column preserve sibling 1099-DIV records and warn for missing basis", () => {
    runProperty({
      name: "consolidated-1099da-missing-basis-column",
      runs: 25,
      baseSeed: 0x1099_da15,
      generate: (rng) => ({
        divCents: rng.int(100, 300_000),
        proceeds: rng.int(10_000, 500_000),
        divFirst: rng.bool(0.5),
        ibkrStyle: rng.bool(0.5),
        isShort: rng.bool(0.5),
      }),
      check: ({ divCents, proceeds, divFirst, ibkrStyle, isShort }) => {
        const acquired = isShort ? "01/15/2025" : "01/15/2023";
        const divLines = ["1099-DIV,PAYER NAME 1,ORDINARY DIV,STATE", `1099-DIV,Fund,${dollars(divCents)},CA`];
        const daLines = ibkrStyle
          ? [
              "1099-DA,Header,Description,Date Acquired,Date Sold,Proceeds",
              `1099-DA,Data,0.5 BTC,${acquired},08/15/2025,${dollars(proceeds)}`,
            ]
          : ["1099-DA,Description,Date Acquired,Date Sold,Proceeds", `1099-DA,0.5 BTC,${acquired},08/15/2025,${dollars(proceeds)}`];
        const csv = (divFirst ? [...divLines, ...daLines] : [...daLines, ...divLines]).join("\n");

        const parsed = parseAllEntryPoints(csv);
        expect(parsed.form1099Divs).toHaveLength(1);
        expect(parsed.form1099Divs?.[0]?.box1aOrdinaryDividendsCents).toBe(divCents);
        expect(parsed.capitalLots).toHaveLength(1);
        const lot = parsed.capitalLots[0]!;
        expect(lot).toMatchObject({
          source: "crypto",
          description: "0.5 BTC",
          covered: false,
          reportedOn1099B: true,
          proceedsCents: proceeds,
          costBasisCents: 0,
        });
        expect(form8949Box(lot)).toBe(isShort ? "H" : "K");
        expect(parsed.warnings.some((w) => /missing cost basis/i.test(w))).toBe(true);
        expect(parsed.warnings.some((w) => w.includes("reportedOn1099B: false"))).toBe(false);
      },
    });
  });
});
