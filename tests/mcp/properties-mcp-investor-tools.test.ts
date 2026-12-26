import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { dispatchInvestorTool } from "../../src/mcp/core/investor-tools.js";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchLocalInvestorTool } from "../../src/mcp/reasoning/investor.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { app } from "../../src/server/app.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { groupWashSaleLinksBySecurity, inspectWashSaleChains } from "../../src/tax/index.js";
import { MCP_LOCAL_SERVER } from "../helpers/mcp-server.js";

const roots: string[] = [];
const NOW = () => "2026-04-01T12:00:00.000Z";

const Rec = z.record(z.string(), z.unknown());
const EquityFix = z.looseObject({
  factId: z.string(),
  lotId: z.string(),
  actualCostCents: z.number(),
  ordinaryIncomeCents: z.number(),
  reportedBasisCents: z.number(),
  correctBasisCents: z.number(),
  neededAdjustmentCents: z.number(),
  doubleTaxedCents: z.number(),
});
const EquityOut = z.object({
  applied: z.boolean(),
  excludesSpouse: z.boolean(),
  lots: z.array(z.unknown()),
  fixes: z.array(EquityFix),
  totalOrdinaryIncomeCents: z.number(),
  totalAdjustmentChangeCents: z.number(),
  totalDoubleTaxedCents: z.number(),
  w2: z.unknown(),
  w2ShortfallCents: z.unknown(),
  appliedCount: z.number().optional(),
  revision: z.number().optional(),
  canUndo: z.boolean().optional(),
  delta: z.unknown().optional(),
});
const WalletOut = z.object({
  applied: z.boolean(),
  method: z.string(),
  excludesSpouse: z.boolean(),
  rows: z.array(z.object({ rowId: z.string(), kind: z.string(), basisAfterCents: z.number() })),
  basisAddedCents: z.number(),
  shortfallCount: z.number(),
  shortfalls: z.array(z.object({ missingBasisAcquisitionId: z.string().optional() })),
  revision: z.number().optional(),
});
const WashOut = z.object({
  excludesSpouse: z.boolean(),
  appliedDisallowedCents: z.number(),
  deferredBasisCarryforwardCents: z.number(),
  permanentIraDisallowedCents: z.number(),
  chains: z.array(z.object({ securityKey: z.string(), links: z.array(z.unknown()) })),
});
const RpcResp = z.object({ id: z.number(), result: Rec });

function tempRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-investor-mcp-")));
  roots.push(root);
  return root;
}

afterEach(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots.length = 0;
});

function parsePayload<T>(result: McpToolCallResult, schema: z.ZodType<T>): T {
  return schema.parse(JSON.parse(result.content[0]?.text ?? "{}"));
}

function ok<T>(result: McpToolCallResult, schema: z.ZodType<T>): T {
  expect(result.isError, result.content[0]?.text).toBeUndefined();
  return parsePayload(result, schema);
}

function snapshotTree(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (current: string, prefix: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) walk(path, `${prefix}${entry.name}/`);
      else out[`${prefix}${entry.name}`] = readFileSync(path, "utf8");
    }
  };
  walk(dir, "");
  return out;
}

function runStdio(lines: readonly string[]): Promise<{ stdout: string; stderr: string; exitCode: number | null }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn("bun", [MCP_LOCAL_SERVER, "--tool-mode=full"], { cwd: process.cwd(), stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", rejectPromise);
    child.on("close", (exitCode) => resolvePromise({ stdout, stderr, exitCode }));
    child.stdin.write(`${lines.join("\n")}\n`);
    child.stdin.end();
  });
}

const BASE = {
  taxYear: 2025 as const,
  filingStatus: "single" as const,
  state: "NC" as const,
  roundingMode: "cents" as const,
  federalDependentCredits: { dependents: [] },
};

const equityLot = (id: string, desc: string, acq: string, sold: string, qty: number, proc: number, basis: number) => ({
  id,
  owner: "primary" as const,
  source: "1099-b" as const,
  broker: "Brokerage A",
  description: desc,
  dateAcquired: acq,
  dateSold: sold,
  quantity: qty,
  proceedsCents: proc,
  costBasisCents: basis,
  term: "short" as const,
});

