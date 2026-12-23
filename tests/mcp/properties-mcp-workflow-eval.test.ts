import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { handleMcpRequest, MCP_TOOLS } from "../../src/mcp/core/server.js";
import { resolveStdioTools } from "../../src/mcp/server.js";
import { DISCOVERY_TOOLS } from "../../src/mcp/tool-discovery.js";
import { FILING_STATUSES, TAX_YEARS } from "../../src/tax/core/schemas.js";
import { startHeadless } from "../helpers/mcp-headless-client.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots.length = 0;
});

const REGISTERED = new Set([...MCP_TOOLS, ...resolveStdioTools(false), ...DISCOVERY_TOOLS].map((tool) => tool.name));
const toolNamesIn = (text: string): string[] => [...new Set(text.match(/taxharness_[a-z0-9_]+/g) ?? [])];

const promptList = z.object({ prompts: z.array(z.object({ name: z.string(), title: z.string(), description: z.string() })) });
const promptBody = z.object({
  description: z.string().min(1),
  messages: z.array(z.object({ role: z.literal("user"), content: z.object({ type: z.literal("text"), text: z.string().min(1) }) })).min(1),
});

function rpc(method: string, params: Record<string, unknown> = {}): unknown {
  const response = handleMcpRequest({ jsonrpc: "2.0", id: 1, method, params });
  if (response === null || "error" in response) throw new Error(`${method} failed`);
  return response.result;
}

function promptText(name: string, args: Record<string, unknown> = {}): string {
  return promptBody
    .parse(rpc("prompts/get", { name, arguments: args }))
    .messages.map((entry) => entry.content.text)
    .join("\n");
}

describe("MCP workflow prompts", () => {
  it("returns structured messages naming only registered tools for every prompt and argument mix", () => {
    const { prompts } = promptList.parse(rpc("prompts/list"));
    expect(prompts.map((prompt) => prompt.name)).toEqual(
      expect.arrayContaining(["folder_to_filed", "roll_forward_review", "second_opinion_reconcile"]),
    );
    fc.assert(
      fc.property(
        fc.constantFrom(...prompts),
        fc.record(
          { taxYear: fc.constantFrom(...TAX_YEARS), filingStatus: fc.constantFrom(...FILING_STATUSES), state: fc.constant("TX") },
          { requiredKeys: [] },
        ),
        (prompt, args) => {
          const text = promptText(prompt.name, args);
          const named = toolNamesIn(`${prompt.title} ${prompt.description} ${text}`);
          expect(named.length).toBeGreaterThan(0);
          expect(named.filter((name) => !REGISTERED.has(name))).toEqual([]);
          if (args.taxYear !== undefined) expect(text).toContain(`Tax year: ${args.taxYear}.`);
        },
      ),
      { numRuns: 120 },
    );
  });
});

const EMPLOYER = "Quillfeather Robotics Holdings";
const PAYER = "Marrowgate Private Brokerage";
const ACCOUNT = "ZQ-99817263";
const SSN = "987-65-4321";

const WAGES = 15_000_000;
const WITHHELD = 3_000_000;
const INTEREST = 120_000;
const ORDINARY_DIVIDENDS = 300_000;
const QUALIFIED_DIVIDENDS = 200_000;
const SHORT_GAIN = 100_000;
const LONG_GAIN = 500_000;
const STANDARD_DEDUCTION_2025_SINGLE = 1_575_000;
const TAX_AT_24_PERCENT_FLOOR = 1_765_100;
const FLOOR_24_PERCENT = 10_335_000;

function oracle() {
  const agiCents = WAGES + INTEREST + ORDINARY_DIVIDENDS + SHORT_GAIN + LONG_GAIN;
  const taxableIncomeCents = agiCents - STANDARD_DEDUCTION_2025_SINGLE;
  const preferential = QUALIFIED_DIVIDENDS + LONG_GAIN;
  const ordinary = taxableIncomeCents - preferential;
  const totalTaxCents = TAX_AT_24_PERCENT_FLOOR + ((ordinary - FLOOR_24_PERCENT) * 24) / 100 + (preferential * 15) / 100;
  return { agiCents, taxableIncomeCents, totalTaxCents, totalPaymentsCents: WITHHELD, refundOrOwedCents: WITHHELD - totalTaxCents };
}

