import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { previewBrokerImport } from "../../src/pipeline/broker-import-preview.js";
import { ingestDocuments } from "../../src/pipeline/ingest.js";
import { calculateReturnAsync } from "../../src/ui/shared/cold-load.js";
import { runLocalDeterministicIngest } from "../../src/ui/upload/local-ingest.js";
import { txfRecord } from "../helpers/import-fixtures.js";

const OFFLINE_CONFIG = { decisionsConfig: { apiKey: "" }, extractorConfig: { apiKey: "" } };
const LOCAL_OPTIONS = {
  taxYear: 2025 as const,
  filingStatus: "single" as const,
  state: "NC" as const,
  roundingMode: "wholeDollar" as const,
};

function makeTxf(records: readonly string[], exporter?: string): string {
  const header = exporter === undefined ? ["V042", "D12/31/2025", "^"] : ["V042", `A${exporter}`, "D12/31/2025", "^"];
  return [...header, ...records, ""].join("\n");
}

const SHARED_AAPL = txfRecord(321, ["PAAPL", "D01/10/2025", "D06/15/2025", "$1500.00", "$2000.00"]);
const ACCT_A_MSFT = txfRecord(321, ["PMSFT", "D02/01/2025", "D07/01/2025", "$1000.00", "$1200.00"]);
const ACCT_B_NVDA = txfRecord(321, ["PNVDA", "D03/01/2025", "D08/01/2025", "$2200.00", "$3000.00"]);
const SHARED_INT = txfRecord(287, ["PFidelity", "$250.00"]);
const SHARED_DIV = txfRecord(286, ["PFidelity", "$500.00"]);

