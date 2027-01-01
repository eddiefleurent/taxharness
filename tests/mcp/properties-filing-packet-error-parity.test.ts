import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildMissingTemplatesPayload,
  EXPORT_BLOCKED_ERROR,
  ExportReconciliationError,
  ExportValidationError,
  Form8949SheetLimitError,
  MAX_FORM_8949_PDF_SHEETS,
  mapFilingPacketError,
  PdfPacketLimitError,
  renderFullFilingPacketPdf,
  requiredCoreIrsTemplates,
} from "../../src/export/index.js";
import { createDiagnosticSanitizer } from "../../src/mcp/core/sanitize.js";
import { dispatchLocalFilingPacket, findTemplatesRoot, renderLocalFilingPacketPdf } from "../../src/mcp/packet/filing-packet.js";
import { formatRenderedPacketError, mapLocalPacketCatchError, mcpPostGenBlockedPayload } from "../../src/mcp/packet/packet-error.js";
import { app, type Env } from "../../src/server/app.js";
import { type FederalDependent, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const NO_TEMPLATES_ENV: Env = { LOAD_OFFICIAL_IRS_TEMPLATE: async () => undefined, LOAD_OFFICIAL_STATE_TEMPLATE: async () => undefined };
const DUMMY_PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]);
const FALLBACK_ERROR = "Failed to generate or write filing packet.";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractCodes(value: unknown, key: string): string[] {
  if (!isRecord(value) || !Array.isArray(value[key])) return [];
  return value[key].flatMap((entry) => (isRecord(entry) && typeof entry.code === "string" ? [entry.code] : []));
}

function makeDraft(options: {
  wagesDollars: number;
  itemizedDollars?: number;
  childCount?: number;
  interestDollars?: number;
  employer?: string;
  taxYear?: 2024 | 2025;
}): TaxReturnInputDraft {
  const child: FederalDependent = { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" };
  const dependents = Array<FederalDependent>(options.childCount ?? 0).fill(child);
  return {
    taxYear: options.taxYear ?? 2025,
    filingStatus: "single",
    state: "none",
    roundingMode: "wholeDollar",
    federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents },
    ...(options.itemizedDollars !== undefined ? { itemizedDeductionsCents: options.itemizedDollars * 100 } : {}),
    ...(options.interestDollars !== undefined
      ? {
          form1099Ints: [
            {
              id: "int-1",
              payer: "Savings Bank",
              box1InterestCents: options.interestDollars * 100,
              box3UsTreasuryInterestCents: 0,
              box4FedWithheldCents: 0,
            },
          ],
        }
      : {}),
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: options.employer ?? "Employer 1",
        box1WagesCents: options.wagesDollars * 100,
        box2FedWithheldCents: Math.trunc(options.wagesDollars * 0.22) * 100,
      },
    ],
  };
}

