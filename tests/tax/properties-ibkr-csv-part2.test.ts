import { describe, expect, it } from "vitest";
import { parseCapitalRows, readCsv } from "../../src/parsers/broker-csv.js";
import { parseBrokerCsv, parseCapitalCsv } from "../../src/parsers/index.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { dollarText, runProperty } from "../helpers/property-harness.js";

const signedDollarText = (cents: number): string => `${cents < 0 ? "-" : ""}${dollarText(cents, false)}`;

const MULTI_HEADER =
  "Trades,Header,DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price,C. Price,Proceeds,Comm/Fee,Basis,Realized P/L,MTM P/L,Code";
const FLAT_HEADER =
  "DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price,C. Price,Proceeds,Comm/Fee,Basis,Realized P/L,MTM P/L,Code";

describe("IBKR DataDiscriminator hierarchy filtering properties", () => {
  it("Property IBKR-10: skips nested Trade fills when Order rows exist without doubling proceeds, basis, or gain", () => {
    runProperty({
      name: "IBKR Order plus nested Trade fills do not double-count",
      runs: 40,
      baseSeed: 0x1b42_0010,
      generate: (rng) => {
        const fill1Shares = rng.int(1, 150);
        const fill2Shares = rng.int(1, 150);
        const fill1Proceeds = rng.cents(500, 20_000);
        const fill2Proceeds = rng.cents(500, 20_000);
        const fill1Basis = rng.cents(500, 20_000);
        const fill2Basis = rng.cents(500, 20_000);
        const fill1Comm = rng.int(50, 300);
        const fill2Comm = rng.int(50, 300);
        return { fill1Shares, fill2Shares, fill1Proceeds, fill2Proceeds, fill1Basis, fill2Basis, fill1Comm, fill2Comm };
      },
      check: ({ fill1Shares, fill2Shares, fill1Proceeds, fill2Proceeds, fill1Basis, fill2Basis, fill1Comm, fill2Comm }) => {
        const totalShares = fill1Shares + fill2Shares;
        const totalProceeds = sumSafeCents([fill1Proceeds, fill2Proceeds]);
        const totalComm = sumSafeCents([fill1Comm, fill2Comm]);
        const totalBasis = sumSafeCents([fill1Basis, fill2Basis]);
        const netTotalProceeds = sumSafeCents([totalProceeds, -totalComm]);
        const totalPl = sumSafeCents([netTotalProceeds, -totalBasis]);
        const fill1Pl = sumSafeCents([fill1Proceeds, -fill1Comm, -fill1Basis]);
        const fill2Pl = sumSafeCents([fill2Proceeds, -fill2Comm, -fill2Basis]);

        const orderRow = `Order,Stocks,USD,AAPL,"2025-06-15, 10:30:00",-${totalShares},150.00,151.00,${dollarText(totalProceeds, false)},-${dollarText(totalComm, false)},-${dollarText(totalBasis, false)},${signedDollarText(totalPl)},0.00,C`;
        const fill1Row = `Trade,Stocks,USD,AAPL,"2025-06-15, 10:30:00",-${fill1Shares},150.00,151.00,${dollarText(fill1Proceeds, false)},-${dollarText(fill1Comm, false)},-${dollarText(fill1Basis, false)},${signedDollarText(fill1Pl)},0.00,C;P`;
        const fill2Row = `Trade,Stocks,USD,AAPL,"2025-06-15, 10:30:01",-${fill2Shares},150.00,151.00,${dollarText(fill2Proceeds, false)},-${dollarText(fill2Comm, false)},-${dollarText(fill2Basis, false)},${signedDollarText(fill2Pl)},0.00,C;P`;

        const multiCsv = [
          "Statement,Header,Field Name,Field Value",
          "Statement,Data,BrokerName,Interactive Brokers LLC",
          MULTI_HEADER,
          `Trades,Data,${orderRow}`,
          `Trades,Data,${fill1Row}`,
          `Trades,Data,${fill2Row}`,
        ].join("\n");

        const multiStreamed = parseCapitalCsv(multiCsv, "Interactive Brokers", "ibkr-multi.csv");
        const multiMaterialized = parseCapitalRows(readCsv(multiCsv), "Interactive Brokers", "ibkr-multi.csv");
        expect(multiStreamed).toEqual(multiMaterialized);
        expect(multiStreamed.capitalLots).toHaveLength(1);
        expect(multiStreamed.capitalLots[0]?.proceedsCents).toBe(netTotalProceeds);
        expect(multiStreamed.capitalLots[0]?.costBasisCents).toBe(totalBasis);
        expect(multiStreamed.capitalLots[0]!.proceedsCents - multiStreamed.capitalLots[0]!.costBasisCents).toBe(totalPl);
        expect(multiStreamed.warnings.filter((w) => /skipped 2 nested Trade execution row\(s\)/i.test(w))).toHaveLength(1);

        const flatCsv = [FLAT_HEADER, orderRow, fill1Row, fill2Row].join("\n");
        const flatStreamed = parseCapitalCsv(flatCsv, "Interactive Brokers", "ibkr-flat.csv");
        const flatMaterialized = parseCapitalRows(readCsv(flatCsv), "Interactive Brokers", "ibkr-flat.csv");
        expect(flatStreamed).toEqual(flatMaterialized);
        expect(flatStreamed.capitalLots).toHaveLength(1);
        expect(flatStreamed.capitalLots[0]?.proceedsCents).toBe(netTotalProceeds);
        expect(flatStreamed.capitalLots[0]?.costBasisCents).toBe(totalBasis);
        expect(flatStreamed.warnings.filter((w) => /skipped nested IBKR Trade execution row/i.test(w))).toHaveLength(2);
      },
    });
  });

  it("Property IBKR-11: skips ClosedLot and WashSale detail rows with blank proceeds and emits Form 1099-B verification warnings", () => {
    const orderRow = 'Order,Stocks,USD,AAPL,"2025-06-15, 10:30:00",-100,150.00,151.00,15000.00,-1.00,-10000.00,4999.00,0.00,C';
    const closedLotRow = 'ClosedLot,Stocks,USD,AAPL,"2024-01-10, 09:30:00",100,100.00,,,,-10000.00,4999.00,,';
    const closedLotSpacedRow = 'Closed Lot,Stocks,USD,AAPL,"2024-02-10, 09:30:00",50,100.00,,,,-5000.00,2499.50,,';
    const washSaleRow = 'WashSale,Stocks,USD,AAPL,"2025-06-20, 10:00:00",100,145.00,,,,-250.00,-250.00,,W';
    const washSaleSpacedRow = 'Wash Sale,Stocks,USD,AAPL,"2025-06-21, 10:00:00",50,145.00,,,,-125.00,-125.00,,W';

    const multiCsv = [
      "Statement,Header,Field Name,Field Value",
      "Statement,Data,BrokerName,Interactive Brokers LLC",
      MULTI_HEADER,
      `Trades,Data,${orderRow}`,
      `Trades,Data,${closedLotRow}`,
      `Trades,Data,${closedLotSpacedRow}`,
      `Trades,Data,${washSaleRow}`,
      `Trades,Data,${washSaleSpacedRow}`,
    ].join("\n");

    const multiStreamed = parseCapitalCsv(multiCsv, "Interactive Brokers", "ibkr-closedlot-multi.csv");
    const multiMaterialized = parseCapitalRows(readCsv(multiCsv), "Interactive Brokers", "ibkr-closedlot-multi.csv");
    expect(multiStreamed).toEqual(multiMaterialized);
    expect(multiStreamed.capitalLots).toHaveLength(1);
    expect(multiStreamed.capitalLots[0]?.proceedsCents).toBe(1_499_900);
    expect(multiStreamed.capitalLots[0]?.costBasisCents).toBe(1_000_000);
    expect(multiStreamed.warnings.filter((w) => /skipped 2 ClosedLot detail row\(s\).*1099-B/i.test(w))).toHaveLength(1);
    expect(multiStreamed.warnings.filter((w) => /skipped 2 WashSale detail row\(s\).*1099-B/i.test(w))).toHaveLength(1);

    const flatCsv = [FLAT_HEADER, orderRow, closedLotRow, washSaleRow].join("\n");
    const flatStreamed = parseCapitalCsv(flatCsv, "Interactive Brokers", "ibkr-closedlot-flat.csv");
    const flatMaterialized = parseCapitalRows(readCsv(flatCsv), "Interactive Brokers", "ibkr-closedlot-flat.csv");
    expect(flatStreamed).toEqual(flatMaterialized);
    expect(flatStreamed.capitalLots).toHaveLength(1);
    expect(flatStreamed.capitalLots[0]?.proceedsCents).toBe(1_499_900);
    expect(flatStreamed.warnings.filter((w) => /skipped IBKR ClosedLot detail row.*1099-B/i.test(w))).toHaveLength(1);
    expect(flatStreamed.warnings.filter((w) => /skipped IBKR WashSale detail row.*1099-B/i.test(w))).toHaveLength(1);
  });

  it("Property IBKR-12: preserves Trade-only exports and skips out-of-order Trade rows when Order appears later", () => {
    const trade1 = 'Trade,Stocks,USD,AAPL,"2025-06-15, 10:30:00",-40,150.00,151.00,6000.00,-0.40,-4000.00,1999.60,0.00,C';
    const trade2 = 'Trade,Stocks,USD,AAPL,"2025-06-15, 10:30:01",-60,150.00,151.00,9000.00,-0.60,-6000.00,2999.40,0.00,C';
    const orderRow = 'Order,Stocks,USD,AAPL,"2025-06-15, 10:30:00",-100,150.00,151.00,15000.00,-1.00,-10000.00,4999.00,0.00,C';
    const closedLotRow = 'ClosedLot,Stocks,USD,AAPL,"2024-01-10, 09:30:00",100,100.00,,,,-10000.00,4999.00,,';

    const tradeOnlyMultiCsv = [MULTI_HEADER, `Trades,Data,${trade1}`, `Trades,Data,${trade2}`, `Trades,Data,${closedLotRow}`].join("\n");
    const tradeOnlyMultiStreamed = parseCapitalCsv(tradeOnlyMultiCsv, "Interactive Brokers", "ibkr-trade-only-multi.csv");
    const tradeOnlyMultiMaterialized = parseCapitalRows(readCsv(tradeOnlyMultiCsv), "Interactive Brokers", "ibkr-trade-only-multi.csv");
    expect(tradeOnlyMultiStreamed).toEqual(tradeOnlyMultiMaterialized);
    expect(tradeOnlyMultiStreamed.capitalLots).toHaveLength(2);
    expect(sumSafeCents(tradeOnlyMultiStreamed.capitalLots.map((l) => l.proceedsCents))).toBe(1_499_900);
    expect(sumSafeCents(tradeOnlyMultiStreamed.capitalLots.map((l) => l.costBasisCents))).toBe(1_000_000);
    expect(tradeOnlyMultiStreamed.warnings.some((w) => /nested Trade/i.test(w))).toBe(false);
    expect(tradeOnlyMultiStreamed.warnings.filter((w) => /ClosedLot/i.test(w))).toHaveLength(1);

    const tradeOnlyFlatCsv = [FLAT_HEADER, trade1, trade2, closedLotRow].join("\n");
    const tradeOnlyFlatStreamed = parseBrokerCsv(tradeOnlyFlatCsv, "Interactive Brokers");
    const tradeOnlyFlatMaterialized = parseCapitalRows(readCsv(tradeOnlyFlatCsv), "Interactive Brokers");
    expect(tradeOnlyFlatStreamed).toEqual(tradeOnlyFlatMaterialized);
    expect(tradeOnlyFlatStreamed.capitalLots).toHaveLength(2);
    expect(sumSafeCents(tradeOnlyFlatStreamed.capitalLots.map((l) => l.proceedsCents))).toBe(1_499_900);
    expect(tradeOnlyFlatStreamed.warnings.some((w) => /nested IBKR Trade/i.test(w))).toBe(false);
    expect(tradeOnlyFlatStreamed.warnings.filter((w) => /ClosedLot/i.test(w))).toHaveLength(1);

    const outOfOrderMultiCsv = [MULTI_HEADER, `Trades,Data,${trade1}`, `Trades,Data,${trade2}`, `Trades,Data,${orderRow}`].join("\n");
    const outOfOrderMultiStreamed = parseCapitalCsv(outOfOrderMultiCsv, "Interactive Brokers", "ibkr-ooo-multi.csv");
    const outOfOrderMultiMaterialized = parseCapitalRows(readCsv(outOfOrderMultiCsv), "Interactive Brokers", "ibkr-ooo-multi.csv");
    expect(outOfOrderMultiStreamed).toEqual(outOfOrderMultiMaterialized);
    expect(outOfOrderMultiStreamed.capitalLots).toHaveLength(1);
    expect(outOfOrderMultiStreamed.capitalLots[0]?.proceedsCents).toBe(1_499_900);
    expect(outOfOrderMultiStreamed.warnings.filter((w) => /skipped 2 nested Trade execution row\(s\)/i.test(w))).toHaveLength(1);

    const outOfOrderFlatCsv = [FLAT_HEADER, trade1, trade2, orderRow].join("\n");
    const outOfOrderFlatStreamed = parseCapitalCsv(outOfOrderFlatCsv, "Interactive Brokers", "ibkr-ooo-flat.csv");
    const outOfOrderFlatMaterialized = parseCapitalRows(readCsv(outOfOrderFlatCsv), "Interactive Brokers", "ibkr-ooo-flat.csv");
    expect(outOfOrderFlatStreamed).toEqual(outOfOrderFlatMaterialized);
    expect(outOfOrderFlatStreamed.capitalLots).toHaveLength(1);
    expect(outOfOrderFlatStreamed.capitalLots[0]?.proceedsCents).toBe(1_499_900);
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
    expect(twoSectionStreamed.capitalLots[0]?.proceedsCents).toBe(1_499_900);
    expect(twoSectionStreamed.capitalLots[1]?.proceedsCents).toBe(899_940);
  });
});