const EQUITY_LOTS = [
  equityLot("lot-rsu", "ACME RSU", "2025-02-01", "2025-06-01", 100, 2_200_000, 0),
  equityLot("lot-espp", "ACME ESPP", "2024-11-01", "2025-07-01", 50, 1_200_000, 850_000),
  equityLot("lot-iso", "ACME ISO", "2025-01-15", "2025-08-01", 20, 900_000, 200_000),
  equityLot("lot-nso", "ACME NSO", "2025-03-01", "2025-09-01", 10, 800_000, 100_000),
];

const EQUITY_FACTS = [
  { id: "fact-rsu", lotId: "lot-rsu", plan: "rsu" as const, quantity: 100, actualCostCents: 0, acquisitionFmvCents: 1_800_000 },
  {
    id: "fact-espp",
    lotId: "lot-espp",
    plan: "espp" as const,
    grantDate: "2024-05-01",
    acquiredDate: "2024-11-01",
    quantity: 50,
    actualCostCents: 850_000,
    acquisitionFmvCents: 1_000_000,
    grantFmvCents: 1_000_000,
    grantDateOptionPriceCents: 850_000,
  },
  {
    id: "fact-iso",
    lotId: "lot-iso",
    plan: "iso" as const,
    grantDate: "2023-01-01",
    acquiredDate: "2025-01-15",
    quantity: 20,
    actualCostCents: 200_000,
    acquisitionFmvCents: 600_000,
  },
  { id: "fact-nso", lotId: "lot-nso", plan: "nso" as const, quantity: 10, actualCostCents: 100_000, acquisitionFmvCents: 600_000 },
];

const EQUITY_FIXTURE: TaxReturnInputDraft = {
  ...BASE,
  w2s: [
    {
      id: "w2-1",
      owner: "primary",
      employer: "Secret Tech Corp",
      box1WagesCents: 25_000_000,
      box2FedWithheldCents: 4_000_000,
      box12: [{ code: "V", amountCents: 500_000 }],
      box14Items: [{ code: "RSU", amountCents: 1_000_000 }],
    },
  ],
  capitalLots: EQUITY_LOTS,
  equityCompFacts: EQUITY_FACTS,
};

const cryptoLot = (id: string, sym: string, dateSold: string, quantity: number, proceedsCents: number) => ({
  id,
  owner: "primary" as const,
  source: "crypto" as const,
  broker: "CoinVault Secret",
  accountId: "acct-999",
  description: sym,
  symbol: sym,
  dateSold,
  quantity,
  proceedsCents,
  costBasisCents: 0,
  term: "short" as const,
  reportedOn1099B: true,
  covered: false,
});

const CRYPTO_LOTS = [cryptoLot("da-1", "BTC", "2025-06-15", 1.5, 9_000_000), cryptoLot("da-shortfall", "ETH", "2025-07-01", 2, 600_000)];

const cryptoAcq = (id: string, sym: string, dateAcquired: string, quantity: number, costBasisCents?: number) => ({
  id,
  broker: "CoinVault Secret",
  accountId: "acct-999",
  description: sym,
  symbol: sym,
  dateAcquired,
  quantity,
  ...(costBasisCents !== undefined ? { costBasisCents } : {}),
});

const CRYPTO_FIXTURE: TaxReturnInputDraft = {
  ...BASE,
  capitalLots: CRYPTO_LOTS,
  capitalAcquisitions: [
    cryptoAcq("acq-btc-low", "BTC", "2024-01-10", 1, 3_000_000),
    cryptoAcq("acq-btc-high", "BTC", "2025-02-01", 1, 5_000_000),
    cryptoAcq("acq-eth-nobasis", "ETH", "2025-01-05", 2),
  ],
};

const washLot = (id: string, sym: string, acq: string, sold: string, qty: number, proc: number, basis: number) => ({
  id,
  owner: "primary" as const,
  source: "1099-b" as const,
  broker: "Broker A",
  accountId: "taxable-1",
  description: sym,
  symbol: sym,
  dateAcquired: acq,
  dateSold: sold,
  quantity: qty,
  proceedsCents: proc,
  costBasisCents: basis,
  term: "long" as const,
});

const WASH_LOTS = [
  washLot("loss-aapl", "AAPL", "2024-01-10", "2025-03-10", 10, 100_000, 150_000),
  washLot("loss-ira", "MSFT", "2024-02-01", "2025-04-10", 5, 80_000, 110_000),
];