describe("property: HTTP-to-MCP filing packet error mapping parity", () => {
  it("returns matching status, reasons, manualSteps, and invariants on blocked draft returns across HTTP and MCP", async () => {
    const tmpDir = realpathSync(mkdtempSync(join(tmpdir(), "prop-packet-blocked-")));
    try {
      const samples: Array<{ wagesDollars: number; itemizedDollars: number; childCount: number; secretLabel: string }> = [];
      runProperty({
        name: "generate-blocked-draft-with-dependents",
        runs: 6,
        baseSeed: 0x2026_0501,
        generate: (rng) => ({
          wagesDollars: rng.int(70_000, 160_000),
          itemizedDollars: rng.int(20_000, 42_000),
          childCount: rng.int(1, 3),
          secretLabel: `SecretCorp${rng.int(1000, 9999)}`,
        }),
        check: (sample) => {
          samples.push(sample);
        },
      });

      for (const { wagesDollars, itemizedDollars, childCount, secretLabel } of samples) {
        const draft = makeDraft({ wagesDollars, itemizedDollars, childCount, employer: secretLabel });
        const httpRes = await app.request(
          "http://localhost/api/export/pdf",
          {
            method: "POST",
            headers: { "content-type": "application/json", "x-taxharness-request": "1", origin: "http://localhost" },
            body: JSON.stringify(draft),
          },
          NO_TEMPLATES_ENV,
        );
        expect(httpRes.status).toBe(422);
        const httpBody: unknown = await httpRes.json();
        expect(isRecord(httpBody) ? httpBody.error : null).toBe(EXPORT_BLOCKED_ERROR);
        const expectedReasons = extractCodes(httpBody, "reasons");
        const expectedManualSteps = extractCodes(httpBody, "manualSteps");
        expect(expectedReasons).toContain("SCHEDULE_A_DETAIL_MISSING");
        expect(expectedManualSteps).toContain("FORM_1040_DEPENDENT_DETAILS");
        expect(expectedManualSteps).toContain("SCHEDULE_8812_IDENTITY");

        const mcpRes = await dispatchLocalFilingPacket({ input: draft, outputDir: tmpDir });
        expect(mcpRes.isError).toBe(true);
        const mcpText = mcpRes.content[0]?.text ?? "{}";
        expect(mcpText.includes(secretLabel)).toBe(false);
        const mcpBody: unknown = JSON.parse(mcpText);
        expect(isRecord(mcpBody) ? mcpBody.status : null).toBe("draft");
        expect(extractCodes(mcpBody, "reasons")).toEqual(expectedReasons);
        expect(extractCodes(mcpBody, "manualSteps")).toEqual(expectedManualSteps);
        expect(isRecord(mcpBody) && Array.isArray(mcpBody.invariants)).toBe(true);

        const localPdf = await renderLocalFilingPacketPdf(draft);
        expect(localPdf.ok).toBe(false);
        if (!localPdf.ok) {
          expect(isRecord(localPdf.payload)).toBe(true);
          expect(JSON.stringify(localPdf.payload).includes(secretLabel)).toBe(false);
          expect(isRecord(localPdf.payload) ? localPdf.payload.status : null).toBe("draft");
          expect(extractCodes(localPdf.payload, "reasons")).toEqual(expectedReasons);
          expect(extractCodes(localPdf.payload, "manualSteps")).toEqual(expectedManualSteps);
          expect(isRecord(localPdf.payload) && Array.isArray(localPdf.payload.invariants)).toBe(true);
        }
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("includes matching missingTemplates across renderFullFilingPacketPdf, HTTP, and MCP when local templates are absent", async () => {
    const tmpDir = realpathSync(mkdtempSync(join(tmpdir(), "prop-packet-missing-")));
    try {
      const samples: Array<{ wagesDollars: number; needsScheduleB: boolean; needsSchedule8812: boolean }> = [];
      runProperty({
        name: "generate-missing-template-matrix",
        runs: 8,
        baseSeed: 0x2026_0502,
        generate: (rng) => ({ wagesDollars: rng.int(55_000, 140_000), needsScheduleB: rng.bool(), needsSchedule8812: rng.bool() }),
        check: (sample) => {
          samples.push(sample);
        },
      });

      const localTemplatesMissing = findTemplatesRoot(2025) === null;
      for (const { wagesDollars, needsScheduleB, needsSchedule8812 } of samples) {
        const draft = makeDraft({ wagesDollars, childCount: needsSchedule8812 ? 1 : 0, interestDollars: needsScheduleB ? 2_500 : 0 });
        const parsed = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(parsed);

        const expectedRequired = requiredCoreIrsTemplates(parsed, result);
        expect(expectedRequired.includes("f1040sb")).toBe(needsScheduleB);
        expect(expectedRequired.includes("f1040s8")).toBe(needsSchedule8812);

        const rendered = await renderFullFilingPacketPdf(parsed, {
          loadIrsTemplate: async () => undefined,
          loadStateTemplate: async () => undefined,
        });
        expect(rendered.ok).toBe(false);
        if (!rendered.ok) {
          expect(rendered.code).toBe("irs_template_unavailable");
          if (rendered.code === "irs_template_unavailable") {
            expect(rendered.missingTemplates).toEqual(expectedRequired);
          }
          const formatted = formatRenderedPacketError(rendered, result.invariants, (t) => t);
          expect(formatted.payload.code).toBe("irs_template_unavailable");
          expect(formatted.payload.missingTemplates).toEqual(expectedRequired);
        }

        const httpRes = await app.request(
          "http://localhost/api/export/pdf",
          {
            method: "POST",
            headers: { "content-type": "application/json", "x-taxharness-request": "1", origin: "http://localhost" },
            body: JSON.stringify(draft),
          },
          NO_TEMPLATES_ENV,
        );
        expect(httpRes.status).toBe(503);
        const httpBody: unknown = await httpRes.json();
        expect(httpBody).toEqual({ error: "irs_template_unavailable", missingTemplates: expectedRequired });

        const missingPayload = buildMissingTemplatesPayload(2025, expectedRequired);
        expect(missingPayload.code).toBe("irs_template_unavailable");
        expect(missingPayload.missingTemplates).toEqual(expectedRequired);
        expect(missingPayload.error.includes("make fetch-forms")).toBe(true);

        if (localTemplatesMissing) {
          const mcpRes = await dispatchLocalFilingPacket({ input: draft, outputDir: tmpDir });
          expect(mcpRes.isError).toBe(true);
          const mcpBody: unknown = JSON.parse(mcpRes.content[0]?.text ?? "{}");
          expect(isRecord(mcpBody) ? mcpBody.code : null).toBe("irs_template_unavailable");
          expect(isRecord(mcpBody) ? mcpBody.missingTemplates : null).toEqual(expectedRequired);
          expect(isRecord(mcpBody) && String(mcpBody.error).includes("make fetch-forms")).toBe(true);

          const localPdf = await renderLocalFilingPacketPdf(draft);
          expect(localPdf.ok).toBe(false);
          if (!localPdf.ok) {
            expect(isRecord(localPdf.payload) ? localPdf.payload.code : null).toBe("irs_template_unavailable");
            expect(isRecord(localPdf.payload) ? localPdf.payload.missingTemplates : null).toEqual(expectedRequired);
          }
        }

        if (needsSchedule8812) {
          const onlyS8 = await renderFullFilingPacketPdf(parsed, {
            loadIrsTemplate: async (key) => (key === "f1040s8" ? undefined : DUMMY_PDF),
            loadStateTemplate: async () => undefined,
          });
          expect(onlyS8.ok).toBe(false);
          if (!onlyS8.ok) {
            expect(onlyS8.code).toBe("schedule_8812_template_missing");
            const formatted = formatRenderedPacketError(onlyS8, result.invariants, (t) => t);
            expect(formatted.payload.code).toBe("schedule_8812_template_missing");
            expect(formatted.payload.missingTemplates).toEqual(["f1040s8"]);
          }
          const postGen = mcpPostGenBlockedPayload({ status: "draft", reasons: [], manualSteps: [] }, [], ["f1040s8"], true, (t) => t);
          expect(postGen.code).toBe("schedule_8812_template_missing");
          expect(postGen.missingTemplates).toEqual(["f1040s8"]);
          expect(Array.isArray(postGen.manualSteps)).toBe(true);
        }
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("maps all four export error classes identically across HTTP and MCP with PII sanitization", async () => {
    runProperty({
      name: "four-export-error-classes-parity-and-sanitization",
      runs: 12,
      baseSeed: 0x2026_0503,
      generate: (rng) => ({
        sheetCount: rng.int(MAX_FORM_8949_PDF_SHEETS + 1, MAX_FORM_8949_PDF_SHEETS + 40),
        limitKind: rng.bool() ? ("supporting_copies" as const) : ("packet_pages" as const),
        limitCount: rng.int(160, 300),
        limitMax: rng.int(40, 150),
        secretLabel: `PrivateEmployer${rng.int(10_000, 99_999)}`,
      }),
      check: ({ sheetCount, limitKind, limitCount, limitMax, secretLabel }) => {
        const sanitize = createDiagnosticSanitizer([secretLabel]);

        const err8949 = new Form8949SheetLimitError(sheetCount, MAX_FORM_8949_PDF_SHEETS);
        const mapped8949 = mapFilingPacketError(err8949, sanitize);
        const catch8949 = mapLocalPacketCatchError(err8949, sanitize);
        expect(mapped8949?.kind).toBe("too_many_form_8949_sheets");
        expect(mapped8949?.httpStatus).toBe(413);
        expect(catch8949.error).not.toBe(FALLBACK_ERROR);
        expect(catch8949.payload).toEqual({
          error: "too_many_form_8949_sheets",
          sheetCount,
          maxSheets: MAX_FORM_8949_PDF_SHEETS,
          message: err8949.message,
        });

        const errLimit = new PdfPacketLimitError(limitKind, limitCount, limitMax);
        const mappedLimit = mapFilingPacketError(errLimit, sanitize);
        const catchLimit = mapLocalPacketCatchError(errLimit, sanitize);
        expect(mappedLimit?.kind).toBe("pdf_packet_limit");
        expect(mappedLimit?.httpStatus).toBe(413);
        expect(catchLimit.error).not.toBe(FALLBACK_ERROR);
        expect(catchLimit.payload).toEqual({
          error: "pdf_packet_limit_exceeded",
          kind: limitKind,
          count: limitCount,
          limit: limitMax,
          message: errLimit.message,
        });

        const errVal = new ExportValidationError([
          {
            code: "missing_field",
            formLabel: `Form 1040 (${secretLabel})`,
            fieldName: `f1_${secretLabel}`,
            expectedType: "PDFTextField",
            actualType: `BadType_${secretLabel}`,
          },
        ]);
        const mappedVal = mapFilingPacketError(errVal, sanitize);
        const catchVal = mapLocalPacketCatchError(errVal, sanitize);
        expect(mappedVal?.kind).toBe("export_validation_failed");
        expect(mappedVal?.httpStatus).toBe(422);
        expect(catchVal.error).not.toBe(FALLBACK_ERROR);
        expect(catchVal.payload?.error).toBe("export_validation_failed");
        expect(catchVal.payload?.code).toBe("missing_field");
        expect(JSON.stringify(catchVal.payload).includes(secretLabel)).toBe(false);

        const errRec = new ExportReconciliationError([{ scope: "f1040", code: `MISMATCH_${secretLabel}`, field: `line1a_${secretLabel}` }]);
        const mappedRec = mapFilingPacketError(errRec, sanitize);
        const catchRec = mapLocalPacketCatchError(errRec, sanitize);
        expect(mappedRec?.kind).toBe("export_reconciliation_failed");
        expect(mappedRec?.httpStatus).toBe(422);
        expect(catchRec.error).not.toBe(FALLBACK_ERROR);
        expect(catchRec.payload?.error).toBe("export_reconciliation_failed");
        expect(JSON.stringify(catchRec.payload).includes(secretLabel)).toBe(false);

        const fsErr = Object.assign(new Error("exists"), { code: "EEXIST" });
        const catchFs = mapLocalPacketCatchError(fsErr, sanitize);
        expect(catchFs.payload).toBeUndefined();
        expect(catchFs.error.includes("overwrite: true")).toBe(true);
      },
    });
  });

  it("guards calculateReturn exceptions inside dispatchLocalFilingPacket and renderLocalFilingPacketPdf", async () => {
    const tmpDir = realpathSync(mkdtempSync(join(tmpdir(), "prop-packet-calc-")));
    try {
      const huge = Number.MAX_SAFE_INTEGER - 1_000;
      const overflowInput: TaxReturnInputDraft = {
        taxYear: 2025,
        filingStatus: "single",
        state: "none",
        roundingMode: "wholeDollar",
        federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
        w2s: [
          { id: "w1", owner: "primary", employer: "A", box1WagesCents: huge, box2FedWithheldCents: 0 },
          { id: "w2", owner: "primary", employer: "B", box1WagesCents: huge, box2FedWithheldCents: 0 },
        ],
      };

      const mcpRes = await dispatchLocalFilingPacket({ input: overflowInput, outputDir: tmpDir });
      expect(mcpRes.isError).toBe(true);
      expect(JSON.parse(mcpRes.content[0]?.text ?? "{}")).toEqual({ error: "Export blocked: unresolved tax invariants.", invariants: [] });

      const localPdf = await renderLocalFilingPacketPdf(overflowInput);
      expect(localPdf.ok).toBe(false);
      if (!localPdf.ok) {
        expect(localPdf.error).toBe("Export blocked: unresolved tax invariants.");
        expect(localPdf.payload).toEqual({ error: "Export blocked: unresolved tax invariants.", invariants: [] });
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
