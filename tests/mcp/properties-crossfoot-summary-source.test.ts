import { describe, expect, it } from "vitest";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";

const totals = { payerOrEmployerName: "Synthetic Exchange", term: "short", covered: false, proceeds: "100", basis: "80" };

async function submit(documents: object[]) {
  const result = await dispatchLocalSubmitExtraction({ documents, taxYear: 2025 });
  expect(result.isError).toBeUndefined();
  return JSON.parse(result.content[0]!.text);
}

describe("broker summary source evidence", () => {
  it("preserves known wrapper source for unboxed native summary lots", async () => {
    for (const [formType, source] of [
      ["1099-da", "crypto"],
      ["1099-b", "1099-b"],
    ] as const) {
      const form8949Box = source === "crypto" ? "H" : "B";
      for (const document of [
        { formType, record: { ...totals, form8949Box } },
        { formType, ...totals, form8949Box },
        { formType, form1099BSummaries: [totals] },
      ]) {
        const result = await submit([document]);
        expect(result.needs_review).toEqual([]);
        expect(result.draft.capitalLots).toHaveLength(1);
        expect(result.draft.capitalLots[0]).toMatchObject({ source, term: "short", covered: false });
      }
    }
  });

  it("uses a contrary printed box as canonical but reviews form source disagreement", async () => {
    for (const [formType, form8949Box, source] of [
      ["1099-da", "B", "1099-b"],
      ["1099-b", "H", "crypto"],
    ] as const) {
      const result = await submit([{ pageNumber: 7, formType, form1099BSummaries: [{ ...totals, form8949Box }] }]);
      expect(result.draft.capitalLots).toHaveLength(1);
      expect(result.draft.capitalLots[0].source).toBe(source);
      expect(result.needs_review).toEqual([
        expect.objectContaining({
          pageNumber: 7,
          code: "box_total_mismatch",
          message: expect.stringContaining("reported source conflicts with Form 8949 box"),
        }),
      ]);
    }
  });

  it("separates independently known sources without forcing a source on a mixed-page total", async () => {
    const cryptoDetail = { ...totals, form8949Box: "H", source: "crypto" };
    const tradePage = { documentId: "one", pageNumber: 2, capitalLots: [cryptoDetail] };
    const distinct = await submit([{ documentId: "one", pageNumber: 1, formType: "1099-b", form1099BSummaries: [totals] }, tradePage]);
    expect(distinct.needs_review).toEqual([]);
    expect(distinct.draft.capitalLots.map((lot: { source: string }) => lot.source).sort()).toEqual(["1099-b", "crypto"]);
    const mixed = await submit([{ documentId: "one", pageNumber: 1, form1099BSummaries: [totals] }, tradePage]);
    expect(mixed.needs_review).toEqual([]);
    expect(mixed.draft.capitalLots).toHaveLength(1);
    expect(mixed.draft.capitalLots[0].source).toBe("crypto");
  });
});