const consolidatedCsv = [
  "1099-INT,Account Number,Payer Name,Interest Income,Recipient TIN",
  `1099-INT,${ACCOUNT},${PAYER},1200.00,${SSN}`,
  "1099-DIV,Account Number,Payer Name,Total Ordinary Dividends,Qualified Dividends",
  `1099-DIV,${ACCOUNT},${PAYER},3000.00,2000.00`,
  "1099-B,Account,Security Description,Symbol,Date Acquired,Date Sold,Proceeds,Cost Basis,Term,Covered",
  `1099-B,${ACCOUNT},Alpha Fund,AAAA,2025-01-06,2025-06-02,4000.00,3000.00,Short Term,Yes`,
  `1099-B,${ACCOUNT},Beta Fund,BBBB,2022-03-01,2025-07-01,12000.00,7000.00,Long Term,Yes`,
].join("\n");

const w2Document = (sourcePath: string) => ({
  sourcePath,
  w2s: [
    {
      payerOrEmployerName: EMPLOYER,
      box1Wages: "150,000.00",
      box2FedWithheld: "30,000.00",
      box3SsWages: "150,000.00",
      box4SsWithheld: "9,300.00",
      box5MedicareWages: "150,000.00",
      box6MedicareWithheld: "2,175.00",
    },
  ],
});

const revisionOf = z.object({ revision: z.number().int() });
const entryOf = z.object({ entry: z.object({ workspaceId: z.string(), revision: z.number().int() }) });
const diagnostics = z.array(z.object({ code: z.string() }));
const statusOf = z.object({
  filingReadiness: z.string(),
  blockingReasons: diagnostics,
  invariants: diagnostics,
  warnings: diagnostics,
  totals: z.object({ federal: z.record(z.string(), z.number()) }),
});

async function startSession() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-workflow-eval-")));
  roots.push(dir);
  const calls: string[] = [];
  const replies: { name: string; text: string }[] = [];
  const client = await startHeadless(dir, calls);
  const call = async (name: string, args: Record<string, unknown>) => {
    const reply = await client.call(name, args);
    replies.push({ name, text: JSON.stringify(reply) });
    return reply;
  };
  return { dir, client, calls, replies, call };
}

