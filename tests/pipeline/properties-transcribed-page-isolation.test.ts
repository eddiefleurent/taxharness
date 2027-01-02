import { PDFDocument, PDFName } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { parseNativeTranscription } from "../../src/ai/index.js";
import { ingestDocuments } from "../../src/pipeline/ingest.js";
import { openNativePdf } from "../../src/pipeline/native-pdf/native-pdf-pages.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { dollars, envelope } from "../helpers/native-pdf-run.js";
import { runAsyncProperty } from "../helpers/property-harness.js";

async function makePdf(pageCount: number): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  for (let i = 0; i < pageCount; i++) pdf.addPage([400 + i, 600]);
  return pdf.save();
}

const OVERSIZED_PAGE_STREAM = new Uint8Array(8 * 1024 * 1024 + 64 * 1024).fill(0x20);

async function makePdfWithOversizedPage(pageCount: number, oversizedPageIndex: number): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  for (let i = 0; i < pageCount; i++) {
    const page = pdf.addPage([400 + i, 600]);
    if (i === oversizedPageIndex) {
      const ref = pdf.context.register(pdf.context.stream(OVERSIZED_PAGE_STREAM));
      page.node.set(PDFName.of("Contents"), ref);
    }
  }
  return pdf.save({ useObjectStreams: false });
}

function makeCircularPayload(): Record<string, unknown> {
  const payload: Record<string, unknown> = { ...envelope };
  payload.self = payload;
  return payload;
}

const BAD_AMOUNT_STRINGS = ["SEE STMT", "N/A", "12.34.56", "TBD", "$1,234.567"] as const;

