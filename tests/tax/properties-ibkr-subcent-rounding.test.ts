import { describe, expect, it } from "vitest";
import { parseMoneyCents, requiredMoneyCents } from "../../src/parsers/amount.js";
import { parseBrokerCsv, parseCapitalCsv } from "../../src/parsers/broker-csv.js";
import { floatDollarsToCents } from "../../src/parsers/excel.js";
import { runProperty } from "../helpers/property-harness.js";

function oracleRoundHalfAwayFromZero(milliCents: number): number {
  const sign = milliCents < 0 ? -1 : 1;
  const abs = Math.abs(milliCents);
  const rounded = Math.floor((abs + 5) / 10);
  return rounded === 0 ? 0 : sign * rounded;
}

function formatSubCentDollars(microCents: number): string {
  const sign = microCents < 0 ? "-" : "";
  const abs = Math.abs(microCents);
  const whole = Math.floor(abs / 1_000_000);
  const frac = String(abs % 1_000_000).padStart(6, "0");
  return `${sign}${whole}.${frac}`;
}

function oracleRoundMicroCentsToCents(microCents: number): number {
  const sign = microCents < 0 ? -1 : 1;
  const abs = Math.abs(microCents);
  const rounded = Math.floor((abs + 5_000) / 10_000);
  return rounded === 0 ? 0 : sign * rounded;
}

