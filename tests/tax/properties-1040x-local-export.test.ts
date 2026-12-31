import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { ParseSpeeds, PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { FORM_1040X_FIELDS, FORM_1040X_LINE_FIELDS } from "../../src/export/federal/f1040x-field-map.js";
import { generateAmendmentPacket, MissingStatePaymentsError, preflightAmendmentExport } from "../../src/export/index.js";
import { amendReturn } from "../../src/mcp/packet/amend.js";
import { app, type Env } from "../../src/server/app.js";
import { loadOfficialIrsTemplate, loadOfficialStateTemplate } from "../../src/server/ingest/templates.js";
import { localTemplatePath } from "../../src/server/paths.js";
import type { StateCode, TaxReturnInput } from "../../src/tax/core/schemas.js";
import { AuditInputSchema } from "../../src/tax/index.js";

function readyReturn(taxYear: 2024 | 2025, wagesCents: number, state: StateCode = "none"): TaxReturnInput {
  return AuditInputSchema.parse({
    taxYear,
    filingStatus: "single",
    state,
    roundingMode: "wholeDollar",
    form2210: { priorYearTaxCents: 0, priorYearAgiCents: 0 },
    federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Acme Corp",
        box1WagesCents: wagesCents,
        box2FedWithheldCents: 10_000_00,
        ...(state !== "none" ? { state, box16StateWagesCents: wagesCents, box17StateWithheldCents: 3_000_00 } : {}),
      },
    ],
  });
}

function amendmentPayload(
  taxYear: 2024 | 2025,
  originalWages = 85_000_00,
  correctedWages = 95_000_00,
  state: StateCode = "none",
  statePayments?: Record<string, { paidCents: number; overpaymentCents: number }>,
) {
  return {
    input: readyReturn(taxYear, correctedWages, state),
    amendment: {
      original: readyReturn(taxYear, originalWages, state),
      previouslyAdjusted: false,
      paidCents: 0,
      overpaymentCents: 0,
      ...(statePayments !== undefined ? { statePayments } : {}),
      reason: "income",
      confirmed: true,
    },
  };
}

function post1040X(body: unknown, env?: Env, query = "?form=1040x"): Promise<Response> {
  return Promise.resolve(
    app.request(
      `/api/export/pdf${query}`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
      env,
    ),
  );
}

const REAL_1040X_PATH = "assets/forms/2025/f1040x.pdf";
const REAL_1040_PATH = "assets/forms/2025/f1040.pdf";

function diskTemplatesEnv(): Env {
  return {
    LOAD_OFFICIAL_IRS_TEMPLATE: async (key) => {
      const file = join("assets", "forms", "2025", `${key}.pdf`);
      return existsSync(file) ? readFileSync(file) : undefined;
    },
    LOAD_OFFICIAL_STATE_TEMPLATE: async (key) => {
      const file = join("assets", "forms", "2025", "states", `${key}.pdf`);
      return existsSync(file) ? readFileSync(file) : undefined;
    },
  };
}

