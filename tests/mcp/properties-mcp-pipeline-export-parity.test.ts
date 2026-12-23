import { mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { Hono } from "hono";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { NativePageExtractionSchema, RECORD_ARRAY_KEYS } from "../../src/ai/native-pdf/native-pdf-schema.js";
import { ExportValidationError } from "../../src/export/pdf/pdf-field-apply.js";
import { ExportReconciliationError } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { combineParsedCounts, formCountsOf } from "../../src/mcp/ingest/byok.js";
import { dispatchLocalIngestFiles, LOCAL_INGEST_TOOL } from "../../src/mcp/ingest/tool.js";
import { amendReturn } from "../../src/mcp/packet/amend.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { NATIVE_ROW_SCHEMAS } from "../../src/mcp/submit/records.js";
import type { IngestPipelineResult } from "../../src/pipeline/index.js";
import { handleExportForm1040XPdf } from "../../src/server/export-1040x.js";
import type { TemplateAssetEnv } from "../../src/server/ingest/templates.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";

const record = z.record(z.string(), z.unknown());
const tempDirs: string[] = [];
const savedEnv = { OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY };

function makeTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

async function createSamplePdf(filePath: string, text: string): Promise<void> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage();
  page.drawText(text, { x: 40, y: 700, size: 12, font });
  writeFileSync(filePath, await doc.save());
}

function payloadOf(result: McpToolCallResult): Record<string, unknown> {
  return JSON.parse(result.content[0]?.text ?? "{}");
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  if (savedEnv.OPENROUTER_API_KEY === undefined) delete process.env.OPENROUTER_API_KEY;
  else process.env.OPENROUTER_API_KEY = savedEnv.OPENROUTER_API_KEY;
  vi.restoreAllMocks();
});

