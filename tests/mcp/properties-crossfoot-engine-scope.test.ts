import { describe, expect, it } from "vitest";
import { EXTRACTION_RECORDS_GUIDE_URI, readMcpResource } from "../../src/mcp/core/resources.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { SeededRng } from "../helpers/property-harness.js";

const lot = {
  broker: "Synthetic Broker",
  source: "1099-b",
  term: "short",
  description: "Synthetic",
  proceedsCents: 10000,
  costBasisCents: 8000,
};

async function submit(total: string | undefined, metadata: object, box = "B") {
  const documents = [
    ...(total
      ? [
          {
            documentId: "one",
            pageNumber: 1,
            form1099BSummaries: [{ payerOrEmployerName: lot.broker, form8949Box: box, term: "short", proceeds: total, basis: "80" }],
          },
        ]
      : []),
    { documentId: "one", pageNumber: 2, capitalLots: [{ ...lot, ...metadata }] },
  ];
  const result = await dispatchLocalSubmitExtraction({ documents, taxYear: 2025 });
  expect(result.isError).toBeUndefined();
  return JSON.parse(result.content[0]!.text);
}

describe("submitted engine lot scope evidence", () => {
  it("uses unknown covered metadata as unknown and binds a uniquely conserved explicit category", async () => {
    const clean = await submit("100", {});
    expect(clean.needs_review).toEqual([]);
    expect(clean.draft.capitalLots).toHaveLength(1);
    expect(clean.draft.capitalLots[0].covered).toBe(false);
    const mismatch = await submit("110", {});
    expect(mismatch.draft.capitalLots.map((row: { proceedsCents: number }) => row.proceedsCents)).toEqual([10000]);
    expect(mismatch.needs_review.map((row: { pageNumber: number }) => row.pageNumber)).toEqual([1, 2]);
    const explicit = await submit("110", { covered: true });
    expect(explicit.needs_review).toEqual([]);
    expect(explicit.draft.capitalLots).toHaveLength(2);
  });

  it("preserves reporting evidence and does not invent it when it is omitted", async () => {
    const unknown = await submit("100", { covered: false }, "C");
    expect(unknown.needs_review).toEqual([]);
    expect(unknown.draft.capitalLots[0]).toMatchObject({ covered: false, reportedOn1099B: false });
    const reported = await submit("110", { reportedOn1099B: true }, "C");
    expect(reported.draft.capitalLots).toHaveLength(2);
    expect(reported.draft.capitalLots.some((row: { reportedOn1099B?: boolean }) => row.reportedOn1099B === true)).toBe(true);
    const standalone = await submit(undefined, {});
    expect(standalone.draft.capitalLots).toHaveLength(1);
    expect(standalone.needs_review).toContainEqual(expect.objectContaining({ pageNumber: 2, code: "box_total_mismatch" }));
  });

  it("property: standalone 1099-B lots without summaries explain missing Form 8949 category fields instead of blaming a summary", async () => {
    const rng = new SeededRng(0x1099b001);
    for (let trial = 0; trial < 20; trial++) {
      const proceedsCents = rng.cents(100, 50_000);
      const costBasisCents = rng.cents(100, 50_000);
      const term = rng.pick(["short", "long"] as const);
      const unresolvedVariant = rng.pick([{}, { covered: false }] as const);
      const resolvedVariant = rng.pick([
        { covered: true },
        { covered: false, reportedOn1099B: true },
        { covered: false, reportedOn1099B: false },
        { form8949Box: term === "short" ? "A" : "D" },
        { form8949Box: term === "short" ? "B" : "E" },
        { form8949Box: term === "short" ? "C" : "F" },
      ] as const);
      const base = { ...lot, term, proceedsCents, costBasisCents };
      const unresolvedRes = await dispatchLocalSubmitExtraction({
        taxYear: 2025,
        documents: [{ documentId: "no-summary", pageNumber: 1, capitalLots: [{ ...base, ...unresolvedVariant }] }],
      });
      expect(unresolvedRes.isError).toBeUndefined();
      const unresolved = JSON.parse(unresolvedRes.content[0]!.text) as { needs_review: Array<{ code: string; message: string }> };
      const finding = unresolved.needs_review.find((f) => f.code === "box_total_mismatch");
      expect(finding).not.toBeUndefined();
      expect(finding!.message).not.toContain("Broker summary and details disagree");
      expect(finding!.message).toContain("form8949Box");
      expect(finding!.message).toContain("reportedOn1099B");

      const resolvedRes = await dispatchLocalSubmitExtraction({
        taxYear: 2025,
        documents: [{ documentId: "no-summary", pageNumber: 1, capitalLots: [{ ...base, ...resolvedVariant }] }],
      });
      expect(resolvedRes.isError).toBeUndefined();
      const resolved = JSON.parse(resolvedRes.content[0]!.text) as { needs_review: unknown[] };
      expect(resolved.needs_review).toEqual([]);
    }

    const guide = readMcpResource(EXTRACTION_RECORDS_GUIDE_URI, true);
    expect(guide.ok).toBe(true);
    if (guide.ok) {
      expect(guide.content.text).toContain("form8949Box");
      expect(guide.content.text).toContain("reportedOn1099B");
    }
  });
});
