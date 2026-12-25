import { describe, expect, it } from "vitest";
import { parseCapitalRows, readCsv } from "../../src/parsers/broker-csv.js";
import { parseBrokerCsv, parseCapitalCsv } from "../../src/parsers/index.js";
import { importStructuredDocument, type StructuredImportSink } from "../../src/pipeline/structured-import.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturnWithState } from "../../src/tax/core-engine.js";
import { dollarText, runProperty } from "../helpers/property-harness.js";

const signedDollarText = (cents: number): string => `${cents < 0 ? "-" : ""}${dollarText(cents, false)}`;

const MULTI_HEADER =
  "Trades,Header,DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price,C. Price,Proceeds,Comm/Fee,Basis,Realized P/L,MTM P/L,Code";
const FLAT_HEADER =
  "DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price,C. Price,Proceeds,Comm/Fee,Basis,Realized P/L,MTM P/L,Code";
const FOREX_HEADER =
  "Trades,Header,DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price,,Proceeds,Comm in USD,,,MTM in USD,Code";

function emptySink(): StructuredImportSink {
  return {
    capitalLots: [],
    structured1099Ints: [],
    structured1099Divs: [],
    txfRecordCounts: new Map(),
    duplicatesDropped: 0,
    importWarnings: [],
  };
}