describe("Form 1099-Q native and engine parity", () => {
  it("registers form1099Qs in NativePageExtractionSchema, RECORD_ARRAY_KEYS, NATIVE_ROW_SCHEMAS, and BYOK counts", () => {
    expect(RECORD_ARRAY_KEYS).toContain("form1099Qs");
    expect(
      NATIVE_ROW_SCHEMAS.form1099Qs?.safeParse({
        payerOrEmployerName: "State 529 Plan",
        box1GrossDistribution: "$4,000.00",
        box2Earnings: "$1,200.00",
        box3Basis: "$2,800.00",
        box5AccountType: "529",
      }).success,
    ).toBe(true);
    const parsedPage = NativePageExtractionSchema.parse({
      taxYear: 2025,
      pageKind: "tax_form",
      legibility: "clear",
      form1099Qs: [
        {
          payerOrEmployerName: "State 529 Plan",
          box1GrossDistribution: "$4,000.00",
          box2Earnings: "$1,200.00",
          box3Basis: "$2,800.00",
          box5AccountType: "529",
        },
      ],
    });
    expect(parsedPage.form1099Qs).toHaveLength(1);

    const draft = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "CA",
      roundingMode: "wholeDollar",
      form1099Qs: [
        {
          id: "q-1",
          owner: "primary",
          box1GrossDistributionCents: 400_000,
          box2EarningsCents: 120_000,
          box3BasisCents: 280_000,
          accountType: "529",
        },
      ],
    });
    expect(formCountsOf(draft).form1099Qs).toBe(1);
    expect(combineParsedCounts({ form1099Qs: 1 }, { form1099Qs: 2 }).form1099Qs).toBe(3);
  });

  it("imports native and engine Form 1099-Q payloads through taxharness_submit_extraction and deduplicates replays", async () => {
    const nativePayload = await dispatchLocalSubmitExtraction({
      documents: [
        {
          form1099Qs: [
            {
              payerOrEmployerName: "State 529 Plan",
              box1GrossDistribution: "$4,000.00",
              box2Earnings: "$1,200.00",
              box3Basis: "$2,800.00",
              box5AccountType: "529",
            },
          ],
        },
      ],
    });
    expect(nativePayload.isError).toBeUndefined();
    const nativeBody = payloadOf(nativePayload);
    expect(nativeBody.needs_review).toEqual([]);
    expect(nativeBody.appliedCount).toBe(1);
    expect(nativeBody.documents).toMatchObject([{ status: "applied" }]);
    const nativeDraft = TaxReturnInputSchema.parse(nativeBody.draft);
    expect(nativeDraft.form1099Qs).toHaveLength(1);
    expect(nativeDraft.form1099Qs?.[0]).toMatchObject({
      box1GrossDistributionCents: 400_000,
      box2EarningsCents: 120_000,
      box3BasisCents: 280_000,
      accountType: "529",
    });

    const engineDoc = {
      form1099Qs: [
        {
          id: "q-engine-1",
          owner: "primary",
          box1GrossDistributionCents: 400_000,
          box2EarningsCents: 120_000,
          box3BasisCents: 280_000,
          accountType: "529",
        },
      ],
    };
    const engineRes = await dispatchLocalSubmitExtraction({ documents: [engineDoc] });
    expect(engineRes.isError).toBeUndefined();
    const engineBody = payloadOf(engineRes);
    expect(engineBody.appliedCount).toBe(1);
    expect(engineBody.needs_review).toEqual([]);

    const replayRes = await dispatchLocalSubmitExtraction({ draft: engineBody.draft, documents: [engineDoc] });
    expect(replayRes.isError).toBeUndefined();
    const replayBody = payloadOf(replayRes);
    expect(replayBody.appliedCount).toBe(0);
    expect(replayBody.deduplicatedCount).toBe(1);
    expect(replayBody.documents).toMatchObject([{ status: "duplicate" }]);
  });

  it("property: native Form 1099-Q conserves non-negative gross/earnings/basis cents without inventing values", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 100, max: 5_000_000 }),
        fc.integer({ min: 0, max: 5_000_000 }),
        async (basisCents, earningsCents) => {
          const grossCents = basisCents + earningsCents;
          const res = await dispatchLocalSubmitExtraction({
            documents: [
              {
                form1099Qs: [
                  {
                    payerOrEmployerName: "College Savings Plan",
                    box1GrossDistribution: (grossCents / 100).toFixed(2),
                    box2Earnings: (earningsCents / 100).toFixed(2),
                    box3Basis: (basisCents / 100).toFixed(2),
                    box5AccountType: "529",
                  },
                ],
              },
            ],
          });
          expect(res.isError).toBeUndefined();
          const body = payloadOf(res);
          const draft = TaxReturnInputSchema.parse(body.draft);
          expect(draft.form1099Qs?.[0]?.box1GrossDistributionCents).toBe(grossCents);
          expect(draft.form1099Qs?.[0]?.box2EarningsCents).toBe(earningsCents);
          expect(draft.form1099Qs?.[0]?.box3BasisCents).toBe(basisCents);
        },
      ),
      { numRuns: 15 },
    );
  });
});

