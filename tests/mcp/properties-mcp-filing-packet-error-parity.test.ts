import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildBlockedReadinessPayload,
  EXPORT_BLOCKED_ERROR,
  ExportReconciliationError,
  ExportValidationError,
  type FilingPacketTemplateLoaders,
  Form8949SheetLimitError,
  filingPacketErrorPayload,
  MAX_FORM_8949_PDF_SHEETS,
  mapFilingPacketError,
  PdfPacketLimitError,
  renderFullFilingPacketPdf,
  requiredCoreIrsTemplates,
} from "../../src/export/index.js";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { attachExtractionReviews, EXTRACTION_REVIEW_CODE, type ExtractionReview } from "../../src/mcp/core/review-queue.js";
import { createDiagnosticSanitizer } from "../../src/mcp/core/sanitize.js";
import {
  commitWrittenFiles,
  rollbackWrittenFiles,
  sanitizePacketError,
  type WrittenFile,
  writePdfExclusive,
} from "../../src/mcp/io/local-fs.js";
import { dispatchLocalFilingPacket, findTemplatesRoot, renderLocalFilingPacketPdf } from "../../src/mcp/packet/filing-packet.js";
import { formatCaughtFilingPacketError, formatRenderFullPacketError } from "../../src/mcp/packet/packet-errors.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { app, type Env } from "../../src/server/app.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { createHousehold, createHubReturn } from "../../src/workspace/hub.js";

const NO_TEMPLATES_ENV: Env = { LOAD_OFFICIAL_IRS_TEMPLATE: async () => undefined, LOAD_OFFICIAL_STATE_TEMPLATE: async () => undefined };

const NO_TEMPLATE_LOADERS: FilingPacketTemplateLoaders = {
  loadIrsTemplate: async () => undefined,
  loadSupportingTemplate: async () => undefined,
  loadStateTemplate: async () => undefined,
};

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseToolPayload(result: McpToolCallResult): Record<string, unknown> {
  return JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown>;
}

function extractCodes(items: unknown): string[] {
  if (!Array.isArray(items)) return [];
  return items.flatMap((entry) => (isRecord(entry) && typeof entry.code === "string" ? [entry.code] : []));
}

function makeReadyDraft(options: {
  wagesDollars: number;
  scheduleB?: boolean;
  schedule8812?: boolean;
  itemizedDollars?: number;
  employer?: string;
}): TaxReturnInputDraft {
  const wagesCents = options.wagesDollars * 100;
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    roundingMode: "wholeDollar",
    federalDependentCredits: {
      primaryTin: "work_ssn",
      specialSituations: false,
      dependents: options.schedule8812 ? [{ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }] : [],
    },
    ...(options.itemizedDollars !== undefined ? { itemizedDeductionsCents: options.itemizedDollars * 100 } : {}),
    ...(options.scheduleB ? { form1099Ints: [{ id: "int-1", payer: "Synthetic Bank", box1InterestCents: 250_000 }] } : {}),
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: options.employer ?? "Synthetic Employer",
        box1WagesCents: wagesCents,
        box2FedWithheldCents: Math.trunc(options.wagesDollars * 0.24) * 100,
      },
    ],
  };
}

function digestBytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