describe("IBKR DataDiscriminator hierarchy filtering properties", () => {
  it("Property IBKR-10: skips nested Trade fills when Order rows exist without doubling proceeds, basis, or gain", () => {
    runProperty({
      name: "IBKR Order plus nested Trade fills do not double-count",
      runs: 40,
      baseSeed: 0x1b42_0010,
      generate: (rng) => ({
        fill1Shares: rng.int(1, 150),
        fill2Shares: rng.int(1, 150),
        fill1Proceeds: rng.cents(500, 20_000),
        fill2Proceeds: rng.cents(500, 20_000),
        fill1Basis: rng.cents(500, 20_000),
        fill2Basis: rng.cents(500, 20_000),
        fill1Comm: rng.int(50, 300),
        fill2Comm: rng.int(50, 300),
        openCost: rng.cents(500, 10_000),
        openComm: rng.int(50, 200),
      }),
      check: ({
        fill1Shares,
        fill2Shares,
        fill1Proceeds,
        fill2Proceeds,
        fill1Basis,
        fill2Basis,
        fill1Comm,
        fill2Comm,
        openCost,
        openComm,
      }) => {
        const totalShares = fill1Shares + fill2Shares;
        const totalProceeds = sumSafeCents([fill1Proceeds, fill2Proceeds]);
        const totalComm = sumSafeCents([fill1Comm, fill2Comm]);
        const totalBasis = sumSafeCents([fill1Basis, fill2Basis]);
        const netTotalProceeds = sumSafeCents([totalProceeds, -totalComm]);
        const totalPl = sumSafeCents([netTotalProceeds, -totalBasis]);
        const fill1Pl = sumSafeCents([fill1Proceeds, -fill1Comm, -fill1Basis]);
        const fill2Pl = sumSafeCents([fill2Proceeds, -fill2Comm, -fill2Basis]);
        const openBasis = sumSafeCents([openCost, openComm]);

        const openOrder = `Order,Stocks,USD,MSFT,"2025-02-01, 09:35:00",10,100.00,101.00,-${dollarText(openCost, false)},-${dollarText(openComm, false)},${dollarText(openBasis, false)},0.00,0.00,O`;
        const openFill = `Trade,Stocks,USD,MSFT,"2025-02-01, 09:35:00",10,100.00,101.00,-${dollarText(openCost, false)},-${dollarText(openComm, false)},${dollarText(openBasis, false)},0.00,0.00,O;P`;
        const orderRow = `Order,Stocks,USD,AAPL,"2025-06-15, 10:30:00",-${totalShares},150.00,151.00,${dollarText(totalProceeds, false)},-${dollarText(totalComm, false)},-${dollarText(totalBasis, false)},${signedDollarText(totalPl)},0.00,C`;
        const fill1Row = `Trade,Stocks,USD,AAPL,"2025-06-15, 10:30:00",-${fill1Shares},150.00,151.00,${dollarText(fill1Proceeds, false)},-${dollarText(fill1Comm, false)},-${dollarText(fill1Basis, false)},${signedDollarText(fill1Pl)},0.00,C;P`;
        const fill2Row = `Trade,Stocks,USD,AAPL,"2025-06-15, 10:30:01",-${fill2Shares},150.00,151.00,${dollarText(fill2Proceeds, false)},-${dollarText(fill2Comm, false)},-${dollarText(fill2Basis, false)},${signedDollarText(fill2Pl)},0.00,C;P`;
        const subTotalRow = `SubTotal,Stocks,USD,AAPL,,-${totalShares},,,${dollarText(totalProceeds, false)},-${dollarText(totalComm, false)},-${dollarText(totalBasis, false)},${signedDollarText(totalPl)},0.00,`;
        const totalRow = `Total,Stocks,USD,,,,,-${totalShares},,,${dollarText(totalProceeds, false)},-${dollarText(totalComm, false)},-${dollarText(totalBasis, false)},${signedDollarText(totalPl)},0.00,`;

        const multiCsv = [
          "Statement,Header,Field Name,Field Value",
          "Statement,Data,BrokerName,Interactive Brokers LLC",
          MULTI_HEADER,
          `Trades,Data,${openOrder}`,
          `Trades,Data,${openFill}`,
          `Trades,Data,${orderRow}`,
          `Trades,Data,${fill1Row}`,
          `Trades,Data,${fill2Row}`,
          `Trades,Data,${subTotalRow}`,
          `Trades,Data,${totalRow}`,
          `Trades,SubTotal,,Stocks,USD,AAPL,,,-${totalShares},,,${dollarText(totalProceeds, false)},-${dollarText(totalComm, false)},-${dollarText(totalBasis, false)},${signedDollarText(totalPl)},0.00,`,
          `Trades,Total,,Stocks,USD,,,,,${dollarText(totalProceeds, false)},-${dollarText(totalComm, false)},-${dollarText(totalBasis, false)},${signedDollarText(totalPl)},0.00,`,
        ].join("\n");

        const multiStreamed = parseCapitalCsv(multiCsv, "Interactive Brokers", "ibkr-multi.csv");
        const multiMaterialized = parseCapitalRows(readCsv(multiCsv), "Interactive Brokers", "ibkr-multi.csv");
        expect(multiStreamed).toEqual(multiMaterialized);
        expect(multiStreamed.capitalLots).toHaveLength(1);
        const multiLot = multiStreamed.capitalLots[0]!;
        expect(multiLot.proceedsCents).toBe(netTotalProceeds);
        expect(multiLot.costBasisCents).toBe(totalBasis);
        expect(multiLot.proceedsCents - multiLot.costBasisCents).toBe(totalPl);
        expect(multiStreamed.warnings.filter((w) => /skipped 3 nested Trade execution row\(s\)/i.test(w))).toHaveLength(1);
        expect(multiStreamed.warnings.filter((w) => /skipped 1 opening trade row\(s\)/i.test(w))).toHaveLength(1);
        expect(multiStreamed.warnings.filter((w) => /skipped a total row/i.test(w))).toHaveLength(4);

        const computed = calculateReturnWithState(
          TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", capitalLots: multiStreamed.capitalLots }),
        );
        expect(computed.federal.scheduleD.netShortTermGainLossCents).toBe(totalPl);
        expect(computed.federal.scheduleD.allowableCapitalGainLossCents).toBe(Math.max(-300_000, totalPl));

        const flatCsv = [FLAT_HEADER, openOrder, openFill, orderRow, fill1Row, fill2Row, subTotalRow, totalRow].join("\n");
        const flatStreamed = parseCapitalCsv(flatCsv, "Interactive Brokers", "ibkr-flat.csv");
        const flatMaterialized = parseCapitalRows(readCsv(flatCsv), "Interactive Brokers", "ibkr-flat.csv");
        expect(flatStreamed).toEqual(flatMaterialized);
        expect(flatStreamed.capitalLots).toHaveLength(1);
        expect(flatStreamed.capitalLots[0]?.proceedsCents).toBe(netTotalProceeds);
        expect(flatStreamed.capitalLots[0]?.costBasisCents).toBe(totalBasis);
        expect(flatStreamed.warnings.filter((w) => /skipped nested IBKR Trade execution row/i.test(w))).toHaveLength(3);
        expect(flatStreamed.warnings.filter((w) => /skipped IBKR opening trade/i.test(w))).toHaveLength(1);
        expect(flatStreamed.warnings.filter((w) => /skipped a total row/i.test(w))).toHaveLength(2);
      },
    });
  });

  it("Property IBKR-11: skips ClosedLot and WashSale detail rows with blank proceeds or truncated columns and emits Form 1099-B warnings", async () => {
    runProperty({
      name: "IBKR ClosedLot and WashSale sub-rows skipped without aborting",
      runs: 30,
      baseSeed: 0x1b42_0011,
      generate: (rng) => ({
        shares: rng.int(10, 200),
        proceedsCents: rng.cents(1_000, 30_000),
        basisCents: rng.cents(1_000, 30_000),
        commCents: rng.int(50, 300),
        washCents: rng.cents(50, 1_000),
      }),
      check: ({ shares, proceedsCents, basisCents, commCents, washCents }) => {
        const netProceeds = sumSafeCents([proceedsCents, -commCents]);
        const realizedPl = sumSafeCents([netProceeds, -basisCents]);
        const orderRow = `Order,Stocks,USD,AAPL,"2025-06-15, 10:30:00",-${shares},150.00,151.00,${dollarText(proceedsCents, false)},-${dollarText(commCents, false)},-${dollarText(basisCents, false)},${signedDollarText(realizedPl)},0.00,C`;
        const closedLotRow = `ClosedLot,Stocks,USD,AAPL,"2024-01-10, 09:30:00",${shares},100.00,,,,-${dollarText(basisCents, false)},${signedDollarText(realizedPl)},,`;
        const closedLotSpacedShort = `Closed Lot,Stocks,USD,AAPL,"2024-02-10, 09:30:00",${shares},100.00`;
        const washSaleRow = `WashSale,Stocks,USD,AAPL,"2025-06-20, 10:00:00",${shares},145.00,,,,-${dollarText(washCents, false)},-${dollarText(washCents, false)},,W`;
        const washSaleSpacedShort = `Wash Sale,Stocks,USD,AAPL,"2025-06-21, 10:00:00",${shares}`;

        const multiCsv = [
          "Statement,Header,Field Name,Field Value",
          "Statement,Data,BrokerName,Interactive Brokers LLC",
          MULTI_HEADER,
          `Trades,Data,${orderRow}`,
          `Trades,Data,${closedLotRow}`,
          `Trades,Data,${closedLotSpacedShort}`,
          `Trades,Data,${washSaleRow}`,
          `Trades,Data,${washSaleSpacedShort}`,
        ].join("\n");

        const multiStreamed = parseCapitalCsv(multiCsv, "Interactive Brokers", "ibkr-closedlot-multi.csv");
        const multiMaterialized = parseCapitalRows(readCsv(multiCsv), "Interactive Brokers", "ibkr-closedlot-multi.csv");
        expect(multiStreamed).toEqual(multiMaterialized);
        expect(multiStreamed.capitalLots).toHaveLength(1);
        expect(multiStreamed.capitalLots[0]?.proceedsCents).toBe(netProceeds);
        expect(multiStreamed.capitalLots[0]?.costBasisCents).toBe(basisCents);
        expect(multiStreamed.warnings.filter((w) => /skipped 2 ClosedLot detail row\(s\).*1099-B/i.test(w))).toHaveLength(1);
        expect(multiStreamed.warnings.filter((w) => /skipped 2 WashSale detail row\(s\).*1099-B/i.test(w))).toHaveLength(1);

        const flatCsv = [FLAT_HEADER, orderRow, closedLotRow, closedLotSpacedShort, washSaleRow, washSaleSpacedShort].join("\n");
        const flatStreamed = parseCapitalCsv(flatCsv, "Interactive Brokers", "ibkr-closedlot-flat.csv");
        const flatMaterialized = parseCapitalRows(readCsv(flatCsv), "Interactive Brokers", "ibkr-closedlot-flat.csv");
        expect(flatStreamed).toEqual(flatMaterialized);
        expect(flatStreamed.capitalLots).toHaveLength(1);
        expect(flatStreamed.capitalLots[0]?.proceedsCents).toBe(netProceeds);
        expect(flatStreamed.capitalLots[0]?.costBasisCents).toBe(basisCents);
        expect(flatStreamed.warnings.filter((w) => /skipped IBKR ClosedLot detail row.*1099-B/i.test(w))).toHaveLength(2);
        expect(flatStreamed.warnings.filter((w) => /skipped IBKR WashSale detail row.*1099-B/i.test(w))).toHaveLength(2);
      },
    });

    const ingestCsv = [
      "Statement,Header,Field Name,Field Value",
      "Statement,Data,BrokerName,Interactive Brokers LLC",
      MULTI_HEADER,
      'Trades,Data,Order,Stocks,USD,AAPL,"2025-06-15, 10:30:00",-100,150.00,151.00,15000.00,-1.00,-10000.00,4999.00,0.00,C',
      'Trades,Data,Trade,Stocks,USD,AAPL,"2025-06-15, 10:30:00",-100,150.00,151.00,15000.00,-1.00,-10000.00,4999.00,0.00,C;P',
      'Trades,Data,ClosedLot,Stocks,USD,AAPL,"2024-01-10, 09:30:00",100,100.00,,,,-10000.00,4999.00,,',
      'Trades,Data,WashSale,Stocks,USD,AAPL,"2025-06-20, 10:00:00",100,145.00,,,,-250.00,-250.00,,W',
    ].join("\n");
    const sink = emptySink();
    const handled = await importStructuredDocument(
      { filename: "ibkr-trades.csv", mimeType: "text/csv", content: ingestCsv, brokerHint: "Interactive Brokers" },
      0,
      sink,
      { max: 1000, used: 0 },
    );
    expect(handled).toBe(true);
    expect(sink.capitalLots).toHaveLength(1);
    expect(sink.capitalLots[0]?.proceedsCents).toBe(1_499_900);
    expect(sink.capitalLots[0]?.costBasisCents).toBe(1_000_000);
  });

  it("Property IBKR-12: preserves Trade-only exports, filters out-of-order Trade rows when Order appears later, and isolates sub-sections", () => {
    runProperty({
      name: "IBKR Trade-only preservation, out-of-order Order scanning, and sub-section isolation",
      runs: 30,
      baseSeed: 0x1b42_0012,
      generate: (rng) => ({
        s1: rng.int(1, 100),
        s2: rng.int(1, 100),
        p1: rng.cents(500, 15_000),
        p2: rng.cents(500, 15_000),
        b1: rng.cents(500, 15_000),
        b2: rng.cents(500, 15_000),
        c1: rng.int(40, 200),
        c2: rng.int(40, 200),
      }),
      check: ({ s1, s2, p1, p2, b1, b2, c1, c2 }) => {
        const net1 = sumSafeCents([p1, -c1]);
        const net2 = sumSafeCents([p2, -c2]);
        const pl1 = sumSafeCents([net1, -b1]);
        const pl2 = sumSafeCents([net2, -b2]);
        const totalProceeds = sumSafeCents([p1, p2]);
        const totalComm = sumSafeCents([c1, c2]);
        const totalBasis = sumSafeCents([b1, b2]);
        const netTotal = sumSafeCents([totalProceeds, -totalComm]);
        const totalPl = sumSafeCents([netTotal, -totalBasis]);

        const openTrade = 'Trade,Stocks,USD,AAPL,"2025-01-10, 09:30:00",100,100.00,101.00,-10000.00,-1.00,10001.00,0.00,0.00,O';
        const trade1 = `Trade,Stocks,USD,AAPL,"2025-06-15, 10:30:00",-${s1},150.00,151.00,${dollarText(p1, false)},-${dollarText(c1, false)},-${dollarText(b1, false)},${signedDollarText(pl1)},0.00,C`;
        const trade2 = `Trade,Stocks,USD,AAPL,"2025-06-15, 10:30:01",-${s2},150.00,151.00,${dollarText(p2, false)},-${dollarText(c2, false)},-${dollarText(b2, false)},${signedDollarText(pl2)},0.00,C`;
        const orderRow = `Order,Stocks,USD,AAPL,"2025-06-15, 10:30:00",-${s1 + s2},150.00,151.00,${dollarText(totalProceeds, false)},-${dollarText(totalComm, false)},-${dollarText(totalBasis, false)},${signedDollarText(totalPl)},0.00,C`;
        const closedLotRow = `ClosedLot,Stocks,USD,AAPL,"2024-01-10, 09:30:00",${s1 + s2},100.00,,,,-${dollarText(totalBasis, false)},${signedDollarText(totalPl)},,`;
        const forexOrder = 'Trades,Data,Order,Forex,USD,EUR.USD,"2025-07-01, 09:00:00",1000,1.08,,1000.00,-2.00,,,1080.00,';

        const tradeOnlyMultiCsv = [
          MULTI_HEADER,
          `Trades,Data,${openTrade}`,
          `Trades,Data,${trade1}`,
          `Trades,Data,${trade2}`,
          `Trades,Data,${closedLotRow}`,
          FOREX_HEADER,
          forexOrder,
        ].join("\n");
        const tradeOnlyMultiStreamed = parseCapitalCsv(tradeOnlyMultiCsv, "Interactive Brokers", "ibkr-trade-only-multi.csv");
        const tradeOnlyMultiMaterialized = parseCapitalRows(readCsv(tradeOnlyMultiCsv), "Interactive Brokers", "ibkr-trade-only-multi.csv");
        expect(tradeOnlyMultiStreamed).toEqual(tradeOnlyMultiMaterialized);
        expect(tradeOnlyMultiStreamed.capitalLots).toHaveLength(2);
        expect(sumSafeCents(tradeOnlyMultiStreamed.capitalLots.map((l) => l.proceedsCents))).toBe(netTotal);
        expect(sumSafeCents(tradeOnlyMultiStreamed.capitalLots.map((l) => l.costBasisCents))).toBe(totalBasis);
        expect(tradeOnlyMultiStreamed.warnings.some((w) => /nested Trade/i.test(w))).toBe(false);
        expect(tradeOnlyMultiStreamed.warnings.filter((w) => /ClosedLot/i.test(w))).toHaveLength(1);
        expect(tradeOnlyMultiStreamed.warnings.filter((w) => /opening trade/i.test(w))).toHaveLength(1);

        const tradeOnlyFlatCsv = [FLAT_HEADER, openTrade, trade1, trade2, closedLotRow].join("\n");
        const tradeOnlyFlatStreamed = parseBrokerCsv(tradeOnlyFlatCsv, "Interactive Brokers");
        const tradeOnlyFlatMaterialized = parseCapitalRows(readCsv(tradeOnlyFlatCsv), "Interactive Brokers");
        expect(tradeOnlyFlatStreamed).toEqual(tradeOnlyFlatMaterialized);
        expect(tradeOnlyFlatStreamed.capitalLots).toHaveLength(2);
        expect(sumSafeCents(tradeOnlyFlatStreamed.capitalLots.map((l) => l.proceedsCents))).toBe(netTotal);
        expect(sumSafeCents(tradeOnlyFlatStreamed.capitalLots.map((l) => l.costBasisCents))).toBe(totalBasis);
        expect(tradeOnlyFlatStreamed.warnings.some((w) => /nested IBKR Trade/i.test(w))).toBe(false);
        expect(tradeOnlyFlatStreamed.warnings.filter((w) => /ClosedLot/i.test(w))).toHaveLength(1);

        const outOfOrderMultiCsv = [MULTI_HEADER, `Trades,Data,${trade1}`, `Trades,Data,${trade2}`, `Trades,Data,${orderRow}`].join("\n");
        const outOfOrderMultiStreamed = parseCapitalCsv(outOfOrderMultiCsv, "Interactive Brokers", "ibkr-ooo-multi.csv");
        const outOfOrderMultiMaterialized = parseCapitalRows(readCsv(outOfOrderMultiCsv), "Interactive Brokers", "ibkr-ooo-multi.csv");
        expect(outOfOrderMultiStreamed).toEqual(outOfOrderMultiMaterialized);
        expect(outOfOrderMultiStreamed.capitalLots).toHaveLength(1);
        expect(outOfOrderMultiStreamed.capitalLots[0]?.proceedsCents).toBe(netTotal);
        expect(outOfOrderMultiStreamed.warnings.filter((w) => /skipped 2 nested Trade execution row\(s\)/i.test(w))).toHaveLength(1);

        const outOfOrderFlatCsv = [FLAT_HEADER, trade1, trade2, orderRow].join("\n");
        const outOfOrderFlatStreamed = parseCapitalCsv(outOfOrderFlatCsv, "Interactive Brokers", "ibkr-ooo-flat.csv");
        const outOfOrderFlatMaterialized = parseCapitalRows(readCsv(outOfOrderFlatCsv), "Interactive Brokers", "ibkr-ooo-flat.csv");
        expect(outOfOrderFlatStreamed).toEqual(outOfOrderFlatMaterialized);
        expect(outOfOrderFlatStreamed.capitalLots).toHaveLength(1);
        expect(outOfOrderFlatStreamed.capitalLots[0]?.proceedsCents).toBe(netTotal);
        expect(outOfOrderFlatStreamed.warnings.filter((w) => /skipped nested IBKR Trade execution row/i.test(w))).toHaveLength(2);

        const twoSectionMultiCsv = [
          MULTI_HEADER,
          `Trades,Data,${orderRow}`,
          `Trades,Data,${trade1}`,
          MULTI_HEADER,
          `Trades,Data,${trade2}`,
        ].join("\n");
        const twoSectionStreamed = parseCapitalCsv(twoSectionMultiCsv, "Interactive Brokers", "ibkr-two-sec.csv");
        const twoSectionMaterialized = parseCapitalRows(readCsv(twoSectionMultiCsv), "Interactive Brokers", "ibkr-two-sec.csv");
        expect(twoSectionStreamed).toEqual(twoSectionMaterialized);
        expect(twoSectionStreamed.capitalLots).toHaveLength(2);
        expect(twoSectionStreamed.capitalLots[0]?.proceedsCents).toBe(netTotal);
        expect(twoSectionStreamed.capitalLots[1]?.proceedsCents).toBe(net2);
      },
    });
  });

  it("Property IBKR-13: isolates Order presence per Asset Category under a single header so later Forex Order rows never drop Stocks Trade sales", () => {
    runProperty({
      name: "single-header IBKR Stocks Trade-only rows preserved alongside later Forex Order rows",
      runs: 30,
      baseSeed: 0x1b42_0013,
      generate: (rng) => ({
        s1: rng.int(1, 100),
        s2: rng.int(1, 100),
        p1: rng.cents(500, 15_000),
        p2: rng.cents(500, 15_000),
        b1: rng.cents(500, 15_000),
        b2: rng.cents(500, 15_000),
        c1: rng.int(40, 200),
        c2: rng.int(40, 200),
      }),
      check: ({ s1, s2, p1, p2, b1, b2, c1, c2 }) => {
        const net1 = sumSafeCents([p1, -c1]);
        const net2 = sumSafeCents([p2, -c2]);
        const pl1 = sumSafeCents([net1, -b1]);
        const pl2 = sumSafeCents([net2, -b2]);
        const totalNetProceeds = sumSafeCents([net1, net2]);
        const totalBasis = sumSafeCents([b1, b2]);

        const stockTrade1 = `Trade,Stocks,USD,AAPL,"2025-06-15, 10:30:00",-${s1},150.00,151.00,${dollarText(p1, false)},-${dollarText(c1, false)},-${dollarText(b1, false)},${signedDollarText(pl1)},0.00,C`;
        const stockTrade2 = `Trade,Stocks,USD,MSFT,"2025-06-16, 11:00:00",-${s2},300.00,301.00,${dollarText(p2, false)},-${dollarText(c2, false)},-${dollarText(b2, false)},${signedDollarText(pl2)},0.00,C`;
        const forexOrder = 'Order,Forex,USD,EUR.USD,"2025-07-01, 09:00:00",1000,1.08,1.08,-1080.00,-2.00,1082.00,0.00,0.00,O';
        const forexNestedTrade = 'Trade,Forex,USD,EUR.USD,"2025-07-01, 09:00:00",1000,1.08,1.08,-1080.00,-2.00,1082.00,0.00,0.00,O;P';

        const singleHeaderMultiCsv = [
          "Statement,Header,Field Name,Field Value",
          "Statement,Data,BrokerName,Interactive Brokers LLC",
          MULTI_HEADER,
          `Trades,Data,${stockTrade1}`,
          `Trades,Data,${stockTrade2}`,
          `Trades,Data,${forexOrder}`,
          `Trades,Data,${forexNestedTrade}`,
        ].join("\n");
        const multiStreamed = parseCapitalCsv(singleHeaderMultiCsv, "Interactive Brokers", "ibkr-single-header-multi.csv");
        const multiMaterialized = parseCapitalRows(readCsv(singleHeaderMultiCsv), "Interactive Brokers", "ibkr-single-header-multi.csv");
        expect(multiStreamed).toEqual(multiMaterialized);
        expect(multiStreamed.capitalLots).toHaveLength(2);
        expect(multiStreamed.capitalLots.map((l) => l.symbol)).toEqual(["AAPL", "MSFT"]);
        expect(sumSafeCents(multiStreamed.capitalLots.map((l) => l.proceedsCents))).toBe(totalNetProceeds);
        expect(sumSafeCents(multiStreamed.capitalLots.map((l) => l.costBasisCents))).toBe(totalBasis);
        expect(multiStreamed.warnings.filter((w) => /skipped 1 nested Trade execution row\(s\)/i.test(w))).toHaveLength(1);
        expect(multiStreamed.warnings.filter((w) => /skipped 1 opening trade row\(s\)/i.test(w))).toHaveLength(1);

        const singleHeaderFlatCsv = [FLAT_HEADER, stockTrade1, stockTrade2, forexOrder, forexNestedTrade].join("\n");
        const flatStreamed = parseCapitalCsv(singleHeaderFlatCsv, "Interactive Brokers", "ibkr-single-header-flat.csv");
        const flatMaterialized = parseCapitalRows(readCsv(singleHeaderFlatCsv), "Interactive Brokers", "ibkr-single-header-flat.csv");
        expect(flatStreamed).toEqual(flatMaterialized);
        expect(flatStreamed.capitalLots).toHaveLength(2);
        expect(flatStreamed.capitalLots.map((l) => l.symbol)).toEqual(["AAPL", "MSFT"]);
        expect(sumSafeCents(flatStreamed.capitalLots.map((l) => l.proceedsCents))).toBe(totalNetProceeds);
        expect(sumSafeCents(flatStreamed.capitalLots.map((l) => l.costBasisCents))).toBe(totalBasis);
        expect(flatStreamed.warnings.filter((w) => /skipped nested IBKR Trade execution row/i.test(w))).toHaveLength(1);
        expect(flatStreamed.warnings.filter((w) => /skipped IBKR opening trade/i.test(w))).toHaveLength(1);
      },
    });
  });
});
