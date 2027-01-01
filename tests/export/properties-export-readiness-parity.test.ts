import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  amendmentExportReadiness,
  buildAmendmentBlockedPayload,
  EXPORT_BLOCKED_ERROR,
  evaluateExportReadiness,
  preflightAmendmentExport,
  readinessHeaders,
  reconcileExternalTotals,
} from "../../src/export/index.js";
import { derivedArtifacts } from "../../src/export/workpaper/workpaper-bundle.js";
import { dispatchExportToolCall } from "../../src/mcp/core/export-tools.js";
import { readinessReport } from "../../src/mcp/core/input-diagnostics.js";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import { dispatchLocalFilingPacket, renderLocalFilingPacketPdf } from "../../src/mcp/packet/filing-packet.js";
import { evaluateWorkspaceInput } from "../../src/mcp/workspace/eval.js";
import { app, type Env } from "../../src/server/app.js";
import { type FederalDependent, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { form1040NetBalanceCents } from "../../src/tax/index.js";
import { workspaceDocumentReadiness } from "../../src/ui/draft/return-state.js";
import { formatExportErrorWithReadiness, PDF_EXPORT_ERRORS } from "../../src/ui/shared/api.js";
import { runProperty } from "../helpers/property-harness.js";

const NO_TEMPLATES_ENV: Env = { LOAD_OFFICIAL_IRS_TEMPLATE: async () => undefined, LOAD_OFFICIAL_STATE_TEMPLATE: async () => undefined };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function codesFromReasons(value: unknown): string[] {
  if (!isRecord(value) || !Array.isArray(value.reasons)) return [];
  return value.reasons.flatMap((entry) => (isRecord(entry) && typeof entry.code === "string" ? [entry.code] : []));
}

function makeBaseDraft(wagesDollars: number, itemizedDollars?: number): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "NC",
    roundingMode: "wholeDollar",
    federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
    ...(itemizedDollars !== undefined ? { itemizedDeductionsCents: itemizedDollars * 100 } : {}),
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Employer 1",
        box1WagesCents: wagesDollars * 100,
        box2FedWithheldCents: Math.trunc(wagesDollars * 0.24) * 100,
        state: "NC",
        box16StateWagesCents: wagesDollars * 100,
        box17StateWithheldCents: Math.trunc(wagesDollars * 0.05) * 100,
      },
    ],
  };
}

