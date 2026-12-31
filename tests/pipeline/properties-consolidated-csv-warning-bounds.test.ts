import { describe, expect, it } from "vitest";
import { parseCapitalCsv } from "../../src/parsers/broker-csv.js";
import type { IncomeIdentity } from "../../src/parsers/income-identity.js";
import { reconcileStructuredIncome, type StructuredIncomeSink } from "../../src/pipeline/structured-digest.js";
import { importStructuredDocument, type StructuredImportSink } from "../../src/pipeline/structured-import.js";
import { type Form1099Div, Form1099DivSchema, type Form1099Int, Form1099IntSchema } from "../../src/tax/core/schemas.js";
import { runProperty } from "../helpers/property-harness.js";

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

function warningByteLength(warnings: readonly string[]): number {
  return warnings.reduce((sum, message) => sum + Buffer.byteLength(message, "utf8"), 0);
}

describe("consolidated CSV warning truncation, deduplication, and caps", () => {
  it("bounds warning count and total byte size for long unmapped headers across thousands of 1099-DIV rows", () => {
    const longHeaderA = `UNMAPPED_ALPHA_${"A".repeat(32_000)}`;
    const longHeaderB = `UNMAPPED_BETA_${"B".repeat(32_000)}`;
    const rowCount = 3_000;
    const lines = [`1099-DIV,PAYER NAME 1,ORDINARY DIV,${longHeaderA},${longHeaderB}`];
    for (let i = 0; i < rowCount; i++) {
      const mapped = i % 2 === 0 ? "10.00" : "0.00";
      lines.push(`1099-DIV,Broker,${mapped},1.25,2.50`);
    }
    const parsed = parseCapitalCsv(lines.join("\n"), "Broker", "huge-headers.csv");

    expect(parsed.form1099Divs).toHaveLength(rowCount / 2);
    expect(parsed.form1099Divs?.[0]?.box1aOrdinaryDividendsCents).toBe(1000);
    expect(parsed.warnings).toHaveLength(3);
    expect(warningByteLength(parsed.warnings)).toBeLessThan(1_024);

    const expectedLabelA = `${longHeaderA.slice(0, 77)}...`;
    const expectedLabelB = `${longHeaderB.slice(0, 77)}...`;
    expect(expectedLabelA).toHaveLength(80);
    expect(expectedLabelB).toHaveLength(80);
    expect(parsed.warnings[0]).toContain(`"${expectedLabelA}"`);
    expect(parsed.warnings[1]).toContain(`"${expectedLabelB}"`);
    expect(parsed.warnings[2]).toContain(expectedLabelA);
    expect(parsed.warnings[2]).toContain(expectedLabelB);
    for (const warning of parsed.warnings) {
      expect(warning).not.toContain("A".repeat(100));
      expect(warning).not.toContain("B".repeat(100));
    }
  });

  it("caps total warnings per parse with an overflow summary when many distinct warnings occur", () => {
    const lines = ["1099-DIV,PAYER NAME 1,ORDINARY DIV,QUALIFIED DIV"];
    for (let i = 0; i < 350; i++) {
      lines.push(`UNRECOGNIZED_ROW_${i},X`);
    }
    const parsed = parseCapitalCsv(lines.join("\n"), "Broker", "many-warnings.csv");

    expect(parsed.warnings).toHaveLength(200);
    expect(parsed.warnings.at(-1)).toMatch(/^\.\.\. \d+ additional warning\(s\) suppressed$/);
    expect(warningByteLength(parsed.warnings)).toBeLessThan(32_768);
  });

  it("caps importWarnings across multiple structured CSV imports as defense in depth", async () => {
    const sink = emptySink();
    for (let fileIdx = 0; fileIdx < 4; fileIdx++) {
      const lines = ["1099-DIV,PAYER NAME 1,ORDINARY DIV,QUALIFIED DIV"];
      for (let i = 0; i < 250; i++) {
        lines.push(`BAD_${fileIdx}_${i},X`);
      }
      const imported = await importStructuredDocument(
        { filename: `broker-${fileIdx}.csv`, mimeType: "text/csv", content: lines.join("\n") },
        fileIdx,
        sink,
      );
      expect(imported).toBe(true);
    }

    expect(sink.importWarnings).toHaveLength(500);
    expect(sink.importWarnings.at(-1)?.message).toContain("Additional import warnings were omitted");
    for (const warning of sink.importWarnings) {
      expect(warning.message.length).toBeLessThanOrEqual(500);
    }
  });

  it("property: consolidated 1099-DIV/1099-INT warnings stay bounded while warning once per distinct unmapped column", () => {
    runProperty({
      name: "consolidated csv bounded unmapped warnings",
      runs: 25,
      baseSeed: 0xc0_400,
      generate: (rng) => ({
        kind: rng.pick(["DIV", "INT"] as const),
        headerLen: rng.int(85, 400),
        extraCols: rng.int(1, 5),
        rows: rng.int(2, 60),
      }),
      check: ({ kind, headerLen, extraCols, rows }) => {
        const mappedHeader = kind === "DIV" ? "ORDINARY DIV" : "INT INCOME";
        const extraHeaders = Array.from({ length: extraCols }, (_, idx) => `EXTRA_${idx}_${"X".repeat(headerLen)}`);
        const lines = [`1099-${kind},PAYER NAME 1,${mappedHeader},${extraHeaders.join(",")}`];
        for (let i = 0; i < rows; i++) {
          const extras = extraHeaders.map((_, idx) => `${idx + 1}.00`).join(",");
          lines.push(`1099-${kind},Broker,25.00,${extras}`);
        }

        const parsed = parseCapitalCsv(lines.join("\n"), "Broker", "prop.csv");
        const records = kind === "DIV" ? (parsed.form1099Divs ?? []) : (parsed.form1099Ints ?? []);
        expect(records).toHaveLength(rows);
        expect(parsed.warnings).toHaveLength(extraCols);
        for (let idx = 0; idx < extraCols; idx++) {
          const truncated = `${extraHeaders[idx]?.slice(0, 77)}...`;
          expect(parsed.warnings[idx]).toContain(`"${truncated}"`);
          expect(parsed.warnings[idx]?.length).toBeLessThan(200);
        }
      },
    });
  });

  it("property: duplicate 1099-INT and 1099-DIV warnings stay within the shared import warning cap", () => {
    runProperty({
      name: "duplicate structured income warning respects import warning cap",
      runs: 24,
      baseSeed: 0xc5_142,
      generate: (rng) => ({
        kind: rng.pick(["int", "div"] as const),
        repeats: rng.int(1, 4),
        payer: `Payer ${rng.digits(4)}`,
        cents: rng.int(100, 2_000_000),
      }),
      check: ({ kind, repeats, payer, cents }) => {
        for (const prefill of [0, 1, 499, 500]) {
          const sink: StructuredIncomeSink = {
            duplicatesDropped: 0,
            importWarnings: Array.from({ length: prefill }, (_, idx) => ({
              filename: `prior-${idx}.csv`,
              message: `prior parser warning ${idx}`,
            })),
          };
          if (kind === "int") {
            const record = Form1099IntSchema.parse({
              id: "int-base",
              payer,
              box1InterestCents: cents,
              box3UsTreasuryInterestCents: 0,
              box4FedWithheldCents: 0,
              box8TaxExemptInterestCents: 0,
            });
            reconcileStructuredIncome([record], [], "csv", sink, "seed.csv");
            for (let repeat = 0; repeat < repeats; repeat++) {
              reconcileStructuredIncome([{ ...record, id: `${record.id}-duplicate-${repeat}` }], [], "csv", sink, "duplicate.csv");
            }
          } else {
            const record = Form1099DivSchema.parse({
              id: "div-base",
              payer,
              box1aOrdinaryDividendsCents: cents,
              box1bQualifiedDividendsCents: 0,
              box2aCapitalGainDistCents: 0,
              box4FedWithheldCents: 0,
              section199aDividendsCents: 0,
              box7ForeignTaxPaidCents: 0,
              exemptInterestDividendsCents: 0,
              box13SpecifiedPrivateActivityBondInterestCents: 0,
              usTreasuryDividendCents: 0,
            });
            reconcileStructuredIncome([], [record], "csv", sink, "seed.csv");
            for (let repeat = 0; repeat < repeats; repeat++) {
              reconcileStructuredIncome([], [{ ...record, id: `${record.id}-duplicate-${repeat}` }], "csv", sink, "duplicate.csv");
            }
          }
          expect(sink.duplicatesDropped).toBe(repeats);
          expect(sink.importWarnings).toHaveLength(Math.min(prefill + repeats, 500));
          if (prefill === 500) {
            expect(sink.importWarnings.at(-1)?.message).toContain("Additional import warnings were omitted");
          }
        }
      },
    });
  });

  it("property: unsupported consolidated CSV section tags that differ only after truncation each warn once", () => {
    const sharedPrefix = `1099-MISC-${"Q".repeat(67)}`;
    runProperty({
      name: "distinct long unsupported section tags warn separately",
      runs: 20,
      baseSeed: 0xc5_143,
      generate: (rng) => ({ sectionCount: rng.int(2, 6), duplicateIndex: rng.int(0, 7), suffixLength: rng.int(4, 12) }),
      check: ({ sectionCount, duplicateIndex, suffixLength }) => {
        const tags = Array.from({ length: sectionCount }, (_, idx) => {
          const suffix = String.fromCharCode(65 + idx) + "Z".repeat(suffixLength - 1);
          return `${sharedPrefix}${suffix}`;
        });
        const repeatedTag = tags[duplicateIndex % tags.length]!;
        const lines = [
          "1099-DIV,PAYER NAME 1,ORDINARY DIV,QUALIFIED DIV",
          ...[...tags, repeatedTag].map((tag) => `${tag},PAYER NAME 1,ORDINARY DIV`),
        ];
        const parsed = parseCapitalCsv(lines.join("\n"), "Broker", "long-sections.csv");
        expect(parsed.warnings).toHaveLength(sectionCount);
        for (const warning of parsed.warnings) {
          expect(warning).toContain(`unsupported ${sharedPrefix}... section ignored; enter manually if applicable`);
        }
      },
    });
  });

  it("property: padding 1099-DIV and 1099-INT headers up to 512 columns yields identical records, identities, and warnings", () => {
    runProperty({
      name: "wide padded headers match unpadded oracle",
      runs: 24,
      baseSeed: 0xc5_201,
      generate: (rng) => ({
        kind: rng.pick(["DIV", "INT"] as const),
        padCols: rng.int(16, 504),
        rowCount: rng.int(2, 12),
        baseCents: rng.int(100, 900_000),
        taxWithheldCents: rng.int(0, 50_000),
        unmappedCents: rng.int(0, 10_000),
        accountSuffix: rng.digits(4),
        taxYear: rng.pick([2024, 2025] as const),
      }),
      check: ({ kind, padCols, rowCount, baseCents, taxWithheldCents, unmappedCents, accountSuffix, taxYear }) => {
        const baseHeader =
          kind === "DIV"
            ? ["1099-DIV", "PAYER NAME 1", "PAYER NAME 2", "ACCOUNT NUMBER", "TAX YEAR", "ORDINARY DIV", "FED TAX WH", "EXTRA BOX"]
            : ["1099-INT", "PAYER NAME 1", "PAYER NAME 2", "ACCOUNT NUMBER", "TAX YEAR", "INT INCOME", "FED TAX WH", "EXTRA BOX"];
        const paddedHeader = [...baseHeader, ...Array.from({ length: padCols }, (_, idx) => `PAD_COL_${idx}`)];
        const dataRows: string[] = [];
        for (let i = 0; i < rowCount; i++) {
          const primary = ((baseCents + i * 100) / 100).toFixed(2);
          const fedWh = (taxWithheldCents / 100).toFixed(2);
          const extra = unmappedCents > 0 ? (unmappedCents / 100).toFixed(2) : "";
          dataRows.push(`1099-${kind},Acme,Brokerage,XXXX${accountSuffix},${taxYear},${primary},${fedWh},${extra}`);
        }

        const baseIdentities = new WeakMap<Form1099Int | Form1099Div, IncomeIdentity>();
        const paddedIdentities = new WeakMap<Form1099Int | Form1099Div, IncomeIdentity>();
        const baseParsed = parseCapitalCsv([baseHeader.join(","), ...dataRows].join("\n"), "Fallback", "base.csv", {
          incomeIdentities: baseIdentities,
        });
        const paddedParsed = parseCapitalCsv([paddedHeader.join(","), ...dataRows].join("\n"), "Fallback", "padded.csv", {
          incomeIdentities: paddedIdentities,
        });

        expect(paddedParsed.form1099Divs).toEqual(baseParsed.form1099Divs);
        expect(paddedParsed.form1099Ints).toEqual(baseParsed.form1099Ints);
        expect(paddedParsed.warnings).toEqual(baseParsed.warnings);

        const baseRecords = kind === "DIV" ? (baseParsed.form1099Divs ?? []) : (baseParsed.form1099Ints ?? []);
        const paddedRecords = kind === "DIV" ? (paddedParsed.form1099Divs ?? []) : (paddedParsed.form1099Ints ?? []);
        expect(paddedRecords).toHaveLength(rowCount);
        for (let i = 0; i < baseRecords.length; i++) {
          const baseRec = baseRecords[i];
          const paddedRec = paddedRecords[i];
          if (!baseRec || !paddedRec) continue;
          expect(paddedIdentities.get(paddedRec)).toEqual(baseIdentities.get(baseRec));
        }
      },
    });
  });

  it("property: duplicate headers keep first occurrence, aliases keep priority order, and multiple sections rebuild indices", () => {
    runProperty({
      name: "duplicate header first-match, alias precedence, and multi-section index rebuild",
      runs: 24,
      baseSeed: 0xc5_202,
      generate: (rng) => ({
        firstDivCents: rng.int(100, 500_000),
        secondDivCents: rng.int(100, 500_000),
        aliasDivCents: rng.int(100, 500_000),
        rebuiltDivCents: rng.int(100, 500_000),
        firstIntCents: rng.int(100, 500_000),
        secondIntCents: rng.int(100, 500_000),
        aliasIntCents: rng.int(100, 500_000),
        rebuiltIntCents: rng.int(100, 500_000),
      }),
      check: ({
        firstDivCents,
        secondDivCents,
        aliasDivCents,
        rebuiltDivCents,
        firstIntCents,
        secondIntCents,
        aliasIntCents,
        rebuiltIntCents,
      }) => {
        const fmt = (cents: number) => (cents / 100).toFixed(2);
        const lines = [
          "1099-DIV,PAYER NAME 1,TOTAL ORDINARY DIVIDENDS,ORDINARY DIV,ORDINARY DIV,PAYER NAME 1",
          `1099-DIV,Primary Div Payer,${fmt(aliasDivCents)},${fmt(firstDivCents)},${fmt(secondDivCents)},Ignored Div Payer`,
          "1099-DIV,QUALIFIED DIV,ORDINARY DIV,PAYER NAME 1",
          `1099-DIV,0.00,${fmt(rebuiltDivCents)},Second Div Payer`,
          "1099-INT,PAYER NAME 1,INTEREST INCOME,INT INCOME,INT INCOME,PAYER NAME 1",
          `1099-INT,Primary Int Payer,${fmt(aliasIntCents)},${fmt(firstIntCents)},${fmt(secondIntCents)},Ignored Int Payer`,
          "1099-INT,FED TAX WH,INT INCOME,PAYER NAME 1",
          `1099-INT,0.00,${fmt(rebuiltIntCents)},Second Int Payer`,
        ];

        const parsed = parseCapitalCsv(lines.join("\n"), "Fallback", "precedence.csv");
        expect(parsed.form1099Divs).toHaveLength(2);
        expect(parsed.form1099Divs?.[0]?.payer).toBe("Primary Div Payer");
        expect(parsed.form1099Divs?.[0]?.box1aOrdinaryDividendsCents).toBe(firstDivCents);
        expect(parsed.form1099Divs?.[1]?.payer).toBe("Second Div Payer");
        expect(parsed.form1099Divs?.[1]?.box1aOrdinaryDividendsCents).toBe(rebuiltDivCents);

        expect(parsed.form1099Ints).toHaveLength(2);
        expect(parsed.form1099Ints?.[0]?.payer).toBe("Primary Int Payer");
        expect(parsed.form1099Ints?.[0]?.box1InterestCents).toBe(firstIntCents);
        expect(parsed.form1099Ints?.[1]?.payer).toBe("Second Int Payer");
        expect(parsed.form1099Ints?.[1]?.box1InterestCents).toBe(rebuiltIntCents);

        expect(parsed.warnings.some((w) => w.includes('unsupported 1099-DIV column "TOTAL ORDINARY DIVIDENDS"'))).toBe(true);
        expect(parsed.warnings.some((w) => w.includes('unsupported 1099-DIV column "ORDINARY DIV"'))).toBe(true);
        expect(parsed.warnings.some((w) => w.includes('unsupported 1099-INT column "INTEREST INCOME"'))).toBe(true);
        expect(parsed.warnings.some((w) => w.includes('unsupported 1099-INT column "INT INCOME"'))).toBe(true);
      },
    });
  });

  it("property: rows wider than the section header still warn on non-zero trailing cells", () => {
    runProperty({
      name: "trailing cells wider than header emit unmapped column warnings",
      runs: 24,
      baseSeed: 0xc5_203,
      generate: (rng) => ({
        kind: rng.pick(["DIV", "INT"] as const),
        mappedCents: rng.int(100, 100_000),
        trailingCount: rng.int(1, 4),
        trailingCents: rng.int(100, 50_000),
      }),
      check: ({ kind, mappedCents, trailingCount, trailingCents }) => {
        const mappedHeader = kind === "DIV" ? "ORDINARY DIV" : "INT INCOME";
        const trailingValues = Array.from({ length: trailingCount }, (_, idx) => ((trailingCents + idx * 100) / 100).toFixed(2));
        const lines = [
          `1099-${kind},PAYER NAME 1,${mappedHeader},FED TAX WH`,
          `1099-${kind},Broker,${(mappedCents / 100).toFixed(2)},0.00,,${trailingValues.join(",")}`,
        ];

        const parsed = parseCapitalCsv(lines.join("\n"), "Broker", "wider-rows.csv");
        const records = kind === "DIV" ? (parsed.form1099Divs ?? []) : (parsed.form1099Ints ?? []);
        expect(records).toHaveLength(1);
        expect(parsed.warnings).toHaveLength(trailingCount);
        for (let idx = 0; idx < trailingCount; idx++) {
          expect(parsed.warnings[idx]).toContain(`unsupported 1099-${kind} column "column ${6 + idx}"`);
        }
      },
    });
  });

  it("parses wide 512-column sparse 1099-DIV and 1099-INT CSVs across 20,000 rows without quadratic stalls", () => {
    const extraCols = Array.from({ length: 509 }, (_, idx) => `UNMAPPED_${idx}`).join(",");
    const rowCount = 20_000;
    for (const kind of ["DIV", "INT"] as const) {
      const mappedHeader = kind === "DIV" ? "ORDINARY DIV" : "INT INCOME";
      const lines = [`1099-${kind},PAYER NAME 1,${mappedHeader},${extraCols}`];
      for (let i = 0; i < rowCount; i++) {
        lines.push(`1099-${kind},Broker,10.00,`);
      }
      const parsed = parseCapitalCsv(lines.join("\n"), "Broker", `wide-sparse-${kind.toLowerCase()}.csv`);
      const records = kind === "DIV" ? (parsed.form1099Divs ?? []) : (parsed.form1099Ints ?? []);
      expect(records).toHaveLength(rowCount);
      expect(parsed.warnings).toEqual([]);
    }
  });
});