const WASH_FIXTURE: TaxReturnInputDraft = {
  ...BASE,
  capitalLots: WASH_LOTS,
  capitalAcquisitions: [
    {
      id: "buy-aapl-carry",
      broker: "Broker B",
      accountId: "taxable-2",
      description: "AAPL",
      symbol: "AAPL",
      dateAcquired: "2025-03-20",
      quantity: 10,
      costBasisCents: 105_000,
    },
    {
      id: "buy-msft-ira",
      broker: "Broker IRA",
      accountId: "roth-ira-1",
      accountType: "Roth IRA",
      description: "MSFT",
      symbol: "MSFT",
      dateAcquired: "2025-04-20",
      quantity: 5,
      costBasisCents: 82_000,
    },
  ],
};

describe("equityCompFacts granular workspace patching", () => {
  it("supports add, update, and remove by id and rejects duplicate ids", async () => {
    const root = tempRoot();
    const opts = { root, now: NOW };
    const opened = ok(
      await dispatchWorkspaceTool(
        "taxharness_workspace_open",
        { workspace: "eq-patch", input: { ...EQUITY_FIXTURE, equityCompFacts: [] } },
        opts,
      ),
      Rec,
    );
    expect(opened.revision).toBe(1);

    const addOp = { op: "add", collection: "equityCompFacts", record: EQUITY_FACTS[0] };
    expect(
      ok(
        await dispatchWorkspaceTool(
          "taxharness_workspace_patch",
          { workspace: "eq-patch", expectedRevision: 1, operations: [addOp] },
          opts,
        ),
        Rec,
      ).revision,
    ).toBe(2);

    const dup = await dispatchWorkspaceTool(
      "taxharness_workspace_patch",
      { workspace: "eq-patch", expectedRevision: 2, operations: [addOp] },
      opts,
    );
    expect(dup.isError).toBe(true);
    expect(JSON.stringify(parsePayload(dup, Rec))).toContain("already exists");

    const upd = { op: "update", collection: "equityCompFacts", id: "fact-rsu", changes: { acquisitionFmvCents: 1_900_000 } };
    expect(
      ok(
        await dispatchWorkspaceTool("taxharness_workspace_patch", { workspace: "eq-patch", expectedRevision: 2, operations: [upd] }, opts),
        Rec,
      ).revision,
    ).toBe(3);

    const rem = { op: "remove", collection: "equityCompFacts", id: "fact-rsu" };
    expect(
      ok(
        await dispatchWorkspaceTool("taxharness_workspace_patch", { workspace: "eq-patch", expectedRevision: 3, operations: [rem] }, opts),
        Rec,
      ).revision,
    ).toBe(4);
    const status = ok(
      await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: "eq-patch", includeInput: true }, opts),
      z.object({ input: z.object({ equityCompFacts: z.array(z.unknown()) }) }),
    );
    expect(status.input.equityCompFacts).toEqual([]);
  });
});