describe("BYOK ownerHints parity and form1099Qs counts", () => {
  it("advertises primaryNames and spouseNames, enforces limits, and forwards parsed ownerHints into BYOK ingest", async () => {
    const props = record.parse(LOCAL_INGEST_TOOL.inputSchema.properties);
    const expectedOwnerNameSchema = {
      oneOf: [
        { type: "string", maxLength: 8192 },
        { type: "array", items: { type: "string" } },
      ],
    };
    expect(props.primaryNames).toEqual(expectedOwnerNameSchema);
    expect(props.spouseNames).toEqual(expectedOwnerNameSchema);

    const dir = makeTempDir("taxharness-byok-owner-");
    const pdfPath = join(dir, "q529.pdf");
    await createSamplePdf(pdfPath, "Form 1099-Q Payments From Qualified Education Programs");
    process.env.OPENROUTER_API_KEY = "sk-or-test-key";

    const oversizedChars = await dispatchLocalIngestFiles({ paths: [pdfPath], useByokAi: true, primaryNames: "A".repeat(8193) });
    expect(oversizedChars.isError).toBe(true);
    expect(oversizedChars.content[0]?.text).toContain("8192");

    const tooManyNames = await dispatchLocalIngestFiles({
      paths: [pdfPath],
      useByokAi: true,
      primaryNames: Array.from({ length: 40 }, (_, i) => `Primary ${i}`),
      spouseNames: Array.from({ length: 25 }, (_, i) => `Spouse ${i}`),
    });
    expect(tooManyNames.isError).toBe(true);
    expect(tooManyNames.content[0]?.text).toContain("64");

    let capturedOwnerHints: { primaryNames: string[]; spouseNames: string[] } | undefined;
    const fakeIngest = vi.fn(async (_documents, _sessionId, _taxYear, deps): Promise<IngestPipelineResult> => {
      capturedOwnerHints = deps.ownerHints;
      return {
        taxInput: TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "mfj",
          state: "CA",
          roundingMode: "wholeDollar",
          form1099Qs: [
            {
              id: "byok-q-1",
              owner: "spouse",
              box1GrossDistributionCents: 300_000,
              box2EarningsCents: 50_000,
              box3BasisCents: 250_000,
              accountType: "529",
            },
          ],
        }),
        audit: [],
        recordSources: { w2s: {}, form1099Ints: {}, form1099Divs: {}, capitalLots: {} },
        telemetry: [],
        disagreements: [],
        totalCostUsd: 0.01,
        pagesNeedingReview: 0,
        duplicatesDropped: 0,
        importWarnings: [],
      };
    });

    const result = await dispatchLocalIngestFiles(
      {
        paths: [pdfPath],
        useByokAi: true,
        filingStatus: "mfj",
        state: "CA",
        primaryNames: "Jane Doe, J. Doe",
        spouseNames: ["John Doe", "Johnny Doe"],
      },
      { ingestFn: fakeIngest },
    );
    expect(result.isError).toBeUndefined();
    expect(capturedOwnerHints).toEqual({ primaryNames: ["Jane Doe", "J. Doe"], spouseNames: ["John Doe", "Johnny Doe"] });
    const body = record.parse(result.structuredContent);
    const counts = record.parse(body.counts);
    const parsedCounts = record.parse(body.parsedCounts);
    expect(counts.form1099Qs).toBe(1);
    expect(parsedCounts.form1099Qs).toBe(1);
  });
});