describe("trailing-zero parsing, Excel half-cent rounding, and IBKR sub-cent trade ledgers", () => {
  it("accepts whole-cent strings with trailing zeros and rejects non-zero sub-cent digits", () => {
    expect(parseMoneyCents("1000.5000")).toBe(100_050);
    expect(parseMoneyCents("0.0000")).toBe(0);
    expect(Object.is(parseMoneyCents("-0.0000"), 0)).toBe(true);
    expect(parseMoneyCents("$25.100")).toBe(2_510);
    expect(parseMoneyCents("($1,000.5000)")).toBe(-100_050);
    expect(requiredMoneyCents("1000.5000")).toBe(100_050);
    expect(requiredMoneyCents("1.005", true)).toBe(101);
    expect(requiredMoneyCents("-1.005", true)).toBe(-101);

    expect(() => parseMoneyCents("1.004")).toThrow("Expected whole cents");
    expect(() => parseMoneyCents("10.005")).toThrow("Expected whole cents");
    expect(() => requiredMoneyCents("1.004")).toThrow("Expected whole cents");
    expect(() => parseMoneyCents("90071992547409.915", true)).toThrow("safe cent range");

    runProperty({
      name: "trailing-zero strings match exact cents and reject non-zero sub-cent digits",
      runs: 120,
      baseSeed: 0x7a01_0001,
      generate: (rng) => ({
        cents: rng.int(-5_000_000, 5_000_000),
        extraZeros: rng.int(1, 6),
        nonZeroDigit: rng.int(1, 9),
        useDollar: rng.bool(0.5),
      }),
      check: ({ cents, extraZeros, nonZeroDigit, useDollar }) => {
        const sign = cents < 0 ? "-" : "";
        const abs = Math.abs(cents);
        const whole = Math.floor(abs / 100);
        const frac = String(abs % 100).padStart(2, "0");
        const prefix = useDollar ? `${sign}$` : sign;
        const padded = `${prefix}${whole}.${frac}${"0".repeat(extraZeros)}`;
        const parsed = parseMoneyCents(padded);
        expect(parsed).toBe(cents);
        expect(Object.is(parsed, -0)).toBe(false);
        expect(requiredMoneyCents(padded)).toBe(cents);

        const withSubCent = `${prefix}${whole}.${frac}${"0".repeat(extraZeros - 1)}${nonZeroDigit}`;
        expect(() => parseMoneyCents(withSubCent)).toThrow("Expected whole cents");
      },
    });
  });

  it("rounds Excel half-cent floats away from zero consistently with decimal string parsing", () => {
    expect(floatDollarsToCents(1.005, true)).toBe(101);
    expect(floatDollarsToCents(-1.005, true)).toBe(-101);
    expect(floatDollarsToCents(35.855, true)).toBe(3_586);
    expect(floatDollarsToCents(-35.855, true)).toBe(-3_586);
    expect(Object.is(floatDollarsToCents(-0.0001, true), 0)).toBe(true);
    expect(() => floatDollarsToCents(1.005, false)).toThrow("Expected whole cents");
    expect(() => floatDollarsToCents(Number.MAX_SAFE_INTEGER / 100, true)).toThrow("safe cent range");

    runProperty({
      name: "floatDollarsToCents matches independent half-away-from-zero oracle and parseMoneyCents",
      runs: 200,
      baseSeed: 0x7a01_0002,
      generate: (rng) => ({ cents: rng.int(-500_000, 500_000), thousandth: rng.pick([1, 2, 3, 4, 5, 6, 7, 8, 9]) }),
      check: ({ cents, thousandth }) => {
        const sign = cents < 0 ? -1 : 1;
        const milliCents = cents * 10 + sign * thousandth;
        const value = milliCents / 1_000;
        const expected = oracleRoundHalfAwayFromZero(milliCents);
        const fromFloat = floatDollarsToCents(value, true);
        const fromString = parseMoneyCents(value.toFixed(6), true);
        expect(fromFloat).toBe(expected);
        expect(fromString).toBe(expected);
        expect(Object.is(fromFloat, -0)).toBe(false);
        expect(() => floatDollarsToCents(value, false)).toThrow("Expected whole cents");
      },
    });
  });

  it("rounds sub-cent IBKR trade ledger rows with one-cent gain tolerance and rejects larger mismatches", () => {
    const oneCentDiffMultiCsv = [
      "Statement,Header,Field Name,Field Value",
      "Statement,Data,BrokerName,Interactive Brokers LLC",
      "Trades,Header,DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price,C. Price,Proceeds,Comm/Fee,Basis,Realized P/L,MTM P/L,Code",
      'Trades,Data,Order,Stocks,USD,AAPL,"2025-06-15, 10:30:00",-10,150.004,151.00,1500.004,-1.004,-1000.004,498.996,0.00,C',
    ].join("\n");
    const parsedOneCent = parseBrokerCsv(oneCentDiffMultiCsv, "Interactive Brokers");
    expect(parsedOneCent.dialect).toBe("ibkr");
    expect(parsedOneCent.capitalLots).toHaveLength(1);
    expect(parsedOneCent.capitalLots[0]?.proceedsCents).toBe(149_900);
    expect(parsedOneCent.capitalLots[0]?.costBasisCents).toBe(100_000);

    const shortCoverSubCentCsv = [
      "DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price,C. Price,Proceeds,Comm/Fee,Basis,Realized P/L,MTM P/L,Code",
      'Order,Stocks,USD,TSLA,"2025-09-10, 14:00:00",10,120.004,121.00,-1200.004,-1.004,1500.004,298.996,0.00,C',
    ].join("\n");
    const parsedShort = parseBrokerCsv(shortCoverSubCentCsv, "Interactive Brokers");
    expect(parsedShort.capitalLots).toHaveLength(1);
    expect(parsedShort.capitalLots[0]?.proceedsCents).toBe(150_000);
    expect(parsedShort.capitalLots[0]?.costBasisCents).toBe(120_100);
    expect(parsedShort.warnings.some((w) => /short-cover gain differs/i.test(w))).toBe(false);

    const twoCentMismatchCsv = [
      "Trades,Header,DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price,C. Price,Proceeds,Comm/Fee,Basis,Realized P/L,MTM P/L,Code",
      'Trades,Data,Order,Stocks,USD,AAPL,"2025-06-15, 10:30:00",-10,150.004,151.00,1500.004,-1.004,-1000.004,498.98,0.00,C',
    ].join("\n");
    expect(() => parseBrokerCsv(twoCentMismatchCsv, "Interactive Brokers")).toThrow(
      /Gain differs from proceeds minus cost plus adjustment/i,
    );

    const largeMismatchCsv = [
      "Trades,Header,DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price,C. Price,Proceeds,Comm/Fee,Basis,Realized P/L,MTM P/L,Code",
      'Trades,Data,Order,Stocks,USD,AAPL,"2025-06-15, 10:30:00",-10,150.004,151.00,1500.004,-1.004,-1000.004,450.00,0.00,C',
    ].join("\n");
    expect(() => parseBrokerCsv(largeMismatchCsv, "Interactive Brokers")).toThrow(/Gain differs from proceeds minus cost plus adjustment/i);

    runProperty({
      name: "IBKR sub-cent trade rows round within one-cent gain tolerance",
      runs: 60,
      baseSeed: 0x7a01_0003,
      generate: (rng) => ({
        proceedsMicro: rng.int(100_000_000, 5_000_000_000) + rng.int(1, 9_999),
        basisMicro: rng.int(100_000_000, 5_000_000_000) + rng.int(1, 9_999),
        commMicro: rng.int(500_000, 5_000_000) + rng.int(1, 9_999),
      }),
      check: ({ proceedsMicro, basisMicro, commMicro }) => {
        const exactPlMicro = proceedsMicro - commMicro - basisMicro;
        const expectedProceeds = oracleRoundMicroCentsToCents(proceedsMicro);
        const expectedComm = oracleRoundMicroCentsToCents(commMicro);
        const expectedBasis = oracleRoundMicroCentsToCents(basisMicro);
        const expectedPl = oracleRoundMicroCentsToCents(exactPlMicro);
        const diff = Math.abs(expectedPl - (expectedProceeds - expectedComm - expectedBasis));
        if (diff > 1) return;

        const csv = [
          "DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price,C. Price,Proceeds,Comm/Fee,Basis,Realized P/L,MTM P/L,Code",
          `Order,Stocks,USD,MSFT,"2025-08-20, 14:15:00",-10,100.00,101.00,${formatSubCentDollars(proceedsMicro)},-${formatSubCentDollars(commMicro)},-${formatSubCentDollars(basisMicro)},${formatSubCentDollars(exactPlMicro)},0.00,C`,
        ].join("\n");
        const parsed = parseBrokerCsv(csv, "Interactive Brokers");
        expect(parsed.capitalLots).toHaveLength(1);
        expect(parsed.capitalLots[0]?.proceedsCents).toBe(expectedProceeds - expectedComm);
        expect(parsed.capitalLots[0]?.costBasisCents).toBe(expectedBasis);
      },
    });
  });

  it("keeps strict whole-cent and zero-cent gain checks on standard 1099-B CSVs while accepting trailing zeros", () => {
    const trailingZeroCsv = [
      "Symbol,Date Acquired,Date Sold,Proceeds,Cost Basis,Gain/Loss",
      "AAPL,01/10/2025,06/15/2025,1000.5000,$25.100,975.4000",
    ].join("\n");
    const parsed = parseCapitalCsv(trailingZeroCsv, "Fidelity", "fidelity-1099b.csv");
    expect(parsed.capitalLots).toHaveLength(1);
    expect(parsed.capitalLots[0]?.proceedsCents).toBe(100_050);
    expect(parsed.capitalLots[0]?.costBasisCents).toBe(2_510);

    const subCentCsv = ["Symbol,Date Acquired,Date Sold,Proceeds,Cost Basis", "AAPL,01/10/2025,06/15/2025,1000.504,25.10"].join("\n");
    expect(() => parseCapitalCsv(subCentCsv, "Fidelity", "fidelity-1099b.csv")).toThrow("Expected whole cents");

    const oneCentGainDiffCsv = [
      "Symbol,Date Acquired,Date Sold,Proceeds,Cost Basis,Gain/Loss",
      "AAPL,01/10/2025,06/15/2025,1000.50,25.10,975.41",
    ].join("\n");
    expect(() => parseCapitalCsv(oneCentGainDiffCsv, "Fidelity", "fidelity-1099b.csv")).toThrow(
      /Gain differs from proceeds minus cost plus adjustment/i,
    );
  });
});