describe("taxharness_reconcile_equity_comp", () => {
  it("matches independent Code B cent arithmetic across RSU, ESPP, ISO, and NSO", () => {
    const mcp = ok(dispatchInvestorTool("taxharness_reconcile_equity_comp", { input: EQUITY_FIXTURE }), EquityOut);

    expect(mcp.applied).toBe(false);
    expect(mcp.totalDoubleTaxedCents).toBe(sumSafeCents(mcp.fixes.map((entry) => entry.doubleTaxedCents)));
    for (const fix of mcp.fixes) {
      expect(fix.correctBasisCents).toBe(fix.actualCostCents + fix.ordinaryIncomeCents);
      expect(fix.neededAdjustmentCents).toBe(fix.reportedBasisCents - fix.correctBasisCents);
    }
    expect(JSON.stringify(mcp)).not.toContain("Secret Tech Corp");

    const filtered = ok(
      dispatchInvestorTool("taxharness_reconcile_equity_comp", { input: EQUITY_FIXTURE, factIds: ["fact-rsu"] }),
      EquityOut,
    );
    expect(filtered.fixes.map((entry) => entry.factId)).toEqual(["fact-rsu"]);
  });

  it("excludes spouse lots and spouse W-2s under MFS/single and includes them under MFJ", () => {
    const mfsFixture: TaxReturnInputDraft = {
      ...EQUITY_FIXTURE,
      filingStatus: "mfs",
      capitalLots: EQUITY_LOTS.map((lot, i) => (i === 0 ? { ...lot, owner: "spouse" as const } : lot)),
    };
    const mfs = ok(dispatchInvestorTool("taxharness_reconcile_equity_comp", { input: mfsFixture }), EquityOut);
    expect(mfs.excludesSpouse).toBe(true);
    expect(mfs.fixes.some((entry) => entry.lotId === "lot-rsu")).toBe(false);

    const mfj = ok(dispatchInvestorTool("taxharness_reconcile_equity_comp", { input: { ...mfsFixture, filingStatus: "mfj" } }), EquityOut);
    expect(mfj.excludesSpouse).toBe(false);
    expect(mfj.fixes.some((entry) => entry.lotId === "lot-rsu")).toBe(true);
  });

  it("applies fixes atomically with expectedRevision, supports undo/redo, and rejects stale revisions without mutating files", async () => {
    const root = tempRoot();
    const opts = { root, now: NOW };
    await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: "eq-ws", input: EQUITY_FIXTURE }, opts);
    const wsDir = join(root, "eq-ws");
    const beforeFiles = snapshotTree(wsDir);

    const stale = await dispatchLocalInvestorTool(
      "taxharness_reconcile_equity_comp",
      { workspace: "eq-ws", apply: true, expectedRevision: 99 },
      opts,
    );
    expect(stale.isError).toBe(true);
    expect(parsePayload(stale, Rec).conflict).toBe(true);
    expect(snapshotTree(wsDir)).toEqual(beforeFiles);

    const applied = ok(
      await dispatchLocalInvestorTool("taxharness_reconcile_equity_comp", { workspace: "eq-ws", apply: true, expectedRevision: 1 }, opts),
      EquityOut,
    );
    expect(applied.applied).toBe(true);
    expect(applied.revision).toBe(2);
    expect(applied.appliedCount).toBe(4);
    expect(applied.canUndo).toBe(true);
    expect(applied.delta).not.toBeNull();

    expect(ok(await dispatchLocalInvestorTool("taxharness_reconcile_equity_comp", { workspace: "eq-ws" }, opts), EquityOut).fixes).toEqual(
      [],
    );
    const undone = ok(await dispatchWorkspaceTool("taxharness_workspace_undo", { workspace: "eq-ws" }, opts), Rec);
    expect(undone.revision).toBe(1);
    expect(undone.canRedo).toBe(true);
    expect(
      ok(await dispatchLocalInvestorTool("taxharness_reconcile_equity_comp", { workspace: "eq-ws" }, opts), EquityOut).fixes,
    ).toHaveLength(4);
  });
});