describe("property: unified filing packet error mapping parity across HTTP and MCP", () => {
  it("maps all four export error classes to structured sanitized payloads instead of opaque fallback strings", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: MAX_FORM_8949_PDF_SHEETS + 1, max: 500 }),
        fc.constantFrom("supporting_copies" as const, "packet_pages" as const),
        fc.integer({ min: 151, max: 900 }),
        fc.integer({ min: 40, max: 150 }),
        fc.stringMatching(/^[A-Za-z]{6,14} [A-Za-z]{6,14}$/),
        (sheetCount, limitKind, count, limit, secretLabel) => {
          const sanitize = createDiagnosticSanitizer([secretLabel]);

          const sheetErr = new Form8949SheetLimitError(sheetCount, MAX_FORM_8949_PDF_SHEETS);
          const mappedSheet = mapFilingPacketError(sheetErr, sanitize);
          expect(mappedSheet).toMatchObject({
            ok: false,
            code: "too_many_form_8949_sheets",
            status: 413,
            sheetCount,
            maxSheets: MAX_FORM_8949_PDF_SHEETS,
          });
          expect(formatCaughtFilingPacketError(sheetErr, sanitize)).toEqual(filingPacketErrorPayload(mappedSheet!));

          const packetLimitErr = new PdfPacketLimitError(limitKind, count, limit);
          const mappedLimit = mapFilingPacketError(packetLimitErr, sanitize);
          expect(mappedLimit).toMatchObject({
            ok: false,
            code: "pdf_packet_limit",
            status: 413,
            payload: { error: "pdf_packet_limit_exceeded", kind: limitKind, count, limit },
          });
          expect(formatCaughtFilingPacketError(packetLimitErr, sanitize)).toEqual({
            error: "pdf_packet_limit_exceeded",
            kind: limitKind,
            count,
            limit,
            message: mappedLimit?.message,
          });

          const validationErr = new ExportValidationError(
            [
              {
                code: "wrong_field_type",
                formLabel: `Form 1040 for ${secretLabel}`,
                fieldName: `topmost.${secretLabel}.f1_01`,
                expectedType: "PDFTextField",
                actualType: `Custom(${secretLabel})`,
              },
            ],
            "wrong_field_type",
          );
          const mcpValidation = formatCaughtFilingPacketError(validationErr, sanitize);
          expect(mcpValidation.error).toBe("export_validation_failed");
          expect(mcpValidation.code).toBe("wrong_field_type");
          expect(Array.isArray(mcpValidation.details)).toBe(true);
          expect(JSON.stringify(mcpValidation)).not.toContain(secretLabel);

          const reconcileErr = new ExportReconciliationError(
            [{ scope: "f1040", code: `mismatch_${secretLabel}`, field: `line_1_${secretLabel}` }],
            `reconcile_${secretLabel}`,
          );
          const mcpReconcile = formatCaughtFilingPacketError(reconcileErr, sanitize);
          expect(mcpReconcile.error).toBe("export_reconciliation_failed");
          expect(Array.isArray(mcpReconcile.details)).toBe(true);
          expect(JSON.stringify(mcpReconcile)).not.toContain(secretLabel);
        },
      ),
      { numRuns: 25 },
    );
  });

  it("returns matching blocked readiness payloads (status, reasons, manualSteps, invariants) across HTTP, dispatchLocalFilingPacket, and renderLocalFilingPacketPdf", async () => {
    const outDir = makeTempDir("prop-mcp-blocked-");
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 70_000, max: 160_000 }),
        fc.integer({ min: 20_000, max: 40_000 }),
        fc.stringMatching(/^SecretEmployer[A-Z]{4}$/),
        async (wagesDollars, itemizedDollars, employer) => {
          const draft = makeReadyDraft({ wagesDollars, itemizedDollars, employer });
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
          const httpBody = (await httpRes.json()) as Record<string, unknown>;
          expect(httpBody.error).toBe(EXPORT_BLOCKED_ERROR);

          const mcpRes = await dispatchLocalFilingPacket({ input: draft, outputDir: outDir });
          expect(mcpRes.isError).toBe(true);
          const mcpBody = parseToolPayload(mcpRes);
          expect(mcpBody.status).toBe(httpBody.status);
          expect(extractCodes(mcpBody.reasons)).toEqual(extractCodes(httpBody.reasons));
          expect(extractCodes(mcpBody.manualSteps)).toEqual(extractCodes(httpBody.manualSteps));
          expect(Array.isArray(mcpBody.invariants)).toBe(true);
          expect(JSON.stringify(mcpBody)).not.toContain(employer);

          const rendered = await renderLocalFilingPacketPdf(draft);
          expect(rendered.ok).toBe(false);
          if (!rendered.ok) {
            expect(rendered.details?.status).toBe(httpBody.status);
            expect(extractCodes(rendered.details?.reasons)).toEqual(extractCodes(httpBody.reasons));
            expect(extractCodes(rendered.details?.manualSteps)).toEqual(extractCodes(httpBody.manualSteps));
            expect(Array.isArray(rendered.details?.invariants)).toBe(true);
          }
        },
      ),
      { numRuns: 5 },
    );
  });

  it("propagates extractionReview manualSteps into dispatchLocalFilingPacket and renderLocalFilingPacketPdf blocked payloads", async () => {
    const outDir = makeTempDir("prop-mcp-manual-steps-");
    const draft = makeReadyDraft({ wagesDollars: 90_000, itemizedDollars: 25_000, schedule8812: true });
    const reviews: ExtractionReview[] = [
      { code: "LOW_CONFIDENCE_BOX", message: "Verify W-2 Box 1 against source PDF.", pathDigest: null, pageNumber: 1 },
    ];
    const rawWithReviews = { ...draft };
    attachExtractionReviews(rawWithReviews, reviews);

    const mcpRes = await dispatchLocalFilingPacket({ input: rawWithReviews, outputDir: outDir });
    expect(mcpRes.isError).toBe(true);
    const mcpBody = parseToolPayload(mcpRes);
    expect(mcpBody.status).toBe("draft");
    expect(extractCodes(mcpBody.reasons)).toContain(EXTRACTION_REVIEW_CODE);
    expect(extractCodes(mcpBody.manualSteps)).toContain("FORM_1040_DEPENDENT_DETAILS");
    expect(extractCodes(mcpBody.manualSteps)).toContain("SCHEDULE_8812_IDENTITY");

    const rendered = await renderLocalFilingPacketPdf(draft, undefined, reviews);
    expect(rendered.ok).toBe(false);
    if (!rendered.ok) {
      expect(rendered.details?.status).toBe("draft");
      expect(extractCodes(rendered.details?.reasons)).toContain(EXTRACTION_REVIEW_CODE);
      expect(extractCodes(rendered.details?.manualSteps)).toContain("FORM_1040_DEPENDENT_DETAILS");
      expect(extractCodes(rendered.details?.manualSteps)).toContain("SCHEDULE_8812_IDENTITY");
    }
  });

  it("computes identical missingTemplates across HTTP renderFullFilingPacketPdf, dispatchLocalFilingPacket, renderLocalFilingPacketPdf, and hub workpaper export", async () => {
    const outDir = makeTempDir("prop-mcp-missing-templates-");
    const hasLocal2025Templates = findTemplatesRoot(2025) !== null;

    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 65_000, max: 140_000 }),
        fc.boolean(),
        fc.boolean(),
        async (wagesDollars, scheduleB, schedule8812) => {
          const draft = makeReadyDraft({ wagesDollars, scheduleB, schedule8812 });
          const parsed = TaxReturnInputSchema.parse(draft);
          const result = calculateReturn(parsed);

          const expectedMissing = requiredCoreIrsTemplates(parsed, result);
          expect(expectedMissing).toContain("f1040");
          expect(expectedMissing).toContain("f1040sd");
          expect(expectedMissing).toContain("f8949");
          expect(expectedMissing.includes("f1040sb")).toBe(scheduleB);
          expect(expectedMissing.includes("f1040s8")).toBe(schedule8812);

          const serviceRes = await renderFullFilingPacketPdf(parsed, NO_TEMPLATE_LOADERS);
          expect(serviceRes.ok).toBe(false);
          if (!serviceRes.ok) {
            expect(serviceRes.code).toBe("irs_template_unavailable");
            if (serviceRes.code === "irs_template_unavailable") {
              expect(serviceRes.missingTemplates).toEqual(expectedMissing);
            }
          }

          if (!hasLocal2025Templates) {
            const mcpRes = await dispatchLocalFilingPacket({ input: draft, outputDir: outDir });
            expect(mcpRes.isError).toBe(true);
            const mcpBody = parseToolPayload(mcpRes);
            expect(mcpBody.code).toBe("irs_template_unavailable");
            expect(mcpBody.missingTemplates).toEqual(expectedMissing);
            expect(String(mcpBody.error)).toContain("Official IRS templates not found locally");

            const localPdf = await renderLocalFilingPacketPdf(draft);
            expect(localPdf.ok).toBe(false);
            if (!localPdf.ok) {
              expect(localPdf.details?.code).toBe("irs_template_unavailable");
              expect(localPdf.details?.missingTemplates).toEqual(expectedMissing);
              expect(localPdf.error).toContain("Official IRS templates not found locally");
            }
          }
        },
      ),
      { numRuns: 6 },
    );

    if (!hasLocal2025Templates) {
      const base = makeTempDir("prop-mcp-hub-missing-");
      const root = join(base, "ws");
      const now = "2026-05-01T00:00:00.000Z";
      const household = createHousehold(root, "Home", now).id;
      const entry = createHubReturn(root, {
        householdId: household,
        taxYear: 2025,
        label: "2025",
        input: makeReadyDraft({ wagesDollars: 80_000, scheduleB: true }),
        now,
      });
      const wpRes = await dispatchWorkspaceTool(
        "taxharness_workspace_export_workpaper",
        { workspace: entry.workspaceId, mode: "full", includeFilingPacket: true, outputDir: join(base, "out") },
        { root, now: () => now },
      );
      expect(wpRes.isError).toBe(true);
      const wpBody = parseToolPayload(wpRes);
      expect(wpBody.code).toBe("irs_template_unavailable");
      expect(wpBody.missingTemplates).toEqual(["f1040", "f1040sb", "f1040sd", "f8949"]);
      expect(String(wpBody.error)).toContain("Official IRS templates not found locally");
    }
  });

  it("formats schedule_8812_template_missing and blocked readiness helpers consistently", () => {
    const formatted8812 = formatRenderFullPacketError(
      {
        ok: false,
        code: "schedule_8812_template_missing",
        status: 503,
        message: "Official IRS Schedule 8812 template not found for 2025.",
      },
      [],
      (text) => text,
    );
    expect(formatted8812).toEqual({
      ok: false,
      error: "Official IRS Schedule 8812 template not found for 2025.",
      details: { code: "schedule_8812_template_missing" },
    });

    const blocked = buildBlockedReadinessPayload({
      status: "draft",
      reasons: [{ code: "TEST_REASON", message: "Resolve item" }],
      manualSteps: [{ code: "TEST_STEP", message: "Confirm item" }],
    });
    expect(blocked).toEqual({
      error: "Export blocked: return is not filing-ready.",
      status: "draft",
      reasons: [{ code: "TEST_REASON", message: "Resolve item" }],
      manualSteps: [{ code: "TEST_STEP", message: "Confirm item" }],
      invariants: [],
    });
  });

  it("preserves PR 853 overwrite backup/rollback and filesystem error sanitization", () => {
    fc.assert(
      fc.property(
        fc.uint8Array({ minLength: 16, maxLength: 128 }),
        fc.uint8Array({ minLength: 16, maxLength: 128 }),
        (originalBytes, replacementBytes) => {
          const dir = makeTempDir("prop-local-fs-rollback-");
          const existingPath = join(dir, "01-federal-1040-packet.pdf");
          const newPath = join(dir, "00-cover-checklist.pdf");
          writeFileSync(existingPath, originalBytes);

          const written: WrittenFile[] = [];
          writePdfExclusive(existingPath, replacementBytes, written, true);
          writePdfExclusive(newPath, replacementBytes, written, true);
          rollbackWrittenFiles(written);

          expect(digestBytes(readFileSync(existingPath))).toBe(digestBytes(originalBytes));
          expect(existsSync(newPath)).toBe(false);
          expect(readdirSync(dir)).toEqual(["01-federal-1040-packet.pdf"]);

          const committed: WrittenFile[] = [];
          writePdfExclusive(existingPath, replacementBytes, committed, true);
          commitWrittenFiles(committed);
          expect(digestBytes(readFileSync(existingPath))).toBe(digestBytes(replacementBytes));
          expect(readdirSync(dir)).toEqual(["01-federal-1040-packet.pdf"]);
        },
      ),
      { numRuns: 10 },
    );

    const makeErrno = (code: string) => Object.assign(new Error(`fs ${code}`), { code });
    for (const code of ["EEXIST", "ELOOP", "EACCES", "EPERM"] as const) {
      const err = makeErrno(code);
      expect(formatCaughtFilingPacketError(err, (t) => t)).toEqual({ error: sanitizePacketError(err) });
    }
    expect(sanitizePacketError(makeErrno("EEXIST"))).toContain("overwrite: true");
  });
});
