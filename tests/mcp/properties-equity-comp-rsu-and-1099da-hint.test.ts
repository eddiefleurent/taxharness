import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { dispatchInvestorTool } from "../../src/mcp/core/investor-tools.js";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { dispatchLocalInvestorTool } from "../../src/mcp/reasoning/investor.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { parseCapitalCsv } from "../../src/parsers/broker-csv.js";
import { d } from "../../src/tax/core/index.js";
import type { CapitalLot, EquityCompFact, EquityCompPlan, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { EQUITY_PLAN_LABEL } from "../../src/tax/section-83i.js";

const roots: string[] = [];
const NOW = () => "2026-04-15T12:00:00.000Z";

function tempRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-eq-rsu-da-")));
  roots.push(root);
  return root;
}

afterEach(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots.length = 0;
});

const EquityPreviewSchema = z.object({
  applied: z.boolean(),
  workspaceRevision: z.number().optional(),
  revision: z.number().optional(),
  hint: z.string().optional(),
  appliedCount: z.number().optional(),
  fixes: z.array(z.object({ factId: z.string(), lotId: z.string(), neededAdjustmentCents: z.number() })),
});

const ExplainSchema = z.object({
  line: z.object({
    form: z.string(),
    line: z.string(),
    given: z.array(z.object({ id: z.string(), summary: z.string().optional(), source: z.string().optional() })),
    steps: z.array(z.object({ id: z.string(), statement: z.string().optional() })),
  }),
});

function parsePayload<T>(res: { isError?: boolean; content: Array<{ text?: string }> }, schema: z.ZodType<T>): T {
  expect(res.isError).not.toBe(true);
  return schema.parse(JSON.parse(res.content[0]?.text ?? "{}"));
}

function rsuDraft(ordinaryCents: number, basisCents: number, proceedsCents: number): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    roundingMode: "cents",
    federalDependentCredits: { dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Acme Corp",
        box1WagesCents: d(150_000),
        box2FedWithheldCents: d(25_000),
        box14Items: [{ code: "RSU", amountCents: ordinaryCents }],
      },
    ],
    capitalLots: [
      {
        id: "lot-rsu-1",
        source: "1099-b",
        broker: "Morgan Stanley",
        description: "ACME RSU VEST",
        symbol: "ACME",
        quantity: 100,
        term: "short",
        covered: false,
        reportedOn1099B: true,
        dateAcquired: "2025-02-01",
        dateSold: "2025-06-15",
        proceedsCents,
        costBasisCents: basisCents,
      },
    ],
    equityCompFacts: [
      {
        id: "fact-rsu-1",
        plan: "rsu",
        lotId: "lot-rsu-1",
        acquiredDate: "2025-02-01",
        quantity: 100,
        actualCostCents: 0,
        acquisitionFmvCents: ordinaryCents,
      },
    ],
  };
}

