import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { dispatchLocalIngestFiles } from "../../src/mcp/ingest/tool.js";
import { dispatchLocalReasoningTool } from "../../src/mcp/reasoning/reasoning.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { buildReturnProvenance, calculateReturn } from "../../src/tax/engine.js";
import { traceRelations } from "../../src/ui/shared/form-preview-model.js";

function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "taxharness-mcp-ext-"));
  return fn(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

function payloadOf(result: { content: readonly { text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean }) {
  return result.structuredContent ?? JSON.parse(result.content[0]?.text ?? "");
}

const BROKER_CSV = [
  "Account,Security Description,Symbol,CUSIP,Date Acquired,Date Sold,Proceeds,Cost Basis,Wash Sale Loss Disallowed,Term,Covered",
  "DEMO,Alpha Corp,ALP,000001001,2022-01-10,2025-03-15,$200.00,$120.00,--,Long Term,Yes",
  "DEMO,Beta Fund,BET,000001002,2025-01-10,2025-06-15,$500.00,$350.00,--,Short Term,Yes",
].join("\n");

const BROKER_TXF = [
  "V042",
  "ATaxHarness Test",
  "D01/01/2026",
  "^",
  "TD",
  "N321",
  "C1",
  "L1",
  "P10 sh Gamma ETF",
  "D02/01/2025",
  "D08/01/2025",
  "$1,000.00",
  "$1,400.00",
  "^",
].join("\n");

const PRIOR_1040_TEXT = [
  "Form 1040 (2024)",
  "Filing Status: Married filing jointly",
  "Line 1a Wages: $120,000",
  "Line 2b Taxable interest: $1,850",
  "Line 3b Ordinary dividends: $2,400",
  "Line 7 Capital gain or loss: $4,500",
  "Line 11 Adjusted gross income: $128,750",
  "Line 24 Total tax: $18,200",
].join("\n");

describe("taxharness_ingest_files dryRun broker import preview", () => {
  it("previews CSV and TXF imports with Schedule D before/after, duplicates, near-duplicate warnings, and zero workspace mutation", async () => {
    await withTempDir(async (dir) => {
      const root = join(dir, "workspaces");
      const csvPath = join(dir, "broker.csv");
      const txfPath = join(dir, "broker.txf");
      writeFileSync(csvPath, BROKER_CSV, "utf8");
      writeFileSync(txfPath, BROKER_TXF, "utf8");

      const firstPass = payloadOf(
        await dispatchLocalIngestFiles({ paths: [csvPath], taxYear: 2025, filingStatus: "single", state: "CA", includeInput: true }),
      );
      const parsedAlpha = TaxReturnInputSchema.parse(firstPass.input).capitalLots[0];
      const baseInput = TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        state: "CA",
        capitalLots: [
          parsedAlpha,
          {
            id: "near-dup-beta",
            source: "1099-b",
            broker: "OTHER",
            description: "Beta Fund",
            term: "short",
            dateAcquired: "2025-01-10",
            dateSold: "2025-06-15",
            proceedsCents: 50_000,
            costBasisCents: 30_000,
            covered: true,
          },
        ],
      });
      await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: "broker", input: baseInput }, { root });
      const beforeStatus = payloadOf(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: "broker" }, { root }));
      expect(beforeStatus.revision).toBe(1);

      const previewRes = await dispatchLocalIngestFiles({ paths: [csvPath, txfPath], workspace: "broker", dryRun: true }, { root });
      expect(previewRes.isError).toBeUndefined();
      const preview = payloadOf(previewRes);
      expect(preview.dryRun).toBe(true);
      expect(preview.workspace).toBe("broker");
      expect(preview.revision).toBe(1);
      expect(preview.newCount).toBe(2);
      expect(preview.onReturnCount).toBe(1);
      expect(preview.otherRecordCount).toBe(0);
      expect(preview.proceedsCents).toBe(190_000);
      expect(preview.basisCents).toBe(135_000);
      expect(preview.before).toEqual({ shortTermCents: 20_000, longTermCents: 8_000 });
      expect(preview.after).toEqual({ shortTermCents: 75_000, longTermCents: 8_000 });
      expect(preview.warnings.some((w: string) => w.includes("match a sale already on your return"))).toBe(true);

      const afterStatus = payloadOf(
        await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: "broker", includeInput: true }, { root }),
      );
      expect(afterStatus.revision).toBe(1);
      expect(afterStatus.input.capitalLots).toHaveLength(2);
    });
  });

  it("rejects dryRun combined with outputPath", async () => {
    await withTempDir(async (dir) => {
      const csvPath = join(dir, "broker.csv");
      writeFileSync(csvPath, BROKER_CSV, "utf8");
      const res = await dispatchLocalIngestFiles({ paths: [csvPath], dryRun: true, outputPath: join(dir, "out.json") });
      expect(res.isError).toBe(true);
      expect(payloadOf(res).error).toMatch(/dryRun.*outputPath/i);
    });
  });
});

