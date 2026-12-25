import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  amendmentExportReadiness,
  EXPORT_BLOCKED_ERROR,
  evaluateExportReadiness,
} from "../../src/export/index.js";
import { derivedArtifacts } from "../../src/export/workpaper/workpaper-bundle.js";
import { readinessReport } from "../../src/mcp/core/input-diagnostics.js";
import { dispatchLocalFilingPacket, renderLocalFilingPacketPdf } from "../../src/mcp/packet/filing-packet.js";
import { app, type Env } from "../../src/server/app.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { workspaceDocumentReadiness } from "../../src/ui/draft/return-state.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function reasonCodesFromJson(value: unknown): string[] {
  if (!isRecord(value) || !Array.isArray(value.reasons)) return [];
  return value.reasons.flatMap((entry) => (isRecord(entry) && typeof entry.code === "string" ? [entry.code] : []));
}

export async function verifyDivergenceParity(): Promise<number> {
  const cleanDraft: TaxReturnInputDraft = {
    taxYear: 2025,
    filingStatus: "single",
    state: "NC",
    roundingMode: "wholeDollar",
    federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Employer 1",
        box1WagesCents: 85_000_00,
        box2FedWithheldCents: 14_000_00,
        state: "NC",
        box16StateWagesCents: 85_000_00,
        box17StateWithheldCents: 3_800_00,
      },
    ],
  };
  const divergingDraft: TaxReturnInputDraft = {
    ...cleanDraft,
    itemizedDeductionsCents: 2_500_000,
  };
  const cleanInput = TaxReturnInputSchema.parse(cleanDraft);
  const divergingInput = TaxReturnInputSchema.parse(divergingDraft);
  const divergingResult = calculateReturn(divergingInput);

  const expectedGate = evaluateExportReadiness(divergingInput, divergingResult, { parsedInput: divergingInput });
  assert.equal(expectedGate.ok, false, "Diverging 2025 itemized return must fail evaluateExportReadiness");
  assert.equal(expectedGate.readiness.status, "draft");
  const expectedCodes = expectedGate.readiness.reasons.map((r) => r.code);
  assert.ok(expectedCodes.includes("SCHEDULE_A_DETAIL_MISSING"), "Expected SCHEDULE_A_DETAIL_MISSING");

  const transferGate = evaluateExportReadiness(divergingInput, divergingResult, {
    mode: "transfer-sheet",
    parsedInput: divergingInput,
  });
  assert.equal(transferGate.ok, true, "Transfer-sheet mode must not block on official AcroForm divergence");
  assert.equal(transferGate.readiness.status, "ready");
  assert.deepEqual(transferGate.readiness.reasons, []);

  let checked = 2;
  const noTemplatesEnv: Env = {
    LOAD_OFFICIAL_IRS_TEMPLATE: async () => undefined,
    LOAD_OFFICIAL_STATE_TEMPLATE: async () => undefined,
  };
  const pdfQueries = ["", "?form=8949", "?form=1040v", "?form=4868", "?form=1040es"] as const;
  const pdfResponses = await Promise.all(
    pdfQueries.map(async (query) => {
      const response = await app.request(
        `http://localhost/api/export/pdf${query}`,
        {
          method: "POST",
          headers: { "content-type": "application/json", "x-taxharness-request": "1", origin: "http://localhost" },
          body: JSON.stringify(divergingDraft),
        },
        noTemplatesEnv,
      );
      const body: unknown = await response.json();
      return { query, response, body };
    }),
  );
  for (const { query, response, body } of pdfResponses) {
    assert.equal(response.status, 422, `/api/export/pdf${query} must return 422`);
    assert.equal(response.headers.get("X-TaxHarness-Readiness"), "draft", `/api/export/pdf${query} readiness header`);
    const headerCodes = (response.headers.get("X-TaxHarness-Readiness-Reasons") ?? "").split(",").filter(Boolean);
    assert.ok(headerCodes.includes("SCHEDULE_A_DETAIL_MISSING"), `/api/export/pdf${query} header reasons`);
    assert.equal(isRecord(body) ? body.error : null, EXPORT_BLOCKED_ERROR, `/api/export/pdf${query} error`);
    assert.equal(isRecord(body) ? body.status : null, "draft", `/api/export/pdf${query} body status`);
    assert.deepEqual(reasonCodesFromJson(body), expectedCodes, `/api/export/pdf${query} body reasons`);
    checked++;
  }

  const transferRoutes = ["/api/export/sheet", "/api/export/txf", "/api/export/pdf?mode=transfer-sheet"] as const;
  const transferResponses = await Promise.all(
    transferRoutes.map(async (route) => {
      const response = await app.request(
        `http://localhost${route}`,
        {
          method: "POST",
          headers: { "content-type": "application/json", "x-taxharness-request": "1", origin: "http://localhost" },
          body: JSON.stringify(divergingDraft),
        },
        noTemplatesEnv,
      );
      return { route, response };
    }),
  );
  for (const { route, response } of transferResponses) {
    assert.equal(response.status, 200, `${route} must return 200 in transfer-sheet mode`);
    assert.equal(response.headers.get("X-TaxHarness-Readiness"), "ready", `${route} readiness header`);
    checked++;
  }

  const correctedDiverges = amendmentExportReadiness(divergingInput, {
    original: cleanDraft,
    previouslyAdjusted: false,
    paidCents: 0,
    overpaymentCents: 0,
    reason: "deductions",
    confirmed: true,
  });
  assert.equal(correctedDiverges.ok, false, "1040-X must block when corrected return diverges");
  assert.equal(correctedDiverges.baselineGate.ok, true);
  assert.equal(correctedDiverges.correctedGate.ok, false);
  assert.equal(correctedDiverges.correctedGate.status, "draft");
  assert.deepEqual(
    correctedDiverges.correctedGate.reasons.map((r) => r.code),
    expectedCodes,
  );

  const baselineDiverges = amendmentExportReadiness(cleanInput, {
    original: divergingDraft,
    previouslyAdjusted: false,
    paidCents: 0,
    overpaymentCents: 0,
    reason: "deductions",
    confirmed: true,
  });
  assert.equal(baselineDiverges.ok, false, "1040-X must block when baseline return diverges");
  assert.equal(baselineDiverges.correctedGate.ok, true);
  assert.equal(baselineDiverges.baselineGate.ok, false);
  assert.equal(baselineDiverges.baselineGate.status, "draft");
  assert.deepEqual(
    baselineDiverges.baselineGate.reasons.map((r) => r.code),
    expectedCodes,
  );
  checked += 2;

  const mcpReport = readinessReport(divergingInput, divergingResult, (message) => message);
  assert.equal(mcpReport.filingReadiness, "draft", "MCP readinessReport must report draft");
  assert.deepEqual(
    mcpReport.blockingReasons.map((r) => r.code),
    expectedCodes,
    "MCP readinessReport blockingReasons must match evaluateExportReadiness",
  );
  checked++;

  const tmpDir = realpathSync(mkdtempSync(join(tmpdir(), "export-gate-divergence-")));
  try {
    const mcpPacket = await dispatchLocalFilingPacket({ input: divergingDraft, outputDir: tmpDir });
    assert.equal(mcpPacket.isError, true, "dispatchLocalFilingPacket must reject diverging return");
    const packetPayload: unknown = JSON.parse(mcpPacket.content[0]?.text ?? "{}");
    assert.equal(isRecord(packetPayload) ? packetPayload.status : null, "draft");
    assert.deepEqual(reasonCodesFromJson(packetPayload), expectedCodes);

    const renderedLocal = await renderLocalFilingPacketPdf(divergingDraft);
    assert.equal(renderedLocal.ok, false, "renderLocalFilingPacketPdf must reject diverging return");
    checked += 2;
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }

  const workpaper = derivedArtifacts(divergingInput, divergingResult);
  const readinessEntry = workpaper.entries.find((entry) => entry.path === "readiness.json");
  assert.ok(readinessEntry, "workpaper must include readiness.json");
  const workpaperReadiness: unknown = JSON.parse(new TextDecoder().decode(readinessEntry.bytes));
  assert.equal(isRecord(workpaperReadiness) ? workpaperReadiness.status : null, "draft");
  assert.deepEqual(reasonCodesFromJson(workpaperReadiness), expectedCodes);
  checked++;

  const uiView = workspaceDocumentReadiness(divergingDraft, divergingResult, "NC");
  assert.equal(uiView.readiness?.status, "draft", "workspaceDocumentReadiness must report draft");
  assert.deepEqual(
    uiView.readiness?.reasons.map((r) => r.code),
    expectedCodes,
    "workspaceDocumentReadiness reasons must match evaluateExportReadiness",
  );
  const uiNullView = workspaceDocumentReadiness(null, divergingResult, "NC");
  assert.ok(uiNullView.readiness !== null, "workspaceDocumentReadiness must fall back when taxInput is null");
  const invalidDraft: TaxReturnInputDraft = {
    ...divergingDraft,
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Employer 1",
        box1WagesCents: -1,
        box2FedWithheldCents: 0,
      },
    ],
  };
  const uiInvalidView = workspaceDocumentReadiness(invalidDraft, divergingResult, "NC");
  assert.ok(uiInvalidView.readiness !== null, "workspaceDocumentReadiness must fall back when taxInput fails schema parsing");
  checked += 3;

  return checked;
}