describe("taxharness_reconcile_equity_comp workspace preview revision", () => {
  it("returns current workspaceRevision and concise hint across revisions and apply flags, enabling first-try apply", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: 3 }),
        fc.boolean(),
        fc.integer({ min: 100_000, max: 5_000_000 }),
        async (extraPatches, passExplicitFalse, ordinaryCents) => {
          const root = tempRoot();
          const opts = { root, now: NOW };
          const draft = rsuDraft(ordinaryCents, 0, ordinaryCents + 250_000);
          await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: "eq-rev", input: draft }, opts);
          let expectedHead = 1;
          for (let i = 0; i < extraPatches; i++) {
            const patched = await dispatchWorkspaceTool(
              "taxharness_workspace_patch",
              {
                workspace: "eq-rev",
                expectedRevision: expectedHead,
                operations: [{ op: "set", field: "itemizedDeductionsCents", value: (i + 1) * 100 }],
              },
              opts,
            );
            expect(patched.isError).not.toBe(true);
            expectedHead += 1;
          }

          const previewArgs: Record<string, unknown> = { workspace: "eq-rev" };
          if (passExplicitFalse) previewArgs.apply = false;
          const preview = parsePayload(
            await dispatchLocalInvestorTool("taxharness_reconcile_equity_comp", previewArgs, opts),
            EquityPreviewSchema,
          );
          expect(preview.applied).toBe(false);
          expect(preview.workspaceRevision).toBe(expectedHead);
          expect(preview.hint).toContain("apply: true");
          expect(preview.hint).toContain(`expectedRevision: ${expectedHead}`);
          expect(preview.fixes).toHaveLength(1);

          const applied = parsePayload(
            await dispatchLocalInvestorTool(
              "taxharness_reconcile_equity_comp",
              { workspace: "eq-rev", apply: true, expectedRevision: preview.workspaceRevision },
              opts,
            ),
            EquityPreviewSchema,
          );
          expect(applied.applied).toBe(true);
          expect(applied.revision).toBe(expectedHead + 1);
          expect(applied.appliedCount).toBe(1);

          const postPreview = parsePayload(
            await dispatchLocalInvestorTool("taxharness_reconcile_equity_comp", { workspace: "eq-rev", apply: false }, opts),
            EquityPreviewSchema,
          );
          expect(postPreview.applied).toBe(false);
          expect(postPreview.workspaceRevision).toBe(expectedHead + 1);
          expect(postPreview.fixes).toEqual([]);
          expect(postPreview.hint).toContain(String(expectedHead + 1));
          expect(postPreview.hint).toContain("no fixes");
        },
      ),
      { numRuns: 12 },
    );
  });

  it("omits workspaceRevision and hint in stateless input mode", () => {
    const draft = rsuDraft(1_000_000, 0, 1_200_000);
    const preview = parsePayload(dispatchInvestorTool("taxharness_reconcile_equity_comp", { input: draft }), EquityPreviewSchema);
    expect(preview.applied).toBe(false);
    expect(preview.workspaceRevision).toBeUndefined();
    expect(preview.hint).toBeUndefined();
  });
});

