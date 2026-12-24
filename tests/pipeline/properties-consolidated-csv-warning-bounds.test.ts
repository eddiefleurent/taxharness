import { describe, expect, it } from "vitest";
import { parseCapitalCsv } from "../../src/parsers/broker-csv.js";
import { reconcileStructuredIncome, type StructuredIncomeSink } from "../../src/pipeline/structured-digest.js";
import { importStructuredDocument, type StructuredImportSink } from "../../src/pipeline/structured-import.js";
import { Form1099DivSchema, Form1099IntSchema } from "../../src/tax/core/schemas.js";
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
});
