import { describe, expect, it } from "vitest";
import { parseQuantity } from "../../src/parsers/amount.js";
import { parseCapitalRows, readCsv } from "../../src/parsers/broker-csv.js";
import { IngestRowLimitError, parseBrokerCsv, parseCapitalCsv, type RowBudget } from "../../src/parsers/index.js";
import { importStructuredDocument, type StructuredImportSink } from "../../src/pipeline/structured-import.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturnWithState } from "../../src/tax/core-engine.js";
import { dollarText, runProperty } from "../helpers/property-harness.js";

const signedDollarText = (cents: number): string => `${cents < 0 ? "-" : ""}${dollarText(cents, false)}`;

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

describe("IBKR multi-section CSV parser properties", () => {
  it("Property IBKR-1: resets column maps on non-capital Forex sub-headers, normalizes negative basis, Date/Time, and signed quantities", () => {
    runProperty({
      name: "IBKR Trades followed by Forex sub-header",
      runs: 40,
      baseSeed: 0x1b42_0001,
      generate: (rng) => ({
        shares: rng.int(1, 500),
        proceedsCents: rng.cents(500, 50_000),
        basisMagnitudeCents: rng.cents(500, 50_000),
        commCents: rng.int(50, 500),
        fxRows: rng.int(1, 4),
      }),
      check: ({ shares, proceedsCents, basisMagnitudeCents, commCents, fxRows }) => {
        const netProceeds = sumSafeCents([proceedsCents, -commCents]);
        const realizedPl = sumSafeCents([netProceeds, -basisMagnitudeCents]);
        const fxLines = Array.from(
          { length: fxRows },
          (_, idx) => `Trades,Data,Order,Forex,USD,EUR.USD,"2025-07-0${idx + 1}, 09:00:00",1000,1.08,,1000.00,-2.00,,,1080.00,`,
        );
        const csv = [
          "Statement,Header,Field Name,Field Value",
          "Statement,Data,BrokerName,Interactive Brokers LLC",
          "Trades,Header,DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price,C. Price,Proceeds,Comm/Fee,Basis,Realized P/L,MTM P/L,Code",
          `Trades,Data,Order,Stocks,USD,AAPL,"2025-06-15, 10:30:00",-${shares},150.00,151.00,${dollarText(proceedsCents, false)},-${dollarText(commCents, false)},-${dollarText(basisMagnitudeCents, false)},${signedDollarText(realizedPl)},-100.00,C;P`,
          "Trades,Header,DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price,,Proceeds,Comm in USD,,,MTM in USD,Code",
          ...fxLines,
        ].join("\n");

        const parsed = parseBrokerCsv(csv, "Interactive Brokers");
        expect(parsed.dialect).toBe("ibkr");
        expect(parsed.capitalLots).toHaveLength(1);
        const lot = parsed.capitalLots[0]!;
        expect(lot.symbol).toBe("AAPL");
        expect(lot.dateSold).toBe("2025-06-15");
        expect(lot.quantity).toBe(shares);
        expect(lot.proceedsCents).toBe(netProceeds);
        expect(lot.costBasisCents).toBe(basisMagnitudeCents);
        expect(lot.proceedsCents - lot.costBasisCents).toBe(realizedPl);
        expect(lot.adjustmentCode).toBeUndefined();
        expect(parsed.warnings.some((w) => /negative cost basis was converted to a positive value/i.test(w))).toBe(true);
        const skippedTradeWarnings = parsed.warnings.filter((w) => /IBKR "Trades" non-capital sub-section/i.test(w));
        expect(skippedTradeWarnings).toHaveLength(1);
        expect(skippedTradeWarnings[0]).toContain(`skipped ${fxRows} data row(s)`);
      },
    });
  });

  it("Property IBKR-2: extracts USD Dividends, Interest, and Withholding Tax into 1099-DIV and 1099-INT and ingests via structured-import", async () => {
    runProperty({
      name: "IBKR USD income extraction",
      runs: 40,
      baseSeed: 0x1b42_0002,
      generate: (rng) => ({
        div1: rng.cents(10, 5_000),
        div2: rng.cents(10, 5_000),
        int1: rng.cents(10, 2_000),
        int2: rng.cents(10, 2_000),
        usDivTax: rng.cents(1, 500),
        foreignDivTax: rng.cents(1, 500),
        usIntTax: rng.cents(1, 300),
      }),
      check: ({ div1, div2, int1, int2, usDivTax, foreignDivTax, usIntTax }) => {
        const expectedDiv = sumSafeCents([div1, div2]);
        const expectedInt = sumSafeCents([int1, int2]);
        const csv = [
          "Statement,Header,Field Name,Field Value",
          "Statement,Data,BrokerName,Interactive Brokers LLC",
          'Statement,Data,Period,"January 1, 2025 - December 31, 2025"',
          "Account Information,Header,Field Name,Field Value",
          "Account Information,Data,Account,U1234567",
          "Trades,Header,DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price,C. Price,Proceeds,Comm/Fee,Basis,Realized P/L,MTM P/L,Code",
          'Trades,Data,Order,Stocks,USD,MSFT,"2025-08-20, 14:15:00",-10,400.00,401.00,4000.00,-1.00,-3000.00,999.00,0.00,C',
          "Dividends,Header,Currency,Date,Description,Amount",
          `Dividends,Data,USD,2025-03-15,AAPL Cash Dividend,${dollarText(div1, false)}`,
          `Dividends,Data,USD,2025-06-15,MSFT Cash Dividend,${dollarText(div2, false)}`,
          `Dividends,Data,Total,,,${dollarText(expectedDiv, false)}`,
          `Dividends,Data,Total in USD,,,${dollarText(expectedDiv, false)}`,
          "Interest,Header,Currency,Date,Description,Amount",
          `Interest,Data,USD,2025-01-05,USD Credit Interest for Dec-2024,${dollarText(int1, false)}`,
          `Interest,Data,USD,2025-02-05,USD Credit Interest for Jan-2025,${dollarText(int2, false)}`,
          `Interest,Data,Total,,,${dollarText(expectedInt, false)}`,
          "Withholding Tax,Header,Currency,Date,Description,Amount,Code",
          `Withholding Tax,Data,USD,2025-03-15,AAPL Cash Dividend - US Tax,-${dollarText(usDivTax, false)},`,
          `Withholding Tax,Data,USD,2025-06-15,TSM Cash Dividend - TW Tax,-${dollarText(foreignDivTax, false)},`,
          `Withholding Tax,Data,USD,2025-02-05,USD Credit Interest - US Tax,-${dollarText(usIntTax, false)},`,
          `Withholding Tax,Data,Total,,,-${dollarText(sumSafeCents([usDivTax, foreignDivTax, usIntTax]), false)},`,
        ].join("\n");

        const parsed = parseCapitalCsv(csv, "Interactive Brokers", "ibkr-2025.csv");
        expect(parsed.dialect).toBe("ibkr");
        expect(parsed.capitalLots).toHaveLength(1);
        expect(parsed.capitalLots[0]?.costBasisCents).toBe(300_000);
        expect((parsed.capitalLots[0]?.proceedsCents ?? 0) - (parsed.capitalLots[0]?.costBasisCents ?? 0)).toBe(99_900);
        expect(parsed.capitalLots[0]?.dateSold).toBe("2025-08-20");
        expect(parsed.capitalLots[0]?.adjustmentCode).toBeUndefined();
        expect(parsed.form1099Divs).toHaveLength(1);
        expect(parsed.form1099Divs?.[0]).toMatchObject({
          payer: "Interactive Brokers LLC",
          box1aOrdinaryDividendsCents: expectedDiv,
          box4FedWithheldCents: usDivTax,
          box7ForeignTaxPaidCents: foreignDivTax,
        });
        expect(parsed.form1099Ints).toHaveLength(1);
        expect(parsed.form1099Ints?.[0]).toMatchObject({
          payer: "Interactive Brokers LLC",
          box1InterestCents: expectedInt,
          box4FedWithheldCents: usIntTax,
        });
        expect(parsed.warnings.some((w) => w.includes("U1234567"))).toBe(false);
      },
    });

    const csv = [
      "Statement,Header,Field Name,Field Value",
      "Statement,Data,BrokerName,Interactive Brokers",
      "Trades,Header,DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price,C. Price,Proceeds,Comm/Fee,Basis,Realized P/L,MTM P/L,Code",
      'Trades,Data,Order,Stocks,USD,AAPL,"2025-06-15, 10:30:00",-100,150.00,151.00,15000.00,-1.00,-10000.00,4999.00,-100.00,C',
      "Dividends,Header,Currency,Date,Description,Amount",
      "Dividends,Data,USD,2025-03-15,AAPL Cash Dividend,250.00",
      "Interest,Header,Currency,Date,Description,Amount",
      "Interest,Data,USD,2025-04-05,USD Credit Interest,120.50",
      "Withholding Tax,Header,Currency,Date,Description,Amount,Code",
      "Withholding Tax,Data,USD,2025-03-15,AAPL Cash Dividend - US Tax,-37.50,",
    ].join("\n");

    const sink = emptySink();
    const handled = await importStructuredDocument(
      { filename: "ibkr-activity.csv", mimeType: "text/csv", content: csv, brokerHint: "Interactive Brokers" },
      0,
      sink,
      { max: 1000, used: 0 },
    );
    expect(handled).toBe(true);
    expect(sink.capitalLots).toHaveLength(1);
    expect(sink.capitalLots[0]?.costBasisCents).toBe(1_000_000);
    expect((sink.capitalLots[0]?.proceedsCents ?? 0) - (sink.capitalLots[0]?.costBasisCents ?? 0)).toBe(499_900);
    expect(sink.structured1099Divs).toHaveLength(1);
    expect(sink.structured1099Divs[0]?.box1aOrdinaryDividendsCents).toBe(25_000);
    expect(sink.structured1099Divs[0]?.box4FedWithheldCents).toBe(3_750);
    expect(sink.structured1099Ints).toHaveLength(1);
    expect(sink.structured1099Ints[0]?.box1InterestCents).toBe(12_050);

    const taxReturn = calculateReturnWithState(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        capitalLots: sink.capitalLots,
        form1099Divs: sink.structured1099Divs,
        form1099Ints: sink.structured1099Ints,
      }),
    );
    expect(taxReturn.federal.scheduleD.allowableCapitalGainLossCents).toBe(499_900);
    expect(taxReturn.federal.totalTaxCents).toBe(0);
  });

  it("Property IBKR-3: skips non-USD income and trade rows and negative debit interest with one warning per section", () => {
    const csv = [
      "Trades,Header,DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price,C. Price,Proceeds,Comm/Fee,Basis,Realized P/L,MTM P/L,Code",
      'Trades,Data,Order,Stocks,EUR,SAP,"2025-06-15, 10:30:00",-10,200.00,201.00,2000.00,-2.00,-1500.00,498.00,0.00,C',
      "Trades,SubTotal,,Stocks,EUR,SAP,,,-10,,,2000.00,-2.00,-1500.00,498.00,0.00,",
      "Trades,Total,,Stocks,EUR,,,,,2000.00,-2.00,-1500.00,498.00,0.00,",
      "Trades,Notes,Closing trade",
      "Realized & Unrealized Performance Summary,Header,Asset Category,Symbol,Cost Adj.,Realized S/T Profit,Realized S/T Loss,Realized Total",
      "Realized & Unrealized Performance Summary,Data,Stocks,AAPL,0,500.00,0,500.00",
      "Payment in Lieu of Dividends,Header,Currency,Date,Description,Amount",
      "Payment in Lieu of Dividends,Data,USD,2025-03-20,VTI Payment in Lieu of Dividend,15.00",
      "Financial Instrument Information,Header,Asset Category,Symbol,Description,Conid,Security ID",
      "Financial Instrument Information,Data,Stocks,AAPL,APPLE INC,265598,US0378331005",
      "Dividends,Header,Currency,Date,Description,Amount",
      "Dividends,Data,USD,2025-03-15,AAPL Cash Dividend,100.00",
      "Dividends,Data,EUR,2025-04-15,SAP Cash Dividend,50.00",
      "Dividends,Data,GBP,2025-05-15,AZN Cash Dividend,25.00",
      "Interest,Header,Currency,Date,Description,Amount",
      "Interest,Data,USD,2025-01-05,USD Credit Interest,40.00",
      "Interest,Data,USD,2025-02-05,USD Debit Interest,-15.00",
      "Interest,Data,CAD,2025-03-05,CAD Credit Interest,12.00",
      "Withholding Tax,Header,Currency,Date,Description,Amount,Code",
      "Withholding Tax,Data,EUR,2025-04-15,SAP Cash Dividend - DE Tax,-13.19,",
    ].join("\n");

    const parsed = parseBrokerCsv(csv, "Interactive Brokers");
    expect(parsed.dialect).toBe("ibkr");
    expect(parsed.capitalLots).toHaveLength(0);
    expect(parsed.form1099Divs).toHaveLength(1);
    expect(parsed.form1099Divs?.[0]?.box1aOrdinaryDividendsCents).toBe(10_000);
    expect(parsed.form1099Divs?.[0]?.box4FedWithheldCents).toBe(0);
    expect(parsed.form1099Divs?.[0]?.box7ForeignTaxPaidCents).toBe(0);
    expect(parsed.form1099Ints).toHaveLength(1);
    expect(parsed.form1099Ints?.[0]?.box1InterestCents).toBe(4_000);

    expect(parsed.warnings.filter((w) => /IBKR "Trades" section: skipped 1 non-USD \(EUR\)/i.test(w))).toHaveLength(1);
    expect(parsed.warnings.filter((w) => /IBKR "Dividends" section: skipped 2 non-USD \(EUR, GBP\)/i.test(w))).toHaveLength(1);
    expect(parsed.warnings.filter((w) => /IBKR "Interest" section: skipped 1 non-USD \(CAD\)/i.test(w))).toHaveLength(1);
    expect(parsed.warnings.filter((w) => /IBKR "Withholding Tax" section: skipped 1 non-USD \(EUR\)/i.test(w))).toHaveLength(1);
    expect(parsed.warnings.filter((w) => /IBKR "Payment in Lieu of Dividends" section: skipped 1 data row/i.test(w))).toHaveLength(1);
    expect(
      parsed.warnings.filter((w) => /IBKR "Realized & Unrealized Performance Summary" section: skipped 1 data row/i.test(w)),
    ).toHaveLength(1);
    expect(parsed.warnings.some((w) => /Financial Instrument Information/i.test(w))).toBe(false);
    expect(parsed.warnings.filter((w) => /negative debit interest/i.test(w))).toHaveLength(1);

    const onlyNonUsdIncome = [
      "Dividends,Header,Currency,Date,Description,Amount",
      "Dividends,Data,EUR,2025-04-15,SAP Cash Dividend,50.00",
    ].join("\n");
    const nonUsdResult = parseBrokerCsv(onlyNonUsdIncome, "Interactive Brokers");
    expect(nonUsdResult.dialect).toBe("ibkr");
    expect(nonUsdResult.capitalLots).toHaveLength(0);
    expect(nonUsdResult.form1099Divs).toHaveLength(0);
    expect(nonUsdResult.warnings.some((w) => /non-USD \(EUR\)/i.test(w))).toBe(true);
  });

  it("Property IBKR-4: parseQuantity handles signed decimals, scientific notation, and rejects invalid/zero values", () => {
    expect(parseQuantity("-100")).toBe(100);
    expect(parseQuantity("1.5e-5")).toBe(0.000015);
    expect(parseQuantity("5E-06")).toBe(0.000005);
    expect(parseQuantity("-1,234.5")).toBe(1234.5);
    expect(parseQuantity("+0.25")).toBe(0.25);
    expect(parseQuantity("0")).toBeUndefined();
    expect(parseQuantity("-0")).toBeUndefined();
    expect(parseQuantity("1e999")).toBeUndefined();
    expect(parseQuantity("abc")).toBeUndefined();
    expect(parseQuantity("")).toBeUndefined();

    runProperty({
      name: "signed and scientific parseQuantity",
      runs: 80,
      baseSeed: 0x1b42_0004,
      generate: (rng) => ({ mantissa: rng.int(1, 9999) / 100, exponent: rng.int(-6, 4), negative: rng.bool(0.5), upperE: rng.bool(0.5) }),
      check: ({ mantissa, exponent, negative, upperE }) => {
        const sign = negative ? "-" : "";
        const expTag = upperE ? "E" : "e";
        const text = `${sign}${mantissa}${expTag}${exponent}`;
        const parsed = parseQuantity(text);
        const expected = Math.abs(Number(text));
        expect(parsed).toBe(expected);
        expect(parsed).toBeGreaterThan(0);
      },
    });
  });

  it("Property IBKR-5: preserves row-budget enforcement across IBKR multi-section CSVs", () => {
    const csv = [
      "Dividends,Header,Currency,Date,Description,Amount",
      "Dividends,Data,USD,2025-03-15,AAPL Dividend,10.00",
      "Dividends,Data,USD,2025-06-15,AAPL Dividend,10.00",
      "Interest,Header,Currency,Date,Description,Amount",
      "Interest,Data,USD,2025-07-05,USD Credit Interest,5.00",
    ].join("\n");
    const budget: RowBudget = { max: 3, used: 0 };
    expect(() => parseCapitalCsv(csv, "Interactive Brokers", "ibkr.csv", { rowBudget: budget })).toThrow(IngestRowLimitError);
  });

  it("Property IBKR-6: skips opening buys and opening short sales, matches Form 8949 and tax engine totals on combined statements", () => {
    runProperty({
      name: "IBKR opening trades skipped and closing sales verified end-to-end",
      runs: 40,
      baseSeed: 0x1b42_0006,
      generate: (rng) => ({
        shares: rng.int(1, 300),
        openBuyCostCents: rng.cents(500, 30_000),
        openBuyCommCents: rng.int(50, 400),
        openShortProceedsCents: rng.cents(500, 30_000),
        openShortCommCents: rng.int(50, 400),
        closeProceedsCents: rng.cents(500, 40_000),
        closeBasisCents: rng.cents(500, 40_000),
        closeCommCents: rng.int(50, 400),
      }),
      check: ({
        shares,
        openBuyCostCents,
        openBuyCommCents,
        openShortProceedsCents,
        openShortCommCents,
        closeProceedsCents,
        closeBasisCents,
        closeCommCents,
      }) => {
        const openBuyBasis = sumSafeCents([openBuyCostCents, openBuyCommCents]);
        const openShortBasis = sumSafeCents([openShortProceedsCents, -openShortCommCents]);
        const netCloseProceeds = sumSafeCents([closeProceedsCents, -closeCommCents]);
        const realizedPl = sumSafeCents([netCloseProceeds, -closeBasisCents]);
        const csv = [
          "Statement,Header,Field Name,Field Value",
          "Statement,Data,BrokerName,Interactive Brokers LLC",
          "Trades,Header,DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price,C. Price,Proceeds,Comm/Fee,Basis,Realized P/L,MTM P/L,Code",
          `Trades,Data,Order,Stocks,USD,AAPL,"2025-01-10, 09:35:00",${shares},100.00,101.00,-${dollarText(openBuyCostCents, false)},-${dollarText(openBuyCommCents, false)},${dollarText(openBuyBasis, false)},0.00,0.00,O`,
          `Trades,Data,Order,Stocks,USD,TSLA,"2025-02-12, 11:00:00",-${shares},200.00,199.00,${dollarText(openShortProceedsCents, false)},-${dollarText(openShortCommCents, false)},-${dollarText(openShortBasis, false)},0.00,0.00,O;P`,
          `Trades,Data,Order,Stocks,USD,AAPL,"2025-06-15, 10:30:00",-${shares},150.00,151.00,${dollarText(closeProceedsCents, false)},-${dollarText(closeCommCents, false)},-${dollarText(closeBasisCents, false)},${signedDollarText(realizedPl)},0.00,C`,
        ].join("\n");

        const parsed = parseCapitalCsv(csv, "Interactive Brokers", "ibkr-combined.csv");
        expect(parsed.capitalLots).toHaveLength(1);
        const lot = parsed.capitalLots[0]!;
        expect(lot.symbol).toBe("AAPL");
        expect(lot.proceedsCents).toBe(netCloseProceeds);
        expect(lot.costBasisCents).toBe(closeBasisCents);
        expect(lot.proceedsCents - lot.costBasisCents).toBe(realizedPl);

        const openingWarnings = parsed.warnings.filter((w) => /IBKR "Trades" section: skipped 2 opening trade row\(s\)/i.test(w));
        expect(openingWarnings).toHaveLength(1);

        const computed = calculateReturnWithState(
          TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", capitalLots: parsed.capitalLots }),
        );
        expect(computed.federal.scheduleD.netShortTermGainLossCents).toBe(realizedPl);
        expect(computed.federal.scheduleD.allowableCapitalGainLossCents).toBe(Math.max(-300_000, realizedPl));
      },
    });
  });

  it("Property IBKR-7: maps closing short covers, handles mixed C;O reversals, suppresses non-USD mixed warnings, and enforces strict gain check", () => {
    runProperty({
      name: "IBKR short-cover proceeds and basis mapping",
      runs: 40,
      baseSeed: 0x1b42_0007,
      generate: (rng) => ({
        shares: rng.int(1, 200),
        shortOpenProceedsCents: rng.cents(500, 40_000),
        coverBuyCostCents: rng.cents(500, 40_000),
        commCents: rng.int(50, 400),
      }),
      check: ({ shares, shortOpenProceedsCents, coverBuyCostCents, commCents }) => {
        const expectedCostBasis = sumSafeCents([coverBuyCostCents, commCents]);
        const realizedPl = sumSafeCents([shortOpenProceedsCents, -expectedCostBasis]);
        const csv = [
          "Statement,Header,Field Name,Field Value",
          "Statement,Data,BrokerName,Interactive Brokers LLC",
          "Trades,Header,DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price,C. Price,Proceeds,Comm/Fee,Basis,Realized P/L,MTM P/L,Code",
          `Trades,Data,Order,Stocks,USD,TSLA,"2025-09-10, 14:00:00",${shares},120.00,121.00,-${dollarText(coverBuyCostCents, false)},-${dollarText(commCents, false)},${dollarText(shortOpenProceedsCents, false)},${signedDollarText(realizedPl)},0.00,C`,
        ].join("\n");

        const parsed = parseBrokerCsv(csv, "Interactive Brokers");
        expect(parsed.capitalLots).toHaveLength(1);
        const lot = parsed.capitalLots[0]!;
        expect(lot.proceedsCents).toBe(shortOpenProceedsCents);
        expect(lot.costBasisCents).toBe(expectedCostBasis);
        expect(lot.proceedsCents - lot.costBasisCents).toBe(realizedPl);
        expect(parsed.warnings.some((w) => /short-cover gain differs/i.test(w))).toBe(false);
      },
    });

    const shortCoverMismatchCsv = [
      "Trades,Header,DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price,C. Price,Proceeds,Comm/Fee,Basis,Realized P/L,MTM P/L,Code",
      'Trades,Data,Order,Stocks,USD,TSLA,"2025-09-10, 14:00:00",100,120.00,121.00,-12000.00,-1.00,15000.00,2500.00,0.00,C',
    ].join("\n");
    const shortMismatch = parseBrokerCsv(shortCoverMismatchCsv, "Interactive Brokers");
    expect(shortMismatch.capitalLots).toHaveLength(1);
    expect(shortMismatch.capitalLots[0]?.proceedsCents).toBe(1_500_000);
    expect(shortMismatch.capitalLots[0]?.costBasisCents).toBe(1_200_100);
    expect(shortMismatch.warnings.some((w) => /short-cover gain differs/i.test(w))).toBe(true);

    const mixedReversalCsv = [
      "Trades,Header,DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price,C. Price,Proceeds,Comm/Fee,Basis,Realized P/L,MTM P/L,Code",
      'Trades,Data,Order,Stocks,USD,AAPL,"2025-06-15, 10:30:00",-200,150.00,151.00,30000.00,-1.00,-24999.50,4999.50,0.00,C;O',
      'Trades,Data,Order,Stocks,USD,TSLA,"2025-07-15, 10:30:00",200,120.00,121.00,-24000.00,-1.00,27000.50,2999.50,0.00,C;O',
      'Trades,Data,Order,Stocks,EUR,SAP,"2025-08-15, 10:30:00",-20,200.00,201.00,4000.00,-1.00,-3500.00,499.00,0.00,C;O',
    ].join("\n");
    const mixedParsed = parseBrokerCsv(mixedReversalCsv, "Interactive Brokers");
    expect(mixedParsed.capitalLots).toHaveLength(2);
    expect(mixedParsed.capitalLots[0]?.costBasisCents).toBe(2_499_950);
    expect(mixedParsed.capitalLots[0]!.proceedsCents - mixedParsed.capitalLots[0]!.costBasisCents).toBe(499_950);
    expect(mixedParsed.capitalLots[1]?.proceedsCents).toBe(2_700_050);
    expect(mixedParsed.capitalLots[1]?.costBasisCents).toBe(2_400_100);
    expect(mixedParsed.capitalLots[1]!.proceedsCents - mixedParsed.capitalLots[1]!.costBasisCents).toBe(299_950);
    expect(mixedParsed.warnings.filter((w) => /mixed opening\/closing trade/i.test(w))).toHaveLength(2);
    expect(mixedParsed.warnings.filter((w) => /non-USD \(EUR\)/i.test(w))).toHaveLength(1);

    const badGainCsv = [
      "Trades,Header,DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price,C. Price,Proceeds,Comm/Fee,Basis,Realized P/L,MTM P/L,Code",
      'Trades,Data,Order,Stocks,USD,AAPL,"2025-06-15, 10:30:00",-100,150.00,151.00,15000.00,-1.00,-10000.00,9999.00,0.00,C',
    ].join("\n");
    expect(() => parseBrokerCsv(badGainCsv, "Interactive Brokers")).toThrow(/Gain differs from proceeds minus cost plus adjustment/i);
  });

  it("Property IBKR-8: handles expired options, option assignments/exercises, negative 1099-B net proceeds, wash sales, and net-proceeds short covers", () => {
    runProperty({
      name: "IBKR options expiration, negative net proceeds, and wash-sale edge cases",
      runs: 30,
      baseSeed: 0x1b42_0008,
      generate: (rng) => ({
        shortOptPremiumCents: rng.cents(50, 10_000),
        longOptCostCents: rng.cents(50, 10_000),
        negNetProceedsMagCents: rng.cents(1, 500),
        negNetBasisCents: rng.cents(100, 10_000),
        shortWashProceedsCents: rng.cents(500, 10_000),
        shortWashCoverCents: rng.cents(10_500, 20_000),
        commCents: rng.int(50, 300),
      }),
      check: ({
        shortOptPremiumCents,
        longOptCostCents,
        negNetProceedsMagCents,
        negNetBasisCents,
        shortWashProceedsCents,
        shortWashCoverCents,
        commCents,
      }) => {
        const tradesCsv = [
          "Statement,Header,Field Name,Field Value",
          "Statement,Data,BrokerName,Interactive Brokers LLC",
          "Trades,Header,DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price,C. Price,Proceeds,Comm/Fee,Basis,Realized P/L,MTM P/L,Code",
          `Trades,Data,Order,Equity and Index Options,USD,AAPL250620C00150000,"2025-06-20, 16:00:00",1,0.00,0.00,0.00,0.00,${dollarText(shortOptPremiumCents, false)},${dollarText(shortOptPremiumCents, false)},0.00,C;Ep`,
          `Trades,Data,Order,Equity and Index Options,USD,MSFT250620P00300000,"2025-06-20, 16:00:00",-1,0.00,0.00,0.00,0.00,-${dollarText(longOptCostCents, false)},-${dollarText(longOptCostCents, false)},0.00,C;Ep`,
          'Trades,Data,Order,Equity and Index Options,USD,NVDA250620C00120000,"2025-06-20, 16:20:00",-1,0.00,0.00,0.00,0.00,-500.00,0.00,0.00,C;Ex',
          'Trades,Data,Order,Equity and Index Options,USD,AMZN250620P00180000,"2025-06-20, 16:20:00",1,0.00,0.00,0.00,0.00,450.00,0.00,0.00,C;A',
          'Trades,Data,Order,Stocks,USD,AMZN,"2025-06-20, 16:20:00",-100,180.00,185.00,18450.00,0.00,-15000.00,3450.00,0.00,C;A',
        ].join("\n");
        const parsedTrades = parseCapitalCsv(tradesCsv, "Interactive Brokers", "ibkr-options.csv");
        expect(parsedTrades.capitalLots).toHaveLength(3);
        expect(parsedTrades.capitalLots[0]?.proceedsCents).toBe(shortOptPremiumCents);
        expect(parsedTrades.capitalLots[0]?.costBasisCents).toBe(0);
        expect(parsedTrades.capitalLots[1]?.proceedsCents).toBe(0);
        expect(parsedTrades.capitalLots[1]?.costBasisCents).toBe(longOptCostCents);
        expect(parsedTrades.capitalLots[2]?.symbol).toBe("AMZN");
        expect(parsedTrades.capitalLots[2]?.proceedsCents).toBe(1_845_000);
        expect(parsedTrades.capitalLots[2]?.costBasisCents).toBe(1_500_000);
        expect(parsedTrades.warnings.filter((w) => /skipped 2 option assignment\/exercise row\(s\)/i.test(w))).toHaveLength(1);

        const negNetLoss = sumSafeCents([-negNetProceedsMagCents, -negNetBasisCents]);
        const ibkr1099Csv = [
          "1099-B,Header,Symbol,Date Acquired,Date Sold,Net Proceeds,Cost Basis,Realized P/L",
          `1099-B,Data,PENNY,2025-01-10,2025-05-10,-${dollarText(negNetProceedsMagCents, false)},${dollarText(negNetBasisCents, false)},${signedDollarText(negNetLoss)}`,
          `1099-B,Data,EXPOPT,2025-01-10,2025-05-10,0.00,${dollarText(longOptCostCents, false)},-${dollarText(longOptCostCents, false)}`,
        ].join("\n");
        const parsed1099 = parseCapitalCsv(ibkr1099Csv, "Interactive Brokers", "ibkr-1099b.csv");
        expect(parsed1099.capitalLots).toHaveLength(2);
        expect(parsed1099.capitalLots[0]?.proceedsCents).toBe(-negNetProceedsMagCents);
        expect(parsed1099.capitalLots[0]?.costBasisCents).toBe(negNetBasisCents);
        expect(parsed1099.capitalLots[0]!.proceedsCents - parsed1099.capitalLots[0]!.costBasisCents).toBe(negNetLoss);
        expect(parsed1099.capitalLots[1]?.proceedsCents).toBe(0);
        expect(parsed1099.capitalLots[1]?.costBasisCents).toBe(longOptCostCents);

        const washAmount = sumSafeCents([shortWashCoverCents, commCents, -shortWashProceedsCents]);
        const washShortCsv = [
          "Symbol,Date Sold,Proceeds,Comm/Fee,Basis,Wash Sale,Realized P/L",
          `SHORTW,2025-09-10,-${dollarText(shortWashCoverCents, false)},-${dollarText(commCents, false)},${dollarText(shortWashProceedsCents, false)},${dollarText(washAmount, false)},0.00`,
        ].join("\n");
        const parsedWash = parseCapitalCsv(washShortCsv, "Interactive Brokers", "ibkr-wash.csv");
        expect(parsedWash.capitalLots).toHaveLength(1);
        const washLot = parsedWash.capitalLots[0]!;
        expect(washLot.proceedsCents).toBe(shortWashProceedsCents);
        expect(washLot.costBasisCents).toBe(sumSafeCents([shortWashCoverCents, commCents]));
        expect(washLot.washSaleDisallowedCents).toBe(washAmount);
        expect(washLot.proceedsCents - washLot.costBasisCents + washLot.washSaleDisallowedCents).toBe(0);

        const ibkr1099NoGainCsv = [
          "1099-B,Header,ClientAccountID,Symbol,Open DateTime,Close DateTime,Net Proceeds,Cost Basis,Box",
          `1099-B,Data,U1234567,PENNY,2025-01-10;09:30:00,2025-05-10;15:00:00,-${dollarText(negNetProceedsMagCents, false)},${dollarText(negNetBasisCents, false)},A`,
        ].join("\n");
        const parsed1099NoGain = parseCapitalCsv(ibkr1099NoGainCsv, "Interactive Brokers", "ibkr-1099b-nogain.csv");
        expect(parsed1099NoGain.capitalLots).toHaveLength(1);
        expect(parsed1099NoGain.capitalLots[0]?.proceedsCents).toBe(-negNetProceedsMagCents);
        expect(parsed1099NoGain.capitalLots[0]?.costBasisCents).toBe(negNetBasisCents);
        expect(parsed1099NoGain.capitalLots[0]!.proceedsCents - parsed1099NoGain.capitalLots[0]!.costBasisCents).toBe(negNetLoss);

        const flat1099NoGainCsv = [
          "Symbol,Date Acquired,Date Sold,Net Proceeds,Cost Basis",
          `PENNY,2025-01-10,2025-05-10,-${dollarText(negNetProceedsMagCents, false)},${dollarText(negNetBasisCents, false)}`,
        ].join("\n");
        const parsedFlat1099 = parseCapitalCsv(flat1099NoGainCsv, "Interactive Brokers", "ibkr-flat-1099b.csv");
        expect(parsedFlat1099.capitalLots).toHaveLength(1);
        expect(parsedFlat1099.capitalLots[0]?.proceedsCents).toBe(-negNetProceedsMagCents);
        expect(parsedFlat1099.capitalLots[0]?.costBasisCents).toBe(negNetBasisCents);

        const tradeNetShortCsv = [
          "DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price,Net Proceeds,Comm/Fee,Basis,Code",
          `Order,Stocks,USD,NETSH,"2025-09-10, 14:00:00",100,120.00,-${dollarText(shortWashCoverCents, false)},-${dollarText(commCents, false)},${dollarText(shortWashProceedsCents, false)},C`,
        ].join("\n");
        const parsedTradeNet = parseCapitalCsv(tradeNetShortCsv, "Interactive Brokers", "ibkr-trade-net-short.csv");
        expect(parsedTradeNet.capitalLots).toHaveLength(1);
        expect(parsedTradeNet.capitalLots[0]?.proceedsCents).toBe(shortWashProceedsCents);
        expect(parsedTradeNet.capitalLots[0]?.costBasisCents).toBe(shortWashCoverCents);
      },
    });
  });

  it("Property IBKR-9: filters opening trades and zero-gain option actions on flat IBKR Trades and Flex Query CSVs while preserving Form 8949 Code=O", () => {
    runProperty({
      name: "flat IBKR Trades and Flex Query opening-trade filtering",
      runs: 30,
      baseSeed: 0x1b42_0009,
      generate: (rng) => ({
        shares: rng.int(1, 200),
        openBuyCostCents: rng.cents(500, 30_000),
        closeSellProceedsCents: rng.cents(500, 30_000),
        closeSellBasisCents: rng.cents(500, 30_000),
        shortOpenProceedsCents: rng.cents(500, 30_000),
        shortCoverCostCents: rng.cents(500, 30_000),
        commCents: rng.int(50, 300),
      }),
      check: ({
        shares,
        openBuyCostCents,
        closeSellProceedsCents,
        closeSellBasisCents,
        shortOpenProceedsCents,
        shortCoverCostCents,
        commCents,
      }) => {
        const openBuyBasis = sumSafeCents([openBuyCostCents, commCents]);
        const netLongProceeds = sumSafeCents([closeSellProceedsCents, -commCents]);
        const longPl = sumSafeCents([netLongProceeds, -closeSellBasisCents]);
        const shortCoverBasis = sumSafeCents([shortCoverCostCents, commCents]);
        const shortPl = sumSafeCents([shortOpenProceedsCents, -shortCoverBasis]);

        const flatTradesCsv = [
          "DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price,C. Price,Proceeds,Comm/Fee,Basis,Realized P/L,MTM P/L,Code",
          `Order,Stocks,USD,AAPL,"2025-01-10, 09:35:00",${shares},100.00,101.00,-${dollarText(openBuyCostCents, false)},-${dollarText(commCents, false)},${dollarText(openBuyBasis, false)},0.00,0.00,O`,
          `Order,Stocks,USD,TSLA,"2025-02-10, 10:00:00",-${shares},200.00,199.00,${dollarText(shortOpenProceedsCents, false)},-${dollarText(commCents, false)},-${dollarText(sumSafeCents([shortOpenProceedsCents, -commCents]), false)},0.00,0.00,O;P`,
          'Order,Equity and Index Options,USD,NVDA250620C00120000,"2025-06-20, 16:20:00",-1,0.00,0.00,0.00,0.00,-500.00,0.00,0.00,C;Ex',
          `Order,Stocks,USD,AAPL,"2025-06-15, 10:30:00",-${shares},150.00,151.00,${dollarText(closeSellProceedsCents, false)},-${dollarText(commCents, false)},-${dollarText(closeSellBasisCents, false)},${signedDollarText(longPl)},0.00,C;P`,
          `Order,Stocks,USD,TSLA,"2025-09-10, 14:00:00",${shares},120.00,121.00,-${dollarText(shortCoverCostCents, false)},-${dollarText(commCents, false)},${dollarText(shortOpenProceedsCents, false)},${signedDollarText(shortPl)},0.00,C`,
          `SubTotal,Stocks,USD,AAPL,,0,,,${dollarText(closeSellProceedsCents, false)},-${dollarText(commCents, false)},-${dollarText(closeSellBasisCents, false)},${signedDollarText(longPl)},0.00,`,
        ].join("\n");

        const streamed = parseBrokerCsv(flatTradesCsv);
        const materialized = parseCapitalRows(readCsv(flatTradesCsv), "Brokerage");
        expect(streamed).toEqual(materialized);
        expect(streamed.dialect).toBe("ibkr");
        expect(streamed.capitalLots).toHaveLength(2);
        expect(streamed.capitalLots[0]?.symbol).toBe("AAPL");
        expect(streamed.capitalLots[0]?.proceedsCents).toBe(netLongProceeds);
        expect(streamed.capitalLots[0]?.costBasisCents).toBe(closeSellBasisCents);
        expect(streamed.capitalLots[0]?.adjustmentCode).toBeUndefined();
        expect(streamed.capitalLots[1]?.symbol).toBe("TSLA");
        expect(streamed.capitalLots[1]?.proceedsCents).toBe(shortOpenProceedsCents);
        expect(streamed.capitalLots[1]?.costBasisCents).toBe(shortCoverBasis);
        expect(streamed.capitalLots[1]?.adjustmentCode).toBeUndefined();
        expect(streamed.warnings.filter((w) => /skipped IBKR opening trade/i.test(w))).toHaveLength(2);
        expect(streamed.warnings.filter((w) => /skipped IBKR option assignment\/exercise/i.test(w))).toHaveLength(1);

        const flexCsv = [
          "ClientAccountID,Symbol,DateTime,Quantity,TradePrice,Proceeds,IBCommission,CostBasis,FifoPnlRealized,Open/CloseIndicator,Code",
          `U1234567,AAPL,20250110;093500,${shares},100.00,-${dollarText(openBuyCostCents, false)},-${dollarText(commCents, false)},${dollarText(openBuyBasis, false)},0.00,O,O;P`,
          `U1234567,AAPL,20250615;103000,-${shares},150.00,${dollarText(closeSellProceedsCents, false)},-${dollarText(commCents, false)},-${dollarText(closeSellBasisCents, false)},${signedDollarText(longPl)},C,C;P`,
        ].join("\n");
        const parsedFlex = parseBrokerCsv(flexCsv);
        expect(parsedFlex.dialect).toBe("ibkr");
        expect(parsedFlex.capitalLots).toHaveLength(1);
        expect(parsedFlex.capitalLots[0]?.proceedsCents).toBe(netLongProceeds);
        expect(parsedFlex.capitalLots[0]?.costBasisCents).toBe(closeSellBasisCents);
        expect(parsedFlex.capitalLots[0]?.adjustmentCode).toBeUndefined();
      },
    });

    const dualColMultiCsv = [
      "Trades,Header,DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price,C. Price,Proceeds,Comm/Fee,Basis,Realized P/L,MTM P/L,Open/Close Indicator,Code",
      'Trades,Data,Order,Stocks,USD,AAPL,"2025-06-15, 10:30:00",-100,150.00,151.00,15000.00,-1.00,-10000.00,4999.00,0.00,C,C;P',
      'Trades,Data,Order,Equity and Index Options,USD,NVDA250620C00120000,"2025-06-20, 16:20:00",-1,0.00,0.00,0.00,0.00,-500.00,0.00,0.00,C,C;Ex',
    ].join("\n");
    const parsedDual = parseCapitalCsv(dualColMultiCsv, "Interactive Brokers", "ibkr-dual-cols.csv");
    expect(parsedDual.capitalLots).toHaveLength(1);
    expect(parsedDual.capitalLots[0]?.costBasisCents).toBe(1_000_000);
    expect(parsedDual.capitalLots[0]?.adjustmentCode).toBeUndefined();

    const form8949CodeOCsv = [
      "Symbol,Date Acquired,Date Sold,Proceeds,Cost Basis,Code,Adjustment",
      "AAPL,2025-01-10,2025-06-15,1500.00,1000.00,O,50.00",
    ].join("\n");
    const parsed8949 = parseCapitalCsv(form8949CodeOCsv, "Interactive Brokers", "ibkr-8949.csv");
    expect(parsed8949.capitalLots).toHaveLength(1);
    expect(parsed8949.capitalLots[0]?.adjustmentCode).toBe("O");
    expect(parsed8949.capitalLots[0]?.adjustmentCents).toBe(5_000);

    const bad1099GainCsv = [
      "Symbol,Date Acquired,Date Sold,Net Proceeds,Cost Basis,Realized P/L",
      "PENNY,2025-01-10,2025-05-10,-50.00,1000.00,250.00",
    ].join("\n");
    expect(() => parseCapitalCsv(bad1099GainCsv, "Interactive Brokers", "ibkr-bad-1099.csv")).toThrow(
      /Gain differs from proceeds minus cost plus adjustment/i,
    );
  });
});
