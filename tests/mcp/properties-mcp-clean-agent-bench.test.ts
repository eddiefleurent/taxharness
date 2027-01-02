import { spawnSync } from "node:child_process";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  BENCH_SCENARIOS,
  computeIndependentOracle,
  computeRothScenarioOracle,
  computeScenarioPlanOracle,
  computeWalletBasisOracle,
  FROZEN_INTENTS,
  MAX_TOOLS_LIST_BYTES,
  MIN_SAVINGS_PCT,
  MIN_TOP1_RECALL_PCT,
  WALLET_BASIS_INPUT,
  WALLET_RAW_ACCOUNT_DIGITS,
} from "../../scripts/eval/mcp-clean-agent-bench-cases.js";
import { dispatchInvestorTool } from "../../src/mcp/core/investor-tools.js";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import { resolveStdioTools } from "../../src/mcp/server.js";
import { searchTools } from "../../src/mcp/tool-discovery.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";

const registeredDefault = resolveStdioTools(false);
const registeredHeadless = resolveStdioTools(true);

const searchPayloadSchema = z.object({
  total: z.number().int(),
  matches: z.array(z.object({ name: z.string(), argKeys: z.unknown().optional() })),
});

const scenarioPayloadSchema = z.object({
  scenarios: z.array(
    z.object({
      id: z.string(),
      agiDeltaCents: z.number().int(),
      federalTaxDeltaCents: z.number().int(),
      marginalEffectiveRateBps: z.number().int().nullable(),
      cliffsTriggered: z.array(z.string()),
    }),
  ),
});

const walletPayloadSchema = z.object({
  basisAddedCents: z.number().int(),
  assignmentCount: z.number().int(),
  shortfallCount: z.number().int(),
  shortfalls: z.array(
    z.object({ wallet: z.string(), assetKey: z.string(), microUnits: z.number().int(), proceedsCents: z.number().int() }),
  ),
});

const benchReportSchema = z.object({
  passed: z.boolean(),
  toolsListBudget: z.object({ bytes: z.number().int(), ok: z.boolean() }),
  discovery: z.object({
    intents: z.number().int(),
    top1Hits: z.number().int(),
    top3Hits: z.number().int(),
    top1Recall: z.number(),
    top3Recall: z.number(),
  }),
  workflow: z.object({
    errors: z.number().int(),
    byteSavingsPct: z.number(),
    exactOracleMatch: z.boolean(),
    chainedToolCalls: z.array(z.string()),
  }),
  gates: z.object({
    toolsListOk: z.boolean(),
    top1RecallOk: z.boolean(),
    top3RecallOk: z.boolean(),
    zeroErrors: z.boolean(),
    exactOracleMatch: z.boolean(),
    byteSavingsOk: z.boolean(),
  }),
});

function baseBenchInput(): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "TX",
    roundingMode: "wholeDollar",
    federalDependentCredits: { dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Quillfeather Robotics Holdings",
        box1WagesCents: 15_000_000,
        box2FedWithheldCents: 3_000_000,
      },
    ],
    form1099Ints: [{ id: "i1", payer: "Marrowgate Private Brokerage", box1InterestCents: 120_000 }],
    form1099Divs: [
      { id: "d1", payer: "Marrowgate Private Brokerage", box1aOrdinaryDividendsCents: 300_000, box1bQualifiedDividendsCents: 200_000 },
    ],
    capitalLots: [
      {
        id: "c1",
        source: "1099-b",
        broker: "Marrowgate Private Brokerage",
        description: "Alpha Fund",
        symbol: "AAAA",
        dateAcquired: "2025-01-06",
        dateSold: "2025-06-02",
        proceedsCents: 400_000,
        costBasisCents: 300_000,
        term: "short",
        covered: true,
        reportedOn1099B: true,
      },
      {
        id: "c2",
        source: "1099-b",
        broker: "Marrowgate Private Brokerage",
        description: "Beta Fund",
        symbol: "BBBB",
        dateAcquired: "2022-03-01",
        dateSold: "2025-07-01",
        proceedsCents: 1_200_000,
        costBasisCents: 700_000,
        term: "long",
        covered: true,
        reportedOn1099B: true,
      },
    ],
  };
}