describe("taxharness_ingest_files prior-year Form 1040 sidecar persistence", () => {
  it("persists priorSummary and prior hints in sidecar.json so a fresh taxharness_check_gaps call hydrates clues", async () => {
    await withTempDir(async (dir) => {
      const root = join(dir, "workspaces");
      await dispatchWorkspaceTool(
        "taxharness_workspace_open",
        { workspace: "prior-clues", taxYear: 2025, filingStatus: "mfj", state: "NC" },
        { root },
      );
      const priorPath = join(dir, "prior-2024-1040.txt");
      writeFileSync(priorPath, PRIOR_1040_TEXT, "utf8");

      const ingestRes = await dispatchLocalIngestFiles({ paths: [priorPath], workspace: "prior-clues" }, { root });
      expect(ingestRes.isError).toBeUndefined();
      const ingestPayload = payloadOf(ingestRes);
      expect(ingestPayload.priorReturnSummary).toMatchObject({ priorTaxYear: 2024, agiCents: 12_875_000 });

      const sidecar = JSON.parse(readFileSync(join(root, "prior-clues", "sidecar.json"), "utf8"));
      expect(sidecar.schemaVersion).toBe(1);
      expect(sidecar.priorSummary).toMatchObject({ priorTaxYear: 2024, agiCents: 12_875_000, totalTaxCents: 1_820_000 });
      expect(sidecar.prior).toMatchObject({ priorTaxYear: 2024, hadBankInterest: true, hadBrokerage: true });

      const gapsRes = await dispatchLocalReasoningTool("taxharness_check_gaps", { workspace: "prior-clues" }, root);
      expect(gapsRes.isError).toBeUndefined();
      const gaps = payloadOf(gapsRes);
      const radar: Array<{ id: string; status: string; priorYearHad?: boolean }> = gaps.missingDocRadar;
      expect(radar.find((item) => item.id === "bank_interest")).toMatchObject({ status: "not_reported", priorYearHad: true });
      expect(radar.find((item) => item.id === "brokerage")).toMatchObject({ status: "not_reported", priorYearHad: true });
    });
  });
});

describe("sidecar filing progress tracking in workspace confirm and status", () => {
  it("validates jurisdictions, persists filingProgress in sidecar.json, and surfaces guidance and attention counts", async () => {
    await withTempDir(async (dir) => {
      const root = join(dir, "workspaces");
      await dispatchWorkspaceTool(
        "taxharness_workspace_open",
        {
          workspace: "tracker",
          input: {
            taxYear: 2025,
            filingStatus: "single",
            state: "CA",
            partYearStates: [
              { state: "CA", residency: "part_year" },
              { state: "NY", residency: "part_year" },
            ],
          },
        },
        { root },
      );

      const badJurisdiction = await dispatchWorkspaceTool(
        "taxharness_workspace_confirm",
        { workspace: "tracker", filingProgress: { XX: "pending" } },
        { root },
      );
      expect(badJurisdiction.isError).toBe(true);

      const confirmRes = await dispatchWorkspaceTool(
        "taxharness_workspace_confirm",
        { workspace: "tracker", filingProgress: { federal: "pending", CA: "accepted", NY: "rejected" } },
        { root },
      );
      expect(confirmRes.isError).toBeUndefined();
      expect(payloadOf(confirmRes).filingProgress).toEqual({ federal: "pending", CA: "accepted", NY: "rejected" });

      const sidecar = JSON.parse(readFileSync(join(root, "tracker", "sidecar.json"), "utf8"));
      expect(sidecar.schemaVersion).toBe(1);
      expect(sidecar.filingProgress).toEqual({ federal: "pending", CA: "accepted", NY: "rejected" });

      const statusRes = await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: "tracker" }, { root });
      expect(statusRes.isError).toBeUndefined();
      const fp: {
        stages: Record<string, string>;
        activeJurisdictions: string[];
        jurisdictions: Array<{ jurisdiction: string; stage: string; label: string; help: string }>;
        attentionCount: number;
        attentionJurisdictions: string[];
      } = payloadOf(statusRes).filingProgress;
      expect(fp.stages).toEqual({ federal: "pending", CA: "accepted", NY: "rejected" });
      expect(fp.activeJurisdictions).toEqual(["federal", "CA", "NY"]);
      expect(fp.attentionCount).toBe(2);
      expect(fp.attentionJurisdictions).toEqual(["federal", "NY"]);
      expect(fp.jurisdictions.find((j) => j.jurisdiction === "federal")?.label).toBe("Submitted · waiting");
      expect(fp.jurisdictions.find((j) => j.jurisdiction === "NY")?.help).toMatch(/rejection notice/i);
    });
  });

  it("loads legacy sidecar.json files without filingProgress without migration", async () => {
    await withTempDir(async (dir) => {
      const root = join(dir, "workspaces");
      await dispatchWorkspaceTool(
        "taxharness_workspace_open",
        { workspace: "legacy", taxYear: 2025, filingStatus: "single", state: "NC" },
        { root },
      );
      writeFileSync(join(root, "legacy", "sidecar.json"), JSON.stringify({ schemaVersion: 1, answers: { jobs: "1" } }), "utf8");
      const statusRes = await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: "legacy" }, { root });
      expect(statusRes.isError).toBeUndefined();
      const fp: { activeJurisdictions: string[]; attentionCount: number } = payloadOf(statusRes).filingProgress;
      expect(fp.activeJurisdictions).toEqual(["federal", "NC"]);
      expect(fp.attentionCount).toBe(0);
    });
  });
});