describe("POST /api/export/pdf?form=1040x", () => {
  it("rejects unsupported mode query parameter", async () => {
    const res = await post1040X(amendmentPayload(2025), {}, "?form=1040x&mode=transfer-sheet");
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "unsupported_pdf_mode" });
  });

  it("rejects invalid state query parameter with 400 invalid_state_code", async () => {
    for (const badState of ["", "none", "ZZ", "invalid"]) {
      const res = await post1040X(amendmentPayload(2025), {}, `?form=1040x&state=${encodeURIComponent(badState)}`);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_state_code" });
    }
  });

  it("rejects mismatched baseline inputs with 400 invalid_amendment_request", async () => {
    const payload = amendmentPayload(2025);
    payload.amendment.original = readyReturn(2024, 85_000_00);
    const res = await post1040X(payload, {});
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_amendment_request" });
  });

  it("blocks unready returns with 422 export_blocked_not_ready", async () => {
    const centsOriginal = AuditInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: "cents",
      form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: 50_000_00 }],
    });
    const centsCorrected = AuditInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: "cents",
      form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: 60_000_00 }],
    });
    const res = await post1040X(
      {
        input: centsCorrected,
        amendment: {
          original: centsOriginal,
          previouslyAdjusted: false,
          paidCents: 0,
          overpaymentCents: 0,
          reason: "income",
          confirmed: true,
        },
      },
      {},
    );
    expect(res.status).toBe(422);
    const body = z.object({ error: z.string(), status: z.string(), reasons: z.array(z.unknown()) }).parse(await res.json());
    expect(body.error).toBe("export_blocked_not_ready");
    expect(body.status).toBe("draft");
    expect(body.reasons.length).toBeGreaterThan(0);
  });

  it("loads continuous-use f1040x for non-2025 years instead of returning export_year_unsupported", async () => {
    const requested: Array<{ key: string; taxYear: number | undefined }> = [];
    const res = await post1040X(amendmentPayload(2024), {
      LOAD_OFFICIAL_IRS_TEMPLATE: async (key, taxYear) => {
        requested.push({ key, taxYear });
        return undefined;
      },
    });
    expect(requested).toEqual([{ key: "f1040x", taxYear: 2024 }]);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "form_1040x_template_unavailable" });
  });

  it("rejects a tampered or non-pinned f1040x template with 503", async () => {
    const fakeDoc = await PDFDocument.create();
    fakeDoc.addPage();
    const fakeBytes = await fakeDoc.save();
    const res = await post1040X(amendmentPayload(2025), {
      LOAD_OFFICIAL_IRS_TEMPLATE: async (key) => (key === "f1040x" ? fakeBytes : undefined),
    });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "form_1040x_template_unavailable" });
  });

  it.skipIf(!existsSync(REAL_1040X_PATH))("returns 503 irs_template_unavailable when a 2025 core federal template is missing", async () => {
    const templateBytes = readFileSync(REAL_1040X_PATH);
    const res = await post1040X(amendmentPayload(2025), {
      LOAD_OFFICIAL_IRS_TEMPLATE: async (key) => (key === "f1040x" ? templateBytes : undefined),
    });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "irs_template_unavailable" });
  });

  it.skipIf(!existsSync(REAL_1040X_PATH))(
    "exports 2024 standalone Form 1040-X draft packet with checklist",
    async () => {
      const templateBytes = readFileSync(REAL_1040X_PATH);
      const env: Env = { LOAD_OFFICIAL_IRS_TEMPLATE: async (key) => (key === "f1040x" ? templateBytes : undefined) };
      const res = await post1040X(amendmentPayload(2024), env);
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toBe("application/pdf");
      expect(res.headers.get("Content-Disposition")).toBe('attachment; filename="taxharness-2024-form-1040x.pdf"');
      const doc = await PDFDocument.load(await res.arrayBuffer(), { parseSpeed: ParseSpeeds.Fastest });
      expect(doc.getPageCount()).toBe(3);
      const form = doc.getForm();
      const line1 = FORM_1040X_LINE_FIELDS["1"];
      if (!line1) throw new Error("Missing Form 1040-X Line 1 field mapping");
      expect(form.getTextField(`f1040x.${line1[0]}`).getText()).toBe("85,000");
      expect(form.getTextField(`f1040x.${line1[1]}`).getText()).toBe("10,000");
      expect(form.getTextField(`f1040x.${line1[2]}`).getText()).toBe("95,000");
      expect(form.getTextField(`f1040x.${FORM_1040X_FIELDS.taxYear}`).getText()).toBe("2024");
      expect(form.getTextField(`f1040x.${FORM_1040X_FIELDS.part2Explanation}`).getText()).toContain("income");
    },
    30_000,
  );

  it("blocks changed taxable states with 422 missing_state_payments before template loading and allows explicit statePayments", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<StateCode>("CA", "NY", "IL", "NC"),
        fc.integer({ min: 50_000, max: 120_000 }),
        fc.integer({ min: 2_000, max: 25_000 }),
        fc.integer({ min: 0, max: 150_000 }),
        fc.integer({ min: 0, max: 150_000 }),
        async (state, baseWagesDollars, deltaDollars, paidCents, overpaymentCents) => {
          const originalWages = baseWagesDollars * 100;
          const correctedWages = (baseWagesDollars + deltaDollars) * 100;
          const otherState: StateCode = state === "CA" ? "NY" : "CA";

          for (const query of ["?form=1040x", `?form=1040x&state=${state}`]) {
            for (const missing of [undefined, { [otherState]: { paidCents: 0, overpaymentCents: 0 } }]) {
              let templateLoads = 0;
              const countingEnv: Env = {
                LOAD_OFFICIAL_IRS_TEMPLATE: async () => {
                  templateLoads += 1;
                  return undefined;
                },
                LOAD_OFFICIAL_STATE_TEMPLATE: async () => {
                  templateLoads += 1;
                  return undefined;
                },
              };
              const blocked = await post1040X(amendmentPayload(2025, originalWages, correctedWages, state, missing), countingEnv, query);
              expect(blocked.status).toBe(422);
              expect(templateLoads).toBe(0);
              const body = z
                .object({ error: z.string(), missingStates: z.array(z.string()), message: z.string() })
                .parse(await blocked.json());
              expect(body.error).toBe("missing_state_payments");
              expect(body.missingStates).toEqual([state]);
              expect(body.message).toContain(`amendment.statePayments.${state}`);
            }

            for (const explicit of [{ [state]: { paidCents: 0, overpaymentCents: 0 } }, { [state]: { paidCents, overpaymentCents } }]) {
              let templateLoads = 0;
              const countingEnv: Env = {
                LOAD_OFFICIAL_IRS_TEMPLATE: async () => {
                  templateLoads += 1;
                  return undefined;
                },
                LOAD_OFFICIAL_STATE_TEMPLATE: async () => {
                  templateLoads += 1;
                  return undefined;
                },
              };
              const passedGate = await post1040X(
                amendmentPayload(2025, originalWages, correctedWages, state, explicit),
                countingEnv,
                query,
              );
              expect(passedGate.status).toBe(503);
              expect(templateLoads).toBeGreaterThan(0);
            }
          }
        },
      ),
      { numRuns: 8 },
    );
  });

  it("does not trigger missing_state_payments for unchanged states or no-income-tax states", async () => {
    for (const [originalWages, correctedWages, state] of [
      [85_000_00, 85_000_00, "CA"],
      [85_000_00, 95_000_00, "TX"],
      [85_000_00, 95_000_00, "FL"],
    ] as const) {
      let templateLoads = 0;
      const res = await post1040X(amendmentPayload(2025, originalWages, correctedWages, state), {
        LOAD_OFFICIAL_IRS_TEMPLATE: async () => {
          templateLoads += 1;
          return undefined;
        },
      });
      expect(res.status).toBe(503);
      expect(templateLoads).toBeGreaterThan(0);
    }
  });

  it("enforces missing_state_payments parity across library preflight, generateAmendmentPacket, HTTP, and MCP packet export", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<StateCode>("NC", "CA", "NY", "IL"),
        fc.integer({ min: 50_000, max: 110_000 }),
        fc.integer({ min: 2_000, max: 20_000 }),
        async (state, baseWagesDollars, deltaDollars) => {
          const original = readyReturn(2025, baseWagesDollars * 100, state);
          const corrected = readyReturn(2025, (baseWagesDollars + deltaDollars) * 100, state);
          const omittedAmendment = {
            original,
            previouslyAdjusted: false,
            paidCents: 0,
            overpaymentCents: 0,
            reason: "income" as const,
            confirmed: true as const,
          };
          const explicitAmendment = { ...omittedAmendment, statePayments: { [state]: { paidCents: 0, overpaymentCents: 0 } } };

          const preflightBlocked = preflightAmendmentExport(corrected, omittedAmendment, [], { mode: "packet" });
          expect(preflightBlocked.ok).toBe(false);
          if (preflightBlocked.ok || preflightBlocked.error !== "missing_state_payments") {
            throw new Error("Expected missing_state_payments from preflightAmendmentExport");
          }
          expect(preflightBlocked.missingStates).toEqual([state]);

          const preflightDraft = preflightAmendmentExport(corrected, omittedAmendment, [], { mode: "draft" });
          expect(preflightDraft.ok).toBe(true);

          let packetLoads = 0;
          let caught: unknown;
          try {
            await generateAmendmentPacket(corrected, omittedAmendment, async () => {
              packetLoads += 1;
              return undefined;
            });
          } catch (error) {
            caught = error;
          }
          expect(packetLoads).toBe(0);
          expect(caught instanceof MissingStatePaymentsError).toBe(true);
          if (caught instanceof MissingStatePaymentsError) {
            expect(caught.code).toBe("missing_state_payments");
            expect(caught.missingStates).toEqual([state]);
          }

          const root = realpathSync(mkdtempSync(join(tmpdir(), "parity-state-pay-")));
          try {
            const mcpBlocked = await amendReturn({ input: corrected, amendment: omittedAmendment, packet: true, outputDir: root });
            expect(mcpBlocked.isError).toBe(true);
            expect(readdirSync(root)).toEqual([]);
            const mcpBody = z
              .object({ error: z.string(), missingStates: z.array(z.string()), message: z.string() })
              .parse(JSON.parse(mcpBlocked.content[0]?.text ?? "{}"));
            expect(mcpBody.error).toBe("missing_state_payments");
            expect(mcpBody.missingStates).toEqual([state]);

            const mcpPreview = await amendReturn({ input: corrected, amendment: omittedAmendment });
            expect(mcpPreview.isError).toBeUndefined();
          } finally {
            rmSync(root, { recursive: true, force: true });
          }

          const preflightExplicit = preflightAmendmentExport(corrected, explicitAmendment, [], { mode: "packet" });
          expect(preflightExplicit.ok).toBe(true);
          const preflightUnchanged = preflightAmendmentExport(original, omittedAmendment, [], { mode: "packet" });
          expect(preflightUnchanged.ok).toBe(true);
        },
      ),
      { numRuns: 6 },
    );
  });

  it.skipIf(!existsSync(REAL_1040X_PATH) || !existsSync(REAL_1040_PATH))(
    "exports full 2025 federal packet and state=CA amendment packet, returning 404 when no changed state packet exists",
    async () => {
      const env = diskTemplatesEnv();
      const caPayload = amendmentPayload(2025, 85_000_00, 95_000_00, "CA", { CA: { paidCents: 0, overpaymentCents: 0 } });

      const federalRes = await post1040X(caPayload, env);
      expect(federalRes.status).toBe(200);
      expect(federalRes.headers.get("Content-Type")).toBe("application/pdf");
      expect(federalRes.headers.get("Content-Disposition")).toBe('attachment; filename="taxharness-2025-form-1040x.pdf"');
      const federalDoc = await PDFDocument.load(await federalRes.arrayBuffer(), { parseSpeed: ParseSpeeds.Fastest });
      expect(federalDoc.getPageCount()).toBeGreaterThanOrEqual(5);
      const form = federalDoc.getForm();
      const line1 = FORM_1040X_LINE_FIELDS["1"];
      if (!line1) throw new Error("Missing Form 1040-X Line 1 field mapping");
      expect(form.getTextField(`f1040x.${line1[0]}`).getText()).toBe("85,000");
      expect(form.getTextField(`f1040x.${line1[1]}`).getText()).toBe("10,000");
      expect(form.getTextField(`f1040x.${line1[2]}`).getText()).toBe("95,000");

      const caRes = await post1040X(caPayload, env, "?form=1040x&state=ca");
      expect(caRes.status).toBe(200);
      expect(caRes.headers.get("Content-Type")).toBe("application/pdf");
      expect(caRes.headers.get("Content-Disposition")).toBe('attachment; filename="taxharness-2025-ca-amendment-packet.pdf"');
      const caDoc = await PDFDocument.load(await caRes.arrayBuffer(), { parseSpeed: ParseSpeeds.Fastest });
      expect(caDoc.getPageCount()).toBeGreaterThanOrEqual(2);

      const missingStateRes = await post1040X(caPayload, env, "?form=1040x&state=NY");
      expect(missingStateRes.status).toBe(404);
      expect(await missingStateRes.json()).toEqual({ error: "state_amendment_packet_not_found" });
    },
    60_000,
  );
});

