import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { type DocState, engineRecord } from "../../src/mcp/submit/records.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { ingestDocuments } from "../../src/pipeline/ingest.js";
import { createNativeRecordSinks } from "../../src/pipeline/ingest-records.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

function payloadOf(result: McpToolCallResult): Record<string, unknown> {
  return JSON.parse(result.content[0]?.text ?? "{}");
}

async function submit(args: unknown): Promise<Record<string, unknown>> {
  const result = await dispatchLocalSubmitExtraction(args);
  expect(result.isError).toBeUndefined();
  return payloadOf(result);
}

const W2_CENTS_DOC = {
  w2s: [
    {
      payerOrEmployerName: "Acme Payroll",
      box1WagesCents: 6_000_000,
      box2FedWithheldCents: 500_000,
      box3SsWagesCents: 6_000_000,
      socialSecurityTaxWithheldCents: 372_000,
      box5MedicareWagesCents: 6_000_000,
      box6MedicareWithheldCents: 87_000,
    },
  ],
};

const FORM1098T_CENTS_NO_PAYER = {
  form1098Ts: [{ box1PaymentsReceivedCents: 500_000, box5ScholarshipsGrantsCents: 100_000, box8AtLeastHalfTime: true }],
};

const FORM1095A_ANNUAL_CENTS_ONLY = {
  form1095As: [{ annualEnrollmentPremiumCents: 120_000, annualSlcspCents: 200_000, annualAptcCents: 50_000 }],
};