describe("property: single evaluateExportReadiness gate across all export surfaces", () => {
  it("enforces identical SCHEDULE_A_DETAIL_MISSING blocking across HTTP PDF, 1040-X, MCP, workpaper, reconcile, and UI while allowing transfer-sheet mode", async () => {
    const tmpDir = realpathSync(mkdtempSync(join(tmpdir(), "prop-readiness-parity-")));
    try {
      const samples: Array<{ wagesDollars: number; itemizedDollars: number }> = [];
      runProperty({
        name: "generate-diverging-2025-itemized-returns",
        runs: 8,
        baseSeed: 0x2026_0401,
        generate: (rng) => ({ wagesDollars: rng.int(65_000, 180_000), itemizedDollars: rng.int(18_000, 45_000) }),
        check: (sample) => {
          samples.push(sample);
        },
      });

      for (const { wagesDollars, itemizedDollars } of samples) {
        const cleanDraft = makeBaseDraft(wagesDollars);
        const divergingDraft = makeBaseDraft(wagesDollars, itemizedDollars);
        const cleanInput = TaxReturnInputSchema.parse(cleanDraft);
        const divergingInput = TaxReturnInputSchema.parse(divergingDraft);
        const result = calculateReturn(divergingInput);

        const gate = evaluateExportReadiness(divergingInput, result, { parsedInput: divergingInput });
        expect(gate.ok).toBe(false);
        expect(gate.readiness.status).toBe("draft");
        const expectedCodes = gate.readiness.reasons.map((r) => r.code);
        expect(expectedCodes).toContain("SCHEDULE_A_DETAIL_MISSING");

        const transferGate = evaluateExportReadiness(divergingInput, result, { mode: "transfer-sheet", parsedInput: divergingInput });
        expect(transferGate.ok).toBe(true);
        expect(transferGate.readiness.status).toBe("ready");

        for (const query of ["", "?form=8949", "?form=1040v", "?form=4868", "?form=1040es"] as const) {
          const response = await app.request(
            `http://localhost/api/export/pdf${query}`,
            {
              method: "POST",
              headers: { "content-type": "application/json", "x-taxharness-request": "1", origin: "http://localhost" },
              body: JSON.stringify(divergingDraft),
            },
            NO_TEMPLATES_ENV,
          );
          expect(response.status).toBe(422);
          expect(response.headers.get("X-TaxHarness-Readiness")).toBe("draft");
          expect((response.headers.get("X-TaxHarness-Readiness-Reasons") ?? "").split(",")).toContain("SCHEDULE_A_DETAIL_MISSING");
          const body: unknown = await response.json();
          expect(isRecord(body) ? body.error : null).toBe(EXPORT_BLOCKED_ERROR);
          expect(codesFromReasons(body)).toEqual(expectedCodes);
        }

        const amendCorrected = amendmentExportReadiness(divergingInput, {
          original: cleanDraft,
          previouslyAdjusted: false,
          paidCents: 0,
          overpaymentCents: 0,
          reason: "deductions",
          confirmed: true,
        });
        expect(amendCorrected.ok).toBe(false);
        expect(amendCorrected.baselineGate.ok).toBe(true);
        expect(amendCorrected.correctedGate.ok).toBe(false);
        expect(amendCorrected.correctedGate.reasons.map((r) => r.code)).toEqual(expectedCodes);

        const amendBaseline = amendmentExportReadiness(cleanInput, {
          original: divergingDraft,
          previouslyAdjusted: false,
          paidCents: 0,
          overpaymentCents: 0,
          reason: "deductions",
          confirmed: true,
        });
        expect(amendBaseline.ok).toBe(false);
        expect(amendBaseline.correctedGate.ok).toBe(true);
        expect(amendBaseline.baselineGate.ok).toBe(false);
        expect(amendBaseline.baselineGate.reasons.map((r) => r.code)).toEqual(expectedCodes);

        const mcpDiag = readinessReport(divergingInput, result, (m) => m);
        expect(mcpDiag.filingReadiness).toBe("draft");
        expect(mcpDiag.blockingReasons.map((r) => r.code)).toEqual(expectedCodes);

        const mcpPacket = await dispatchLocalFilingPacket({ input: divergingDraft, outputDir: tmpDir });
        expect(mcpPacket.isError).toBe(true);
        const packetBody: unknown = JSON.parse(mcpPacket.content[0]?.text ?? "{}");
        expect(isRecord(packetBody) ? packetBody.status : null).toBe("draft");
        expect(codesFromReasons(packetBody)).toEqual(expectedCodes);

        const mcpCalc = dispatchToolCall("taxharness_calculate", { input: divergingDraft });
        expect(mcpCalc.isError).toBeUndefined();
        const calcBody: unknown = JSON.parse(mcpCalc.content[0]?.text ?? "{}");
        expect(isRecord(calcBody) ? calcBody.filingReadiness : null).toBe("draft");
        expect(
          isRecord(calcBody) && Array.isArray(calcBody.blockingReasons)
            ? calcBody.blockingReasons.map((r) => (isRecord(r) ? r.code : null))
            : [],
        ).toEqual(expectedCodes);

        const wsEval = evaluateWorkspaceInput(divergingDraft);
        expect(wsEval.ok).toBe(true);
        if (wsEval.ok) {
          expect(wsEval.evaluation.report.filingReadiness).toBe("draft");
          expect(wsEval.evaluation.report.blockingReasons.map((r) => r.code)).toEqual(expectedCodes);
        }

        const localPdf = await renderLocalFilingPacketPdf(divergingDraft);
        expect(localPdf.ok).toBe(false);

        const workpaper = derivedArtifacts(divergingInput, result);
        const readinessEntry = workpaper.entries.find((e) => e.path === "readiness.json");
        if (!readinessEntry) throw new Error("Expected readiness.json in workpaper");
        const wpJson: unknown = JSON.parse(new TextDecoder().decode(readinessEntry.bytes));
        expect(isRecord(wpJson) ? wpJson.status : null).toBe("draft");
        expect(codesFromReasons(wpJson)).toEqual(expectedCodes);

        const uiReadiness = workspaceDocumentReadiness(divergingDraft, result, "NC");
        expect(uiReadiness.readiness?.status).toBe("draft");
        expect(uiReadiness.readiness?.reasons.map((r) => r.code)).toEqual(expectedCodes);

        const reconciled = reconcileExternalTotals(divergingInput, result, {
          federal: {
            wagesCents: result.federal.wagesCents,
            totalIncomeCents: result.federal.totalIncomeCents,
            agiCents: result.federal.agiCents,
            deductionCents: result.federal.deductionCents,
            taxableIncomeCents: result.federal.taxableIncomeCents,
            totalTaxCents: result.federal.totalTaxCents,
            totalWithheldCents: result.federal.totalWithheldCents,
            totalPaymentsCents: result.federal.totalPaymentsCents,
            refundOrOwedCents: form1040NetBalanceCents(result.federal),
          },
          states: result.state
            ? [
                {
                  code: result.state.code,
                  taxableIncomeCents: result.state.taxableIncomeCents,
                  totalTaxCents: result.state.totalTaxCents,
                  withholdingCents: result.state.withholdingCents,
                  refundOrOwedCents: result.state.refundCents - result.state.amountOwedCents,
                },
              ]
            : [],
        });
        expect(reconciled.matched).toBe(true);
        expect(reconciled.readyToSubmit).toBe(false);

        const mcpSheet = dispatchExportToolCall("taxharness_transfer_sheet", { input: divergingDraft });
        expect(mcpSheet?.isError).toBeUndefined();
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("keeps ready returns with Schedule K-1 charitable Schedule A expansion ready across all surfaces even when un-expanded parsedInput is passed", () => {
    runProperty({
      name: "ready-k1-charitable-return-never-falsely-blocked",
      runs: 8,
      baseSeed: 0x2026_0402,
      generate: (rng) => ({ wagesDollars: rng.int(120_000, 220_000), charityDollars: rng.int(20_000, 35_000) }),
      check: ({ wagesDollars, charityDollars }) => {
        const k1Draft: TaxReturnInputDraft = {
          ...makeBaseDraft(wagesDollars),
          reviewedWarnings: ["PASS_THROUGH_K1_BASIS_UNTRACKED"],
          scheduleK1s: [
            {
              id: "k1-1",
              form: "1065",
              entityName: "Partnership 1",
              owner: "primary",
              materialParticipation: true,
              ordinaryBusinessCents: 10_000_00,
              charitableCashCents: charityDollars * 100,
            },
          ],
        };
        const unexpandedParsed = TaxReturnInputSchema.parse(k1Draft);
        const result = calculateReturn(unexpandedParsed);
        expect(result.federal.deductionUsed).toBe("itemized");

        const gateWithoutParsed = evaluateExportReadiness(k1Draft, result);
        const gateWithUnexpanded = evaluateExportReadiness(unexpandedParsed, result, { parsedInput: unexpandedParsed });
        expect(gateWithoutParsed.ok).toBe(true);
        expect(gateWithUnexpanded.ok).toBe(true);
        expect(gateWithUnexpanded.readiness.status).toBe("ready");
        expect(gateWithUnexpanded.readiness.reasons).toEqual([]);

        const mcpDiag = readinessReport(unexpandedParsed, result, (m) => m);
        expect(mcpDiag.filingReadiness).toBe("ready");
        expect(mcpDiag.blockingReasons).toEqual([]);

        const uiReadiness = workspaceDocumentReadiness(k1Draft, result, "NC");
        expect(uiReadiness.readiness?.status).toBe("ready");
        expect(uiReadiness.readiness?.reasons).toEqual([]);

        const workpaper = derivedArtifacts(unexpandedParsed, result);
        const readinessEntry = workpaper.entries.find((e) => e.path === "readiness.json");
        if (!readinessEntry) throw new Error("Expected readiness.json in workpaper");
        const wpJson: unknown = JSON.parse(new TextDecoder().decode(readinessEntry.bytes));
        expect(isRecord(wpJson) ? wpJson.status : null).toBe("ready");
        expect(codesFromReasons(wpJson)).toEqual([]);
      },
    });
  });

  it("propagates deduplicated manualSteps on Form 1040-X blocked 422 and ready readiness headers matching Form 1040", async () => {
    const samples: Array<{ wagesDollars: number; itemizedDollars: number; childCount: number }> = [];
    runProperty({
      name: "generate-dependent-amendment-samples",
      runs: 6,
      baseSeed: 0x2026_0403,
      generate: (rng) => ({ wagesDollars: rng.int(75_000, 150_000), itemizedDollars: rng.int(20_000, 40_000), childCount: rng.int(1, 3) }),
      check: (sample) => {
        samples.push(sample);
      },
    });

    const child: FederalDependent = { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" };
    for (const { wagesDollars, itemizedDollars, childCount } of samples) {
      const dependents = Array<FederalDependent>(childCount).fill(child);
      const blockedDraft: TaxReturnInputDraft = {
        ...makeBaseDraft(wagesDollars, itemizedDollars),
        federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents },
      };
      const readyDraft: TaxReturnInputDraft = {
        ...makeBaseDraft(wagesDollars),
        federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents },
      };

      const f1040Res = await app.request(
        "http://localhost/api/export/pdf",
        {
          method: "POST",
          headers: { "content-type": "application/json", "x-taxharness-request": "1", origin: "http://localhost" },
          body: JSON.stringify(blockedDraft),
        },
        NO_TEMPLATES_ENV,
      );
      expect(f1040Res.status).toBe(422);
      const f1040Body: unknown = await f1040Res.json();
      const f1040StepCodes =
        isRecord(f1040Body) && Array.isArray(f1040Body.manualSteps)
          ? f1040Body.manualSteps.flatMap((entry) => (isRecord(entry) && typeof entry.code === "string" ? [entry.code] : []))
          : [];
      expect(f1040StepCodes).toContain("FORM_1040_DEPENDENT_DETAILS");
      expect(f1040StepCodes).toContain("SCHEDULE_8812_IDENTITY");

      const amendment = {
        original: blockedDraft,
        previouslyAdjusted: false,
        paidCents: 0,
        overpaymentCents: 0,
        reason: "deductions",
        confirmed: true,
      };
      const f1040xRes = await app.request(
        "http://localhost/api/export/pdf?form=1040x",
        {
          method: "POST",
          headers: { "content-type": "application/json", "x-taxharness-request": "1", origin: "http://localhost" },
          body: JSON.stringify({ input: blockedDraft, amendment }),
        },
        NO_TEMPLATES_ENV,
      );
      expect(f1040xRes.status).toBe(422);
      const f1040xBody: unknown = await f1040xRes.json();
      const f1040xSteps = isRecord(f1040xBody) && Array.isArray(f1040xBody.manualSteps) ? f1040xBody.manualSteps : [];
      const f1040xStepCodes = f1040xSteps.flatMap((entry) => (isRecord(entry) && typeof entry.code === "string" ? [entry.code] : []));
      expect(f1040xStepCodes).toEqual(f1040StepCodes);
      const uniqueKeys = new Set(
        f1040xSteps.flatMap((entry) =>
          isRecord(entry) && typeof entry.code === "string" && typeof entry.message === "string" ? [`${entry.code}\0${entry.message}`] : [],
        ),
      );
      expect(uniqueKeys.size).toBe(f1040xSteps.length);

      const blockedParsed = TaxReturnInputSchema.parse(blockedDraft);
      const preflight = preflightAmendmentExport(blockedParsed, amendment, [], { mode: "packet" });
      expect(preflight.ok).toBe(false);
      if (!preflight.ok && preflight.error === "export_blocked_not_ready") {
        expect(preflight.manualSteps.map((step) => step.code)).toEqual(f1040StepCodes);
        const mcpPayload = buildAmendmentBlockedPayload(preflight, (items) => [...items], "packet");
        expect(mcpPayload.error).toBe(EXPORT_BLOCKED_ERROR);
        expect(Array.isArray(mcpPayload.reasons)).toBe(true);
        expect(Array.isArray(mcpPayload.invariants)).toBe(true);
      }

      const readyParsed = TaxReturnInputSchema.parse(readyDraft);
      const readyAmendment = {
        original: readyDraft,
        previouslyAdjusted: false,
        paidCents: 0,
        overpaymentCents: 0,
        reason: "income",
        confirmed: true,
      };
      const readyWithFallback = amendmentExportReadiness(
        readyParsed,
        readyAmendment,
        [],
        [{ code: "STATE_ACROFORM_TEMPLATE_MISSING", message: "State template unavailable." }],
      );
      expect(readyWithFallback.ok).toBe(true);
      expect(readyWithFallback.correctedGate.manualSteps.map((step) => step.code)).toContain("FORM_1040_DEPENDENT_DETAILS");
      expect(readyWithFallback.correctedGate.manualSteps.map((step) => step.code)).toContain("STATE_ACROFORM_TEMPLATE_MISSING");
      const headers = readinessHeaders({ status: "ready", reasons: [], manualSteps: readyWithFallback.correctedGate.manualSteps });
      expect(headers["X-TaxHarness-State-Fallbacks"]).toBe("STATE_ACROFORM_TEMPLATE_MISSING");
    }
  });

  it("rejects any defined mode on non-1040 single-form PDF exports with 400 unsupported_pdf_mode while preserving transfer-sheet mode", async () => {
    const samples: Array<{ wagesDollars: number }> = [];
    runProperty({
      name: "generate-non-1040-mode-rejection-samples",
      runs: 5,
      baseSeed: 0x2026_0404,
      generate: (rng) => ({ wagesDollars: rng.int(50_000, 140_000) }),
      check: (sample) => {
        samples.push(sample);
      },
    });

    for (const { wagesDollars } of samples) {
      const draft = makeBaseDraft(wagesDollars);
      for (const form of ["8949", "1040v", "4868", "1040es"] as const) {
        for (const mode of ["transfer-sheet", "draft"] as const) {
          const response = await app.request(
            `http://localhost/api/export/pdf?form=${form}&mode=${mode}`,
            {
              method: "POST",
              headers: { "content-type": "application/json", "x-taxharness-request": "1", origin: "http://localhost" },
              body: JSON.stringify(draft),
            },
            NO_TEMPLATES_ENV,
          );
          expect(response.status).toBe(400);
          expect(await response.json()).toEqual({ error: "unsupported_pdf_mode" });
        }
      }

      const transferSheetRes = await app.request(
        "http://localhost/api/export/pdf?mode=transfer-sheet",
        {
          method: "POST",
          headers: { "content-type": "application/json", "x-taxharness-request": "1", origin: "http://localhost" },
          body: JSON.stringify(draft),
        },
        NO_TEMPLATES_ENV,
      );
      expect(transferSheetRes.status).toBe(200);
      expect(transferSheetRes.headers.get("Content-Type")).toBe("application/pdf");
    }
  });

  it("maps f4868_not_applicable and form_8949_template_unavailable in PDF_EXPORT_ERRORS", async () => {
    for (const [code, status] of [
      ["f4868_not_applicable", 422],
      ["form_8949_template_unavailable", 503],
    ] as const) {
      const message = PDF_EXPORT_ERRORS[code];
      expect(typeof message).toBe("string");
      expect(message?.length ?? 0).toBeGreaterThan(10);
      const outcome = await formatExportErrorWithReadiness(
        Response.json({ error: code }, { status }),
        PDF_EXPORT_ERRORS,
        `PDF export failed (HTTP ${status}).`,
      );
      expect(outcome.code).toBe(code);
      expect(outcome.error).toBe(message);
      expect(outcome.readiness).toBeNull();
    }
  });
});