describe("Schedule K-1 engine acceptance and special-form replay deduplication", () => {
  it("accepts engine-shaped ScheduleK1Detail including negative loss fields and deduplicates replays without pathDigest", async () => {
    const engineK1Doc = {
      scheduleK1s: [
        {
          id: "k1-engine-1",
          owner: "primary",
          entityName: "Acme Ventures LP",
          form: "1065",
          limitedPartner: true,
          materialParticipation: false,
          ordinaryBusinessCents: -250_000,
          netRentalRealEstateCents: -50_000,
          guaranteedPaymentsCents: 100_000,
          interestCents: 15_000,
          ordinaryDividendsCents: 0,
          qualifiedDividendsCents: 0,
          netShortTermCapitalGainCents: -10_000,
          netLongTermCapitalGainCents: 40_000,
          netSection1231GainCents: 0,
          otherIncomeLossCents: 0,
          section179Cents: 0,
          selfEmploymentEarningsCents: 0,
          foreignTaxesPaidCents: 0,
          amtAdjustmentCents: 0,
          qbiIncomeCents: -250_000,
          qbiW2WagesCents: 0,
          qbiUbiaCents: 0,
          qbiIsSstb: false,
          qbiPtpIncomeCents: 0,
        },
      ],
    };

    const first = await dispatchLocalSubmitExtraction({ documents: [engineK1Doc] });
    expect(first.isError).toBeUndefined();
    const firstBody = payloadOf(first);
    expect(firstBody.needs_review).toEqual([]);
    expect(firstBody.appliedCount).toBe(1);
    expect(firstBody.documents).toMatchObject([{ status: "applied" }]);
    const draft = TaxReturnInputSchema.parse(firstBody.draft);
    expect(draft.scheduleK1s).toHaveLength(1);
    expect(draft.scheduleK1s?.[0]?.ordinaryBusinessCents).toBe(-250_000);

    const replay = await dispatchLocalSubmitExtraction({ draft: firstBody.draft, documents: [engineK1Doc] });
    expect(replay.isError).toBeUndefined();
    const replayBody = payloadOf(replay);
    expect(replayBody.appliedCount).toBe(0);
    expect(replayBody.deduplicatedCount).toBe(1);
    expect(replayBody.documents).toMatchObject([{ status: "duplicate" }]);
  });

  it("marks replayed native Form 1099-LTC and Form 1099-C documents as duplicate without pathDigest", async () => {
    const ltcDoc = {
      form1099Ltcs: [
        {
          payerOrEmployerName: "Care Life Insurance",
          box1GrossLtcBenefits: "$12,000.00",
          box2AcceleratedDeathBenefits: "$0.00",
          box3PerDiem: true,
          box4QualifiedContract: true,
          box5ChronicallyIll: true,
        },
      ],
    };
    const ltcFirst = await dispatchLocalSubmitExtraction({ documents: [ltcDoc] });
    expect(ltcFirst.isError).toBeUndefined();
    const ltcFirstBody = payloadOf(ltcFirst);
    expect(ltcFirstBody.appliedCount).toBe(1);

    const ltcReplay = await dispatchLocalSubmitExtraction({ draft: ltcFirstBody.draft, documents: [ltcDoc] });
    expect(ltcReplay.isError).toBeUndefined();
    const ltcReplayBody = payloadOf(ltcReplay);
    expect(ltcReplayBody.appliedCount).toBe(0);
    expect(ltcReplayBody.deduplicatedCount).toBeGreaterThanOrEqual(1);
    expect(ltcReplayBody.documents).toMatchObject([{ status: "duplicate" }]);

    const cDoc = {
      form1099Cs: [
        {
          payerOrEmployerName: "Example Credit Bank",
          box1DateOfIdentifiableEvent: "2025-05-01",
          box2AmountOfDebtDischarged: "$8,500.00",
          box3InterestIncluded: "$0.00",
          box4DebtDescription: "Credit card debt",
          box5PersonallyLiable: true,
        },
      ],
    };
    const cFirst = await dispatchLocalSubmitExtraction({ documents: [cDoc] });
    expect(cFirst.isError).toBeUndefined();
    const cFirstBody = payloadOf(cFirst);
    expect(cFirstBody.appliedCount).toBe(1);

    const cReplay = await dispatchLocalSubmitExtraction({ draft: cFirstBody.draft, documents: [cDoc] });
    expect(cReplay.isError).toBeUndefined();
    const cReplayBody = payloadOf(cReplay);
    expect(cReplayBody.appliedCount).toBe(0);
    expect(cReplayBody.deduplicatedCount).toBeGreaterThanOrEqual(1);
    expect(cReplayBody.documents).toMatchObject([{ status: "duplicate" }]);
  });
});

