import { spawn } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { dispatchInterview, INTERVIEW_TOOL } from "../../src/mcp/core/interview-tool.js";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { dispatchLocalReasoningTool } from "../../src/mcp/reasoning/reasoning.js";
import { readWorkspaceSidecar, SIDECAR_FILE } from "../../src/mcp/workspace/sidecar.js";
import { dispatchLocalInterview, dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { EXPECTED_CATEGORIES, type Inventory, interviewChecklist, mergeInventory, planInterview } from "../../src/tax/index.js";
import { listRevisionNumbers, resolveWorkspaceRef } from "../../src/workspace/store.js";
import { MCP_LOCAL_SERVER } from "../helpers/mcp-server.js";

const roots: string[] = [];
const NOW = () => "2026-02-15T12:00:00.000Z";

function tempRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-interview-sidecar-")));
  roots.push(root);
  return root;
}

afterEach(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots.length = 0;
});

const JsonObjectSchema = z.record(z.string(), z.unknown());

function okPayload(result: McpToolCallResult): Record<string, unknown> {
  expect(result.isError, result.content[0]?.text).toBeUndefined();
  return JsonObjectSchema.parse(JSON.parse(result.content[0]?.text ?? "{}"));
}

const StdioResponseSchema = z.object({
  id: z.number(),
  result: z.object({ content: z.array(z.object({ type: z.literal("text"), text: z.string() })), isError: z.boolean().optional() }),
});

function parseStdioResponse(line: string): { id: number; result: McpToolCallResult } {
  return StdioResponseSchema.parse(JSON.parse(line));
}

function runStdio(lines: readonly string[], workspaceRoot: string): Promise<{ stdout: string; stderr: string; exitCode: number | null }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const scriptPath = MCP_LOCAL_SERVER;
    const child = spawn("bun", [scriptPath], {
      cwd: process.cwd(),
      env: { ...process.env, TAXHARNESS_WORKSPACE_DIR: workspaceRoot },
      stdio: ["pipe", "pipe", "pipe"],
    });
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

const PRIOR_1040_TEXT = [
  "Form 1040 U.S. Individual Income Tax Return 2025",
  "Filing Status: [X] Married filing jointly",
  "Number of dependents: 2",
  "Line 2b Taxable interest $1,250.00",
  "Line 4b IRA distributions $3,000.00",
  "Line 7 Capital gain or (loss) $5,400.00",
  "Line 11 Adjusted gross income $142,000.00",
  "Line 24 Total tax $18,500.00",
  "Schedule B interest and dividends: Fidelity, Chase",
  "Schedule C 1099-NEC Stripe",
].join("\n");

const ROLLED_FORWARD_INPUT: TaxReturnInputDraft = {
  taxYear: 2026,
  filingStatus: "mfj",
  state: "NC",
  roundingMode: "cents",
  w2s: [],
  form1099Ints: [],
  carryoverLedger: {
    version: 1,
    sourceYear: 2025,
    provenance: "calculated",
    entries: [],
    warnings: [],
    expectedDocuments: [
      { form: "primaryW2", issuer: "Former Employer Alpha" },
      { form: "interest", issuer: "Carried Savings Bank" },
    ],
  },
};

const INAPPLICABLE_OVERRIDE: Inventory = [
  { form: "primaryW2", issuer: "Former Employer Alpha", nickname: "old-job", status: "inapplicable" },
];

