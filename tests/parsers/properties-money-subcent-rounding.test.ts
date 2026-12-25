import { describe, expect, it } from "vitest";
import { parseMoneyCents, requiredMoneyCents } from "../../src/parsers/amount.js";
import { parseBrokerCsv, parseCapitalCsv } from "../../src/parsers/broker-csv.js";
import { cellText, floatDollarsToCents, parseExcel1099 } from "../../src/parsers/excel.js";
import { parseTxf } from "../../src/parsers/txf.js";
import { type FixtureSheet, makeXls, makeXlsx } from "../helpers/excel-fixtures.js";
import { runProperty } from "../helpers/property-harness.js";

function oracleRoundDecimalToCents(numScaled: bigint, scalePower: number): number {
  const negative = numScaled < 0n;
  const abs = negative ? -numScaled : numScaled;
  if (scalePower <= 2) {
    const cents = abs * 10n ** BigInt(2 - scalePower);
    return cents === 0n ? 0 : negative ? -Number(cents) : Number(cents);
  }
  const divisor = 10n ** BigInt(scalePower - 2);
  const quotient = abs / divisor;
  const remainder = abs % divisor;
  const rounded = remainder * 2n >= divisor ? quotient + 1n : quotient;
  return rounded === 0n ? 0 : negative ? -Number(rounded) : Number(rounded);
}

function formatScaledDollars(numScaled: bigint, scalePower: number): string {
  const negative = numScaled < 0n;
  const abs = negative ? -numScaled : numScaled;
  const divisor = 10n ** BigInt(scalePower);
  const whole = abs / divisor;
  const frac = (abs % divisor).toString().padStart(scalePower, "0");
  return `${negative ? "-" : ""}${whole}.${frac}`;
}

