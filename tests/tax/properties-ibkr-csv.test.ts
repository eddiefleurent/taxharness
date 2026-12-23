import { describe, expect, it } from "vitest";
import { parseQuantity } from "../../src/parsers/amount.js";
import { IngestRowLimitError, parseBrokerCsv, parseCapitalCsv, type RowBudget } from "../../src/parsers/index.js";
import { importStructuredDocument, type StructuredImportSink } from "../../src/pipeline/structured-import.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { dollarText, runProperty } from "../helpers/property-harness.js";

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
  it("Property IBKR-1: resets column maps on non-capital Forex sub-headers, preserves negative basis, Date/Time, and signed quantities", () => {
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
          `Trades,Data,Order,Stocks,USD,AAPL,"2025-06-15, 10:30:00",-${shares},150.00,151.00,${dollarText(proceedsCents, false)},-${dollarText(commCents, false)},-${dollarText(basisMagnitudeCents, false)},${dollarText(realizedPl, false)},-100.00,C;P`,
          "Trades,Header,DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price,,Proceeds,Comm in USD,,,MTM in USD,Code",
          ...fxLines,
        ].join("\n");

        const parsed = parseBrokerCsv(csv, "Interactive Brokers");
        expect(parsed.dialect).toBe("ibkr");
        expect(parsed.capitalLots).toHaveLength(1);
        const lot = parsed.capitalLots[0];
        expect(lot?.symbol).toBe("AAPL");
        expect(lot?.dateSold).toBe("2025-06-15");
        expect(lot?.quantity).toBe(shares);
        expect(lot?.proceedsCents).toBe(netProceeds);
        expect(lot?.costBasisCents).toBe(-basisMagnitudeCents);
        expect(lot?.adjustmentCode).toBeUndefined();
        expect(parsed.warnings.some((w) => /negative cost basis/i.test(w))).toBe(true);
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
        expect(parsed.capitalLots[0]?.costBasisCents).toBe(-300_000);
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
    expect(sink.capitalLots[0]?.costBasisCents).toBe(-1_000_000);
    expect(sink.structured1099Divs).toHaveLength(1);
    expect(sink.structured1099Divs[0]?.box1aOrdinaryDividendsCents).toBe(25_000);
    expect(sink.structured1099Divs[0]?.box4FedWithheldCents).toBe(3_750);
    expect(sink.structured1099Ints).toHaveLength(1);
    expect(sink.structured1099Ints[0]?.box1InterestCents).toBe(12_050);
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
});