describe("equity comp ordinary income provenance labels in explain_line", () => {
  it("labels basis adjustment by matched equity-comp plan across RSU, ESPP, ISO, NSO, and 83(i)", () => {
    const plans: readonly EquityCompPlan[] = ["rsu", "espp", "iso", "nso", "83i"];
    fc.assert(
      fc.property(
        fc.constantFrom(...plans),
        fc.constantFrom("short", "long") as fc.Arbitrary<"short" | "long">,
        fc.integer({ min: 100, max: 2_500_000 }),
        (plan, term, ordinaryCents) => {
          const draft: TaxReturnInputDraft = {
            taxYear: 2025,
            filingStatus: "single",
            state: "none",
            roundingMode: "cents",
            federalDependentCredits: { dependents: [] },
            w2s: [{ id: "w1", owner: "primary", employer: "TechCo", box1WagesCents: d(120_000), box2FedWithheldCents: d(20_000) }],
            capitalLots: [
              {
                id: "lot-plan",
                source: "1099-b",
                broker: "Brokerage",
                description: "TECH SHARES",
                symbol: "TECH",
                quantity: 10,
                term,
                covered: false,
                reportedOn1099B: true,
                dateAcquired: term === "long" ? "2023-01-10" : "2025-02-10",
                dateSold: "2025-08-10",
                proceedsCents: ordinaryCents + 500_000,
                costBasisCents: 100_000,
                esppOrdinaryIncomeCents: ordinaryCents,
              },
            ],
            equityCompFacts: [
              {
                id: "fact-1",
                plan,
                lotId: "lot-plan",
                actualCostCents: 100_000,
                acquisitionFmvCents: 100_000 + ordinaryCents,
              } satisfies EquityCompFact,
            ],
          };
          const raw = dispatchReasoningTool("taxharness_explain_line", { input: draft, line: "7a" });
          const text = JSON.stringify(raw);
          const expectedLabel = `${EQUITY_PLAN_LABEL[plan]} ordinary income added to basis (Form 8949 code B)`;
          expect(text).toContain(expectedLabel);
          expect(text).not.toContain("esppbasis");
          if (plan !== "espp") expect(text).not.toContain("ESPP ordinary income");
          const explained = parsePayload(raw, ExplainSchema);
          expect(explained.line.steps.length).toBeGreaterThan(0);
        },
      ),
      { numRuns: 30 },
    );
  });

  it("uses plan-specific description fallback when unmatched and generic label when mixed or unspecified", () => {
    const cases: readonly { description: string; facts: EquityCompFact[]; expected: string; forbidden?: string }[] = [
      { description: "ACME RSU Release", facts: [], expected: "RSU ordinary income added to basis (Form 8949 code B)", forbidden: "ESPP" },
      {
        description: "ACME Restricted Stock Unit",
        facts: [],
        expected: "RSU ordinary income added to basis (Form 8949 code B)",
        forbidden: "ESPP",
      },
      { description: "ACME ESPP Lot", facts: [], expected: "ESPP ordinary income added to basis (Form 8949 code B)" },
      { description: "ACME Section 423 Lot", facts: [], expected: "ESPP ordinary income added to basis (Form 8949 code B)" },
      { description: "ACME Sec. 423 Lot", facts: [], expected: "ESPP ordinary income added to basis (Form 8949 code B)" },
      { description: "ACME Sec 423 Lot", facts: [], expected: "ESPP ordinary income added to basis (Form 8949 code B)" },
      { description: "ACME §423 Lot", facts: [], expected: "ESPP ordinary income added to basis (Form 8949 code B)" },
      { description: "ACME § 423 Lot", facts: [], expected: "ESPP ordinary income added to basis (Form 8949 code B)" },
      {
        description: "ACME Common Lot 423",
        facts: [],
        expected: "Equity comp ordinary income added to basis (Form 8949 code B)",
        forbidden: "ESPP ordinary income",
      },
      {
        description: "ACME RSU and ESPP Combined",
        facts: [],
        expected: "Equity comp ordinary income added to basis (Form 8949 code B)",
        forbidden: "ESPP ordinary income",
      },
      {
        description: "ACME Common Stock",
        facts: [],
        expected: "Equity comp ordinary income added to basis (Form 8949 code B)",
        forbidden: "ESPP ordinary income",
      },
      {
        description: "ACME RSU Lot",
        facts: [
          { id: "f1", plan: "rsu", lotId: "lot-x", actualCostCents: 0, acquisitionFmvCents: 50_000 },
          { id: "f2", plan: "espp", lotId: "lot-x", actualCostCents: 0, acquisitionFmvCents: 50_000 },
        ],
        expected: "Equity comp ordinary income added to basis (Form 8949 code B)",
        forbidden: "ESPP ordinary income",
      },
    ];
    for (const testCase of cases) {
      const lot: CapitalLot = {
        id: "lot-x",
        source: "1099-b",
        broker: "Broker",
        description: testCase.description,
        term: "short",
        covered: false,
        reportedOn1099B: true,
        dateAcquired: "2025-01-10",
        dateSold: "2025-05-10",
        proceedsCents: 200_000,
        costBasisCents: 100_000,
        washSaleDisallowedCents: 0,
        esppOrdinaryIncomeCents: 50_000,
      };
      const draft: TaxReturnInputDraft = {
        taxYear: 2025,
        filingStatus: "single",
        state: "none",
        roundingMode: "cents",
        federalDependentCredits: { dependents: [] },
        w2s: [],
        capitalLots: [lot],
        equityCompFacts: testCase.facts,
      };
      const text = JSON.stringify(dispatchReasoningTool("taxharness_explain_line", { input: draft, line: "7a" }));
      expect(text).toContain(testCase.expected);
      if (testCase.forbidden) expect(text).not.toContain(testCase.forbidden);
    }
  });

  it("emits RSU provenance label after workspace reconcile_equity_comp apply with no ESPP on the return", async () => {
    const root = tempRoot();
    const opts = { root, now: NOW };
    await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: "rsu-e2e", input: rsuDraft(2_000_000, 0, 2_500_000) }, opts);
    const preview = parsePayload(
      await dispatchLocalInvestorTool("taxharness_reconcile_equity_comp", { workspace: "rsu-e2e", apply: false }, opts),
      EquityPreviewSchema,
    );
    expect(preview.workspaceRevision).toBe(1);
    const applied = parsePayload(
      await dispatchLocalInvestorTool(
        "taxharness_reconcile_equity_comp",
        { workspace: "rsu-e2e", apply: true, expectedRevision: preview.workspaceRevision },
        opts,
      ),
      EquityPreviewSchema,
    );
    expect(applied.applied).toBe(true);
    const status = await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: "rsu-e2e", includeInput: true }, opts);
    const statusInput = (JSON.parse(status.content[0]?.text ?? "{}") as { input: TaxReturnInputDraft }).input;
    const text = JSON.stringify(dispatchReasoningTool("taxharness_explain_line", { input: statusInput, line: "7a" }));
    expect(text).toContain("RSU ordinary income added to basis (Form 8949 code B)");
    expect(text).not.toContain("ESPP");
  });
});