describe("folder-to-filed stdio session", () => {
  it("reaches a ready, reconciled, exported return with cent-exact totals, no PII echo and a bounded call count", async () => {
    const { dir, client, calls, replies, call } = await startSession();
    const csvPath = join(dir, "consolidated-1099.csv");
    writeFileSync(csvPath, consolidatedCsv);
    try {
      const { entry } = entryOf.parse(
        await call("taxharness_hub_manage", {
          action: "create_return",
          householdLabel: "Synthetic household",
          taxYear: 2025,
          label: "2025",
          input: {
            taxYear: 2025,
            filingStatus: "single",
            state: "TX",
            roundingMode: "wholeDollar",
            federalDependentCredits: { dependents: [] },
          },
        }),
      );
      const workspace = entry.workspaceId;
      const ingested = revisionOf.parse(
        await call("taxharness_ingest_files", { workspace, expectedRevision: entry.revision, paths: [csvPath], includeInput: false }),
      );
      const submitted = z
        .object({ revision: z.number().int(), appliedCount: z.number(), needs_review: z.array(z.unknown()) })
        .parse(
          await call("taxharness_submit_extraction", {
            workspace,
            expectedRevision: ingested.revision,
            documents: [w2Document(join(dir, "w2.pdf"))],
          }),
        );
      expect(submitted).toMatchObject({ appliedCount: 1, needs_review: [] });
      await call("taxharness_calculate", { workspace });
      await call("taxharness_check_gaps", { workspace });
      const status = statusOf.parse(await call("taxharness_workspace_status", { workspace }));
      expect(status).toMatchObject({ filingReadiness: "ready", blockingReasons: [], invariants: [] });
      const expected = oracle();
      expect(status.totals.federal).toEqual(expected);
      const { totalPaymentsCents: _payments, ...filed } = expected;
      expect(await call("taxharness_reconcile_external", { workspace, external: { federal: filed }, toleranceCents: 0 })).toMatchObject({
        matched: true,
        readyToSubmit: true,
      });
      const exported = z
        .object({ path: z.string() })
        .parse(await call("taxharness_workspace_export_workpaper", { workspace, mode: "redacted", outputDir: join(dir, "out") }));
      expect(await call("taxharness_workpaper_verify", { bundlePath: exported.path })).toMatchObject({
        ok: true,
        recomputation: { driftCents: 0 },
      });
      const identifiers = [EMPLOYER, PAYER, ACCOUNT, SSN];
      const redacted = [
        readFileSync(exported.path).toString("latin1"),
        ...replies.filter((reply) => reply.name !== "taxharness_submit_extraction").map((reply) => reply.text),
      ];
      expect(identifiers.filter((secret) => redacted.some((text) => text.includes(secret)))).toEqual([]);
      expect(replies.filter((reply) => reply.text.includes(SSN) || reply.text.includes(ACCOUNT))).toEqual([]);
      const guided = toolNamesIn(promptText("folder_to_filed"));
      expect(calls.filter((name) => !guided.includes(name))).toEqual([]);
      expect(calls.length).toBeLessThanOrEqual(10);
    } finally {
      await client.stop();
    }
  }, 90_000);
});

const FILED_2024 = {
  taxYear: 2024,
  filingStatus: "single",
  state: "TX",
  roundingMode: "wholeDollar",
  federalDependentCredits: { dependents: [] },
  w2s: [{ id: "w", owner: "primary", employer: EMPLOYER, box1WagesCents: 200_000_00, box2FedWithheldCents: 40_000_00 }],
  form1099Divs: [{ id: "d", payer: PAYER, box1aOrdinaryDividendsCents: 1_000_00, box7ForeignTaxPaidCents: 800_00 }],
  foreignPassiveIncomeCents: 1_000_00,
  passiveActivities: [{ id: "r", name: "Rental", activityKind: "rental", currentIncomeOrLossCents: -12_000_00 }],
  capitalLots: [
    { id: "s", term: "short", dateAcquired: "2024-01-05", dateSold: "2024-05-06", proceedsCents: 5_000_00, costBasisCents: 15_000_00 },
    { id: "l", term: "long", dateAcquired: "2020-01-06", dateSold: "2024-05-06", proceedsCents: 3_000_00, costBasisCents: 10_000_00 },
  ].map((lot) => ({ ...lot, description: `Fund ${lot.id}`, reportedOn1099B: true, source: "1099-b", broker: PAYER })),
};

const LOSS_LIMIT = 3_000_00;
const SALES_2025 = { short: 2_000_00, long: 4_000_00 };
const TAXABLE_2024 = 200_000_00 + 1_000_00 - LOSS_LIMIT - 14_600_00;
const TAX_2024 = 37_059_00;
const TAXABLE_2025 = 159_550_00 + 450_00 - LOSS_LIMIT - STANDARD_DEDUCTION_2025_SINGLE;
const TAX_2025 = TAX_AT_24_PERCENT_FLOOR + ((TAXABLE_2025 - FLOOR_24_PERCENT) * 24) / 100;
const wholeDollar = (cents: number) => Math.round(cents / 100) * 100;
const FOREIGN_CREDIT_2024 = wholeDollar((TAX_2024 * (1_000_00 - 73_00)) / TAXABLE_2024);
const FOREIGN_CREDIT_2025 = wholeDollar((TAX_2025 * (450_00 - 43_00)) / TAXABLE_2025);

