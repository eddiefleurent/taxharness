import { describe, expect, it } from "vitest";
import { diffNativePages } from "../../src/ai/native-pdf/native-pdf-diff.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { runPdf } from "../helpers/native-pdf-ingest.js";
import { page } from "../helpers/native-pdf-run.js";
import { runProperty } from "../helpers/property-harness.js";

const TAX_KINDS = ["tax_form", "continuation", "summary"] as const;
const NON_TAX_KINDS = ["blank", "instructions"] as const;
const empty = (pageKind: string) => ({ pageKind, taxYear: 2025, legibility: "clear" });

describe("zero-record tax pages are never silently dropped", () => {
  it("disputes a tax-bearing page kind against a recordless non-tax kind in either order", () => {
    runProperty({
      name: "page kind conflict on zero-record pages",
      runs: 40,
      baseSeed: 0x7a11,
      generate: (rng) => ({ tax: rng.int(0, TAX_KINDS.length - 1), other: rng.int(0, NON_TAX_KINDS.length - 1) }),
      check: ({ tax, other }) => {
        const taxPage = page({ pageKind: TAX_KINDS[tax] });
        const otherPage = page({ pageKind: NON_TAX_KINDS[other] });
        expect(diffNativePages(taxPage, otherPage)).toContain("pageKind (tax vs recordless)");
        expect(diffNativePages(otherPage, taxPage)).toContain("pageKind (tax vs recordless)");
      },
    });
  });

  it("does not dispute agreeing kinds or two non-tax kinds", () => {
    for (const kind of [...TAX_KINDS, ...NON_TAX_KINDS]) {
      expect(diffNativePages(page({ pageKind: kind }), page({ pageKind: kind }))).toEqual([]);
    }
    expect(diffNativePages(page({ pageKind: "blank" }), page({ pageKind: "instructions" }))).toEqual([]);
  });

  it("surfaces a warning and review flag for each agreed zero-record tax-bearing page kind", async () => {
    const { result } = await runPdf(TAX_KINDS.map((kind) => ({ a: empty(kind) })));
    expect(result.audit.slice(0, TAX_KINDS.length)).toEqual(
      TAX_KINDS.map(() => expect.objectContaining({ needsHumanReview: true, outcome: "unresolved", recordsExtracted: 0 })),
    );
    for (const index of TAX_KINDS.keys()) {
      expect(result.importWarnings).toContainEqual(
        expect.objectContaining({ message: expect.stringContaining(`Page ${index + 1}: This page looks like`) }),
      );
      expect(result.taxInput.unreadPages).toContainEqual(expect.objectContaining({ page: index + 1, reason: "empty_read" }));
    }
  });

  it("does not pick the recordless candidate silently when extractors disagree", async () => {
    const { result } = await runPdf(TAX_KINDS.map((kind) => ({ a: empty(kind), b: empty("blank"), tie: empty("blank") })));
    expect(result.audit.slice(0, TAX_KINDS.length).every((entry) => entry.escalated)).toBe(true);
    expect(result.audit.slice(0, TAX_KINDS.length).every((entry) => entry.needsHumanReview === true)).toBe(true);
  });

  it("keeps genuine non-tax pages free of zero-record warnings", async () => {
    const { result } = await runPdf(NON_TAX_KINDS.map((kind) => ({ a: empty(kind) })));
    expect(result.importWarnings.filter((warning) => warning.message.includes("no records were extracted"))).toEqual([]);
    expect(result.audit.slice(0, NON_TAX_KINDS.length).every((entry) => entry.needsHumanReview !== true)).toBe(true);
    expect(result.taxInput.unreadPages ?? []).toEqual([]);
  });

  it("marks empty local tax submissions for review while leaving non-tax pages quiet", async () => {
    const result = await dispatchLocalSubmitExtraction({ documents: [...TAX_KINDS, ...NON_TAX_KINDS].map(empty) });
    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0]?.text ?? "{}")).toMatchObject({
      documents: [...TAX_KINDS.map(() => ({ status: "needs_review" })), ...NON_TAX_KINDS.map(() => ({ status: "empty" }))],
      needs_review: TAX_KINDS.map(() => ({ code: "empty_read" })),
    });
  });
});