describe("1099-DA / crypto CSV reporting ambiguity warning", () => {
  it("warns once per section without leaking filename/broker, never infers coverage from filename, and names missing symbol/quantity", () => {
    const filenames = ["coinbase-1099da.csv", "covered-1099da-export.csv", "crypto-john-doe-wallet-9999.csv"] as const;
    fc.assert(
      fc.property(
        fc.constantFrom(...filenames),
        fc.boolean(),
        fc.boolean(),
        fc.integer({ min: 1, max: 5 }),
        fc.integer({ min: 100, max: 500_000 }),
        (filename, includeSymbol, includeQuantity, rowCount, proceedsCents) => {
          const headers = [
            includeSymbol ? "Asset" : "Description",
            ...(includeQuantity ? ["Quantity"] : []),
            "Date Acquired",
            "Date Sold",
            "Proceeds (USD)",
            "Cost Basis (USD)",
          ];
          const rows = Array.from({ length: rowCount }, (_, i) => [
            includeSymbol ? "BTC" : `Bitcoin lot ${i + 1}`,
            ...(includeQuantity ? ["0.25"] : []),
            "2025-01-10",
            "2025-07-10",
            (proceedsCents / 100).toFixed(2),
            "0.00",
          ]);
          const csv = [headers.join(","), ...rows.map((row) => row.join(","))].join("\n");
          const secretBroker = "PrivateExchange9876";
          const parsed = parseCapitalCsv(csv, secretBroker, filename);

          expect(parsed.capitalLots).toHaveLength(rowCount);
          for (const lot of parsed.capitalLots) {
            expect(lot.source).toBe("crypto");
            expect(lot.reportedOn1099B).toBe(false);
            expect(lot.covered).toBe(false);
          }

          const ambiguityWarnings = parsed.warnings.filter((w) => w.includes("reportedOn1099B: false"));
          expect(ambiguityWarnings).toHaveLength(1);
          const warning = ambiguityWarnings[0] ?? "";
          expect(warning).toContain("Box I/L");
          expect(warning).toContain("Form 1099-DA");
          expect(warning).toContain("Box H/K");
          expect(warning).not.toContain(filename);
          expect(warning).not.toContain(secretBroker);

          if (!includeSymbol) expect(warning).toContain("symbol");
          if (!includeQuantity) expect(warning).toContain("quantity");
          if (!includeSymbol || !includeQuantity) expect(warning).toContain("wallet-basis matching");
          if (includeSymbol && includeQuantity) expect(warning).not.toContain("Missing ");
        },
      ),
      { numRuns: 32 },
    );
  });

  it("omits the boxless crypto ambiguity warning when an explicit 1099-DA box or coverage column is present", () => {
    const reportedCsv = [
      "Asset,Quantity,Date Acquired,Date Sold,Proceeds (USD),Cost Basis (USD),1099-DA Box",
      "BTC,0.5,2025-01-01,2025-06-01,20000.00,15000.00,H",
    ].join("\n");
    const parsed = parseCapitalCsv(reportedCsv, "Coinbase", "da.csv");
    expect(parsed.capitalLots).toHaveLength(1);
    expect(parsed.capitalLots[0]?.reportedOn1099B).toBeUndefined();
    expect(parsed.warnings.filter((w) => w.includes("reportedOn1099B: false"))).toEqual([]);
  });
});