const OPENING_2025 = {
  shortTerm: 10_000_00 - LOSS_LIMIT,
  longTerm: 7_000_00,
  passive: 12_000_00,
  ftcPassive: 800_00 - FOREIGN_CREDIT_2024,
};
const USED_2025 = { shortTerm: SALES_2025.short + LOSS_LIMIT, longTerm: SALES_2025.long, passive: 0, ftcPassive: FOREIGN_CREDIT_2025 };

const salesCsv = [
  "1099-B,Account,Security Description,Symbol,Date Acquired,Date Sold,Proceeds,Cost Basis,Term,Covered,Recipient TIN",
  `1099-B,${ACCOUNT},Alpha Fund,AAAA,2025-01-06,2025-06-02,5000.00,3000.00,Short Term,Yes,${SSN}`,
  `1099-B,${ACCOUNT},Beta Fund,BBBB,2020-03-02,2025-07-01,7000.00,3000.00,Long Term,Yes,${SSN}`,
].join("\n");

const balanceRows = z.array(z.object({ kind: z.string(), amountCents: z.number() }));
const balancesOf = (rows: unknown) => Object.fromEntries(balanceRows.parse(rows).map((row) => [row.kind, row.amountCents]));
const rolledOf = entryOf.extend({ preview: z.object({ rows: balanceRows }) });
const ledgerOf = z.object({ input: z.object({ carryoverLedger: z.object({ sourceYear: z.number(), entries: balanceRows }) }) });
const readinessOf = z.object({ filingReadiness: z.string(), blockingReasons: diagnostics, invariants: diagnostics });

const documents2025 = (dir: string) => [
  { sourcePath: join(dir, "w2.pdf"), w2s: [{ payerOrEmployerName: EMPLOYER, box1Wages: "159,550.00", box2FedWithheld: "30,000.00" }] },
  { sourcePath: join(dir, "div.pdf"), form1099Divs: [{ payerOrEmployerName: PAYER, box1aOrdinaryDividends: "450.00" }] },
];

