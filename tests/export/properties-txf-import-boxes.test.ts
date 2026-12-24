import { describe, expect, it } from "vitest";
import { validateBrokerTxf } from "../../src/parsers/broker-export-validate.js";
import { parseTxf } from "../../src/parsers/txf.js";
import { ingestDocuments } from "../../src/pipeline/ingest.js";
import { txfFile, txfRecord } from "../helpers/import-fixtures.js";
import { dollarText, runProperty } from "../helpers/property-harness.js";

describe("TXF v042 extended 1099-INT/DIV boxes and dropped taxable code warnings", () => {
  it("maps N641, N290, N647, N645, and N644 into 1099-INT and 1099-DIV fields with positive foreign tax cents", () => {
    const items = [
      txfRecord(287, ["$100.00", "PBroker Bank"], "S"),
      txfRecord(641, ["$-12.34", "PBroker Bank"], "S"),
      txfRecord(641, ["$($1.66)", "PBroker Bank"], "D"),
      txfRecord(290, ["$15.25", "PBroker Bank"], "S"),
      txfRecord(286, ["$250.00", "PBroker Fund"], "S"),
      txfRecord(647, ["$45.67", "PBroker Fund"], "S"),
      txfRecord(645, ["$18.90", "PBroker Fund"], "S"),
      txfRecord(644, ["$7.25", "PBroker Fund"], "S"),
    ];
    const result = parseTxf(txfFile(items));
    expect(result.warnings).toEqual([]);
    expect(result.form1099Ints).toMatchObject([
      { payer: "Broker Bank", box1InterestCents: 10000, box6ForeignTaxPaidCents: 1234, box9PrivateActivityBondInterestCents: 1525 },
    ]);
    expect(result.form1099Divs).toMatchObject([
      {
        payer: "Broker Fund",
        box1aOrdinaryDividendsCents: 25000,
        box2bUnrecap1250GainCents: 1890,
        box2dCollectiblesGainCents: 725,
        box3NondividendDistributionsCents: 4567,
      },
    ]);

    const positiveForeignTax = parseTxf(txfFile([txfRecord(641, ["$8.50", "PForeign Bank"], "S")]));
    expect(positiveForeignTax.warnings).toEqual([]);
    expect(positiveForeignTax.form1099Ints).toMatchObject([{ payer: "Foreign Bank", box1InterestCents: 0, box6ForeignTaxPaidCents: 850 }]);
  });

  it("warns on unsupported taxable TXF v042 codes (W-2, 1099-R, 1099-G, 1099-MISC, Schedule C/E, N480) and surfaces them in ingestDocuments and validateBrokerTxf", async () => {
    const txf = txfFile([
      txfRecord(460, ["$50000.00", "PAcme Corp"], "S"),
      txfRecord(480, ["$-725.00", "PAcme Corp"], "S"),
      txfRecord(475, ["$12000.00", "PRetirement Trust"], "S"),
      txfRecord(529, ["$-1200.00", "PRetirement Trust"], "S"),
      txfRecord(293, ["$8000.00", "PSchedule C"], "S"),
      txfRecord(326, ["$15000.00", "PSchedule E"], "S"),
      txfRecord(555, ["$3000.00", "PMisc Payer"], "S"),
      txfRecord(260, ["$400.00", "PState Tax Refund"], "S"),
      txfRecord(674, ["$125.00", "PMisc Substitute"], "S"),
    ]);
    const parsed = parseTxf(txf);
    expect(parsed.form1099Ints).toEqual([]);
    expect(parsed.form1099Divs).toEqual([]);
    expect(parsed.warnings).toEqual([
      "TXF record 1 (N460): unsupported reference code",
      "TXF record 2 (N480): unsupported reference code",
      "TXF record 3 (N475): unsupported reference code",
      "TXF record 4 (N529): unsupported reference code",
      "TXF record 5 (N293): unsupported reference code",
      "TXF record 6 (N326): unsupported reference code",
      "TXF record 7 (N555): unsupported reference code",
      "TXF record 8 (N260): unsupported reference code",
      "TXF record 9 (N674): unsupported reference code",
    ]);

    const validation = validateBrokerTxf(txf, "schwab");
    expect(validation.warnings).toEqual(parsed.warnings);

    const ingested = await ingestDocuments(
      [{ filename: "full-return.txf", mimeType: "application/x-txf", content: txf }],
      "full-return",
      2025,
      { decisionsConfig: { apiKey: "" }, extractorConfig: { apiKey: "" } },
    );
    expect(ingested.importWarnings).toEqual(parsed.warnings.map((message) => ({ filename: "full-return.txf", message })));
  });

  it("property: default parseTxf maps N641/N290/N647/N645/N644 to non-negative cents and warns on every dropped taxable TXF v042 code", () => {
    const droppedTaxableCodes = [
      460, 461, 462, 480, 506, 475, 476, 529, 555, 558, 561, 273, 283, 293, 302, 326, 334, 448, 479, 260, 266, 285, 636, 640, 643, 674,
    ] as const;

    runProperty({
      name: "TXF extended 1099 boxes and dropped taxable code warnings",
      runs: 100,
      baseSeed: 0x4213_0001,
      generate: (rng) => ({
        intForeignTax: rng.cents(1, 5_000),
        foreignTaxFormat: rng.pick(["positive", "negative", "parens"] as const),
        intPab: rng.cents(1, 10_000),
        nondividend: rng.cents(1, 10_000),
        unrecap1250: rng.cents(1, 10_000),
        collectibles28: rng.cents(1, 10_000),
        dropped: Array.from({ length: rng.int(1, 5) }, () => ({ code: rng.pick(droppedTaxableCodes), amount: rng.cents(1, 50_000) })),
      }),
      check: ({ intForeignTax, foreignTaxFormat, intPab, nondividend, unrecap1250, collectibles28, dropped }) => {
        const formattedForeignTax =
          foreignTaxFormat === "negative"
            ? `$-${dollarText(intForeignTax, false)}`
            : foreignTaxFormat === "parens"
              ? `$($${dollarText(intForeignTax, false)})`
              : `$${dollarText(intForeignTax, false)}`;
        const records = [
          txfRecord(641, [formattedForeignTax, "PGlobal Bank"], "S"),
          txfRecord(290, [`$${dollarText(intPab, false)}`, "PGlobal Bank"], "S"),
          txfRecord(647, [`$${dollarText(nondividend, false)}`, "PGlobal Fund"], "S"),
          txfRecord(645, [`$${dollarText(unrecap1250, false)}`, "PGlobal Fund"], "S"),
          txfRecord(644, [`$${dollarText(collectibles28, false)}`, "PGlobal Fund"], "S"),
          ...dropped.map(({ code, amount }) => txfRecord(code, [`$${dollarText(amount, false)}`, "PExternal Return"], "S")),
        ];
        const parsed = parseTxf(txfFile(records));
        expect(parsed.form1099Ints).toMatchObject([
          {
            payer: "Global Bank",
            box1InterestCents: 0,
            box6ForeignTaxPaidCents: intForeignTax,
            box9PrivateActivityBondInterestCents: intPab,
          },
        ]);
        expect(parsed.form1099Divs).toMatchObject([
          {
            payer: "Global Fund",
            box1aOrdinaryDividendsCents: 0,
            box2bUnrecap1250GainCents: unrecap1250,
            box2dCollectiblesGainCents: collectibles28,
            box3NondividendDistributionsCents: nondividend,
          },
        ]);
        expect(parsed.warnings).toEqual(dropped.map(({ code }, index) => `TXF record ${6 + index} (N${code}): unsupported reference code`));
      },
    });
  });

  it("property: preserves N490 and N491 state tax review warnings after an exhausted unsupported-code warning quota", () => {
    runProperty({
      name: "TXF state tax review warnings survive warning quota exhaustion",
      runs: 30,
      baseSeed: 0x4213_0002,
      generate: (rng) => ({ unsupportedCount: rng.int(200, 240), taxableCents: rng.cents(1, 25_000), exemptCents: rng.cents(1, 25_000) }),
      check: ({ unsupportedCount, taxableCents, exemptCents }) => {
        const records = [
          ...Array.from({ length: unsupportedCount }, (_, index) => txfRecord(999, [`$1.00`, `PUnsupported${index}`], "S")),
          txfRecord(490, [`$${dollarText(taxableCents, false)}`, "PState Bank"], "S"),
          txfRecord(491, [`$${dollarText(exemptCents, false)}`, "PState Bank"], "S"),
        ];
        const parsed = parseTxf(txfFile(records));
        expect(parsed.form1099Ints).toMatchObject([
          { payer: "State Bank", box1InterestCents: taxableCents, box8TaxExemptInterestCents: exemptCents },
        ]);
        expect(parsed.warnings).toContain(
          `TXF record ${unsupportedCount + 1} (N490): federal taxable interest with a state exemption requires review`,
        );
        expect(parsed.warnings).toContain(
          `TXF record ${unsupportedCount + 2} (N491): federally tax-exempt interest with state taxability requires review`,
        );
        expect(parsed.warnings.length).toBeLessThanOrEqual(201);
        if (unsupportedCount > 200) {
          expect(parsed.warnings.some((warning) => warning.includes("additional warnings omitted"))).toBe(true);
        }
      },
    });
  });
});