describe("Amendment export preflight and error-mapping parity", () => {
  const readyInput = {
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    roundingMode: "wholeDollar",
    federalDependentCredits: { dependents: [] },
    form1099Ints: [{ id: "int-private-id", payer: "Secret Private Bank", box1InterestCents: 228_000 }],
  };
  const readyAmendment = {
    original: { ...readyInput, form1099Ints: [] },
    previouslyAdjusted: false,
    reason: "income",
    confirmed: true,
    paidCents: 0,
    overpaymentCents: 0,
  };

  it("blocks unready packet exports with sanitized structured readiness payload before calling generatePacket", async () => {
    const outDir = makeTempDir("amend-preflight-");
    const generatePacket = vi.fn();
    const uncertainInput = {
      ...readyInput,
      w2s: [
        {
          id: "w-secret",
          employer: "Secret Employer LLC",
          owner: "primary",
          ownerUncertain: true,
          box1WagesCents: 5_000_000,
          box2FedWithheldCents: 0,
        },
      ],
    };

    const res = await amendReturn(
      { input: uncertainInput, amendment: readyAmendment, packet: true, outputDir: outDir },
      { generatePacket },
    );
    expect(res.isError).toBe(true);
    expect(generatePacket).not.toHaveBeenCalled();
    expect(readdirSync(outDir)).toEqual([]);
    const body = payloadOf(res);
    expect(body.error).toBe("export_blocked_not_ready");
    expect(typeof body.status).toBe("string");
    expect(body.status).not.toBe("ready");
    expect(Array.isArray(body.reasons)).toBe(true);
    expect(Array.isArray(body.invariants)).toBe(true);
    expect(body.baseline).toMatchObject({ status: expect.any(String), reasons: expect.any(Array), invariants: expect.any(Array) });
    expect(body.corrected).toMatchObject({ status: expect.any(String), reasons: expect.any(Array), invariants: expect.any(Array) });
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain(outDir);
    expect(serialized).not.toContain("Secret Employer LLC");
    expect(serialized).not.toContain("Secret Private Bank");
  });

  it("maps ExportValidationError and ExportReconciliationError to sanitized structured MCP payloads", async () => {
    const outDir = makeTempDir("amend-errors-");

    const valRes = await amendReturn(
      { input: readyInput, amendment: readyAmendment, packet: true, outputDir: outDir },
      {
        generatePacket: async () => {
          throw new ExportValidationError([
            { code: "text_truncation", formLabel: `Secret Private Bank ${outDir}`, fieldName: "f1040x.line1" },
          ]);
        },
      },
    );
    expect(valRes.isError).toBe(true);
    const valBody = payloadOf(valRes);
    expect(valBody.error).toBe("export_validation_failed");
    expect(valBody.code).toBe("text_truncation");
    expect(Array.isArray(valBody.issues)).toBe(true);
    expect(JSON.stringify(valBody)).not.toContain("Secret Private Bank");
    expect(JSON.stringify(valBody)).not.toContain(outDir);

    const recRes = await amendReturn(
      { input: readyInput, amendment: readyAmendment, packet: true, outputDir: outDir },
      {
        generatePacket: async () => {
          throw new ExportReconciliationError([{ scope: "f1040x", code: "line_mismatch", field: `Secret Private Bank ${outDir}` }]);
        },
      },
    );
    expect(recRes.isError).toBe(true);
    const recBody = payloadOf(recRes);
    expect(recBody.error).toBe("export_reconciliation_failed");
    expect(recBody.code).toBe("line_mismatch");
    expect(Array.isArray(recBody.issues)).toBe(true);
    expect(JSON.stringify(recBody)).not.toContain("Secret Private Bank");
    expect(JSON.stringify(recBody)).not.toContain(outDir);
  });

  it("keeps HTTP handleExportForm1040XPdf blocked readiness response unchanged via shared preflight", async () => {
    const app = new Hono<{ Bindings: TemplateAssetEnv }>();
    app.post("/api/export/1040x", (c) => handleExportForm1040XPdf(c));
    const uncertainInput = {
      ...readyInput,
      w2s: [
        {
          id: "w-http",
          employer: "HTTP Employer",
          owner: "primary",
          ownerUncertain: true,
          box1WagesCents: 5_000_000,
          box2FedWithheldCents: 0,
        },
      ],
    };
    const res = await app.request("/api/export/1040x", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: uncertainInput, amendment: readyAmendment }),
    });
    expect(res.status).toBe(422);
    const json = record.parse(await res.json());
    expect(json.error).toBe("export_blocked_not_ready");
    expect(Array.isArray(json.reasons)).toBe(true);
  });
});