describe("roll-forward review stdio session", () => {
  it("carries every balance into the new year, uses it to the cent and passes on exactly the rest", async () => {
    const { dir, client, calls, replies, call } = await startSession();
    const csvPath = join(dir, "sales.csv");
    writeFileSync(csvPath, salesCsv);
    try {
      await call("taxharness_hub_manage", {
        ...{ action: "create_return", householdLabel: "Synthetic household", taxYear: 2024, label: "2024", status: "filed" },
        input: FILED_2024,
      });
      calls.length = 0;
      const { households } = z
        .object({ households: z.array(z.object({ returns: z.array(z.object({ workspaceId: z.string(), taxYear: z.number() })) })) })
        .parse(await call("taxharness_hub_list", {}));
      const parent = households.flatMap((household) => household.returns).find((entry) => entry.taxYear === 2024)?.workspaceId;
      const rolled = rolledOf.parse(await call("taxharness_hub_manage", { action: "roll_forward", workspace: parent }));
      const workspace = rolled.entry.workspaceId;
      expect(balancesOf(rolled.preview.rows)).toEqual(OPENING_2025);
      expect(await call("taxharness_hub_lineage", { workspace })).toMatchObject({
        lineage: { parentId: parent, stale: false, parentHeadChanged: false, deltas: [] },
      });
      const opened = await call("taxharness_workspace_status", { workspace, includeInput: true });
      const { carryoverLedger } = ledgerOf.parse(opened).input;
      expect(balancesOf(carryoverLedger.entries)).toEqual(OPENING_2025);
      expect(readinessOf.parse(opened).blockingReasons).toContainEqual(expect.objectContaining({ code: "CARRYOVER_REVIEW" }));

      const ingested = revisionOf.parse(
        await call("taxharness_ingest_files", {
          workspace,
          expectedRevision: rolled.entry.revision,
          paths: [csvPath],
          includeInput: false,
        }),
      );
      const submitted = revisionOf.parse(
        await call("taxharness_submit_extraction", { workspace, expectedRevision: ingested.revision, documents: documents2025(dir) }),
      );
      await call("taxharness_workspace_patch", {
        workspace,
        expectedRevision: submitted.revision,
        operations: [
          { op: "set", field: "federalDependentCredits", value: { dependents: [] } },
          { op: "set", field: "foreignPassiveIncomeCents", value: 450_00 },
        ],
      });
      await call("taxharness_workspace_confirm", {
        workspace,
        confirmCarryoverLedger: { sourceYear: carryoverLedger.sourceYear, entryCount: carryoverLedger.entries.length },
      });
      const calculated = await call("taxharness_calculate", { workspace });
      expect(readinessOf.parse(calculated)).toEqual({ filingReadiness: "ready", blockingReasons: [], invariants: [] });
      expect(calculated).toMatchObject({
        federal: {
          taxableIncomeCents: TAXABLE_2025,
          incomeTaxCents: TAX_2025,
          foreignTaxCreditCents: FOREIGN_CREDIT_2025,
          refundOrOwedCents: 30_000_00 - (TAX_2025 - FOREIGN_CREDIT_2025),
        },
      });

      const next = balancesOf(rolledOf.parse(await call("taxharness_hub_manage", { action: "roll_forward", workspace })).preview.rows);
      const { shortTerm, longTerm, passive, ftcPassive } = OPENING_2025;
      expect(next).toEqual({
        shortTerm: shortTerm - USED_2025.shortTerm,
        longTerm: longTerm - USED_2025.longTerm,
        passive: passive - USED_2025.passive,
        ftcPassive: ftcPassive - USED_2025.ftcPassive,
      });
      expect(replies.filter((reply) => reply.text.includes(SSN)).map((reply) => reply.name)).toEqual([]);
      const guided = toolNamesIn(`${promptText("roll_forward_review")} ${promptText("folder_to_filed")}`);
      expect(calls.filter((name) => !guided.includes(name))).toEqual([]);
      expect(calls.length).toBeLessThanOrEqual(10);
    } finally {
      await client.stop();
    }
  }, 90_000);

  it("tells the agent how to recover when it seeds a bad return or confirms the ledger wrongly or too early", async () => {
    const { dir, client } = await startSession();
    const create = { action: "create_return", householdLabel: "Synthetic household", taxYear: 2024, label: "2024" };
    try {
      const rejected = await client.error("taxharness_hub_manage", {
        ...create,
        input: { ...FILED_2024, passiveActivities: [{ id: "r", activityKind: "apartment", currentIncomeOrLossCents: -1 }] },
      });
      expect(rejected).toMatchObject({ issues: [{ path: "passiveActivities.0.activityKind" }] });
      expect(await client.call("taxharness_hub_list", {})).toMatchObject({ households: [] });

      const parent = entryOf.parse(await client.call("taxharness_hub_manage", { ...create, input: FILED_2024 })).entry.workspaceId;
      const { workspaceId: workspace, revision } = entryOf.parse(
        await client.call("taxharness_hub_manage", { action: "roll_forward", workspace: parent }),
      ).entry;
      const confirmCarryoverLedger = { sourceYear: 2024, entryCount: Object.keys(OPENING_2025).length };
      const wrongCalls = [{ confirmWarnings: ["CARRYOVER_REVIEW"] }, { confirmCarryoverLedger: {} }];
      for (const args of wrongCalls) {
        const { error } = await client.error("taxharness_workspace_confirm", { workspace, ...args });
        expect(error).toContain("confirmCarryoverLedger {sourceYear, entryCount}");
      }

      const early = revisionOf.parse(await client.call("taxharness_workspace_confirm", { workspace, confirmCarryoverLedger }));
      expect(early.revision).toBe(revision + 1);
      await client.call("taxharness_submit_extraction", { workspace, expectedRevision: early.revision, documents: documents2025(dir) });
      const status = await client.call("taxharness_workspace_status", { workspace });
      expect(readinessOf.parse(status).blockingReasons.map(({ code }) => code)).toContain("CARRYOVER_REVIEW");
      expect(status).toMatchObject({ continuity: { review: expect.stringContaining("adding records clears the review") } });
    } finally {
      await client.stop();
    }
  }, 90_000);
});