describe("TXF digest deduplication and unverified cross-file retention", () => {
  it("keeps distinct N490 income classifications across reference profiles in either order", async () => {
    await fc.assert(
      fc.asyncProperty(fc.boolean(), fc.integer({ min: 1, max: 9999 }), async (reverse, dollars) => {
        const content = makeTxf([txfRecord(490, ["PFidelity", `$${dollars}.00`])], "Fidelity");
        const standard = { filename: "standard.txf", mimeType: "application/x-txf" as const, content };
        const alternate = { ...standard, filename: "alternate.txf", txfReferenceProfile: "alternate-brokerage" as const };
        const docs = reverse ? [alternate, standard] : [standard, alternate];
        const result = await ingestDocuments(docs, "profile-order", 2025, OFFLINE_CONFIG);
        expect(result.duplicatesDropped).toBe(0);
        expect(result.taxInput.form1099Ints?.map((form) => form.box1InterestCents)).toEqual([dollars * 100]);
        expect(result.taxInput.form1099Divs?.map((form) => form.box2aCapitalGainDistCents)).toEqual([dollars * 100]);
      }),
      { numRuns: 12 },
    );
  });

  it("retains matching lots, 1099-INT, and 1099-DIV across non-identical Fidelity TXF files with explicit unverified-account warnings", async () => {
    const fileA = makeTxf([SHARED_AAPL, ACCT_A_MSFT, SHARED_INT, SHARED_DIV], "Fidelity");
    const fileB = makeTxf([SHARED_AAPL, ACCT_B_NVDA, SHARED_INT, SHARED_DIV], "Fidelity");

    const result = await ingestDocuments(
      [
        { filename: "fidelity-individual.txf", mimeType: "application/x-txf", content: fileA, brokerHint: "Fidelity" },
        { filename: "fidelity-joint.txf", mimeType: "application/x-txf", content: fileB, brokerHint: "Fidelity" },
      ],
      "txf-multi-account",
      2025,
      OFFLINE_CONFIG,
    );

    expect(result.taxInput.capitalLots).toHaveLength(4);
    expect(result.taxInput.form1099Ints).toHaveLength(2);
    expect(result.taxInput.form1099Divs).toHaveLength(2);
    expect(result.duplicatesDropped).toBe(0);
    const warnings = result.importWarnings.filter((w) => /lack verified account identifiers/i.test(w.message));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.filename).toBe("fidelity-joint.txf");
    expect(warnings[0]?.message).toContain("3 record(s)");
    expect(warnings[0]?.message).toContain("1 capital lot(s)");
    expect(warnings[0]?.message).toContain("1 1099-INT record(s)");
    expect(warnings[0]?.message).toContain("1 1099-DIV record(s)");
  });

  it("drops byte-identical Fidelity TXF re-uploads across brokerHint, filename, and exporter header with a digest warning", async () => {
    const content = makeTxf([SHARED_AAPL, SHARED_INT, SHARED_DIV], "Fidelity Investments");

    const cases = [
      {
        label: "brokerHint",
        docs: [
          { filename: "upload-1.txf", mimeType: "application/x-txf" as const, content, brokerHint: "Fidelity" },
          { filename: "upload-2.txf", mimeType: "application/x-txf" as const, content, brokerHint: "Fidelity" },
        ],
      },
      {
        label: "filename",
        docs: [
          { filename: "fidelity-a.txf", mimeType: "application/x-txf" as const, content: makeTxf([SHARED_AAPL, SHARED_INT, SHARED_DIV]) },
          { filename: "fidelity-b.txf", mimeType: "application/x-txf" as const, content: makeTxf([SHARED_AAPL, SHARED_INT, SHARED_DIV]) },
        ],
      },
      {
        label: "exporter-header",
        docs: [
          { filename: "export-1.txf", mimeType: "application/x-txf" as const, content },
          { filename: "export-2.txf", mimeType: "application/x-txf" as const, content },
        ],
      },
    ];

    for (const item of cases) {
      const result = await ingestDocuments(item.docs, `txf-identical-${item.label}`, 2025, OFFLINE_CONFIG);
      expect(result.taxInput.capitalLots).toHaveLength(1);
      expect(result.taxInput.form1099Ints).toHaveLength(1);
      expect(result.taxInput.form1099Divs).toHaveLength(1);
      expect(result.duplicatesDropped).toBe(3);
      expect(result.importWarnings).toHaveLength(1);
      expect(result.importWarnings[0]?.filename).toBe(item.docs[1]?.filename);
      expect(result.importWarnings[0]?.message).toMatch(/3 record\(s\).*identical content and were dropped/);
    }
  });

  it("retains byte-identical TXF files with distinct or unverified brokerage identities and emits digest warnings", async () => {
    const namedContent = makeTxf([SHARED_AAPL, SHARED_INT, SHARED_DIV], "Fidelity");
    const distinctResult = await ingestDocuments(
      [
        { filename: "export-1.txf", mimeType: "application/x-txf", content: namedContent, brokerHint: "Fidelity" },
        { filename: "export-2.txf", mimeType: "application/x-txf", content: namedContent, brokerHint: "Schwab" },
      ],
      "txf-distinct-broker",
      2025,
      OFFLINE_CONFIG,
    );
    expect(distinctResult.taxInput.capitalLots).toHaveLength(2);
    expect(distinctResult.taxInput.form1099Ints).toHaveLength(2);
    expect(distinctResult.taxInput.form1099Divs).toHaveLength(2);
    expect(distinctResult.duplicatesDropped).toBe(0);
    expect(distinctResult.importWarnings).toHaveLength(1);
    expect(distinctResult.importWarnings[0]?.message).toMatch(/different broker name/i);

    for (const unverifiedContent of [
      makeTxf([SHARED_AAPL, SHARED_INT, SHARED_DIV]),
      makeTxf([SHARED_AAPL, SHARED_INT, SHARED_DIV], "Brokerage"),
    ]) {
      const unverifiedResult = await ingestDocuments(
        [
          { filename: "export-1.txf", mimeType: "application/x-txf", content: unverifiedContent },
          { filename: "export-2.txf", mimeType: "application/x-txf", content: unverifiedContent },
        ],
        "txf-unverified-broker",
        2025,
        OFFLINE_CONFIG,
      );
      expect(unverifiedResult.taxInput.capitalLots).toHaveLength(2);
      expect(unverifiedResult.taxInput.form1099Ints).toHaveLength(2);
      expect(unverifiedResult.taxInput.form1099Divs).toHaveLength(2);
      expect(unverifiedResult.duplicatesDropped).toBe(0);
      expect(unverifiedResult.importWarnings).toHaveLength(1);
      expect(unverifiedResult.importWarnings[0]?.message).toMatch(/without a matching established broker identity/i);
    }
  });

  it("does not emit cross-file warnings for intra-file duplicates in a single TXF file", async () => {
    const singleFile = makeTxf([SHARED_AAPL, SHARED_AAPL, SHARED_INT, SHARED_DIV], "Fidelity");
    const result = await ingestDocuments(
      [{ filename: "single.txf", mimeType: "application/x-txf", content: singleFile, brokerHint: "Fidelity" }],
      "txf-single-intra",
      2025,
      OFFLINE_CONFIG,
    );
    expect(result.taxInput.capitalLots).toHaveLength(2);
    expect(result.taxInput.form1099Ints).toHaveLength(1);
    expect(result.taxInput.form1099Divs).toHaveLength(1);
    expect(result.duplicatesDropped).toBe(0);
    expect(result.importWarnings).toEqual([]);
  });

  it("matches behavior across previewBrokerImport and runLocalDeterministicIngest", async () => {
    const encoder = new TextEncoder();
    const fileA = makeTxf([SHARED_AAPL, ACCT_A_MSFT, SHARED_INT, SHARED_DIV], "Fidelity");
    const fileB = makeTxf([SHARED_AAPL, ACCT_B_NVDA, SHARED_INT, SHARED_DIV], "Fidelity");

    const previewMulti = await previewBrokerImport(
      [
        { name: "fidelity-a.txf", bytes: encoder.encode(fileA) },
        { name: "fidelity-b.txf", bytes: encoder.encode(fileB) },
      ],
      { taxYear: 2025, filingStatus: "single" },
      (draft) => calculateReturnAsync({ ...draft, taxYear: 2025, filingStatus: "single" }),
    );
    expect(previewMulti.rows).toHaveLength(4);
    expect(previewMulti.otherRecordCount).toBe(4);
    expect(previewMulti.warnings.some((w) => /lack verified account identifiers/i.test(w))).toBe(true);

    const previewIdentical = await previewBrokerImport(
      [
        { name: "fidelity-1.txf", bytes: encoder.encode(fileA) },
        { name: "fidelity-2.txf", bytes: encoder.encode(fileA) },
      ],
      { taxYear: 2025, filingStatus: "single" },
      (draft) => calculateReturnAsync({ ...draft, taxYear: 2025, filingStatus: "single" }),
    );
    expect(previewIdentical.rows).toHaveLength(2);
    expect(previewIdentical.otherRecordCount).toBe(2);
    expect(previewIdentical.warnings.some((w) => /identical content and were dropped/i.test(w))).toBe(true);

    const localMulti = await runLocalDeterministicIngest(
      [
        new File([fileA], "fidelity-a.txf", { type: "application/x-txf" }),
        new File([fileB], "fidelity-b.txf", { type: "application/x-txf" }),
      ],
      LOCAL_OPTIONS,
    );
    expect(localMulti.kind).toBe("local");
    if (localMulti.kind === "local") {
      expect(localMulti.data.taxInput.capitalLots).toHaveLength(4);
      expect(localMulti.data.taxInput.form1099Ints).toHaveLength(2);
      expect(localMulti.data.taxInput.form1099Divs).toHaveLength(2);
      expect(localMulti.data.importWarnings.some((w) => /lack verified account identifiers/i.test(w.message))).toBe(true);
    }

    const localIdentical = await runLocalDeterministicIngest(
      [
        new File([fileA], "fidelity-1.txf", { type: "application/x-txf" }),
        new File([fileA], "fidelity-2.txf", { type: "application/x-txf" }),
      ],
      LOCAL_OPTIONS,
    );
    expect(localIdentical.kind).toBe("local");
    if (localIdentical.kind === "local") {
      expect(localIdentical.data.taxInput.capitalLots).toHaveLength(2);
      expect(localIdentical.data.taxInput.form1099Ints).toHaveLength(1);
      expect(localIdentical.data.taxInput.form1099Divs).toHaveLength(1);
      expect(localIdentical.data.importWarnings.some((w) => /identical content and were dropped/i.test(w.message))).toBe(true);
    }
  });

  it("property: non-identical TXF pairs retain every record and warn iff records overlap; identical established pairs drop with warning", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: 2 }),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        async (sharedLots, shareInt, shareDiv, identical) => {
          const sharedRecords = [
            ...Array.from({ length: sharedLots }, () => SHARED_AAPL),
            ...(shareInt ? [SHARED_INT] : []),
            ...(shareDiv ? [SHARED_DIV] : []),
          ];
          const recordsA = [...sharedRecords, ACCT_A_MSFT];
          const recordsB = identical ? recordsA : [...sharedRecords, ACCT_B_NVDA];
          const contentA = makeTxf(recordsA, "Fidelity");
          const contentB = makeTxf(recordsB, "Fidelity");

          const result = await ingestDocuments(
            [
              { filename: "acct-1.txf", mimeType: "application/x-txf", content: contentA },
              { filename: "acct-2.txf", mimeType: "application/x-txf", content: contentB },
            ],
            "prop-txf",
            2025,
            OFFLINE_CONFIG,
          );

          const expectedPerFileLots = sharedLots + 1;
          const expectedPerFileInts = shareInt ? 1 : 0;
          const expectedPerFileDivs = shareDiv ? 1 : 0;
          const expectedPerFileTotal = expectedPerFileLots + expectedPerFileInts + expectedPerFileDivs;

          if (identical) {
            expect(result.taxInput.capitalLots).toHaveLength(expectedPerFileLots);
            expect(result.taxInput.form1099Ints).toHaveLength(expectedPerFileInts);
            expect(result.taxInput.form1099Divs).toHaveLength(expectedPerFileDivs);
            expect(result.duplicatesDropped).toBe(expectedPerFileTotal);
            expect(result.importWarnings.some((w) => /identical content and were dropped/i.test(w.message))).toBe(true);
          } else {
            expect(result.taxInput.capitalLots).toHaveLength(2 * expectedPerFileLots);
            expect(result.taxInput.form1099Ints).toHaveLength(2 * expectedPerFileInts);
            expect(result.taxInput.form1099Divs).toHaveLength(2 * expectedPerFileDivs);
            expect(result.duplicatesDropped).toBe(0);
            const sharedCount = sharedLots + (shareInt ? 1 : 0) + (shareDiv ? 1 : 0);
            const matchWarnings = result.importWarnings.filter((w) => /lack verified account identifiers/i.test(w.message));
            expect(matchWarnings).toHaveLength(sharedCount > 0 ? 1 : 0);
            if (sharedCount > 0) expect(matchWarnings[0]?.message).toContain(`${sharedCount} record(s)`);
          }
        },
      ),
      { numRuns: 24 },
    );
  });
});