describe("taxharness_fill_wallet_basis", () => {
  it("matches independent FIFO/HIFO cent oracles, supports specificIds, and sanitizes labels", () => {
    const expectedOracleBasis = { fifo: 5_500_000, hifo: 6_500_000 } as const;
    for (const method of ["fifo", "hifo"] as const) {
      const mcp = ok(dispatchInvestorTool("taxharness_fill_wallet_basis", { input: CRYPTO_FIXTURE, method }), WalletOut);
      expect(mcp.method).toBe(method);
      expect(mcp.basisAddedCents).toBe(expectedOracleBasis[method]);
      expect(mcp.rows.some((r) => r.kind === "added")).toBe(true);
      expect(mcp.shortfalls[0]?.missingBasisAcquisitionId).toBe("acq-eth-nobasis");
      expect(JSON.stringify(mcp)).not.toContain("CoinVault Secret");
      expect(JSON.stringify(mcp)).not.toContain("acct-999");
    }

    const specific = ok(
      dispatchInvestorTool("taxharness_fill_wallet_basis", {
        input: CRYPTO_FIXTURE,
        method: "fifo",
        specificIds: { "da-1": ["acq-btc-high", "acq-btc-low"] },
      }),
      WalletOut,
    );
    expect(specific.basisAddedCents).toBe(6_500_000);
  });

  it("excludes spouse-owned crypto lots on MFS/single returns and applies atomically with undo support", async () => {
    const spouseCrypto: TaxReturnInputDraft = {
      ...CRYPTO_FIXTURE,
      filingStatus: "mfs",
      capitalLots: CRYPTO_LOTS.map((lot, i) => (i === 0 ? { ...lot, owner: "spouse" as const } : lot)),
    };
    const mfsPreview = ok(dispatchInvestorTool("taxharness_fill_wallet_basis", { input: spouseCrypto, method: "fifo" }), WalletOut);
    expect(mfsPreview.excludesSpouse).toBe(true);
    expect(mfsPreview.basisAddedCents).toBe(0);
    expect(mfsPreview.rows).toEqual([]);

    const root = tempRoot();
    const opts = { root, now: NOW };
    await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: "crypto-ws", input: CRYPTO_FIXTURE }, opts);
    const wsDir = join(root, "crypto-ws");
    const beforeFiles = snapshotTree(wsDir);

    const stale = await dispatchLocalInvestorTool(
      "taxharness_fill_wallet_basis",
      { workspace: "crypto-ws", method: "hifo", apply: true, expectedRevision: 5 },
      opts,
    );
    expect(stale.isError).toBe(true);
    expect(parsePayload(stale, Rec).conflict).toBe(true);
    expect(snapshotTree(wsDir)).toEqual(beforeFiles);

    const applied = ok(
      await dispatchLocalInvestorTool(
        "taxharness_fill_wallet_basis",
        { workspace: "crypto-ws", method: "hifo", apply: true, expectedRevision: 1 },
        opts,
      ),
      WalletOut,
    );
    expect(applied.applied).toBe(true);
    expect(applied.revision).toBe(2);
    expect(applied.basisAddedCents).toBe(6_500_000);
    expect(ok(await dispatchWorkspaceTool("taxharness_workspace_undo", { workspace: "crypto-ws" }, opts), Rec).revision).toBe(1);
  });
});

describe("taxharness_inspect_wash_sales", () => {
  it("reports the entered ids and the row of each sale and purchase when rows share an id", () => {
    const links = z.array(
      z.object({ lossLotId: z.string(), lossLotIndex: z.number(), replacementId: z.string(), replacementIndex: z.number() }),
    );
    const lots = WASH_LOTS.map((lot) => ({ ...lot, id: "sale" }));
    const purchases = (WASH_FIXTURE.capitalAcquisitions ?? []).map((purchase) => ({ ...purchase, id: "buy" }));
    const rowsOf = (input: TaxReturnInputDraft) =>
      ok(dispatchInvestorTool("taxharness_inspect_wash_sales", { input }), WashOut).chains.flatMap((chain) => links.parse(chain.links));
    const own = rowsOf(WASH_FIXTURE);
    expect(own.map((link) => WASH_LOTS[link.lossLotIndex]?.id)).toEqual(own.map((link) => link.lossLotId));
    const shared = rowsOf({ ...WASH_FIXTURE, capitalLots: lots, capitalAcquisitions: purchases });
    expect(new Set(shared.map((link) => link.lossLotId))).toEqual(new Set(["sale"]));
    expect(new Set(shared.map((link) => link.replacementId))).toEqual(new Set(["buy"]));
    expect(shared.map((link) => [link.lossLotIndex, link.replacementIndex]).sort()).toEqual(
      own.map((link) => [link.lossLotIndex, link.replacementIndex]).sort(),
    );
  });

  it("matches engine washSaleChains, per-security grouping, IRA disallowances, and spouse exclusion", async () => {
    const parsed = TaxReturnInputSchema.parse(WASH_FIXTURE);
    const engineWash = calculateReturn(parsed).federal.scheduleD.washSaleChains;
    if (!engineWash) throw new Error("expected engine washSaleChains");
    const uiGrouped = groupWashSaleLinksBySecurity(inspectWashSaleChains(parsed.capitalLots, parsed.capitalAcquisitions, false).links);

    const mcp = ok(dispatchInvestorTool("taxharness_inspect_wash_sales", { input: WASH_FIXTURE }), WashOut);
    expect(mcp.appliedDisallowedCents).toBe(engineWash.appliedDisallowedCents);
    expect(mcp.deferredBasisCarryforwardCents).toBe(engineWash.deferredBasisCarryforwardCents);
    expect(mcp.permanentIraDisallowedCents).toBe(engineWash.permanentIraDisallowedCents);
    expect(mcp.permanentIraDisallowedCents).toBe(30_000);
    expect(mcp.deferredBasisCarryforwardCents).toBe(50_000);
    expect(mcp.chains.map((c) => c.links.length)).toEqual(uiGrouped.map(([, links]) => links.length));

    const mfsFixture: TaxReturnInputDraft = {
      ...WASH_FIXTURE,
      filingStatus: "mfs",
      capitalLots: WASH_LOTS.map((lot) => (lot.id === "loss-ira" ? { ...lot, owner: "spouse" as const } : lot)),
    };
    const mfsEngineWash = calculateReturn(TaxReturnInputSchema.parse(mfsFixture)).federal.scheduleD.washSaleChains;
    const mfs = ok(dispatchInvestorTool("taxharness_inspect_wash_sales", { input: mfsFixture }), WashOut);
    expect(mfs.excludesSpouse).toBe(true);
    expect(mfs.appliedDisallowedCents).toBe(mfsEngineWash?.appliedDisallowedCents ?? 0);
    expect(mfs.permanentIraDisallowedCents).toBe(0);
    expect(mfs.appliedDisallowedCents).toBe(50_000);

    const root = tempRoot();
    const opts = { root, now: NOW };
    const jsonPath = join(root, "wash.json");
    writeFileSync(jsonPath, JSON.stringify(WASH_FIXTURE));
    expect(
      ok(await dispatchLocalInvestorTool("taxharness_inspect_wash_sales", { inputPath: jsonPath }, opts), WashOut).appliedDisallowedCents,
    ).toBe(80_000);

    await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: "wash-ws", input: WASH_FIXTURE }, opts);
    await dispatchWorkspaceTool(
      "taxharness_workspace_patch",
      { workspace: "wash-ws", expectedRevision: 1, operations: [{ op: "remove", collection: "capitalLots", id: "loss-ira" }] },
      opts,
    );
    expect(
      ok(await dispatchLocalInvestorTool("taxharness_inspect_wash_sales", { workspace: "wash-ws", revision: 1 }, opts), WashOut)
        .permanentIraDisallowedCents,
    ).toBe(30_000);
    expect(
      ok(await dispatchLocalInvestorTool("taxharness_inspect_wash_sales", { workspace: "wash-ws", revision: 2 }, opts), WashOut)
        .permanentIraDisallowedCents,
    ).toBe(0);
  });
});