describe("taxharness_submit_extraction native-only routing and engine fallback guard", () => {
  it("routes standalone integer *Cents Form 1098-T without payerOrEmployerName into Form 8863", async () => {
    const payload = await submit({ documents: [FORM1098T_CENTS_NO_PAYER] });
    expect(payload.needs_review).toEqual([]);
    expect(payload.appliedCount).toBeGreaterThanOrEqual(1);
    expect(payload.documents).toMatchObject([{ status: "applied" }]);
    const draft = TaxReturnInputSchema.parse(payload.draft);
    expect(draft.form8863?.students).toHaveLength(1);
    expect(draft.form8863?.students[0]?.qualifiedExpensesCents).toBe(400_000);
    expect(calculateReturn(draft).invariants).toEqual([]);
  });

  it("routes paired W-2 and integer *Cents Form 1098-T without payerOrEmployerName without dropping Form 8863", async () => {
    const payload = await submit({ documents: [W2_CENTS_DOC, FORM1098T_CENTS_NO_PAYER] });
    expect(payload.needs_review).toEqual([]);
    expect(payload.appliedCount).toBeGreaterThanOrEqual(2);
    expect(payload.documents).toMatchObject([{ status: "applied" }, { status: "applied" }]);
    const draft = TaxReturnInputSchema.parse(payload.draft);
    expect(draft.w2s).toHaveLength(1);
    expect(draft.form8863?.students).toHaveLength(1);
    expect(draft.form8863?.students[0]?.qualifiedExpensesCents).toBe(400_000);
    expect(calculateReturn(draft).invariants).toEqual([]);
  });

  it("routes standalone annual-only integer *Cents Form 1095-A without months into Form 8962", async () => {
    const payload = await submit({ documents: [FORM1095A_ANNUAL_CENTS_ONLY] });
    expect(payload.needs_review).toEqual([]);
    expect(payload.appliedCount).toBeGreaterThanOrEqual(1);
    expect(payload.documents).toMatchObject([{ status: "applied" }]);
    const draft = TaxReturnInputSchema.parse(payload.draft);
    expect(draft.form8962?.annual).toEqual({ enrollmentPremiumsCents: 120_000, slcspCents: 200_000, aptcCents: 50_000 });
    expect(calculateReturn(draft).invariants).toEqual([]);
  });

  it("routes paired W-2 and annual-only integer *Cents Form 1095-A without months without dropping Form 8962", async () => {
    const payload = await submit({ documents: [W2_CENTS_DOC, FORM1095A_ANNUAL_CENTS_ONLY] });
    expect(payload.needs_review).toEqual([]);
    expect(payload.appliedCount).toBeGreaterThanOrEqual(2);
    expect(payload.documents).toMatchObject([{ status: "applied" }, { status: "applied" }]);
    const draft = TaxReturnInputSchema.parse(payload.draft);
    expect(draft.w2s).toHaveLength(1);
    expect(draft.form8962?.annual).toEqual({ enrollmentPremiumsCents: 120_000, slcspCents: 200_000, aptcCents: 50_000 });
    expect(calculateReturn(draft).invariants).toEqual([]);
  });

  it("quarantines negative integer *Cents on Form 1098-T and annual-only Form 1095-A instead of silently dropping", async () => {
    const bad1098T = await submit({
      documents: [{ form1098Ts: [{ box1PaymentsReceivedCents: -500_000, box5ScholarshipsGrantsCents: 100_000 }] }],
    });
    expect(bad1098T.needs_review).toContainEqual(
      expect.objectContaining({ code: "money_unexpected_negative", path: "form1098Ts[0].box1PaymentsReceived" }),
    );
    expect(bad1098T.appliedCount).toBe(0);
    expect(bad1098T.documents).toMatchObject([{ status: "needs_review" }]);
    expect(TaxReturnInputSchema.parse(bad1098T.draft).form8863).toBeUndefined();

    const bad1095A = await submit({
      documents: [{ form1095As: [{ annualEnrollmentPremiumCents: -120_000, annualSlcspCents: 200_000, annualAptcCents: 50_000 }] }],
    });
    expect(bad1095A.needs_review).toContainEqual(
      expect.objectContaining({ code: "money_unexpected_negative", path: "form1095As[0].annualEnrollmentPremium" }),
    );
    expect(bad1095A.appliedCount).toBe(0);
    expect(bad1095A.documents).toMatchObject([{ status: "needs_review" }]);
    expect(TaxReturnInputSchema.parse(bad1095A.draft).form8962).toBeUndefined();
  });

  it("rejects unknown fields on integer *Cents Form 1098-T and Form 1095-A with schema_validation", async () => {
    const bad1098T = await submit({ documents: [{ form1098Ts: [{ box1PaymentsReceivedCents: 500_000, unknownTuitionCents: 100 }] }] });
    expect(bad1098T.needs_review).toContainEqual(expect.objectContaining({ code: "schema_validation", path: "form1098Ts[0]" }));
    expect(bad1098T.appliedCount).toBe(0);
    expect(TaxReturnInputSchema.parse(bad1098T.draft).form8863).toBeUndefined();

    const bad1095A = await submit({ documents: [{ form1095As: [{ annualEnrollmentPremiumCents: 120_000, unknownPlanCents: 100 }] }] });
    expect(bad1095A.needs_review).toContainEqual(expect.objectContaining({ code: "schema_validation", path: "form1095As[0]" }));
    expect(bad1095A.appliedCount).toBe(0);
    expect(TaxReturnInputSchema.parse(bad1095A.draft).form8962).toBeUndefined();
  });

  it.each(["unknownField", "unknownInterestCents"])("rejects engine rows with %s", async (field) => {
    const row = { payer: "Bank", box1InterestCents: 12345, box4FedWithheldCents: 0 };
    const valid = await submit({ documents: [{ form1099Ints: [row] }] });
    expect(TaxReturnInputSchema.parse(valid.draft).form1099Ints[0]?.box1InterestCents).toBe(12345);
    const bad = await submit({ documents: [{ form1099Ints: [{ ...row, [field]: 100 }] }] });
    expect(bad.needs_review).toContainEqual(expect.objectContaining({ code: "schema_validation" }));
    expect(bad.appliedCount).toBe(0);
  });

  it("records an unsupported_form finding when engineRecord receives an unrouted key", () => {
    const state: DocState = { pathDigest: "digest-1", extracted: [], counts: {}, findings: [] };
    engineRecord("formUnrouted", { box1Cents: 100 }, 0, 2, state, createNativeRecordSinks(), [], []);
    expect(state.extracted).toEqual([]);
    expect(state.findings).toEqual([
      expect.objectContaining({ code: "unsupported_form", path: "formUnrouted[2]", pathDigest: "digest-1" }),
    ]);
  });
});