describe("MCP interview and UI carryover parity", () => {
  it("exposes all 8 expected categories with maxItems 8 in INTERVIEW_TOOL schema", () => {
    const schema = z
      .object({ properties: z.object({ expected: z.object({ items: z.object({ enum: z.array(z.string()) }), maxItems: z.number() }) }) })
      .parse(INTERVIEW_TOOL.inputSchema);
    expect(schema.properties.expected.items.enum).toEqual([...EXPECTED_CATEGORIES]);
    expect(schema.properties.expected.maxItems).toBe(8);
  });

  it("matches the merged-inventory plan documents and expectedDocuments on the D4 scenario (2 carried docs + 1 inapplicable override)", () => {
    const answers = { states: "no", household: "no", jobs: "0", spouseJobs: "0", banks: "1", closed: "no", other: "no" };
    const { merged, carried } = mergeInventory(ROLLED_FORWARD_INPUT, INAPPLICABLE_OVERRIDE);
    expect(carried).toEqual([{ form: "interest", issuer: "Carried Savings Bank", status: "expected" }]);
    const uiPlan = planInterview(ROLLED_FORWARD_INPUT, answers, null, ["w2", "bank_interest"], merged);

    const mcp = z
      .object({
        documents: z.array(z.object({ index: z.number(), form: z.string(), result: z.string() })),
        expectedDocuments: z.array(z.object({ index: z.number(), form: z.string(), result: z.string() })),
        checklist: z.string(),
      })
      .parse(
        okPayload(
          dispatchInterview({
            input: ROLLED_FORWARD_INPUT,
            answers,
            expected: ["w2", "bank_interest"],
            inventory: INAPPLICABLE_OVERRIDE,
            includeChecklist: true,
          }),
        ),
      );

    expect(uiPlan.documents).toEqual([
      { index: 0, form: "primaryW2", result: "excluded" },
      { index: 1, form: "interest", result: "missing" },
    ]);
    expect(mcp.documents).toEqual(uiPlan.documents);
    expect(mcp.expectedDocuments).toEqual(uiPlan.documents);

    const uiChecklist = interviewChecklist(ROLLED_FORWARD_INPUT.taxYear, uiPlan, answers);
    expect(mcp.checklist).toBe(uiChecklist);
    expect(mcp.checklist).toContain("1. My W-2 — Not expected");
    expect(mcp.checklist).toContain("2. 1099-INT — Missing");
    for (const secret of ["Former Employer Alpha", "Carried Savings Bank", "old-job"]) {
      expect(mcp.checklist).not.toContain(secret);
      expect(JSON.stringify(mcp)).not.toContain(secret);
    }
  });

  it("extracts prior-1040 hints in stateless taxharness_interview and prior-year clues/radar in stateless taxharness_check_gaps", () => {
    const QuestionListSchema = z.object({ questions: z.array(z.object({ id: z.string(), hint: z.string() })) });
    const GapsSchema = z.object({
      clues: z.array(z.object({ id: z.string() })),
      missingDocRadar: z.array(z.object({ id: z.string(), priorYearHad: z.boolean().optional() })),
      expectedDocuments: z.array(z.object({ index: z.number(), form: z.string(), result: z.string() })).optional(),
    });
    const interview = QuestionListSchema.parse(
      okPayload(dispatchInterview({ input: ROLLED_FORWARD_INPUT, prior1040Text: PRIOR_1040_TEXT, expected: [...EXPECTED_CATEGORIES] })),
    );
    const banksQ = interview.questions.find((q) => q.id === "banks");
    expect(banksQ?.hint).toContain("Last year showed interest.");

    const gapsFromText = GapsSchema.parse(
      okPayload(
        dispatchReasoningTool("taxharness_check_gaps", {
          input: ROLLED_FORWARD_INPUT,
          prior1040Text: PRIOR_1040_TEXT,
          inventory: INAPPLICABLE_OVERRIDE,
        }),
      ),
    );
    expect(gapsFromText.clues.map((c) => c.id)).toContain("prior_year_missing_dependents");
    expect(gapsFromText.clues.map((c) => c.id)).toContain("prior_year_missing_payers");
    expect(gapsFromText.missingDocRadar.find((c) => c.id === "bank_interest")?.priorYearHad).toBe(true);
    expect(gapsFromText.missingDocRadar.find((c) => c.id === "brokerage")?.priorYearHad).toBe(true);
    expect(gapsFromText.missingDocRadar.find((c) => c.id === "side_gig")?.priorYearHad).toBe(true);
    expect(gapsFromText.missingDocRadar.find((c) => c.id === "retirement_hsa")?.priorYearHad).toBe(true);
    expect(gapsFromText.expectedDocuments).toEqual([
      { index: 0, form: "primaryW2", result: "excluded" },
      { index: 1, form: "interest", result: "missing" },
    ]);

    const gapsFromSummary = GapsSchema.parse(
      okPayload(
        dispatchReasoningTool("taxharness_check_gaps", {
          input: ROLLED_FORWARD_INPUT,
          priorSummary: { priorTaxYear: 2025, dependentCount: 2, detectedPayers: ["Fidelity"], hadBankInterest: true, hadBrokerage: true },
        }),
      ),
    );
    expect(gapsFromSummary.clues.map((c) => c.id)).toContain("prior_year_missing_dependents");
    expect(gapsFromSummary.clues.map((c) => c.id)).toContain("prior_year_missing_payers");
    expect(gapsFromSummary.missingDocRadar.find((c) => c.id === "bank_interest")?.priorYearHad).toBe(true);
  });
});