const PRIOR_YEAR_TAX = 20_000_00;
const DAYS_LATE = [365, 304, 212, 90];
const FEDERAL_2025 = { agiCents: 150_000_00, taxableIncomeCents: 134_250_00, totalTaxCents: 25_067_00 };
const FEDERAL_WITHHELD = 5_000_00;
const SHORT_PER_QUARTER = (PRIOR_YEAR_TAX - FEDERAL_WITHHELD) / 4;
const PENALTY = wholeDollar((SHORT_PER_QUARTER * 7 * DAYS_LATE.reduce((sum, days) => sum + days, 0)) / (100 * 365));
const OWED_WITHOUT_PENALTY = FEDERAL_2025.totalTaxCents - FEDERAL_WITHHELD;
const LINE_37 = OWED_WITHOUT_PENALTY + PENALTY;
const NC_TAX = wholeDollar(((150_000_00 - 12_750_00) * 425) / 10_000);
const NC_OWED = NC_TAX - 4_000_00;

const ncW2 = (sourcePath: string, stateKey = "box15State") => {
  const [form] = w2Document(sourcePath).w2s;
  const states = [{ [stateKey]: "NC", box16StateWages: "150,000.00", box17StateWithheld: "4,000.00" }];
  return { sourcePath, w2s: [{ ...form, box2FedWithheld: "5,000.00", states }] };
};
const filedLine = (form: string, line: string, amountCents: number, state?: string) => ({
  ...{ form, line, amountCents, ...(state && { state }) },
  evidence: { page: 1, printedLabel: `Line ${line}`, legibility: "clear" },
});
const explained = z.object({
  line: z.object({ amountCents: z.number(), steps: z.array(z.object({ id: z.string(), from: z.array(z.string()) })) }),
});

async function openNcReturn(call: Awaited<ReturnType<typeof startSession>>["call"]) {
  const input = {
    taxYear: 2025,
    filingStatus: "single",
    state: "NC",
    roundingMode: "wholeDollar",
    federalDependentCredits: { dependents: [] },
  };
  const create = { action: "create_return", householdLabel: "Synthetic household", taxYear: 2025, label: "2025", input };
  return entryOf.parse(await call("taxharness_hub_manage", create)).entry;
}

