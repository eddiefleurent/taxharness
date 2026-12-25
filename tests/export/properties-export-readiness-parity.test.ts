import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  amendmentExportReadiness,
  EXPORT_BLOCKED_ERROR,
  evaluateExportReadiness,
  reconcileExternalTotals,
} from "../../src/export/index.js";
import { derivedArtifacts } from "../../src/export/workpaper/workpaper-bundle.js";
import { dispatchExportToolCall } from "../../src/mcp/core/export-tools.js";
import { readinessReport } from "../../src/mcp/core/input-diagnostics.js";
import { dispatchLocalFilingPacket, renderLocalFilingPacketPdf } from "../../src/mcp/packet/filing-packet.js";
import { app, type Env } from "../../src/server/app.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { form1040NetBalanceCents } from "../../src/tax/index.js";
import { workspaceDocumentReadiness } from "../../src/ui/draft/return-state.js";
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

        const localPdf = await renderLocalFilingPacketPdf(divergingDraft as Record<string, unknown>);
        expect(localPdf.ok).toBe(false);

        const workpaper = derivedArtifacts(divergingInput, result);
        const readinessEntry = workpaper.entries.find((e) => e.path === "readiness.json");
        expect(readinessEntry?.path).toBe("readiness.json");
        const wpJson: unknown = JSON.parse(new TextDecoder().decode(readinessEntry?.bytes));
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
});
