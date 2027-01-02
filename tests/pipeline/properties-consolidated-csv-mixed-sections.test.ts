import { describe, expect, it } from "vitest";
import { parseBrokerCsv, parseCapitalCsv, parseCapitalRows, readCsv } from "../../src/parsers/broker-csv.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { form8949Box } from "../../src/tax/form-8949-boxes.js";
import { runProperty } from "../helpers/property-harness.js";

const dollars = (cents: number): string => `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;

const parseBoth = (csv: string) => {
  const streamed = parseCapitalCsv(csv, "Broker", "mixed.csv");
  expect(parseCapitalRows(readCsv(csv), "Broker", "mixed.csv")).toEqual(streamed);
  return streamed;
};

const withoutIds = (lots: readonly { id: string }[]) => lots.map(({ id: _id, ...lot }) => lot);

const parseAllEntryPoints = (csv: string, broker = "Broker", filename = "mixed-1099b.csv") => [
  parseCapitalCsv(csv, broker, filename),
  parseCapitalRows(readCsv(csv), broker, filename),
  parseBrokerCsv(csv, broker),
];

const sumField = (values: readonly number[]): number => values.reduce((acc, value) => acc + value, 0);

describe("consolidated CSV mixed sections and capped 1099-DIV gain boxes", () => {
  it("property: an IBKR-style 1099-B section imports the same lots beside a 1099-DIV section as alone, in either order", () => {
    runProperty({
      name: "consolidated-csv-div-with-ibkr-style-1099b",
      runs: 25,
      baseSeed: 0x1099_1b4c,
      generate: (rng) => ({
        dividendCents: rng.int(100, 500_000),
        proceedsCents: rng.int(1_000, 500_000),
        basisCents: rng.int(1_000, 500_000),
        divFirst: rng.bool(0.5),
        nestedTrade: rng.bool(0.5),
        digitalBox: rng.bool(0.5),
      }),
      check: ({ dividendCents, proceedsCents, basisCents, divFirst, nestedTrade, digitalBox }) => {
        const tail = `AAPL,01/10/2025,06/10/2025,${dollars(proceedsCents)},${dollars(basisCents)},${digitalBox ? "G" : "A"}`;
        const bLines = [
          "1099-B,Header,DataDiscriminator,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Box",
          ...(nestedTrade ? [`1099-B,Data,Order,${tail}`] : []),
          `1099-B,Data,Trade,${tail}`,
          "1099-B,Total,,,,,1.00,1.00,",
        ];
        const divLines = ["1099-DIV,PAYER NAME 1,ORDINARY DIV,STATE", `1099-DIV,Fund,${dollars(dividendCents)},CA`];

        const alone = parseBoth(bLines.join("\n"));
        const mixed = parseBoth((divFirst ? [...divLines, ...bLines] : [...bLines, ...divLines]).join("\n"));

        expect(alone.capitalLots).toHaveLength(1);
        expect(alone.capitalLots[0]).toMatchObject({ proceedsCents, costBasisCents: basisCents });
        expect(withoutIds(mixed.capitalLots)).toEqual(withoutIds(alone.capitalLots));
        expect(mixed.warnings).toHaveLength(alone.warnings.length);
        expect(mixed.form1099Divs).toHaveLength(1);
        expect(mixed.form1099Divs?.[0]).toMatchObject({ box1aOrdinaryDividendsCents: dividendCents });
      },
    });
  });

  it("property: warns exactly when Box 2a does not cover Box 2b plus Box 2d, keeping the reported amounts", () => {
    runProperty({
      name: "consolidated-csv-capped-gain-boxes",
      runs: 40,
      baseSeed: 0x2b2d_002a,
      generate: (rng) => {
        const box2b = rng.pick([0, rng.int(1, 50_000)]);
        const box2d = rng.pick([0, rng.int(1, 50_000)]);
        const box2a = rng.pick([0, box2b + box2d, Math.max(0, box2b + box2d - 1), rng.int(0, 100_000)]);
        return { box2a, box2b, box2d, blank2a: rng.bool(0.5) };
      },
      check: ({ box2a, box2b, box2d, blank2a }) => {
        const parsed = parseBoth(
          [
            "1099-DIV,PAYER NAME 1,ORDINARY DIV,TOTAL CAP GAIN,Box 2b,Box 2d",
            `1099-DIV,Fund,10.00,${box2a === 0 && blank2a ? "" : dollars(box2a)},${dollars(box2b)},${dollars(box2d)}`,
          ].join("\n"),
        );
        const uncovered = box2b + box2d > box2a;
        expect(parsed.warnings).toHaveLength(uncovered ? 1 : 0);
        if (uncovered) expect(parsed.warnings[0]).toMatch(/record 2.*Box 2b.*Box 2d.*Box 2a/);
        expect(parsed.form1099Divs?.[0]?.box2bUnrecap1250GainCents ?? 0).toBe(box2b);
        expect(parsed.form1099Divs?.[0]?.box2dCollectiblesGainCents ?? 0).toBe(box2d);
      },
    });
  });

  it("property: routes mixed standard and IBKR 1099-B sections in either order with Order/Trade deduplication and conserved totals", () => {
    runProperty({
      name: "mixed-standard-and-ibkr-1099b",
      runs: 30,
      baseSeed: 0x1099_b201,
      generate: (rng) => ({
        ibkrFirst: rng.bool(0.5),
        tradeBeforeOrder: rng.bool(0.5),
        stdShort: rng.bool(0.5),
        stdCovered: rng.bool(0.5),
        stdProceeds: rng.int(10_000, 400_000),
        stdBasis: rng.int(10_000, 400_000),
        ibkrProceeds: rng.int(10_000, 400_000),
        ibkrBasis: rng.int(10_000, 400_000),
        tradeSplitProceeds: rng.int(5_000, 200_000),
        tradeSplitBasis: rng.int(5_000, 200_000),
      }),
      check: ({
        ibkrFirst,
        tradeBeforeOrder,
        stdShort,
        stdCovered,
        stdProceeds,
        stdBasis,
        ibkrProceeds,
        ibkrBasis,
        tradeSplitProceeds,
        tradeSplitBasis,
      }) => {
        const stdAcquired = stdShort ? "01/15/2025" : "01/15/2023";
        const stdTermLabel = stdShort ? "Short" : "Long";
        const stdCoveredLabel = stdCovered ? "Yes" : "No";
        const expectedStdBox = stdShort ? (stdCovered ? "A" : "B") : stdCovered ? "D" : "E";

        const stdLines = [
          "1099-B,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Term,Covered",
          `1099-B,MSFT 10 sh,${stdAcquired},06/15/2025,${dollars(stdProceeds)},${dollars(stdBasis)},${stdTermLabel},${stdCoveredLabel}`,
        ];
        const orderRow = `1099-B,Data,Order,Stocks,USD,NVDA,2025-02-01,2025-08-01,${dollars(ibkrProceeds)},-${dollars(ibkrBasis)},A`;
        const tradeRow = `1099-B,Data,Trade,Stocks,USD,NVDA,2025-02-01,2025-08-01,${dollars(tradeSplitProceeds)},-${dollars(tradeSplitBasis)},A`;
        const ibkrLines = [
          "1099-B,Header,DataDiscriminator,Asset Category,Currency,Symbol,Date Acquired,Date Sold,Net Proceeds,Cost Basis,Box",
          ...(tradeBeforeOrder ? [tradeRow, orderRow] : [orderRow, tradeRow]),
        ];

        const csv = (ibkrFirst ? [...ibkrLines, ...stdLines] : [...stdLines, ...ibkrLines]).join("\n");
        const [streamed, materialized, brokerResult] = parseAllEntryPoints(csv, "Broker", "mixed-1099b.csv");

        expect(streamed).toEqual(materialized);
        expect(streamed).toEqual(brokerResult);

        for (const parsed of [streamed, materialized, brokerResult]) {
          expect(parsed?.capitalLots).toHaveLength(2);
          const msft = parsed?.capitalLots.find((lot) => lot.description === "MSFT 10 sh");
          const nvda = parsed?.capitalLots.find((lot) => lot.description === "NVDA");
          expect(msft?.source).toBe("1099-b");
          expect(msft?.proceedsCents).toBe(stdProceeds);
          expect(msft?.costBasisCents).toBe(stdBasis);
          expect(msft ? form8949Box(msft) : "").toBe(expectedStdBox);
          expect(nvda?.source).toBe("1099-b");
          expect(nvda?.proceedsCents).toBe(ibkrProceeds);
          expect(nvda?.costBasisCents).toBe(ibkrBasis);
          expect(nvda ? form8949Box(nvda) : "").toBe("A");
          expect(parsed?.warnings.some((w) => w.includes("nested Trade execution row"))).toBe(true);

          const totalProceeds = sumField((parsed?.capitalLots ?? []).map((lot) => lot.proceedsCents));
          const totalBasis = sumField((parsed?.capitalLots ?? []).map((lot) => lot.costBasisCents));
          expect(totalProceeds).toBe(stdProceeds + ibkrProceeds);
          expect(totalBasis).toBe(stdBasis + ibkrBasis);
        }

        const expectedShortProceeds = (stdShort ? stdProceeds : 0) + ibkrProceeds;
        const expectedShortBasis = (stdShort ? stdBasis : 0) + ibkrBasis;
        const expectedLongProceeds = stdShort ? 0 : stdProceeds;
        const expectedLongBasis = stdShort ? 0 : stdBasis;

        const ret = calculateReturn({ taxYear: 2025, filingStatus: "single", capitalLots: streamed?.capitalLots ?? [] });
        expect(ret.federal.scheduleD.shortTermProceedsCents).toBe(expectedShortProceeds);
        expect(ret.federal.scheduleD.shortTermBasisCents).toBe(expectedShortBasis);
        expect(ret.federal.scheduleD.longTermProceedsCents).toBe(expectedLongProceeds);
        expect(ret.federal.scheduleD.longTermBasisCents).toBe(expectedLongBasis);
        expect(ret.federal.scheduleD.combinedCapitalGainLossCents).toBe(stdProceeds - stdBasis + (ibkrProceeds - ibkrBasis));
      },
    });
  });

  it("property: routes IBKR 1099-B,Header paired with 1099-MISC or 1099-OID in either order into consolidated parsing", () => {
    runProperty({
      name: "ibkr-1099b-with-misc-or-oid",
      runs: 20,
      baseSeed: 0x1099_b202,
      generate: (rng) => ({
        otherTag: rng.pick(["1099-MISC", "1099-OID"] as const),
        otherFirst: rng.bool(0.5),
        proceeds: rng.int(10_000, 300_000),
        basis: rng.int(10_000, 300_000),
        otherAmount: rng.int(100, 50_000),
      }),
      check: ({ otherTag, otherFirst, proceeds, basis, otherAmount }) => {
        const ibkrLines = [
          "1099-B,Header,Symbol,Date Acquired,Date Sold,Net Proceeds,Cost Basis,Box",
          `1099-B,Data,AAPL,2024-01-10,2025-07-10,${dollars(proceeds)},-${dollars(basis)},D`,
        ];
        const otherLines =
          otherTag === "1099-MISC"
            ? ["1099-MISC,PAYER NAME 1,OTHER INCOME", `1099-MISC,Broker,${dollars(otherAmount)}`]
            : ["1099-OID,PAYER NAME 1,OID", `1099-OID,Broker,${dollars(otherAmount)}`];
        const csv = (otherFirst ? [...otherLines, ...ibkrLines] : [...ibkrLines, ...otherLines]).join("\n");

        const [streamed, materialized, brokerResult] = parseAllEntryPoints(csv, "Broker", "ibkr-misc.csv");
        expect(streamed).toEqual(materialized);
        expect(streamed).toEqual(brokerResult);
        expect(streamed?.capitalLots).toHaveLength(1);
        expect(streamed?.capitalLots[0]).toMatchObject({
          description: "AAPL",
          source: "1099-b",
          proceedsCents: proceeds,
          costBasisCents: basis,
        });
        expect(streamed?.capitalLots[0] ? form8949Box(streamed.capitalLots[0]) : "").toBe("D");
        expect(streamed?.warnings.some((w) => w.includes(`unsupported ${otherTag} section ignored`))).toBe(true);
      },
    });
  });

  it("property: scopes crypto retries per standard 1099-B section header so stock sections keep 1099-b source and Form 8949 boxes", () => {
    runProperty({
      name: "scoped-crypto-retry-per-1099b-section",
      runs: 30,
      baseSeed: 0x1099_b203,
      generate: (rng) => ({
        cryptoFirst: rng.bool(0.5),
        stockShort: rng.bool(0.5),
        stockCovered: rng.bool(0.5),
        daBox: rng.pick(["G", "H", "J", "K"] as const),
        stockProceeds: rng.int(10_000, 500_000),
        stockBasis: rng.int(10_000, 500_000),
        btcProceeds: rng.int(10_000, 500_000),
        btcBasis: rng.int(10_000, 500_000),
        ethProceeds: rng.int(10_000, 500_000),
        ethBasis: rng.int(10_000, 500_000),
      }),
      check: ({
        cryptoFirst,
        stockShort,
        stockCovered,
        daBox,
        stockProceeds,
        stockBasis,
        btcProceeds,
        btcBasis,
        ethProceeds,
        ethBasis,
      }) => {
        const stockAcquired = stockShort ? "02/01/2025" : "02/01/2023";
        const stockTerm = stockShort ? "Short" : "Long";
        const stockCoveredLabel = stockCovered ? "Yes" : "No";
        const expectedStockBox = stockShort ? (stockCovered ? "A" : "B") : stockCovered ? "D" : "E";
        const ethShort = daBox === "G" || daBox === "H";
        const ethAcquired = ethShort ? "01/15/2025" : "01/15/2023";
        const ethTerm = ethShort ? "Short" : "Long";
        const ethCoveredLabel = daBox === "G" || daBox === "J" ? "Yes" : "No";

        const stockLines = [
          "1099-B,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Term,Covered",
          `1099-B,AAPL 10 sh,${stockAcquired},08/15/2025,${dollars(stockProceeds)},${dollars(stockBasis)},${stockTerm},${stockCoveredLabel}`,
        ];
        const cryptoLines = [
          "1099-B,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Box,Term,Covered",
          `1099-B,BTC,01/10/2025,06/10/2025,${dollars(btcProceeds)},${dollars(btcBasis)},,Short,Yes`,
          `1099-B,ETH,${ethAcquired},07/10/2025,${dollars(ethProceeds)},${dollars(ethBasis)},${daBox},${ethTerm},${ethCoveredLabel}`,
        ];
        const csv = (cryptoFirst ? [...cryptoLines, ...stockLines] : [...stockLines, ...cryptoLines]).join("\n");

        const [streamed, materialized, brokerResult] = parseAllEntryPoints(csv, "Broker", "stock-and-da.csv");
        expect(streamed).toEqual(materialized);
        expect(streamed).toEqual(brokerResult);

        for (const parsed of [streamed, materialized, brokerResult]) {
          expect(parsed?.capitalLots).toHaveLength(3);
          const aapl = parsed?.capitalLots.find((lot) => lot.description === "AAPL 10 sh");
          const btc = parsed?.capitalLots.find((lot) => lot.description === "BTC");
          const eth = parsed?.capitalLots.find((lot) => lot.description === "ETH");

          expect(aapl?.source).toBe("1099-b");
          expect(aapl?.proceedsCents).toBe(stockProceeds);
          expect(aapl?.costBasisCents).toBe(stockBasis);
          expect(aapl ? form8949Box(aapl) : "").toBe(expectedStockBox);

          expect(btc?.source).toBe("crypto");
          expect(btc?.proceedsCents).toBe(btcProceeds);
          expect(btc?.costBasisCents).toBe(btcBasis);
          expect(btc ? form8949Box(btc) : "").toBe("G");

          expect(eth?.source).toBe("crypto");
          expect(eth?.proceedsCents).toBe(ethProceeds);
          expect(eth?.costBasisCents).toBe(ethBasis);
          expect(eth ? form8949Box(eth) : "").toBe(daBox);

          const totalProceeds = sumField((parsed?.capitalLots ?? []).map((lot) => lot.proceedsCents));
          const totalBasis = sumField((parsed?.capitalLots ?? []).map((lot) => lot.costBasisCents));
          expect(totalProceeds).toBe(stockProceeds + btcProceeds + ethProceeds);
          expect(totalBasis).toBe(stockBasis + btcBasis + ethBasis);
        }

        const expectedShortProceeds = (stockShort ? stockProceeds : 0) + btcProceeds + (ethShort ? ethProceeds : 0);
        const expectedShortBasis = (stockShort ? stockBasis : 0) + btcBasis + (ethShort ? ethBasis : 0);
        const expectedLongProceeds = (stockShort ? 0 : stockProceeds) + (ethShort ? 0 : ethProceeds);
        const expectedLongBasis = (stockShort ? 0 : stockBasis) + (ethShort ? 0 : ethBasis);

        const ret = calculateReturn({ taxYear: 2025, filingStatus: "single", capitalLots: streamed?.capitalLots ?? [] });
        expect(ret.federal.scheduleD.shortTermProceedsCents).toBe(expectedShortProceeds);
        expect(ret.federal.scheduleD.shortTermBasisCents).toBe(expectedShortBasis);
        expect(ret.federal.scheduleD.longTermProceedsCents).toBe(expectedLongProceeds);
        expect(ret.federal.scheduleD.longTermBasisCents).toBe(expectedLongBasis);
        expect(ret.federal.scheduleD.combinedCapitalGainLossCents).toBe(
          stockProceeds - stockBasis + (btcProceeds - btcBasis) + (ethProceeds - ethBasis),
        );
      },
    });
  });

  it("preserves earlier standard 1099-B parse error when a later 1099-B section activates", () => {
    const csv = [
      "1099-B,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Term,Covered",
      "1099-B,AAPL,01/10/2025,06/10/2025,not-a-number,1000.00,Short,Yes",
      "1099-B,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Box,Term,Covered",
      "1099-B,MSFT,01/10/2025,06/10/2025,1500.00,1200.00,A,Short,Yes",
    ].join("\n");

    expect(() => parseCapitalCsv(csv, "Broker", "earlier-error.csv")).toThrow("Invalid dollar amount");
    expect(() => parseCapitalRows(readCsv(csv), "Broker", "earlier-error.csv")).toThrow("Invalid dollar amount");
  });

  it("recovers blank-proceeds crypto rows inside a Box G-L section without reclassifying a separate covered long-term stock section", () => {
    const csv = [
      "1099-B,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Term,Covered",
      "1099-B,AAPL 10 sh,01/10/2023,06/10/2025,2500.00,1500.00,Long,Yes",
      "1099-B,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Box,Term,Covered",
      "1099-B,BTC,01/10/2025,06/10/2025,,1000.00,,Short,Yes",
      "1099-B,ETH,01/12/2025,06/12/2025,900.00,800.00,G,Short,Yes",
    ].join("\n");

    const [streamed, materialized] = parseAllEntryPoints(csv, "Broker", "blank-proceeds-da.csv");
    expect(streamed).toEqual(materialized);
    expect(streamed?.capitalLots).toHaveLength(3);

    const aapl = streamed?.capitalLots.find((lot) => lot.description === "AAPL 10 sh");
    const btc = streamed?.capitalLots.find((lot) => lot.description === "BTC");
    const eth = streamed?.capitalLots.find((lot) => lot.description === "ETH");

    expect(aapl?.source).toBe("1099-b");
    expect(aapl ? form8949Box(aapl) : "").toBe("D");
    expect(btc?.source).toBe("crypto");
    expect(btc?.proceedsCents).toBe(0);
    expect(btc ? form8949Box(btc) : "").toBe("G");
    expect(eth?.source).toBe("crypto");
    expect(eth ? form8949Box(eth) : "").toBe("G");
    expect(streamed?.warnings.some((w) => w.includes("blank proceeds"))).toBe(true);
  });

  it("property: parses TY2025 1099-DIV + 1099-INT + 1099-B + 1099-DA consolidated CSVs across Boxes G-L and Schedule D", () => {
    runProperty({
      name: "consolidated-csv-div-int-b-da-boxes-g-to-l",
      runs: 30,
      baseSeed: 0x1099_da01,
      generate: (rng) => ({
        divCents: rng.int(100, 300_000),
        intCents: rng.int(100, 300_000),
        daFirst: rng.bool(0.5),
        stockShort: rng.bool(0.5),
        stockCovered: rng.bool(0.5),
        stockProceeds: rng.int(10_000, 400_000),
        stockBasis: rng.int(10_000, 400_000),
        daBox1: rng.pick(["G", "H", "I"] as const),
        daBox2: rng.pick(["J", "K", "L"] as const),
        da1Proceeds: rng.int(10_000, 400_000),
        da1Basis: rng.int(10_000, 400_000),
        da2Proceeds: rng.int(10_000, 400_000),
        da2Basis: rng.int(10_000, 400_000),
      }),
      check: ({
        divCents,
        intCents,
        daFirst,
        stockShort,
        stockCovered,
        stockProceeds,
        stockBasis,
        daBox1,
        daBox2,
        da1Proceeds,
        da1Basis,
        da2Proceeds,
        da2Basis,
      }) => {
        const stockAcquired = stockShort ? "02/01/2025" : "02/01/2023";
        const stockTerm = stockShort ? "Short" : "Long";
        const stockCoveredLabel = stockCovered ? "Yes" : "No";
        const expectedStockBox = stockShort ? (stockCovered ? "A" : "B") : stockCovered ? "D" : "E";
        const divLines = ["1099-DIV,PAYER NAME 1,ORDINARY DIV,STATE", `1099-DIV,Fund,${dollars(divCents)},CA`];
        const intLines = ["1099-INT,PAYER NAME 1,INT INCOME,STATE", `1099-INT,Bank,${dollars(intCents)},CA`];
        const bLines = [
          "1099-B,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Term,Covered",
          `1099-B,AAPL 10 sh,${stockAcquired},08/15/2025,${dollars(stockProceeds)},${dollars(stockBasis)},${stockTerm},${stockCoveredLabel}`,
        ];
        const daLines = [
          "1099-DA,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Box,Term,Covered",
          `1099-DA,0.25 BTC,01/10/2025,06/10/2025,${dollars(da1Proceeds)},${dollars(da1Basis)},${daBox1},Short,${daBox1 === "G" ? "Yes" : "No"}`,
          `1099-DA,2.0 ETH,01/10/2023,07/10/2025,${dollars(da2Proceeds)},${dollars(da2Basis)},${daBox2},Long,${daBox2 === "J" ? "Yes" : "No"}`,
        ];
        const sections = daFirst ? [...divLines, ...intLines, ...daLines, ...bLines] : [...divLines, ...intLines, ...bLines, ...daLines];
        const csv = sections.join("\n");

        const [streamed, materialized, brokerResult] = parseAllEntryPoints(csv, "Broker", "ty2025-consolidated.csv");
        expect(streamed).toEqual(materialized);
        expect(streamed).toEqual(brokerResult);

        for (const parsed of [streamed, materialized, brokerResult]) {
          expect(parsed?.form1099Divs).toHaveLength(1);
          expect(parsed?.form1099Divs?.[0]?.box1aOrdinaryDividendsCents).toBe(divCents);
          expect(parsed?.form1099Ints).toHaveLength(1);
          expect(parsed?.form1099Ints?.[0]?.box1InterestCents).toBe(intCents);
          expect(parsed?.capitalLots).toHaveLength(3);
          expect(parsed?.warnings.some((w) => w.includes("unsupported 1099-DA"))).toBe(false);

          const aapl = parsed?.capitalLots.find((lot) => lot.description === "AAPL 10 sh");
          const btc = parsed?.capitalLots.find((lot) => lot.description === "0.25 BTC");
          const eth = parsed?.capitalLots.find((lot) => lot.description === "2.0 ETH");

          expect(aapl).toMatchObject({ source: "1099-b", proceedsCents: stockProceeds, costBasisCents: stockBasis });
          expect(aapl ? form8949Box(aapl) : "").toBe(expectedStockBox);

          expect(btc).toMatchObject({ source: "crypto", proceedsCents: da1Proceeds, costBasisCents: da1Basis });
          expect(btc ? form8949Box(btc) : "").toBe(daBox1);

          expect(eth).toMatchObject({ source: "crypto", proceedsCents: da2Proceeds, costBasisCents: da2Basis });
          expect(eth ? form8949Box(eth) : "").toBe(daBox2);
        }

        const expectedShortProceeds = (stockShort ? stockProceeds : 0) + da1Proceeds;
        const expectedShortBasis = (stockShort ? stockBasis : 0) + da1Basis;
        const expectedLongProceeds = (stockShort ? 0 : stockProceeds) + da2Proceeds;
        const expectedLongBasis = (stockShort ? 0 : stockBasis) + da2Basis;

        const ret = calculateReturn({ taxYear: 2025, filingStatus: "single", capitalLots: streamed?.capitalLots ?? [] });
        expect(ret.federal.scheduleD.shortTermProceedsCents).toBe(expectedShortProceeds);
        expect(ret.federal.scheduleD.shortTermBasisCents).toBe(expectedShortBasis);
        expect(ret.federal.scheduleD.longTermProceedsCents).toBe(expectedLongProceeds);
        expect(ret.federal.scheduleD.longTermBasisCents).toBe(expectedLongBasis);
        expect(ret.federal.scheduleD.combinedCapitalGainLossCents).toBe(
          stockProceeds - stockBasis + (da1Proceeds - da1Basis) + (da2Proceeds - da2Basis),
        );
      },
    });
  });

  it("property: parses 1099-B + 1099-DA in either order and standalone 1099-DA tagged CSVs identically across entry points", () => {
    runProperty({
      name: "consolidated-csv-b-and-da-or-standalone-da",
      runs: 30,
      baseSeed: 0x1099_da02,
      generate: (rng) => ({
        includeB: rng.bool(0.5),
        daFirst: rng.bool(0.5),
        daBox: rng.pick(["G", "H", "I", "J", "K", "L"] as const),
        stockProceeds: rng.int(10_000, 300_000),
        stockBasis: rng.int(10_000, 300_000),
        cryptoProceeds: rng.int(10_000, 300_000),
        cryptoBasis: rng.int(10_000, 300_000),
      }),
      check: ({ includeB, daFirst, daBox, stockProceeds, stockBasis, cryptoProceeds, cryptoBasis }) => {
        const isShort = daBox === "G" || daBox === "H" || daBox === "I";
        const daLines = [
          "1099-DA,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Box,Term,Covered",
          `1099-DA,10 SOL,${isShort ? "02/01/2025" : "02/01/2023"},08/01/2025,${dollars(cryptoProceeds)},${dollars(cryptoBasis)},${daBox},${isShort ? "Short" : "Long"},${daBox === "G" || daBox === "J" ? "Yes" : "No"}`,
        ];
        const bLines = [
          "1099-B,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Term,Covered",
          `1099-B,MSFT 5 sh,01/15/2023,08/15/2025,${dollars(stockProceeds)},${dollars(stockBasis)},Long,Yes`,
        ];
        const csv = (includeB ? (daFirst ? [...daLines, ...bLines] : [...bLines, ...daLines]) : daLines).join("\n");

        const [streamed, materialized, brokerResult] = parseAllEntryPoints(csv, "Broker", "da-section.csv");
        expect(streamed).toEqual(materialized);
        expect(streamed).toEqual(brokerResult);
        expect(streamed?.capitalLots).toHaveLength(includeB ? 2 : 1);

        const sol = streamed?.capitalLots.find((lot) => lot.description === "10 SOL");
        expect(sol).toMatchObject({ source: "crypto", proceedsCents: cryptoProceeds, costBasisCents: cryptoBasis });
        expect(sol ? form8949Box(sol) : "").toBe(daBox);

        if (includeB) {
          const msft = streamed?.capitalLots.find((lot) => lot.description === "MSFT 5 sh");
          expect(msft).toMatchObject({ source: "1099-b", proceedsCents: stockProceeds, costBasisCents: stockBasis });
          expect(msft ? form8949Box(msft) : "").toBe("D");
        }

        const ret = calculateReturn({ taxYear: 2025, filingStatus: "single", capitalLots: streamed?.capitalLots ?? [] });
        expect(ret.federal.scheduleD.combinedCapitalGainLossCents).toBe(
          cryptoProceeds - cryptoBasis + (includeB ? stockProceeds - stockBasis : 0),
        );
      },
    });
  });

  it("handles blank basis/proceeds, repeated or changed 1099-DA headers, and rejects stray 1099-DA rows", () => {
    const csv = [
      "1099-DA,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Term,Covered",
      "1099-DA,0.5 BTC,01/10/2025,06/10/2025,45000.00,,Short,No",
      "1099-DA,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Term,Covered",
      "1099-DA,1.0 ETH,01/12/2025,06/12/2025,,1800.00,Short,Yes",
      "1099-DA,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Box,Term,Covered",
      "1099-DA,5 SOL,01/10/2023,07/10/2025,900.00,500.00,J,Long,Yes",
    ].join("\n");

    const [streamed, materialized, brokerResult] = parseAllEntryPoints(csv, "Broker", "da-edges.csv");
    expect(streamed).toEqual(materialized);
    expect(streamed).toEqual(brokerResult);
    expect(streamed?.capitalLots).toHaveLength(3);

    const btc = streamed?.capitalLots.find((lot) => lot.description === "0.5 BTC");
    const eth = streamed?.capitalLots.find((lot) => lot.description === "1.0 ETH");
    const sol = streamed?.capitalLots.find((lot) => lot.description === "5 SOL");
    expect(btc).toMatchObject({ source: "crypto", proceedsCents: 4_500_000, costBasisCents: 0 });
    expect(eth).toMatchObject({ source: "crypto", proceedsCents: 0, costBasisCents: 180_000 });
    expect(sol).toMatchObject({ source: "crypto", proceedsCents: 90_000, costBasisCents: 50_000 });
    expect(sol ? form8949Box(sol) : "").toBe("J");
    expect(streamed?.warnings.some((w) => w.includes("missing cost basis"))).toBe(true);
    expect(streamed?.warnings.some((w) => w.includes("blank proceeds"))).toBe(true);

    const strayCsv = [
      "1099-DIV,PAYER NAME 1,ORDINARY DIV,STATE",
      "1099-DIV,Fund,100.00,CA",
      "1099-DA,0.25 BTC,01/10/2025,06/10/2025,20000.00,15000.00",
    ].join("\n");
    expect(() => parseCapitalCsv(strayCsv, "Broker", "stray-da.csv")).toThrow(
      "unrecognized 1099-DA header or row outside a 1099-DA section",
    );
    expect(() => parseCapitalRows(readCsv(strayCsv), "Broker", "stray-da.csv")).toThrow(
      "unrecognized 1099-DA header or row outside a 1099-DA section",
    );
    expect(() => parseBrokerCsv(strayCsv, "Broker")).toThrow("unrecognized 1099-DA header or row outside a 1099-DA section");
  });
});