describe("second-opinion reconciliation stdio session", () => {
  it("traces a missing line 38 penalty, then matches federal and North Carolina totals to the cent without leaking identifiers", async () => {
    const { dir, client, calls, replies, call } = await startSession();
    try {
      const { workspaceId: workspace, revision } = await openNcReturn(client.call);
      calls.length = 0;
      const submitted = revisionOf.parse(
        await call("taxharness_submit_extraction", { workspace, expectedRevision: revision, documents: [ncW2(join(dir, "w2.pdf"))] }),
      );
      const penaltyTiming = { estimatedPayments: [], asOfDate: "2026-04-15" };
      const form2210 = { priorYearTaxCents: PRIOR_YEAR_TAX, priorYearAgiCents: 120_000_00, penaltyTiming };
      await call("taxharness_workspace_patch", {
        workspace,
        expectedRevision: submitted.revision,
        operations: [{ op: "merge", field: "form2210", value: form2210 }],
      });
      expect(await call("taxharness_validate", { workspace })).toMatchObject({ ok: true, filingReadiness: "ready", blockingReasons: [] });

      const lines = [
        filedLine("Form 1040", "11", FEDERAL_2025.agiCents),
        filedLine("Form 1040", "24", FEDERAL_2025.totalTaxCents),
        filedLine("Form 1040", "38", 0),
        filedLine("State", "14", 137_250_00, "NC"),
        filedLine("State", "15", NC_TAX, "NC"),
        filedLine("State", "27", NC_OWED, "NC"),
      ];
      const opinion = await call("taxharness_second_opinion", { workspace, packet: { taxYear: 2025, lines } });
      const { rows } = z
        .object({ rows: z.array(z.object({ deltaCents: z.number().nullable(), workspaceCents: z.number() })) })
        .parse(opinion);
      expect(rows.map((row) => row.deltaCents)).toEqual([0, 0, PENALTY, 0, 0, 0]);

      const reconcile = (refundOrOwedCents: number) =>
        call("taxharness_reconcile_external", {
          workspace,
          external: {
            federal: { ...FEDERAL_2025, refundOrOwedCents },
            states: [{ code: "NC", totalTaxCents: NC_TAX, refundOrOwedCents: -NC_OWED }],
          },
          toleranceCents: 0,
        });
      const differs = z
        .object({
          matched: z.literal(false),
          likelyCauses: z.array(z.string()),
          federalDiffs: z.array(z.object({ field: z.string(), diffCents: z.number() })),
          stateDiffs: z.array(z.object({ diffCents: z.literal(0) })),
        })
        .parse(await reconcile(-OWED_WITHOUT_PENALTY));
      expect(differs.federalDiffs.filter((diff) => diff.diffCents !== 0)).toEqual([{ field: "refundOrOwedCents", diffCents: PENALTY }]);
      expect(differs.likelyCauses).toEqual([expect.stringContaining("line 38")]);

      const owed = explained.parse(await call("taxharness_explain_line", { workspace, line: "37" })).line;
      const penalty = explained.parse(await call("taxharness_explain_line", { workspace, line: "38" })).line;
      expect([owed.amountCents, penalty.amountCents]).toEqual([LINE_37, PENALTY]);
      expect(owed.steps.at(-1)?.from).toContain(penalty.steps.at(-1)?.id);

      const matched = await reconcile(-LINE_37);
      expect(matched).toMatchObject({ matched: true, readyToSubmit: true, likelyCauses: [] });
      const guided = toolNamesIn(promptText("second_opinion_reconcile"));
      expect(calls.filter((name) => !guided.includes(name))).toEqual([]);

      const exported = z
        .object({ path: z.string() })
        .parse(await call("taxharness_workspace_export_workpaper", { workspace, mode: "redacted", outputDir: join(dir, "out") }));
      expect(await call("taxharness_workpaper_verify", { bundlePath: exported.path })).toMatchObject({ ok: true });
      const texts = replies.filter((reply) => reply.name !== "taxharness_submit_extraction").map((reply) => reply.text);
      texts.push(readFileSync(exported.path).toString("latin1"));
      expect(texts.filter((text) => text.includes(EMPLOYER) || text.includes("Quillfeather"))).toEqual([]);
    } finally {
      await client.stop();
    }
  }, 90_000);

  it("names the field to fix in a rejected document or packet and never repeats an identifier", async () => {
    const { dir, client } = await startSession();
    try {
      const { workspaceId: workspace, revision } = await openNcReturn(client.call);
      const documents = [ncW2(join(dir, "w2.pdf"), "stateCode")];
      expect(await client.call("taxharness_submit_extraction", { workspace, expectedRevision: revision, documents })).toMatchObject({
        appliedCount: 0,
        needs_review: [{ code: "schema_validation", path: "w2s[0]", fields: ["states.0.stateCode"] }],
      });
      const good = filedLine("Form 1040", "24", FEDERAL_2025.totalTaxCents);
      const bad: [string, object][] = [
        ["lines.1.form", { ...good, form: "1040" }],
        ["lines.1", { ...good, state: "NC" }],
        ["lines.1.evidence.printedLabel", { ...good, evidence: { ...good.evidence, printedLabel: `Total tax ${SSN}` } }],
      ];
      for (const [path, line] of bad) {
        const rejected = await client.error("taxharness_second_opinion", { workspace, packet: { taxYear: 2025, lines: [good, line] } });
        expect(rejected).toMatchObject({ issues: [{ path }] });
        expect(JSON.stringify(rejected)).not.toContain(SSN);
      }
    } finally {
      await client.stop();
    }
  }, 90_000);
});
