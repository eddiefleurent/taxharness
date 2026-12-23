import { describe, expect, it } from "vitest";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";

const aaplLot = {
  broker: "Synthetic Broker",
  source: "1099-b",
  term: "short",
  covered: true,
  description: "10 sh AAPL",
  symbol: "AAPL",
  quantity: 10,
  dateAcquired: "2025-01-10",
  dateSold: "2025-06-15",
  proceedsCents: 200_000,
  costBasisCents: 150_000,
};

const nativeSummary = {
  payerOrEmployerName: "Synthetic Broker",
  form8949Box: "A",
  term: "short",
  covered: true,
  proceeds: "2000.00",
  basis: "1500.00",
};

const nativeLot = {
  payerOrEmployerName: "Synthetic Broker",
  description: "10 sh AAPL",
  term: "short",
  covered: true,
  dateAcquired: "2025-01-10",
  dateSold: "2025-06-15",
  quantity: "10",
  proceeds: "2000.00",
  basis: "1500.00",
};

async function submit(args: Record<string, unknown>) {
  const result = await dispatchLocalSubmitExtraction({ taxYear: 2025, ...args });
  expect(result.isError).toBeUndefined();
  return JSON.parse(result.content[0]?.text ?? "{}");
}

describe("cross-document capital lot merging", () => {
  it("retains matching lots without accountId across two distinct sourcePath documents with an ambiguity warning", async () => {
    const result = await submit({
      documents: [
        { sourcePath: "/tmp/acct-a.pdf", capitalLots: [aaplLot] },
        { sourcePath: "/tmp/acct-b.pdf", capitalLots: [aaplLot] },
      ],
    });
    expect(result.draft.capitalLots).toHaveLength(2);
    expect(result.appliedCount).toBe(2);
    expect(result.deduplicatedCount).toBe(0);
    expect(result.documents.map((doc: { status: string }) => doc.status)).toEqual(["applied", "applied"]);
    expect(result.warnings).toEqual([expect.objectContaining({ code: "ambiguous_duplicate_lot", pageNumber: 2 })]);
    expect(result.draft.capitalLots[0].id).toMatch(/^doc:[0-9a-f]{16}:local-/);
    expect(result.draft.capitalLots[1].id).toMatch(/^doc:[0-9a-f]{16}:local-/);
    expect(result.draft.capitalLots[0].id.slice(0, 20)).not.toBe(result.draft.capitalLots[1].id.slice(0, 20));
  });

  it("retains matching lots across two unkeyed pages without sourcePath or documentId with an ambiguity warning", async () => {
    const result = await submit({ documents: [{ capitalLots: [aaplLot] }, { capitalLots: [aaplLot] }] });
    expect(result.draft.capitalLots).toHaveLength(2);
    expect(result.appliedCount).toBe(2);
    expect(result.deduplicatedCount).toBe(0);
    expect(result.documents.map((doc: { status: string }) => doc.status)).toEqual(["applied", "applied"]);
    expect(result.warnings).toEqual([expect.objectContaining({ code: "ambiguous_duplicate_lot", pageNumber: 2, pathDigest: null })]);
  });

  it("retains a matching lot on sequential submission of a second sourcePath without duplicate cross-format warnings", async () => {
    const first = await submit({ documents: [{ sourcePath: "/tmp/acct-a.pdf", capitalLots: [aaplLot] }] });
    expect(first.draft.capitalLots).toHaveLength(1);
    expect(first.warnings).toEqual([]);

    const second = await submit({ draft: first.draft, documents: [{ sourcePath: "/tmp/acct-b.pdf", capitalLots: [aaplLot] }] });
    expect(second.draft.capitalLots).toHaveLength(2);
    expect(second.appliedCount).toBe(1);
    expect(second.deduplicatedCount).toBe(0);
    expect(second.documents.map((doc: { status: string }) => doc.status)).toEqual(["applied"]);
    expect(second.warnings.map((warning: { code: string }) => warning.code)).toEqual(["ambiguous_duplicate_lot"]);
  });

  it("treats legacy existing draft lots without provenance prefix as unknown and retains new document lots with one warning", async () => {
    const legacyDraft = { taxYear: 2025, filingStatus: "single", state: "NC", capitalLots: [{ ...aaplLot, id: "legacy-lot-1" }] };
    const result = await submit({ draft: legacyDraft, documents: [{ sourcePath: "/tmp/acct-b.pdf", capitalLots: [aaplLot] }] });
    expect(result.draft.capitalLots).toHaveLength(2);
    expect(result.appliedCount).toBe(1);
    expect(result.deduplicatedCount).toBe(0);
    expect(result.documents.map((doc: { status: string }) => doc.status)).toEqual(["applied"]);
    expect(result.warnings.map((warning: { code: string }) => warning.code)).toEqual(["ambiguous_duplicate_lot"]);
  });

  it("retains matching lots with masked accountId across distinct documents and explains the masked identifier", async () => {
    const maskedLot = { ...aaplLot, accountId: "****1234" };
    const result = await submit({
      documents: [
        { sourcePath: "/tmp/acct-a.pdf", capitalLots: [maskedLot] },
        { sourcePath: "/tmp/acct-b.pdf", capitalLots: [maskedLot] },
      ],
    });
    expect(result.draft.capitalLots).toHaveLength(2);
    expect(result.appliedCount).toBe(2);
    expect(result.deduplicatedCount).toBe(0);
    expect(result.documents.map((doc: { status: string }) => doc.status)).toEqual(["applied", "applied"]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0].code).toBe("ambiguous_duplicate_lot");
    expect(result.warnings[0].message).toContain("masked account identifier");
  });

  it("deduplicates matching lots with a verified accountId across distinct documents and emits a duplicate warning", async () => {
    const verifiedLot = { ...aaplLot, accountId: "ACCT-98765432" };
    const result = await submit({
      documents: [
        { sourcePath: "/tmp/acct-a.pdf", capitalLots: [verifiedLot] },
        { sourcePath: "/tmp/acct-b.pdf", capitalLots: [verifiedLot] },
      ],
    });
    expect(result.draft.capitalLots).toHaveLength(1);
    expect(result.appliedCount).toBe(1);
    expect(result.deduplicatedCount).toBe(1);
    expect(result.documents.map((doc: { status: string }) => doc.status)).toEqual(["applied", "duplicate"]);
    expect(result.warnings).toEqual([expect.objectContaining({ code: "duplicate_lot", pageNumber: 2 })]);
  });

  it("keeps exact resubmission of the same documentId idempotent without warnings for engine and native lots", async () => {
    const engineDocs = [{ documentId: "stmt-1", capitalLots: [aaplLot, aaplLot] }];
    const firstEngine = await submit({ documents: engineDocs });
    expect(firstEngine.draft.capitalLots).toHaveLength(2);
    expect(firstEngine.warnings).toEqual([]);

    const replayEngine = await submit({ draft: firstEngine.draft, documents: engineDocs });
    expect(replayEngine.draft.capitalLots).toHaveLength(2);
    expect(replayEngine.appliedCount).toBe(0);
    expect(replayEngine.deduplicatedCount).toBe(2);
    expect(replayEngine.documents.map((doc: { status: string }) => doc.status)).toEqual(["duplicate"]);
    expect(replayEngine.warnings).toEqual([]);

    const nativeDocs = [
      { documentId: "native-stmt-1", form1099BSummaries: [nativeSummary] },
      { documentId: "native-stmt-1", capitalLots: [nativeLot] },
    ];
    const firstNative = await submit({ documents: nativeDocs });
    expect(firstNative.draft.capitalLots).toHaveLength(1);
    expect(firstNative.draft.capitalLots[0].id).toMatch(/^doc:[0-9a-f]{16}:native-sale-/);

    const replayNative = await submit({ draft: firstNative.draft, documents: nativeDocs });
    expect(replayNative.draft.capitalLots).toHaveLength(1);
    expect(replayNative.appliedCount).toBe(0);
    expect(replayNative.deduplicatedCount).toBe(1);
    expect(replayNative.warnings).toEqual([]);
  });

  it("leaves explicit caller-provided lot IDs unchanged", async () => {
    const result = await submit({
      documents: [{ sourcePath: "/tmp/acct-a.pdf", capitalLots: [{ ...aaplLot, id: "custom-caller-id-42" }] }],
    });
    expect(result.draft.capitalLots).toHaveLength(1);
    expect(result.draft.capitalLots[0].id).toBe("custom-caller-id-42");
  });
});