describe("MCP clean-agent benchmark frozen intents and live oracles", () => {
  it("contains unique scenario-planner and 1099-DA frozen intents achieving 100% top-3 and >= 90% top-1 recall in default and headless modes", () => {
    const ids = FROZEN_INTENTS.map((item) => item.id);
    expect(new Set(ids).size).toBe(FROZEN_INTENTS.length);
    for (const requiredId of [
      "scenario_plan",
      "roth_conversion_cliff",
      "mfj_vs_mfs",
      "irmaa_cliff",
      "1099da_import",
      "standalone_1099_int_div",
      "wallet_basis_shortfall",
    ]) {
      expect(ids).toContain(requiredId);
    }

    for (const pool of [registeredDefault, registeredHeadless]) {
      const poolNames = new Set(pool.map((tool) => tool.name));
      let top1Hits = 0;
      for (const intent of FROZEN_INTENTS) {
        expect(intent.query.length).toBeGreaterThan(0);
        expect(intent.query.length).toBeLessThanOrEqual(200);
        expect(poolNames.has(intent.expected), intent.id).toBe(true);
        const res = searchTools(pool, { query: intent.query });
        expect(res.isError, intent.id).not.toBe(true);
        const parsed = searchPayloadSchema.parse(res.structuredContent);
        const rank = parsed.matches.findIndex((match) => match.name === intent.expected) + 1;
        expect(rank, `${intent.id}: "${intent.query}"`).toBeGreaterThanOrEqual(1);
        expect(rank, `${intent.id}: "${intent.query}"`).toBeLessThanOrEqual(3);
        if (rank === 1) top1Hits++;
        expect(parsed.matches[0]?.argKeys, intent.id).toEqual(expect.any(Object));
      }
      expect((top1Hits / FROZEN_INTENTS.length) * 100).toBeGreaterThanOrEqual(MIN_TOP1_RECALL_PCT);
    }
  });

  it("preserves frozen intent discovery under case and whitespace perturbations", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...FROZEN_INTENTS),
        fc.constantFrom("identity", "lower", "upper", "padded"),
        fc.boolean(),
        (intent, variant, headless) => {
          const query =
            variant === "lower"
              ? intent.query.toLowerCase()
              : variant === "upper"
                ? intent.query.toUpperCase()
                : variant === "padded"
                  ? `  ${intent.query.replaceAll(" ", "   ")}  `
                  : intent.query;
          const pool = headless ? registeredHeadless : registeredDefault;
          const parsed = searchPayloadSchema.parse(searchTools(pool, { query }).structuredContent);
          const top3 = parsed.matches.slice(0, 3).map((match) => match.name);
          expect(top3, `${intent.id} (${variant})`).toContain(intent.expected);
        },
      ),
      { numRuns: 80 },
    );
  });

  it("matches independent cent-exact 24% bracket and NIIT cliff oracles for taxharness_scenario_plan", () => {
    const input = baseBenchInput();
    const benchRes = dispatchToolCall("taxharness_scenario_plan", { input, scenarios: [...BENCH_SCENARIOS] });
    expect(benchRes.isError).not.toBe(true);
    const benchParsed = scenarioPayloadSchema.parse(benchRes.structuredContent);
    expect(benchParsed.scenarios).toEqual(computeScenarioPlanOracle());

    fc.assert(
      fc.property(fc.integer({ min: 10, max: 580 }), (hundredDollars) => {
        const amountCents = hundredDollars * 10_000;
        const res = dispatchToolCall("taxharness_scenario_plan", {
          input,
          scenarios: [{ id: "roth-prop", kind: "roth_conversion", amountCents }],
        });
        expect(res.isError).not.toBe(true);
        const got = scenarioPayloadSchema.parse(res.structuredContent).scenarios[0];
        const expected = computeRothScenarioOracle(amountCents);
        expect(got).toEqual({ id: "roth-prop", ...expected });
      }),
      { numRuns: 25 },
    );
  });

  it("matches independent FIFO basis and shortfall oracles for taxharness_fill_wallet_basis without leaking raw account digits", () => {
    const res = dispatchInvestorTool("taxharness_fill_wallet_basis", { input: WALLET_BASIS_INPUT, method: "fifo" });
    expect(res.isError).not.toBe(true);
    const rawText = res.content[0]?.text ?? "";
    expect(rawText).not.toContain(WALLET_RAW_ACCOUNT_DIGITS);
    const parsed = walletPayloadSchema.parse(res.structuredContent);
    const oracle = computeWalletBasisOracle();
    expect(parsed.basisAddedCents).toBe(oracle.basisAddedCents);
    expect(parsed.assignmentCount).toBe(oracle.assignmentCount);
    expect(parsed.shortfallCount).toBe(oracle.shortfallCount);
    expect(parsed.shortfalls[0]).toEqual({
      wallet: oracle.shortfallWallet,
      assetKey: oracle.shortfallAssetKey,
      microUnits: oracle.shortfallMicroUnits,
      proceedsCents: oracle.shortfallProceedsCents,
    });

    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 8 }),
        fc.integer({ min: 1, max: 5 }),
        fc.integer({ min: 100, max: 2_000 }),
        fc.integer({ min: 100, max: 2_000 }),
        (acqTenths, extraShortfallTenths, unitBasisDollars, unitProceedsDollars) => {
          const dispTenths = acqTenths + extraShortfallTenths;
          const acqBasisCents = acqTenths * unitBasisDollars * 100;
          const dispProceedsCents = dispTenths * unitProceedsDollars * 100;
          const propInput: TaxReturnInputDraft = {
            taxYear: 2025,
            filingStatus: "single",
            state: "TX",
            capitalLots: [
              {
                id: "da-prop",
                source: "crypto",
                broker: "Coinbase",
                accountId: "ACCT-55119922",
                description: "Bitcoin",
                symbol: "4H95J0R2X",
                quantity: dispTenths / 10,
                term: "long",
                covered: false,
                reportedOn1099B: true,
                dateSold: "2025-08-01",
                proceedsCents: dispProceedsCents,
                costBasisCents: 0,
              },
            ],
            capitalAcquisitions: [
              {
                id: "acq-prop",
                broker: "Coinbase",
                accountId: "ACCT-55119922",
                description: "Bitcoin",
                symbol: "4H95J0R2X",
                dateAcquired: "2024-01-15",
                quantity: acqTenths / 10,
                costBasisCents: acqBasisCents,
              },
            ],
          };
          const out = dispatchInvestorTool("taxharness_fill_wallet_basis", { input: propInput, method: "fifo" });
          expect(out.isError).not.toBe(true);
          expect(out.content[0]?.text ?? "").not.toContain("55119922");
          const payload = walletPayloadSchema.parse(out.structuredContent);
          expect(payload.basisAddedCents).toBe(acqBasisCents);
          expect(payload.shortfallCount).toBe(1);
          expect(payload.shortfalls[0]).toEqual({
            wallet: "Coinbase ****9922",
            assetKey: "4H95J0R2X",
            microUnits: extraShortfallTenths * 100_000,
            proceedsCents: extraShortfallTenths * unitProceedsDollars * 100,
          });
        },
      ),
      { numRuns: 25 },
    );
  });

  it("passes all live MCP clean-agent benchmark gates over stdio JSON-RPC", () => {
    const run = spawnSync("bun", ["scripts/eval/mcp-clean-agent-bench.ts", "--json"], {
      cwd: process.cwd(),
      encoding: "utf8",
      timeout: 25_000,
    });
    expect(run.error).toBeUndefined();
    expect(run.status, run.stderr).toBe(0);
    const report = benchReportSchema.parse(JSON.parse(run.stdout));
    expect(report.passed).toBe(true);
    expect(report.toolsListBudget.ok).toBe(true);
    expect(report.toolsListBudget.bytes).toBeLessThanOrEqual(MAX_TOOLS_LIST_BYTES);
    expect(report.discovery.intents).toBe(FROZEN_INTENTS.length);
    expect(report.discovery.top3Recall).toBe(100);
    expect(report.discovery.top1Recall).toBeGreaterThanOrEqual(MIN_TOP1_RECALL_PCT);
    expect(report.workflow.errors).toBe(0);
    expect(report.workflow.exactOracleMatch).toBe(true);
    expect(report.workflow.byteSavingsPct).toBeGreaterThanOrEqual(MIN_SAVINGS_PCT);
    expect(report.workflow.chainedToolCalls).toContain("taxharness_scenario_plan");
    expect(report.workflow.chainedToolCalls).toContain("taxharness_fill_wallet_basis");
    expect(computeIndependentOracle().agiCents).toBe(16_020_000);
  }, 30_000);
});
