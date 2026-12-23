import { describe, expect, it } from "vitest";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";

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
});