describe("continuous-use f1040x template resolution", () => {
  it("allows f1040x across supported tax years while keeping f1040 gated to supported AcroForm years", async () => {
    const pdfStub = new TextEncoder().encode("%PDF-1.7\n");
    const env = { LOAD_OFFICIAL_IRS_TEMPLATE: async () => pdfStub, LOAD_OFFICIAL_STATE_TEMPLATE: async () => pdfStub };
    expect(await loadOfficialIrsTemplate(env, "http://127.0.0.1:8787", 2024, "f1040x")).toEqual(pdfStub);
    expect(await loadOfficialIrsTemplate(env, "http://127.0.0.1:8787", 2024, "f1040")).toBeUndefined();
    expect(await loadOfficialStateTemplate(env, "http://127.0.0.1:8787", 2025, "ca_schx")).toEqual(pdfStub);
  });

  it("resolves localTemplatePath for 2024 f1040x from assets/forms/2025 or dist/forms/2025", () => {
    const root = mkdtempSync(join(tmpdir(), "taxharness-1040x-"));
    try {
      const dist2025 = join(root, "dist", "forms", "2025");
      mkdirSync(dist2025, { recursive: true });
      const distFile = join(dist2025, "f1040x.pdf");
      writeFileSync(distFile, "%PDF-1.7\n");
      expect(localTemplatePath(root, 2024, "f1040x")).toBe(distFile);
      expect(localTemplatePath(root, 2025, "f1040x")).toBe(distFile);

      const assets2025 = join(root, "assets", "forms", "2025");
      mkdirSync(assets2025, { recursive: true });
      const assetFile = join(assets2025, "f1040x.pdf");
      writeFileSync(assetFile, "%PDF-1.7\n");
      expect(localTemplatePath(root, 2024, "f1040x")).toBe(assetFile);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