describe("transcribed page parse error isolation", () => {
  it("isolates a single bad page in mixed TY2025 W-2/1099 batches and imports valid pages with exact integer-cent totals", async () => {
    await runAsyncProperty({
      name: "isolate single bad transcribed page in mixed batch",
      runs: 25,
      baseSeed: 20250911,
      generate: (rng) => {
        const w2WagesCents = rng.cents(10_000, 250_000);
        const w2WithheldCents = rng.int(0, w2WagesCents);
        const intCents = rng.cents(100, 25_000);
        const divCents = rng.cents(100, 25_000);
        const badKind = rng.pick(["bad_money", "bad_page_kind", "undefined_wire", "circular_wire"] as const);
        const badMoney = rng.pick(BAD_AMOUNT_STRINGS);
        const badPosition = rng.int(0, 3);
        return { w2WagesCents, w2WithheldCents, intCents, divCents, badKind, badMoney, badPosition };
      },
      check: async ({ w2WagesCents, w2WithheldCents, intCents, divCents, badKind, badMoney, badPosition }) => {
        const validPages: unknown[] = [
          {
            ...envelope,
            w2s: [
              {
                payerOrEmployerName: "Acme Corp",
                employeeName: "Alex Taxpayer",
                box1Wages: dollars(w2WagesCents),
                box2FedWithheld: dollars(w2WithheldCents),
              },
            ],
          },
          { ...envelope, form1099Ints: [{ payerOrEmployerName: "First Bank", accountLast4: "1111", box1Interest: dollars(intCents) }] },
          {
            ...envelope,
            form1099Divs: [{ payerOrEmployerName: "Brokerage One", accountLast4: "2222", box1aOrdinaryDividends: dollars(divCents) }],
          },
        ];

        const badPage: unknown =
          badKind === "bad_money"
            ? {
                ...envelope,
                form1099Divs: [{ payerOrEmployerName: "Broken Broker", accountLast4: "9999", box1aOrdinaryDividends: badMoney }],
              }
            : badKind === "bad_page_kind"
              ? { pageKind: "unknown_kind", taxYear: 2025, legibility: "clear" }
              : badKind === "undefined_wire"
                ? undefined
                : makeCircularPayload();

        const pages = [...validPages];
        pages.splice(badPosition, 0, badPage);

        const pdfBytes = await makePdf(pages.length);
        const result = await ingestDocuments(
          [{ filename: "mixed-batch.pdf", mimeType: "application/pdf", content: pdfBytes, uploadIndex: 0 }],
          "case-isolation",
          2025,
          { filingStatus: "single", transcriptions: new Map([[1, pages]]) },
        );

        expect(result.taxInput.w2s).toHaveLength(1);
        expect(sumSafeCents(result.taxInput.w2s.map((w) => w.box1WagesCents))).toBe(w2WagesCents);
        expect(sumSafeCents(result.taxInput.w2s.map((w) => w.box2FedWithheldCents))).toBe(w2WithheldCents);
        expect(result.taxInput.form1099Ints).toHaveLength(1);
        expect(sumSafeCents(result.taxInput.form1099Ints.map((f) => f.box1InterestCents))).toBe(intCents);
        expect(result.taxInput.form1099Divs).toHaveLength(1);
        expect(sumSafeCents(result.taxInput.form1099Divs.map((f) => f.box1aOrdinaryDividendsCents))).toBe(divCents);

        expect(result.pagesNeedingReview).toBe(1);
        expect(result.taxInput.unreadPages).toEqual([{ document: 1, page: badPosition + 1, reason: "schema_validation" }]);

        const failedAudit = result.audit.find((entry) => entry.pageIndex === badPosition);
        expect(failedAudit?.needsHumanReview).toBe(true);
        expect(failedAudit?.outcome).toBe("unresolved");
        expect(failedAudit?.extractionFailure).toBe("schema_validation");
        expect(failedAudit?.triage.formType).toBe("tax_data");
        expect(failedAudit?.source).toEqual({ uploadIndex: 0, physicalPage: badPosition + 1 });

        expect(
          result.importWarnings.some((w) => w.filename === "mixed-batch.pdf" && w.message.toLowerCase().includes("schema validation")),
        ).toBe(true);

        const intake = result.fileIntake?.find((f) => f.filename === "mixed-batch.pdf");
        expect(intake?.sourceKind).toBe("transcribed_pdf");
        expect(intake?.unreadPages).toEqual([badPosition + 1]);
      },
    });
  });

  it("reports sourceKind error in fileIntake when all pages in a document fail transcription parsing while preserving other documents", async () => {
    await runAsyncProperty({
      name: "all-failed document reports error sourceKind without aborting sibling documents",
      runs: 15,
      baseSeed: 20250922,
      generate: (rng) => ({
        w2WagesCents: rng.cents(20_000, 180_000),
        badPageCount: rng.int(1, 3),
        badMoney: rng.pick(BAD_AMOUNT_STRINGS),
      }),
      check: async ({ w2WagesCents, badPageCount, badMoney }) => {
        const goodPdf = await makePdf(1);
        const badPdf = await makePdf(badPageCount);
        const badPages = Array.from({ length: badPageCount }, () => ({
          ...envelope,
          form1099Ints: [{ payerOrEmployerName: "Corrupt Bank", box1Interest: badMoney }],
        }));
        const goodPages = [
          { ...envelope, w2s: [{ payerOrEmployerName: "Steady Employer", employeeName: "Pat Filings", box1Wages: dollars(w2WagesCents) }] },
        ];

        const result = await ingestDocuments(
          [
            { filename: "good-w2.pdf", mimeType: "application/pdf", content: goodPdf, uploadIndex: 0 },
            { filename: "all-bad.pdf", mimeType: "application/pdf", content: badPdf, uploadIndex: 1 },
          ],
          "case-all-failed",
          2025,
          {
            filingStatus: "single",
            transcriptions: new Map<number, readonly unknown[]>([
              [1, goodPages],
              [2, badPages],
            ]),
          },
        );

        expect(result.taxInput.w2s).toHaveLength(1);
        expect(result.taxInput.w2s[0]?.box1WagesCents).toBe(w2WagesCents);
        expect(result.pagesNeedingReview).toBe(badPageCount);
        expect(result.taxInput.unreadPages).toEqual(
          Array.from({ length: badPageCount }, (_, idx) => ({ document: 2, page: idx + 1, reason: "schema_validation" })),
        );

        const goodIntake = result.fileIntake?.find((f) => f.filename === "good-w2.pdf");
        const badIntake = result.fileIntake?.find((f) => f.filename === "all-bad.pdf");
        expect(goodIntake?.sourceKind).toBe("transcribed_pdf");
        expect(badIntake?.sourceKind).toBe("error");
        expect(badIntake?.unreadPages).toEqual(Array.from({ length: badPageCount }, (_, idx) => idx + 1));
      },
    });
  });

  it("still aborts ingestDocuments on AbortSignal and keeps parseNativeTranscription strict", async () => {
    const controller = new AbortController();
    controller.abort(new Error("caller_cancelled"));
    const pdfBytes = await makePdf(1);

    await expect(
      ingestDocuments([{ filename: "cancelled.pdf", mimeType: "application/pdf", content: pdfBytes, uploadIndex: 0 }], "case-abort", 2025, {
        signal: controller.signal,
        transcriptions: new Map([[1, [{ ...envelope, form1099Ints: [{ payerOrEmployerName: "Bank", box1Interest: "SEE STMT" }] }]]]),
      }),
    ).rejects.toThrow("caller_cancelled");

    expect(() =>
      parseNativeTranscription(
        JSON.stringify({ ...envelope, form1099Divs: [{ payerOrEmployerName: "Broker", box1aOrdinaryDividends: "SEE STMT" }] }),
      ),
    ).toThrow();
  });

  it("isolates a failed page when nativePdf.page rejects on an oversized >8 MiB page and preserves valid sibling pages", async () => {
    const oversizedCheckBytes = await makePdfWithOversizedPage(2, 1);
    const opened = await openNativePdf(oversizedCheckBytes, 10);
    try {
      await expect(opened.page?.(0)).resolves.toMatchObject({ pageIdentity: expect.stringMatching(/^[0-9a-f]{64}$/) });
      await expect(opened.page?.(1)).rejects.toThrow();
    } finally {
      opened.close?.();
    }

    const pdfByPosition = new Map<number, Uint8Array>();
    for (let pos = 0; pos < 3; pos++) {
      pdfByPosition.set(pos, await makePdfWithOversizedPage(3, pos));
    }

    await runAsyncProperty({
      name: "oversized failed transcribed page falls back without aborting valid sibling pages",
      runs: 9,
      baseSeed: 20250933,
      generate: (rng) => {
        const w2WagesCents = rng.cents(10_000, 200_000);
        const w2WithheldCents = rng.int(0, w2WagesCents);
        const intCents = rng.cents(100, 20_000);
        const badKind = rng.pick(["bad_money", "bad_page_kind", "undefined_wire", "circular_wire"] as const);
        const badMoney = rng.pick(BAD_AMOUNT_STRINGS);
        const badPosition = rng.int(0, 2);
        return { w2WagesCents, w2WithheldCents, intCents, badKind, badMoney, badPosition };
      },
      check: async ({ w2WagesCents, w2WithheldCents, intCents, badKind, badMoney, badPosition }) => {
        const validPages: unknown[] = [
          {
            ...envelope,
            w2s: [
              {
                payerOrEmployerName: "Acme Corp",
                employeeName: "Alex Taxpayer",
                box1Wages: dollars(w2WagesCents),
                box2FedWithheld: dollars(w2WithheldCents),
              },
            ],
          },
          { ...envelope, form1099Ints: [{ payerOrEmployerName: "First Bank", accountLast4: "1111", box1Interest: dollars(intCents) }] },
        ];
        const badPage: unknown =
          badKind === "bad_money"
            ? {
                ...envelope,
                form1099Divs: [{ payerOrEmployerName: "Broken Broker", accountLast4: "9999", box1aOrdinaryDividends: badMoney }],
              }
            : badKind === "bad_page_kind"
              ? { pageKind: "unknown_kind", taxYear: 2025, legibility: "clear" }
              : badKind === "undefined_wire"
                ? undefined
                : makeCircularPayload();

        const pages = [...validPages];
        pages.splice(badPosition, 0, badPage);

        const pdfBytes = pdfByPosition.get(badPosition)!;
        const result = await ingestDocuments(
          [{ filename: "oversized-mixed.pdf", mimeType: "application/pdf", content: pdfBytes, uploadIndex: 0 }],
          "case-oversized-isolation",
          2025,
          { filingStatus: "single", transcriptions: new Map([[1, pages]]) },
        );

        expect(result.taxInput.w2s).toHaveLength(1);
        expect(sumSafeCents(result.taxInput.w2s.map((w) => w.box1WagesCents))).toBe(w2WagesCents);
        expect(sumSafeCents(result.taxInput.w2s.map((w) => w.box2FedWithheldCents))).toBe(w2WithheldCents);
        expect(result.taxInput.form1099Ints).toHaveLength(1);
        expect(sumSafeCents(result.taxInput.form1099Ints.map((f) => f.box1InterestCents))).toBe(intCents);

        expect(result.pagesNeedingReview).toBe(1);
        expect(result.taxInput.unreadPages).toEqual([{ document: 1, page: badPosition + 1, reason: "schema_validation" }]);

        const failedAudit = result.audit.find((entry) => entry.pageIndex === badPosition);
        expect(failedAudit?.needsHumanReview).toBe(true);
        expect(failedAudit?.outcome).toBe("unresolved");
        expect(failedAudit?.extractionFailure).toBe("schema_validation");
        expect(failedAudit?.triage.formType).toBe("tax_data");
        expect(failedAudit?.source).toEqual({ uploadIndex: 0, physicalPage: badPosition + 1 });

        expect(
          result.importWarnings.some((w) => w.filename === "oversized-mixed.pdf" && w.message.toLowerCase().includes("schema validation")),
        ).toBe(true);

        const intake = result.fileIntake?.find((f) => f.filename === "oversized-mixed.pdf");
        expect(intake?.sourceKind).toBe("transcribed_pdf");
        expect(intake?.unreadPages).toEqual([badPosition + 1]);
      },
    });
  });
});