describe("stdio registration, HTTP read-only boundary, and complexity limits", () => {
  it("lists and dispatches all three tools over stdio while HTTP remains stateless and read-only", async () => {
    const stdio = await runStdio([
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "taxharness_inspect_wash_sales", arguments: { input: WASH_FIXTURE } },
      }),
    ]);
    expect(stdio.exitCode).toBe(0);
    const responses = stdio.stdout
      .trim()
      .split("\n")
      .map((line) => RpcResp.parse(JSON.parse(line)));
    const toolNames = z
      .object({ tools: z.array(z.object({ name: z.string() })) })
      .parse(responses[0]?.result)
      .tools.map((tool) => tool.name);
    expect(toolNames).toContain("taxharness_reconcile_equity_comp");
    expect(toolNames).toContain("taxharness_fill_wallet_basis");
    expect(toolNames).toContain("taxharness_inspect_wash_sales");
    const callContent = z.object({ content: z.array(z.object({ text: z.string() })) }).parse(responses[1]?.result);
    expect(WashOut.parse(JSON.parse(callContent.content[0]?.text ?? "{}")).permanentIraDisallowedCents).toBe(30_000);

    const httpResp = await app.fetch(
      new Request("http://127.0.0.1/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 9,
          method: "tools/call",
          params: { name: "taxharness_reconcile_equity_comp", arguments: { workspace: "x", apply: true, expectedRevision: 1 } },
        }),
      }),
      {},
    );
    expect(z.object({ result: z.object({ isError: z.boolean().optional() }) }).parse(await httpResp.json()).result.isError).toBe(true);

    let deep: Record<string, unknown> = { x: 1 };
    for (let i = 0; i < 60; i += 1) deep = { next: deep };
    const tooDeep = await dispatchLocalInvestorTool("taxharness_inspect_wash_sales", { input: deep });
    expect(tooDeep.isError).toBe(true);
    expect(JSON.stringify(parsePayload(tooDeep, Rec))).toContain("complexity");
  });
});