async function ingestPriorPdfPages(pages: readonly Record<string, unknown>[]) {
  const pdf = await PDFDocument.create();
  for (const [i] of pages.entries()) pdf.addPage([400 + i, 600]);
  return ingestDocuments(
    [{ filename: "prior-1040.pdf", mimeType: "application/pdf", content: await pdf.save(), uploadIndex: 0 }],
    "prior-year-oracle",
    2025,
    { transcriptions: new Map([[1, pages]]) },
  );
}

describe("taxharness_submit_extraction prior-year Form 1040 taxYear resolution", () => {
  it("explains a missing tax year on an unusable paginated 1040", async () => {
    const documentId = `taxharness-pdf-v1:2:${"a".repeat(64)}`;
    const result = await dispatchLocalSubmitExtraction({
      taxYear: 2025,
      documents: [
        { documentId, pageNumber: 1, pageKind: "noise" },
        { documentId, pageNumber: 2, priorYearForm1040: { totalTax: "19500.00" } },
      ],
    });
    expect(result.isError).toBe(true);
    expect(payloadOf(result)).toMatchObject({
      pageNumber: 2,
      needs_review: [{ code: "prior_year_missing_tax_year", message: expect.stringContaining("no printed tax year") }],
    });
  });

  it.each(["correction", "snapshot"])("uses only unambiguous years from the same workspace source after %s", async (scenario) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "prior-pages-")));
    const options = { root, now: () => "2026-03-15T12:00:00.000Z" };
    let workspace = "prior-pages";
    const sourcePath = "/docs/prior.pdf";
    try {
      const opened = await dispatchWorkspaceTool(
        "taxharness_workspace_open",
        { workspace, input: { taxYear: 2025, filingStatus: "single", state: "CA" } },
        options,
      );
      expect(opened.isError).toBeUndefined();
      let expectedRevision: unknown = 1;
      async function page(doc: Record<string, unknown>) {
        const result = await dispatchLocalSubmitExtraction({ workspace, expectedRevision, includeInput: true, documents: [doc] }, options);
        expect(result.isError, result.content[0]?.text).toBeUndefined();
        const payload = payloadOf(result);
        expectedRevision = payload.revision;
        return payload;
      }
      const first = { sourcePath, pageNumber: 1, taxYear: 2024, priorYearForm1040: { adjustedGrossIncome: "130000.00" } };
      const second = { sourcePath, pageNumber: 2, priorYearForm1040: { longTermLossCarryforward: "4000.00" } };
      if (scenario === "correction") await page({ ...first, taxYear: 2023 });
      await page(first);
      if (scenario === "snapshot") {
        const outputPath = join(root, "snapshot.taxharness.json");
        const exported = await dispatchWorkspaceTool("taxharness_workspace_export_snapshot", { workspace, outputPath }, options);
        expect(exported.isError, exported.content[0]?.text).toBeUndefined();
        workspace = "restored";
        const restored = await dispatchWorkspaceTool("taxharness_workspace_open", { workspace, inputPath: outputPath }, options);
        expect(restored.isError, restored.content[0]?.text).toBeUndefined();
        expectedRevision = 1;
      }
      const missing = expect.objectContaining({ code: "prior_year_missing_tax_year" });
      expect((await page({ ...second, sourcePath: "/docs/other.pdf" })).needs_review).toContainEqual(missing);
      const applied = await page(second);
      expect(TaxReturnInputSchema.parse(applied.draft).priorLongTermLossCarryforwardCents).toBe(400_000);
      expect(applied.needs_review).not.toContainEqual(missing);
      await page({ ...first, taxYear: 2023, pageNumber: 3 });
      expect((await page({ ...second, pageNumber: 4 })).needs_review).toContainEqual(missing);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("withholds standalone undated priorYearForm1040 pages and matches ingestDocuments", async () => {
    const undatedPrior = { shortTermLossCarryforward: "10000.00", longTermLossCarryforward: "7500.00", qbiLossCarryforward: "2500.00" };
    const payload = await submit({ taxYear: 2025, documents: [{ pageKind: "tax_form", priorYearForm1040: undatedPrior }] });
    const draft = TaxReturnInputSchema.parse(payload.draft);
    expect(draft.priorShortTermLossCarryforwardCents ?? 0).toBe(0);
    expect(draft.priorLongTermLossCarryforwardCents ?? 0).toBe(0);
    expect(draft.priorQbiLossCarryforwardCents ?? 0).toBe(0);
    expect(payload.priorReturnSummary).toBeUndefined();
    expect(payload.needs_review).toContainEqual(
      expect.objectContaining({ code: "prior_year_missing_tax_year", path: "priorYearForm1040" }),
    );
    expect(payload.warnings).toContainEqual(expect.objectContaining({ code: "prior_year_missing_tax_year" }));
    expect(payload.needs_review).not.toContainEqual(expect.objectContaining({ code: "empty_read" }));
    expect(payload.documents).toMatchObject([{ status: "needs_review" }]);

    const oracle = await ingestPriorPdfPages([
      { pageKind: "prior_year_return", taxYear: null, legibility: "clear", priorYearForm1040: undatedPrior },
    ]);
    expect(oracle.taxInput.priorShortTermLossCarryforwardCents ?? 0).toBe(0);
    expect(oracle.taxInput.priorLongTermLossCarryforwardCents ?? 0).toBe(0);
    expect(oracle.taxInput.priorQbiLossCarryforwardCents ?? 0).toBe(0);
    expect(oracle.importWarnings.some((w) => w.message.includes("no printed tax year"))).toBe(true);
  });

  it("rejects both pages of a 2-page 2023 Form 1040 when page 2 is undated and matches ingestDocuments", async () => {
    const page1Prior = { adjustedGrossIncome: "120000.00", totalTax: "18000.00" };
    const page2Prior = { shortTermLossCarryforward: "15000.00" };
    const payload = await submit({
      taxYear: 2025,
      documents: [
        { sourcePath: "/docs/2023-1040.pdf", pageNumber: 1, taxYear: 2023, priorYearForm1040: page1Prior },
        { sourcePath: "/docs/2023-1040.pdf", pageNumber: 2, priorYearForm1040: page2Prior },
      ],
    });
    const draft = TaxReturnInputSchema.parse(payload.draft);
    expect(draft.priorShortTermLossCarryforwardCents ?? 0).toBe(0);
    expect(draft.form2210).toBeUndefined();
    expect(payload.priorReturnSummary).toBeUndefined();
    expect(payload.needs_review).toContainEqual(expect.objectContaining({ code: "prior_year_mismatch" }));
    expect(payload.needs_review).not.toContainEqual(expect.objectContaining({ code: "prior_year_missing_tax_year" }));

    const oracle = await ingestPriorPdfPages([
      { pageKind: "prior_year_return", taxYear: 2023, legibility: "clear", priorYearForm1040: page1Prior },
      { pageKind: "prior_year_return", taxYear: null, legibility: "clear", priorYearForm1040: page2Prior },
    ]);
    expect(oracle.taxInput.priorShortTermLossCarryforwardCents ?? 0).toBe(0);
    expect(oracle.taxInput.form2210).toBeUndefined();
  });

  it("merges an undated page 2 of a 2-page 2024 Form 1040 into a 2025 return and matches ingestDocuments", async () => {
    const page1Prior = { adjustedGrossIncome: "130000.00", shortTermLossCarryforward: "2500.00" };
    const page2Prior = { totalTax: "19500.00", longTermLossCarryforward: "4000.00" };
    const payload = await submit({
      taxYear: 2025,
      documents: [
        { sourcePath: "/docs/2024-1040.pdf", pageNumber: 1, taxYear: 2024, priorYearForm1040: page1Prior },
        { sourcePath: "/docs/2024-1040.pdf", pageNumber: 2, priorYearForm1040: page2Prior },
      ],
    });
    const draft = TaxReturnInputSchema.parse(payload.draft);
    expect(draft.form2210?.priorYearAgiCents).toBe(13_000_000);
    expect(draft.form2210?.priorYearTaxCents).toBe(1_950_000);
    expect(draft.priorShortTermLossCarryforwardCents).toBe(250_000);
    expect(draft.priorLongTermLossCarryforwardCents).toBe(400_000);
    expect(payload.needs_review).toEqual([]);
    expect(payload.warnings).toEqual([]);

    const oracle = await ingestPriorPdfPages([
      { pageKind: "prior_year_return", taxYear: 2024, legibility: "clear", priorYearForm1040: page1Prior },
      { pageKind: "prior_year_return", taxYear: null, legibility: "clear", priorYearForm1040: page2Prior },
    ]);
    expect(draft.form2210).toEqual(oracle.taxInput.form2210);
    expect(draft.priorShortTermLossCarryforwardCents).toBe(oracle.taxInput.priorShortTermLossCarryforwardCents);
    expect(draft.priorLongTermLossCarryforwardCents).toBe(oracle.taxInput.priorLongTermLossCarryforwardCents);
  });

  it("withholds an undated page 3 when the same document mixes 2023 and 2024 prior-year pages", async () => {
    const page1Prior = { adjustedGrossIncome: "90000.00" };
    const page2Prior = { adjustedGrossIncome: "110000.00", totalTax: "14000.00" };
    const page3Prior = { shortTermLossCarryforward: "8000.00" };
    const payload = await submit({
      taxYear: 2025,
      documents: [
        { sourcePath: "/docs/mixed-1040.pdf", pageNumber: 1, taxYear: 2023, priorYearForm1040: page1Prior },
        { sourcePath: "/docs/mixed-1040.pdf", pageNumber: 2, taxYear: 2024, priorYearForm1040: page2Prior },
        { sourcePath: "/docs/mixed-1040.pdf", pageNumber: 3, priorYearForm1040: page3Prior },
      ],
    });
    const draft = TaxReturnInputSchema.parse(payload.draft);
    expect(draft.form2210?.priorYearAgiCents).toBe(11_000_000);
    expect(draft.form2210?.priorYearTaxCents).toBe(1_400_000);
    expect(draft.priorShortTermLossCarryforwardCents ?? 0).toBe(0);
    expect(payload.needs_review).toContainEqual(
      expect.objectContaining({ code: "prior_year_missing_tax_year", message: expect.stringContaining("2023, 2024") }),
    );
    expect(payload.warnings).toContainEqual(
      expect.objectContaining({ code: "prior_year_missing_tax_year", message: expect.stringContaining("2023, 2024") }),
    );

    const oracle = await ingestPriorPdfPages([
      { pageKind: "prior_year_return", taxYear: 2023, legibility: "clear", priorYearForm1040: page1Prior },
      { pageKind: "prior_year_return", taxYear: 2024, legibility: "clear", priorYearForm1040: page2Prior },
      { pageKind: "prior_year_return", taxYear: null, legibility: "clear", priorYearForm1040: page3Prior },
    ]);
    expect(oracle.taxInput.priorShortTermLossCarryforwardCents ?? 0).toBe(0);
    expect(oracle.importWarnings.some((w) => w.message.includes("2023, 2024"))).toBe(true);
  });

  it("rejects standalone undated paginated prior-year PDFs while inheriting 2024 on multi-page paginated PDFs", async () => {
    const singleDocId = `taxharness-pdf-v1:1:${"a".repeat(64)}`;
    const rejected = await dispatchLocalSubmitExtraction({
      taxYear: 2025,
      documents: [{ documentId: singleDocId, pageNumber: 1, priorYearForm1040: { totalTax: "15000.00" } }],
    });
    expect(rejected.isError).toBe(true);
    expect(payloadOf(rejected)).toMatchObject({ error: "Prior-year Form 1040 page contains no usable prior-return data.", pageNumber: 1 });

    const multiDocId = `taxharness-pdf-v1:2:${"b".repeat(64)}`;
    const merged = await submit({
      taxYear: 2025,
      documents: [
        { documentId: multiDocId, pageNumber: 1, taxYear: 2024, priorYearForm1040: { adjustedGrossIncome: "100000.00" } },
        { documentId: multiDocId, pageNumber: 2, priorYearForm1040: { totalTax: "15000.00", shortTermLossCarryforward: "3000.00" } },
      ],
    });
    const draft = TaxReturnInputSchema.parse(merged.draft);
    expect(draft.form2210?.priorYearAgiCents).toBe(10_000_000);
    expect(draft.form2210?.priorYearTaxCents).toBe(1_500_000);
    expect(draft.priorShortTermLossCarryforwardCents).toBe(300_000);
    expect(merged.needs_review).toEqual([]);
  });
});