describe("taxharness_explain_line provenance graph", () => {
  const sampleInput = TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state: "CA",
    w2s: [
      {
        id: "w2-secret-corp",
        owner: "primary",
        employer: "Acme Secret Employer LLC",
        box1WagesCents: 9_500_000,
        box2FedWithheldCents: 1_500_000,
      },
    ],
    form1099Ints: [{ id: "int-secret-bank", payer: "Private Vault Bank", box1InterestCents: 120_000 }],
  });

  it("returns upstream, downstream, and transitiveFacts matching traceRelations with PII sanitization and local recordIds", () => {
    const result = calculateReturn(sampleInput);
    const provenance = buildReturnProvenance(sampleInput, result);
    const allLines = [...provenance.federal, ...Object.values(provenance.states).flat()];
    const line11 = provenance.federal.find((entry) => entry.form === "Form 1040" && entry.line === "11a");
    if (!line11) throw new Error("Missing 11a");
    const expected = traceRelations(line11, allLines);

    const toolResult = dispatchReasoningTool("taxharness_explain_line", { input: sampleInput, line: "11a" });
    expect(toolResult.isError).toBeUndefined();
    const toolOutput = payloadOf(toolResult);
    const explainGraph: {
      upstream: Array<{ scope: string; form: string; line: string; label: string; amountCents: number }>;
      downstream: Array<{ scope: string; form: string; line: string; label: string; amountCents: number }>;
      transitiveFacts: Array<{ id: string; source: string; summary?: string; recordId?: string }>;
    } = toolOutput.graph;

    expect(explainGraph.upstream.map((l) => `${l.form}:${l.line}`)).toEqual(expected.upstream.map((l) => `${l.form}:${l.line}`));
    expect(explainGraph.downstream.map((l) => `${l.form}:${l.line}`)).toEqual(expected.downstream.map((l) => `${l.form}:${l.line}`));
    expect(explainGraph.transitiveFacts.map((f) => f.id)).toEqual(expected.facts.map((f) => f.id));

    const serializedGraph = JSON.stringify(explainGraph);
    expect(serializedGraph).not.toContain("Acme Secret Employer LLC");
    expect(serializedGraph).not.toContain("Private Vault Bank");
    expect(explainGraph.transitiveFacts.every((f) => f.recordId === undefined)).toBe(true);

    const localRes = dispatchReasoningTool("taxharness_explain_line", { input: sampleInput, line: "11a" }, undefined, true);
    const localGraph: typeof explainGraph = payloadOf(localRes).graph;
    expect(localGraph.transitiveFacts.some((f) => f.recordId === "w2-secret-corp")).toBe(true);
    expect(localGraph.transitiveFacts.some((f) => f.recordId === "int-secret-bank")).toBe(true);
  });

  it("omits graph when includeGraph is false and rejects non-boolean includeGraph", () => {
    const omitted = dispatchReasoningTool("taxharness_explain_line", { input: sampleInput, line: "11a", includeGraph: false });
    expect(omitted.isError).toBeUndefined();
    expect(payloadOf(omitted)).not.toHaveProperty("graph");

    const invalid = dispatchReasoningTool("taxharness_explain_line", { input: sampleInput, line: "11a", includeGraph: "yes" });
    expect(invalid.isError).toBe(true);
  });
});