function formatGroupedCents(absCents: bigint): string {
  const whole = (absCents / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const frac = (absCents % 100n).toString().padStart(2, "0");
  return `${whole}.${frac}`;
}

describe("property: trailing-zero money parsing, sub-cent rounding, Excel numeric cells, and IBKR trade ledgers", () => {
  it("parses trailing-zero whole cents exactly, rounds sub-cent strings half-away-from-zero, and rejects malformed or unsafe inputs", () => {
    expect(parseMoneyCents("1000.5000")).toBe(100_050);
    expect(parseMoneyCents("$12.3400")).toBe(1_234);
    expect(parseMoneyCents("12.340")).toBe(1_234);
    expect(parseMoneyCents("($1,000.5000)")).toBe(-100_050);
    expect(parseMoneyCents(".5000")).toBe(50);
    expect(parseMoneyCents(".0000")).toBe(0);
    expect(Object.is(parseMoneyCents("-0.0000"), 0)).toBe(true);
    expect(Object.is(parseMoneyCents("($0.0000)"), 0)).toBe(true);
    expect(requiredMoneyCents("1000.5000")).toBe(100_050);

    expect(parseMoneyCents("1.005", true)).toBe(101);
    expect(parseMoneyCents("-1.005", true)).toBe(-101);
    expect(parseMoneyCents("12.3456", true)).toBe(1_235);
    expect(parseMoneyCents("-12.345", true)).toBe(-1_235);
    expect(parseMoneyCents("0.005", true)).toBe(1);
    expect(parseMoneyCents("-0.005", true)).toBe(-1);
    expect(Object.is(parseMoneyCents("-0.0049999", true), 0)).toBe(true);
    expect(parseMoneyCents("1.0049999", true)).toBe(100);
    expect(parseMoneyCents("-1.0049999", true)).toBe(-100);
    expect(parseMoneyCents("19.995", true)).toBe(2_000);
    expect(parseMoneyCents("-19.995", true)).toBe(-2_000);
    expect(requiredMoneyCents("1.005", true)).toBe(101);
    expect(requiredMoneyCents("-1.005", true)).toBe(-101);

    expect(parseMoneyCents("90,071,992,547,409.9100")).toBe(Number.MAX_SAFE_INTEGER);
    expect(parseMoneyCents("-90,071,992,547,409.9100")).toBe(-Number.MAX_SAFE_INTEGER);
    expect(parseMoneyCents("90071992547409.914", true)).toBe(Number.MAX_SAFE_INTEGER);
    expect(parseMoneyCents("-90071992547409.914", true)).toBe(-Number.MAX_SAFE_INTEGER);

    for (const badWholeCent of ["1.004", "10.005", "12.3401", "0.000001", "($12.345)"]) {
      expect(() => parseMoneyCents(badWholeCent)).toThrow("Expected whole cents");
      expect(() => requiredMoneyCents(badWholeCent)).toThrow("Expected whole cents");
    }

    for (const malformed of [
      "NaN",
      "Infinity",
      "-Infinity",
      "1.2.3",
      "1,23.45",
      "12e1",
      "1.5e-3",
      "abc",
      "12.",
      ".",
      "()",
      "($)",
      "(+1.21)",
      "(-1.21)",
      "1.21usd",
      "--1.00",
    ]) {
      expect(() => parseMoneyCents(malformed)).toThrow("Invalid dollar amount");
      expect(() => parseMoneyCents(malformed, true)).toThrow("Invalid dollar amount");
    }

    for (const overflow of [
      ["90071992547409.92", false],
      ["-90071992547409.92", false],
      ["90071992547409.915", true],
      ["-90071992547409.915", true],
      ["999999999999999999999.00", false],
      ["999999999999999999999.005", true],
    ] as const) {
      expect(() => parseMoneyCents(overflow[0], overflow[1])).toThrow(/safe cent range/);
    }

    runProperty({
      name: "trailing-zero strings match exact cents and non-zero sub-cents obey strict vs half-away-from-zero",
      runs: 150,
      baseSeed: 0x7b01_0001,
      generate: (rng) => ({
        cents: rng.int(-50_000_000, 50_000_000),
        extraZeros: rng.int(1, 6),
        tailDigits: rng.int(1, 9_999),
        style: rng.pick(["plain", "dollar", "parens"] as const),
      }),
      check: ({ cents, extraZeros, tailDigits, style }) => {
        const negative = cents < 0;
        const abs = BigInt(Math.abs(cents));
        const grouped = formatGroupedCents(abs);
        const padded =
          style === "parens" && negative
            ? `($${grouped}${"0".repeat(extraZeros)})`
            : style === "dollar"
              ? `${negative ? "-" : ""}$${grouped}${"0".repeat(extraZeros)}`
              : `${negative ? "-" : ""}${grouped}${"0".repeat(extraZeros)}`;
        const parsed = parseMoneyCents(padded);
        expect(parsed).toBe(cents);
        expect(Object.is(parsed, -0)).toBe(false);
        expect(requiredMoneyCents(padded)).toBe(cents);

        const tail = String(tailDigits).padStart(4, "0");
        const scaled = (negative ? -1n : 1n) * (abs * 10_000n + BigInt(tailDigits));
        const rawSubCent = `${negative ? "-" : ""}${grouped}${tail}`;
        expect(() => parseMoneyCents(rawSubCent, false)).toThrow("Expected whole cents");
        const rounded = parseMoneyCents(rawSubCent, true);
        expect(rounded).toBe(oracleRoundDecimalToCents(scaled, 6));
        expect(Object.is(rounded, -0)).toBe(false);
      },
    });
  });

  it("rounds Excel numeric cells and floats half-away-from-zero without IEEE-754 drift, double-rounding, or large-value noise bugs", () => {
    expect(floatDollarsToCents(1.005, true)).toBe(101);
    expect(floatDollarsToCents(-1.005, true)).toBe(-101);
    expect(floatDollarsToCents(19.995, true)).toBe(2_000);
    expect(floatDollarsToCents(-19.995, true)).toBe(-2_000);
    expect(floatDollarsToCents(35.855, true)).toBe(3_586);
    expect(floatDollarsToCents(-35.855, true)).toBe(-3_586);
    expect(floatDollarsToCents(0.005, true)).toBe(1);
    expect(floatDollarsToCents(-0.005, true)).toBe(-1);
    expect(floatDollarsToCents(1.0049999, true)).toBe(100);
    expect(floatDollarsToCents(-1.0049999, true)).toBe(-100);
    expect(floatDollarsToCents(19.9949999, true)).toBe(1_999);
    expect(Object.is(floatDollarsToCents(-0, false), 0)).toBe(true);
    expect(Object.is(floatDollarsToCents(-0, true), 0)).toBe(true);
    expect(Object.is(floatDollarsToCents(-0.0001, true), 0)).toBe(true);
    expect(floatDollarsToCents(1.5e-3, true)).toBe(0);
    expect(Object.is(floatDollarsToCents(-1.5e-3, true), 0)).toBe(true);
    expect(floatDollarsToCents(5e-3, true)).toBe(1);
    expect(floatDollarsToCents(-5e-3, true)).toBe(-1);
    expect(floatDollarsToCents(1.5e-7, true)).toBe(0);

    expect(floatDollarsToCents(10_000_000_000.005, true)).toBe(1_000_000_000_001);
    expect(floatDollarsToCents(-10_000_000_000.005, true)).toBe(-1_000_000_000_001);
    expect(() => floatDollarsToCents(10_000_000_000.005, false)).toThrow("Expected whole cents");
    expect(() => floatDollarsToCents(-10_000_000_000.005, false)).toThrow("Expected whole cents");
    expect(cellText({ kind: "number", value: 10_000_000_000.005, date: false }, false)).toBe("10000000000.005");
    expect(cellText({ kind: "number", value: -10_000_000_000.005, date: false }, false)).toBe("-10000000000.005");
    expect(cellText({ kind: "number", value: -0, date: false }, false)).toBe("0");
    expect(cellText({ kind: "number", value: 1.5e-3, raw: "1.5E-3", date: false }, false)).toBe("0.0015");

    expect(floatDollarsToCents(10_000_000_000_000.01, false)).toBe(1_000_000_000_000_001);
    expect(floatDollarsToCents(90_071_992_547_409.89, false)).toBe(9_007_199_254_740_989);

    for (const nonSafe of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      Number.MAX_SAFE_INTEGER / 100,
      -Number.MAX_SAFE_INTEGER / 100,
      1e20,
      -1e20,
    ]) {
      expect(() => floatDollarsToCents(nonSafe, false)).toThrow(/safe cent range/);
      expect(() => floatDollarsToCents(nonSafe, true)).toThrow(/safe cent range/);
    }

    runProperty({
      name: "floatDollarsToCents matches independent BigInt half-away-from-zero oracle across magnitudes",
      runs: 200,
      baseSeed: 0x7b01_0002,
      generate: (rng) => ({
        baseCents: rng.pick([rng.int(-500_000, 500_000), rng.pick([-1, 1]) * (rng.int(1, 50) * 100_000_000_000 + rng.int(0, 999))]),
        thousandth: rng.pick([1, 2, 3, 4, 5, 6, 7, 8, 9]),
      }),
      check: ({ baseCents, thousandth }) => {
        const sign = baseCents < 0 ? -1n : 1n;
        const milliCents = BigInt(baseCents) * 10n + sign * BigInt(thousandth);
        const value = Number(formatScaledDollars(milliCents, 3));
        const expected = oracleRoundDecimalToCents(milliCents, 3);
        const fromFloat = floatDollarsToCents(value, true);
        const fromText = parseMoneyCents(cellText({ kind: "number", value, date: false }, false), true);
        expect(fromFloat).toBe(expected);
        expect(fromText).toBe(expected);
        expect(Object.is(fromFloat, -0)).toBe(false);
        expect(() => floatDollarsToCents(value, false)).toThrow("Expected whole cents");
      },
    });
  });

  it("handles trailing-zero Excel cells strictly on 1099-B/DIV/INT and rounds sub-cent IBKR trade-ledger Excel rows", async () => {
    const trailingZeroSheets: FixtureSheet[] = [
      {
        name: "1099-B",
        rows: [
          ["Description", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Box"],
          ["AAPL", { date: "2025-01-10" }, { date: "2025-06-15" }, "1000.5000", "$25.100", "A"],
        ],
      },
      {
        name: "1099-DIV",
        rows: [
          ["1a Ordinary dividends", "125.5000"],
          ["1b Qualified dividends", "$50.2500"],
        ],
      },
    ];
    for (const bytes of [makeXlsx(trailingZeroSheets), makeXls(trailingZeroSheets)]) {
      const parsed = await parseExcel1099(bytes, { broker: "Fidelity" });
      expect(parsed.capitalLots).toHaveLength(1);
      expect(parsed.capitalLots[0]?.proceedsCents).toBe(100_050);
      expect(parsed.capitalLots[0]?.costBasisCents).toBe(2_510);
      expect(parsed.form1099Divs).toHaveLength(1);
      expect(parsed.form1099Divs[0]?.box1aOrdinaryDividendsCents).toBe(12_550);
      expect(parsed.form1099Divs[0]?.box1bQualifiedDividendsCents).toBe(5_025);
    }

    const strictLargeSubCentSheet: FixtureSheet[] = [
      {
        name: "1099-B",
        rows: [
          ["Description", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Box"],
          ["AAPL", { date: "2025-01-10" }, { date: "2025-06-15" }, 10_000_000_000.005, 1_000, "A"],
        ],
      },
    ];
    for (const bytes of [makeXlsx(strictLargeSubCentSheet), makeXls(strictLargeSubCentSheet)]) {
      await expect(parseExcel1099(bytes, { broker: "Fidelity" })).rejects.toThrow("Expected whole cents");
    }

    const ibkrExcelSheet: FixtureSheet[] = [
      {
        name: "Trades",
        rows: [
          [
            "DataDiscriminator",
            "Asset Category",
            "Currency",
            "Symbol",
            "Date/Time",
            "Quantity",
            "T. Price",
            "C. Price",
            "Proceeds",
            "Comm/Fee",
            "Basis",
            "Realized P/L",
            "MTM P/L",
            "Code",
          ],
          [
            "Order",
            "Stocks",
            "USD",
            "1099-B AAPL",
            "2025-06-15, 10:30:00",
            -10,
            150.005,
            151.0,
            1500.005,
            -1.005,
            -1000.005,
            498.995,
            0,
            "C",
          ],
        ],
      },
    ];
    for (const bytes of [makeXlsx(ibkrExcelSheet), makeXls(ibkrExcelSheet)]) {
      const parsed = await parseExcel1099(bytes, { broker: "Interactive Brokers" });
      expect(parsed.capitalLots).toHaveLength(1);
      expect(parsed.capitalLots[0]?.proceedsCents).toBe(149_900);
      expect(parsed.capitalLots[0]?.costBasisCents).toBe(100_001);
    }
  });

  it("rounds sub-cent IBKR trade ledgers within 1-cent gain tolerance and rejects 2-cent or larger mismatches", () => {
    const exactMatchSingleCsv = [
      "DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price,C. Price,Proceeds,Comm/Fee,Basis,Realized P/L,MTM P/L,Code",
      'Order,Stocks,USD,AAPL,"2025-06-15, 10:30:00",-10,150.004,151.00,1500.004,-1.004,-1000.004,498.996,0.00,C',
    ].join("\n");
    const parsedExact = parseBrokerCsv(exactMatchSingleCsv, "Interactive Brokers");
    expect(parsedExact.dialect).toBe("ibkr");
    expect(parsedExact.capitalLots).toHaveLength(1);
    expect(parsedExact.capitalLots[0]?.proceedsCents).toBe(149_900);
    expect(parsedExact.capitalLots[0]?.costBasisCents).toBe(100_000);

    const oneCentDiffMultiCsv = [
      "Trades,Header,DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price,C. Price,Proceeds,Comm/Fee,Basis,Realized P/L,MTM P/L,Code",
      'Trades,Data,Order,Stocks,USD,AAPL,"2025-06-15, 10:30:00",-10,150.004,151.00,1500.004,-1.004,-1000.004,498.994,0.00,C',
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

    const shortCoverOneCentDiffCsv = [
      "DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price,C. Price,Proceeds,Comm/Fee,Basis,Realized P/L,MTM P/L,Code",
      'Order,Stocks,USD,TSLA,"2025-09-10, 14:00:00",10,120.004,121.00,-1200.004,-1.004,1500.004,298.994,0.00,C',
    ].join("\n");
    const parsedShortOneCent = parseBrokerCsv(shortCoverOneCentDiffCsv, "Interactive Brokers");
    expect(parsedShortOneCent.capitalLots).toHaveLength(1);
    expect(parsedShortOneCent.capitalLots[0]?.proceedsCents).toBe(150_000);
    expect(parsedShortOneCent.capitalLots[0]?.costBasisCents).toBe(120_100);
    expect(parsedShortOneCent.warnings.some((w) => /short-cover gain differs/i.test(w))).toBe(false);

    const twoCentMismatchCsv = [
      "Trades,Header,DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price,C. Price,Proceeds,Comm/Fee,Basis,Realized P/L,MTM P/L,Code",
      'Trades,Data,Order,Stocks,USD,AAPL,"2025-06-15, 10:30:00",-10,150.004,151.00,1500.004,-1.004,-1000.004,498.98,0.00,C',
    ].join("\n");
    expect(() => parseBrokerCsv(twoCentMismatchCsv, "Interactive Brokers")).toThrow(
      /Gain differs from proceeds minus cost plus adjustment/i,
    );

    runProperty({
      name: "IBKR sub-cent fills always reconcile within 1-cent rounding tolerance under half-away-from-zero",
      runs: 80,
      baseSeed: 0x7b01_0003,
      generate: (rng) => ({
        proceedsMicro: BigInt(rng.int(100_000_000, 5_000_000_000)) + BigInt(rng.int(1, 9_999)),
        basisMicro: BigInt(rng.int(100_000_000, 5_000_000_000)) + BigInt(rng.int(1, 9_999)),
        commMicro: BigInt(rng.int(500_000, 5_000_000)) + BigInt(rng.int(1, 9_999)),
      }),
      check: ({ proceedsMicro, basisMicro, commMicro }) => {
        const exactPlMicro = proceedsMicro - commMicro - basisMicro;
        const expectedProceeds = oracleRoundDecimalToCents(proceedsMicro, 6);
        const expectedComm = oracleRoundDecimalToCents(commMicro, 6);
        const expectedBasis = oracleRoundDecimalToCents(basisMicro, 6);
        const expectedPl = oracleRoundDecimalToCents(exactPlMicro, 6);
        expect(Math.abs(expectedPl - (expectedProceeds - expectedComm - expectedBasis))).toBeLessThanOrEqual(1);

        const csv = [
          "DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price,C. Price,Proceeds,Comm/Fee,Basis,Realized P/L,MTM P/L,Code",
          `Order,Stocks,USD,MSFT,"2025-08-20, 14:15:00",-10,100.00,101.00,${formatScaledDollars(proceedsMicro, 6)},-${formatScaledDollars(commMicro, 6)},-${formatScaledDollars(basisMicro, 6)},${formatScaledDollars(exactPlMicro, 6)},0.00,C`,
        ].join("\n");
        const parsed = parseBrokerCsv(csv, "Interactive Brokers");
        expect(parsed.capitalLots).toHaveLength(1);
        expect(parsed.capitalLots[0]?.proceedsCents).toBe(expectedProceeds - expectedComm);
        expect(parsed.capitalLots[0]?.costBasisCents).toBe(expectedBasis);
      },
    });
  });

  it("keeps strict whole-cent and 0-cent gain checks on standard 1099-B, consolidated CSVs, and TXF while accepting trailing zeros", () => {
    const trailingZeroCsv = [
      "Symbol,Date Acquired,Date Sold,Proceeds,Cost Basis,Gain/Loss",
      "AAPL,01/10/2025,06/15/2025,1000.5000,$25.100,975.4000",
    ].join("\n");
    const parsedCsv = parseCapitalCsv(trailingZeroCsv, "Fidelity", "fidelity-1099b.csv");
    expect(parsedCsv.capitalLots).toHaveLength(1);
    expect(parsedCsv.capitalLots[0]?.proceedsCents).toBe(100_050);
    expect(parsedCsv.capitalLots[0]?.costBasisCents).toBe(2_510);

    const subCentCsv = ["Symbol,Date Acquired,Date Sold,Proceeds,Cost Basis", "AAPL,01/10/2025,06/15/2025,1000.504,25.10"].join("\n");
    expect(() => parseCapitalCsv(subCentCsv, "Fidelity", "fidelity-1099b.csv")).toThrow("Expected whole cents");

    const oneCentGainDiffCsv = [
      "Symbol,Date Acquired,Date Sold,Proceeds,Cost Basis,Gain/Loss",
      "AAPL,01/10/2025,06/15/2025,1000.50,25.10,975.41",
    ].join("\n");
    expect(() => parseCapitalCsv(oneCentGainDiffCsv, "Fidelity", "fidelity-1099b.csv")).toThrow(
      /Gain differs from proceeds minus cost plus adjustment/i,
    );

    const consolidatedTrailingZero = [
      "1099-DIV,Payer Name,Ordinary Div,Qualified Div",
      "1099-DIV,Acme Broker,125.5000,50.2500",
      "1099-INT,Payer Name,Interest Income,US Treasury Interest",
      "1099-INT,Acme Broker,40.1000,10.0000",
    ].join("\n");
    const parsedConsolidated = parseCapitalCsv(consolidatedTrailingZero, "Acme Broker", "consolidated.csv");
    expect(parsedConsolidated.form1099Divs?.[0]?.box1aOrdinaryDividendsCents).toBe(12_550);
    expect(parsedConsolidated.form1099Divs?.[0]?.box1bQualifiedDividendsCents).toBe(5_025);
    expect(parsedConsolidated.form1099Ints?.[0]?.box1InterestCents).toBe(4_010);
    expect(parsedConsolidated.form1099Ints?.[0]?.box3UsTreasuryInterestCents).toBe(1_000);

    const consolidatedSubCent = ["1099-DIV,Payer Name,Ordinary Div,Qualified Div", "1099-DIV,Acme Broker,125.504,50.25"].join("\n");
    expect(() => parseCapitalCsv(consolidatedSubCent, "Acme Broker", "consolidated.csv")).toThrow("Expected whole cents");

    const trailingZeroTxf = [
      "V042",
      "AExporter",
      "^",
      "TD",
      "N321",
      "C1",
      "L1",
      "P10 sh AAPL",
      "D01/10/2025",
      "D06/15/2025",
      "$25.1000",
      "$1000.5000",
      "^",
      "TD",
      "N287",
      "C1",
      "L1",
      "PAcme Bank",
      "$40.1000",
      "^",
    ].join("\n");
    const parsedTxf = parseTxf(trailingZeroTxf);
    expect(parsedTxf.capitalLots).toHaveLength(1);
    expect(parsedTxf.capitalLots[0]?.costBasisCents).toBe(2_510);
    expect(parsedTxf.capitalLots[0]?.proceedsCents).toBe(100_050);
    expect(parsedTxf.form1099Ints).toHaveLength(1);
    expect(parsedTxf.form1099Ints[0]?.box1InterestCents).toBe(4_010);

    const subCentTxf = ["V042", "AExporter", "^", "TD", "N287", "C1", "L1", "PAcme Bank", "$40.104", "^"].join("\n");
    expect(() => parseTxf(subCentTxf)).toThrow("Expected whole cents");
  });
});