describe("Workspace sidecar persistence for interview, prior clues, and confirmations", () => {
  it("persists interview answers, overrides, and prior clues across separate calls without creating new revisions", async () => {
    const root = tempRoot();
    okPayload(
      await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: "ws-parity", input: ROLLED_FORWARD_INPUT }, { root, now: NOW }),
    );

    const InterviewSnapshotSchema = z.object({
      next: z.string().nullable(),
      documents: z.array(z.object({ index: z.number(), form: z.string(), result: z.string() })),
      expectedDocuments: z.array(z.object({ index: z.number(), form: z.string(), result: z.string() })),
      questions: z.array(z.object({ id: z.string(), answered: z.boolean(), hint: z.string() })),
    });
    const first = InterviewSnapshotSchema.parse(
      okPayload(
        await dispatchLocalInterview(
          {
            workspace: "ws-parity",
            answers: { states: "no", household: "no", jobs: "0" },
            inventory: INAPPLICABLE_OVERRIDE,
            expected: ["w2", "bank_interest", "crypto"],
            prior1040Text: PRIOR_1040_TEXT,
          },
          root,
        ),
      ),
    );
    expect(first.next).toBe("spouseJobs");
    expect(first.documents).toEqual([
      { index: 0, form: "primaryW2", result: "excluded" },
      { index: 1, form: "interest", result: "missing" },
    ]);

    const ref = resolveWorkspaceRef("ws-parity", root);
    expect(ref.ok).toBe(true);
    if (!ref.ok) throw new Error(ref.error);
    expect(listRevisionNumbers(ref.value)).toEqual([1]);
    const mode = statSync(join(ref.value.dir, SIDECAR_FILE)).mode & 0o777;
    expect(mode).toBe(0o600);

    const second = InterviewSnapshotSchema.parse(okPayload(await dispatchLocalInterview({ workspace: "ws-parity" }, root)));
    expect(second.next).toBe("spouseJobs");
    expect(second.documents).toEqual(first.documents);
    expect(second.expectedDocuments).toEqual(first.expectedDocuments);
    expect(second.questions.find((q) => q.id === "jobs")?.answered).toBe(true);
    expect(second.questions.find((q) => q.id === "banks")?.hint).toContain("Last year showed interest.");

    const gaps = z
      .object({
        clues: z.array(z.object({ id: z.string() })),
        missingDocRadar: z.array(z.object({ id: z.string(), priorYearHad: z.boolean().optional() })),
        expectedDocuments: z.array(z.object({ index: z.number(), form: z.string(), result: z.string() })),
      })
      .parse(okPayload(await dispatchLocalReasoningTool("taxharness_check_gaps", { workspace: "ws-parity" }, root)));
    expect(gaps.clues.map((c) => c.id)).toContain("prior_year_missing_dependents");
    expect(gaps.clues.map((c) => c.id)).toContain("prior_year_missing_payers");
    expect(gaps.missingDocRadar.find((c) => c.id === "bank_interest")?.priorYearHad).toBe(true);
    expect(gaps.expectedDocuments).toEqual([
      { index: 0, form: "primaryW2", result: "excluded" },
      { index: 1, form: "interest", result: "missing" },
    ]);
  });

  it("persists resolved unread pages and confirmed W-2 owners across stdio process restarts and updates reviewQueue", async () => {
    const root = tempRoot();
    const inputWithFindings = {
      taxYear: 2025,
      filingStatus: "mfj",
      state: "NC",
      roundingMode: "cents",
      federalDependentCredits: { dependents: [] },
      w2s: [
        {
          id: "w2-uncertain-1",
          owner: "primary",
          ownerUncertain: true,
          employer: "Synthetic Employer",
          box1WagesCents: 6_000_000,
          box2FedWithheldCents: 900_000,
        },
      ],
      unreadPages: [{ document: 1, page: 2, reason: "unverified_read" }],
    };

    const session1 = await runStdio(
      [
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "taxharness_workspace_open", arguments: { workspace: "ws-confirm", input: inputWithFindings } },
        }),
        JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "taxharness_check_gaps", arguments: { workspace: "ws-confirm" } },
        }),
        JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: {
            name: "taxharness_workspace_confirm",
            arguments: {
              workspace: "ws-confirm",
              resolveUnreadPageIndices: [0],
              confirmW2Owners: [{ id: "w2-uncertain-1", owner: "spouse" }],
            },
          },
        }),
      ],
      root,
    );
    expect(session1.exitCode).toBe(0);
    expect(session1.stderr).toBe("");
    const res1 = session1.stdout.trim().split("\n").map(parseStdioResponse);
    expect(res1).toHaveLength(3);
    const secondReply = res1[1];
    const thirdReply = res1[2];
    if (!secondReply || !thirdReply) throw new Error("Missing stdio responses");
    const ReviewQueueSchema = z.object({ reviewQueue: z.array(z.object({ category: z.string(), code: z.string() })) });
    const beforeGaps = ReviewQueueSchema.parse(okPayload(secondReply.result));
    expect(beforeGaps.reviewQueue.some((item) => item.category === "unread_page")).toBe(true);
    expect(beforeGaps.reviewQueue.some((item) => item.code === "W2_OWNER_UNCONFIRMED")).toBe(true);

    const confirmed = z
      .object({ remainingUnreadPages: z.number(), unconfirmedW2Ids: z.array(z.string()), revision: z.number() })
      .parse(okPayload(thirdReply.result));
    expect(confirmed.remainingUnreadPages).toBe(0);
    expect(confirmed.unconfirmedW2Ids).toEqual([]);
    expect(confirmed.revision).toBe(2);

    const session2 = await runStdio(
      [
        JSON.stringify({
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: { name: "taxharness_check_gaps", arguments: { workspace: "ws-confirm" } },
        }),
      ],
      root,
    );
    expect(session2.exitCode).toBe(0);
    const res2 = parseStdioResponse(session2.stdout.trim());
    const afterGaps = ReviewQueueSchema.parse(okPayload(res2.result));
    expect(afterGaps.reviewQueue.some((item) => item.category === "unread_page")).toBe(false);
    expect(afterGaps.reviewQueue.some((item) => item.code === "W2_OWNER_UNCONFIRMED")).toBe(false);

    const ref = resolveWorkspaceRef("ws-confirm", root);
    expect(ref.ok).toBe(true);
    if (!ref.ok) throw new Error(ref.error);
    expect(listRevisionNumbers(ref.value)).toEqual([1, 2]);
  });

  it("rejects symlinked sidecar files fail-closed", async () => {
    const root = tempRoot();
    okPayload(
      await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: "ws-sym", input: ROLLED_FORWARD_INPUT }, { root, now: NOW }),
    );
    const ref = resolveWorkspaceRef("ws-sym", root);
    expect(ref.ok).toBe(true);
    if (!ref.ok) throw new Error(ref.error);
    const decoy = join(root, "decoy.json");
    writeFileSync(decoy, JSON.stringify({ schemaVersion: 1 }), { mode: 0o600 });
    const sidecarPath = join(ref.value.dir, SIDECAR_FILE);
    try {
      unlinkSync(sidecarPath);
    } catch {
      void 0;
    }
    symlinkSync(decoy, sidecarPath);
    const read = readWorkspaceSidecar(ref.value);
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.error).toContain("symlink");
  });

  it("preserves carryover ledger and sidecar state across patch revisions and clears stale prior hints on priorSummary update", async () => {
    const root = tempRoot();
    okPayload(
      await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: "ws-rev", input: ROLLED_FORWARD_INPUT }, { root, now: NOW }),
    );
    okPayload(
      await dispatchLocalInterview(
        {
          workspace: "ws-rev",
          answers: { states: "no", household: "no" },
          inventory: INAPPLICABLE_OVERRIDE,
          prior1040Text: PRIOR_1040_TEXT,
        },
        root,
      ),
    );
    okPayload(
      await dispatchWorkspaceTool(
        "taxharness_workspace_patch",
        {
          workspace: "ws-rev",
          operations: [
            { op: "add", collection: "form1099Ints", record: { id: "int-1", payer: "Carried Savings Bank", box1InterestCents: 12_500 } },
          ],
        },
        { root, now: NOW },
      ),
    );
    const afterPatch = z
      .object({
        documents: z.array(z.object({ index: z.number(), form: z.string(), result: z.string() })),
        questions: z.array(z.object({ id: z.string(), answered: z.boolean(), hint: z.string() })),
      })
      .parse(okPayload(await dispatchLocalInterview({ workspace: "ws-rev" }, root)));
    expect(afterPatch.documents).toEqual([
      { index: 0, form: "primaryW2", result: "excluded" },
      { index: 1, form: "interest", result: "matched" },
    ]);
    expect(afterPatch.questions.find((q) => q.id === "states")?.answered).toBe(true);

    okPayload(
      await dispatchLocalReasoningTool(
        "taxharness_check_gaps",
        { workspace: "ws-rev", priorSummary: { dependentCount: 0, hadBankInterest: false, detectedPayers: [] } },
        root,
      ),
    );
    const ref = resolveWorkspaceRef("ws-rev", root);
    expect(ref.ok).toBe(true);
    if (!ref.ok) throw new Error(ref.error);
    const sidecar = readWorkspaceSidecar(ref.value);
    expect(sidecar.ok).toBe(true);
    if (!sidecar.ok) throw new Error(sidecar.error);
    expect(sidecar.value.prior).toBeUndefined();
    expect(sidecar.value.priorSummary?.hadBankInterest).toBe(false);
  });
});
