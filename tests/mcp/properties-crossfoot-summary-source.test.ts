import { describe, expect, it } from "vitest";
import {
  buildPatchJudgePrompt,
  NATIVE_PDF_EXTRACT_SYSTEM_PROMPT,
  NATIVE_PDF_PATCH_SYSTEM_PROMPT,
} from "../../src/ai/native-pdf/native-pdf-prompts.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { runPdf } from "../helpers/native-pdf-ingest.js";
import { envelope } from "../helpers/native-pdf-run.js";

const totals = { payerOrEmployerName: "Synthetic Exchange", term: "short", covered: false, proceeds: "100", basis: "80" };

async function submit(documents: object[]) {
  const result = await dispatchLocalSubmitExtraction({ documents, taxYear: 2025 });
  expect(result.isError).toBeUndefined();
  return JSON.parse(result.content[0]!.text);
}

describe("broker summary source evidence", () => {
  it("requests printed summary source in both extraction prompts and the compact dispute path", async () => {
    const compact = buildPatchJudgePrompt({
      taxYear: 2025,
      pageNumber: 1,
      totalPages: 1,
      candidateA: "{}",
      candidateB: "{}",
      flaggedKeys: ["form1099BSummaries"],
      diffFields: ["form1099BSummaries (printed fields)"],
    });
    expect(NATIVE_PDF_EXTRACT_SYSTEM_PROMPT).toMatch(/"form1099BSummaries": \[\{ "source":"1099-b"\|"crypto"/);
    expect(compact).toMatch(/"form1099BSummaries":\[\{source:"1099-b"\|"crypto"/);
    for (const prompt of [NATIVE_PDF_EXTRACT_SYSTEM_PROMPT, NATIVE_PDF_PATCH_SYSTEM_PROMPT]) {
      expect(prompt).toContain('use "crypto" for 1099-DA and "1099-b" for 1099-B');
      expect(prompt).toContain("Omit source when unprinted, ambiguous, or mixed");
      expect(prompt).toContain("Preserve the printed Form 8949 box independently");
    }
    const boxless = await runPdf([{ a: { ...envelope, form1099BSummaries: [{ ...totals, source: "crypto" }] } }]);
    expect(boxless.result.taxInput.capitalLots.find((lot) => lot.proceedsCents === 10000)?.source).toBe("crypto");
    expect(boxless.result.audit[0]?.needsHumanReview).toBe(false);
    const conflicting = await runPdf([{ a: { ...envelope, form1099BSummaries: [{ ...totals, source: "crypto", form8949Box: "B" }] } }]);
    expect(conflicting.result.taxInput.capitalLots.find((lot) => lot.proceedsCents === 10000)?.source).toBe("1099-b");
    expect(conflicting.result.audit[0]?.needsHumanReview).toBe(true);
  });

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
