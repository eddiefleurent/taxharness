import { mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchLocalIngestFiles } from "../../src/mcp/ingest/tool.js";
import { dispatchLocalReasoningTool } from "../../src/mcp/reasoning/reasoning.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { commitRevisionWithSidecar } from "../../src/mcp/workspace/binding.js";
import { editWorkspace } from "../../src/mcp/workspace/merge.js";
import { dispatchWorkspaceTool, readWorkspaceInput } from "../../src/mcp/workspace/tools.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { readWorkspaceSidecar, SIDECAR_FILE, writeWorkspaceSidecarUnlocked } from "../../src/workspace/sidecar-store.js";
import { listRevisionNumbers, readHead, resolveWorkspaceRef } from "../../src/workspace/store.js";
import { cleanReturn } from "../helpers/warning-readiness-fixtures.js";

const roots: string[] = [];
const NOW = () => "2026-03-01T12:00:00.000Z";
const JsonObjectSchema = z.record(z.string(), z.unknown());

function tempRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-attestation-atomic-")));
  roots.push(root);
  return root;
}

afterEach(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots.length = 0;
});

function parsePayload(result: McpToolCallResult): Record<string, unknown> {
  return JsonObjectSchema.parse(JSON.parse(result.content[0]?.text ?? "{}"));
}

function okPayload(result: McpToolCallResult): Record<string, unknown> {
  expect(result.isError, result.content[0]?.text).toBeUndefined();
  return parsePayload(result);
}

function confirmedMultiGateInput() {
  return cleanReturn({
    state: "none",
    w2s: [{ id: "w1", owner: "primary", employer: "Acme Corp", box1WagesCents: 22_000_000, box2FedWithheldCents: 2_000_000 }],
    privateActivityBondInterestCents: 100_000,
    privateActivityBondAmtConfirmed: true,
    form1099Ints: [
      {
        id: "int-1",
        payer: "Muni Bank",
        box1InterestCents: 0,
        box8TaxExemptInterestCents: 3_000_000,
        box9PrivateActivityBondInterestCents: 3_000_000,
      },
    ],
    form1099SAs: [
      {
        id: "sa-1",
        payerName: "HSA Bank",
        owner: "primary",
        accountType: "hsa",
        box1GrossDistributionCents: 150_000,
        distributionCode: "1",
      },
    ],
    reviewedWarnings: ["FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED"],
    priorShortTermLossCarryforwardCents: 150_000,
    carryoverLedger: {
      version: 1,
      sourceYear: 2024,
      provenance: "user_attested",
      reviewed: true,
      entries: [{ kind: "shortTerm", amountCents: 150_000, provenance: "user_attested" }],
      expectedDocuments: [{ form: "interest", issuer: "Muni Bank" }],
      warnings: ["Verify prior-year carryover balances against prior return."],
    },
  });
}

async function openConfirmedWorkspace(root: string, workspace: string) {
  const opened = await dispatchWorkspaceTool(
    "taxharness_workspace_open",
    { workspace, input: confirmedMultiGateInput() },
    { root, now: NOW },
  );
  okPayload(opened);
  const ref = resolveWorkspaceRef(workspace, root);
  if (!ref.ok) throw new Error(ref.error);
  return ref.value;
}

const PRIOR_2024_1040_TEXT = [
  "Form 1040 U.S. Individual Income Tax Return 2024",
  "Filing Status: [X] Married filing jointly",
  "Line 2b Taxable interest $1,250.00",
  "Line 7 Capital gain or (loss) -$4,500.00",
  "Line 11 Adjusted gross income $142,000.00",
  "Line 24 Total tax $18,500.00",
  "Short-term capital loss carryover to 2025: $1,500.00",
].join("\n");

describe("MCP attestation invalidation parity with workbench UI", () => {
  it("clears privateActivityBondAmtConfirmed and resets carryoverLedger.reviewed on MCP patch edits while preserving non-invalidating edits", async () => {
    const root = tempRoot();
    await openConfirmedWorkspace(root, "ws-patch");

    okPayload(
      await dispatchWorkspaceTool(
        "taxharness_workspace_patch",
        {
          workspace: "ws-patch",
          expectedRevision: 1,
          operations: [{ op: "set", field: "privateActivityBondExcludedCents", value: 500_000 }],
        },
        { root, now: NOW },
      ),
    );
    const afterExclusion = readWorkspaceInput("ws-patch", root);
    if (!afterExclusion.ok) throw new Error(afterExclusion.error);
    expect(afterExclusion.input.privateActivityBondAmtConfirmed).toBe(true);
    expect(afterExclusion.input.reviewedWarnings).toEqual(["FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED"]);
    const excludedParsed = TaxReturnInputSchema.parse(afterExclusion.input);
    expect(excludedParsed.carryoverLedger?.reviewed).toBe(true);

    okPayload(
      await dispatchWorkspaceTool(
        "taxharness_workspace_patch",
        {
          workspace: "ws-patch",
          expectedRevision: 2,
          operations: [{ op: "set", field: "privateActivityBondInterestCents", value: 250_000 }],
        },
        { root, now: NOW },
      ),
    );
    const afterPabEdit = readWorkspaceInput("ws-patch", root);
    if (!afterPabEdit.ok) throw new Error(afterPabEdit.error);
    expect(Object.hasOwn(afterPabEdit.input, "privateActivityBondAmtConfirmed")).toBe(false);
    expect(Object.hasOwn(afterPabEdit.input, "reviewedWarnings")).toBe(false);
    const pabParsed = TaxReturnInputSchema.parse(afterPabEdit.input);
    expect(pabParsed.carryoverLedger?.reviewed).toBe(true);
    expect(filingReadiness(pabParsed, calculateReturn(pabParsed)).reasons.map((r) => r.code)).toContain(
      "FORM_6251_PRIVATE_ACTIVITY_BOND_REVIEW",
    );

    okPayload(
      await dispatchWorkspaceTool(
        "taxharness_workspace_patch",
        {
          workspace: "ws-patch",
          expectedRevision: 3,
          operations: [{ op: "set", field: "priorShortTermLossCarryforwardCents", value: 300_000 }],
        },
        { root, now: NOW },
      ),
    );
    const afterCarryoverEdit = readWorkspaceInput("ws-patch", root);
    if (!afterCarryoverEdit.ok) throw new Error(afterCarryoverEdit.error);
    const carryoverParsed = TaxReturnInputSchema.parse(afterCarryoverEdit.input);
    expect(carryoverParsed.carryoverLedger?.reviewed).toBe(false);
    expect(filingReadiness(carryoverParsed, calculateReturn(carryoverParsed)).reasons.map((r) => r.code)).toContain("CARRYOVER_REVIEW");
  });

  it("clears privateActivityBondAmtConfirmed and resets carryoverLedger.reviewed on editWorkspace merge edits", async () => {
    const root = tempRoot();
    await openConfirmedWorkspace(root, "ws-merge");
    const current = readWorkspaceInput("ws-merge", root);
    if (!current.ok) throw new Error(current.error);

    okPayload(
      editWorkspace(
        "ws-merge",
        {
          baseRevision: 1,
          input: {
            ...current.input,
            form1099Ints: [
              {
                id: "int-1",
                payer: "Muni Bank",
                box1InterestCents: 0,
                box8TaxExemptInterestCents: 3_500_000,
                box9PrivateActivityBondInterestCents: 3_500_000,
              },
            ],
          },
        },
        root,
        NOW,
      ),
    );

    const after = readWorkspaceInput("ws-merge", root);
    if (!after.ok) throw new Error(after.error);
    expect(Object.hasOwn(after.input, "privateActivityBondAmtConfirmed")).toBe(false);
    expect(Object.hasOwn(after.input, "reviewedWarnings")).toBe(false);
    expect(TaxReturnInputSchema.parse(after.input).carryoverLedger?.reviewed).toBe(false);
  });

  it("clears privateActivityBondAmtConfirmed and resets carryoverLedger.reviewed on taxharness_submit_extraction", async () => {
    const root = tempRoot();
    await openConfirmedWorkspace(root, "ws-extract-inv");

    okPayload(
      await dispatchLocalSubmitExtraction(
        {
          workspace: "ws-extract-inv",
          expectedRevision: 1,
          documents: [
            {
              form1099Ints: [
                {
                  id: "int-2",
                  payer: "Second Muni Bank",
                  box1InterestCents: 0,
                  box8TaxExemptInterestCents: 400_000,
                  box9PrivateActivityBondInterestCents: 400_000,
                },
              ],
            },
          ],
        },
        { root, now: NOW },
      ),
    );

    const after = readWorkspaceInput("ws-extract-inv", root);
    if (!after.ok) throw new Error(after.error);
    expect(Object.hasOwn(after.input, "privateActivityBondAmtConfirmed")).toBe(false);
    expect(Object.hasOwn(after.input, "reviewedWarnings")).toBe(false);
    expect(TaxReturnInputSchema.parse(after.input).carryoverLedger?.reviewed).toBe(false);
  });

  it("resets carryoverLedger.reviewed when taxharness_ingest_files applies a prior-year Form 1040", async () => {
    const root = tempRoot();
    await openConfirmedWorkspace(root, "ws-ingest-inv");
    const priorPath = join(root, "prior-2024.txt");
    writeFileSync(priorPath, PRIOR_2024_1040_TEXT);

    okPayload(await dispatchLocalIngestFiles({ workspace: "ws-ingest-inv", expectedRevision: 1, paths: [priorPath] }, { root, now: NOW }));

    const after = readWorkspaceInput("ws-ingest-inv", root);
    if (!after.ok) throw new Error(after.error);
    expect(Object.hasOwn(after.input, "reviewedWarnings")).toBe(false);
    expect(TaxReturnInputSchema.parse(after.input).carryoverLedger?.reviewed).toBe(false);
  });
});

describe("taxharness_submit_extraction priorReturnSummary persistence and gap clues", () => {
  it("persists priorSummary and derived prior hints alongside submittedPathDigests and surfaces clues in taxharness_check_gaps", async () => {
    const root = tempRoot();
    const opened = await dispatchWorkspaceTool(
      "taxharness_workspace_open",
      {
        workspace: "ws-prior-submit",
        input: cleanReturn({
          state: "none",
          w2s: [{ id: "w1", owner: "primary", employer: "Acme Corp", box1WagesCents: 12_000_000, box2FedWithheldCents: 1_500_000 }],
        }),
      },
      { root, now: NOW },
    );
    okPayload(opened);
    const refResult = resolveWorkspaceRef("ws-prior-submit", root);
    if (!refResult.ok) throw new Error(refResult.error);

    const submitted = okPayload(
      await dispatchLocalSubmitExtraction(
        {
          workspace: "ws-prior-submit",
          expectedRevision: 1,
          documents: [
            {
              sourcePath: "/docs/2025-w2.pdf",
              w2s: [{ id: "w2-new", owner: "primary", employer: "Beta LLC", box1WagesCents: 4_000_000, box2FedWithheldCents: 500_000 }],
            },
            {
              sourcePath: "/docs/2024-form-1040.pdf",
              priorYearForm1040: {
                taxYear: 2024,
                filingStatus: "mfj",
                adjustedGrossIncome: "142000.00",
                totalTax: "18500.00",
                shortTermLossCarryforward: "1500.00",
                hadBankInterest: true,
                hadBrokerage: true,
                detectedPayers: ["Vanguard Brokerage"],
              },
            },
          ],
        },
        { root, now: NOW },
      ),
    );

    expect(submitted.revision).toBe(2);
    expect(submitted.priorReturnSummary).toMatchObject({
      priorTaxYear: 2024,
      agiCents: 14_200_000,
      totalTaxCents: 1_850_000,
      shortTermLossCarryforwardCents: 150_000,
      hadBankInterest: true,
      hadBrokerage: true,
      detectedPayers: ["Vanguard Brokerage"],
    });

    const sidecar = readWorkspaceSidecar(refResult.value);
    if (!sidecar.ok) throw new Error(sidecar.error);
    expect(sidecar.value.priorSummary).toEqual(submitted.priorReturnSummary);
    expect(sidecar.value.prior).toMatchObject({ priorTaxYear: 2024, hadBankInterest: true, hadBrokerage: true });
    expect(sidecar.value.submittedPathDigests?.length).toBeGreaterThanOrEqual(1);

    const gaps = z
      .object({
        clues: z.array(z.object({ id: z.string() })),
        missingDocRadar: z.array(z.object({ id: z.string(), priorYearHad: z.boolean().optional() })),
      })
      .parse(okPayload(await dispatchLocalReasoningTool("taxharness_check_gaps", { workspace: "ws-prior-submit" }, root)));
    expect(gaps.clues.map((c) => c.id)).toContain("prior_year_missing_payers");
    expect(gaps.missingDocRadar.find((c) => c.id === "bank_interest")?.priorYearHad).toBe(true);
  });
});

describe("atomic revision-and-sidecar commits on corrupt sidecar.json", () => {
  it("rejects taxharness_workspace_confirm with filingProgress on corrupt sidecar without advancing head.json or revisions", async () => {
    const root = tempRoot();
    const opened = await dispatchWorkspaceTool(
      "taxharness_workspace_open",
      {
        workspace: "ws-confirm-corrupt",
        input: cleanReturn({
          state: "none",
          form1099SAs: [
            {
              id: "sa-1",
              payerName: "HSA Bank",
              owner: "primary",
              accountType: "hsa",
              box1GrossDistributionCents: 150_000,
              distributionCode: "1",
            },
          ],
        }),
      },
      { root, now: NOW },
    );
    okPayload(opened);
    const refResult = resolveWorkspaceRef("ws-confirm-corrupt", root);
    if (!refResult.ok) throw new Error(refResult.error);
    const ref = refResult.value;
    writeFileSync(join(ref.dir, SIDECAR_FILE), "{not valid json");

    const headBefore = readHead(ref);
    if (!headBefore.ok) throw new Error(headBefore.error);
    const revisionsBefore = listRevisionNumbers(ref);

    const failed = await dispatchWorkspaceTool(
      "taxharness_workspace_confirm",
      {
        workspace: "ws-confirm-corrupt",
        expectedRevision: 1,
        confirmWarnings: ["FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED"],
        filingProgress: { federal: "pending" },
      },
      { root, now: NOW },
    );
    expect(failed.isError).toBe(true);
    expect(parsePayload(failed).error).toBe("Invalid workspace sidecar: not valid JSON.");

    const headAfter = readHead(ref);
    if (!headAfter.ok) throw new Error(headAfter.error);
    expect(headAfter.value).toEqual(headBefore.value);
    expect(listRevisionNumbers(ref)).toEqual(revisionsBefore);
  });

  it("preserves filingProgress-only confirms and strips legacy sidecar confirmations atomically", async () => {
    const root = tempRoot();
    const opened = await dispatchWorkspaceTool(
      "taxharness_workspace_open",
      {
        workspace: "ws-confirm-ok",
        input: cleanReturn({
          state: "none",
          form1099SAs: [
            {
              id: "sa-1",
              payerName: "HSA Bank",
              owner: "primary",
              accountType: "hsa",
              box1GrossDistributionCents: 150_000,
              distributionCode: "1",
            },
          ],
        }),
      },
      { root, now: NOW },
    );
    okPayload(opened);
    const refResult = resolveWorkspaceRef("ws-confirm-ok", root);
    if (!refResult.ok) throw new Error(refResult.error);
    const ref = refResult.value;

    const progressOnly = okPayload(
      await dispatchWorkspaceTool(
        "taxharness_workspace_confirm",
        { workspace: "ws-confirm-ok", filingProgress: { federal: "pending" } },
        { root, now: NOW },
      ),
    );
    expect(progressOnly.revision).toBe(1);
    expect(listRevisionNumbers(ref)).toEqual([1]);

    const seeded = writeWorkspaceSidecarUnlocked(ref, {
      schemaVersion: 1,
      filingProgress: { federal: "pending" },
      confirmations: { resolvedUnreadPages: [], confirmedW2Owners: {}, reviewedWarnings: ["FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED"] },
    });
    expect(seeded.ok).toBe(true);

    const confirmed = okPayload(
      await dispatchWorkspaceTool(
        "taxharness_workspace_confirm",
        {
          workspace: "ws-confirm-ok",
          expectedRevision: 1,
          confirmWarnings: ["FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED"],
          filingProgress: { federal: "accepted" },
        },
        { root, now: NOW },
      ),
    );
    expect(confirmed.revision).toBe(2);
    expect(confirmed.filingProgress).toEqual({ federal: "accepted" });
    const sidecarAfter = readWorkspaceSidecar(ref);
    if (!sidecarAfter.ok) throw new Error(sidecarAfter.error);
    expect(sidecarAfter.value.confirmations).toBeUndefined();
    expect(sidecarAfter.value.filingProgress).toEqual({ federal: "accepted" });
  });

  it("rejects taxharness_ingest_files with a prior-year Form 1040 on corrupt sidecar without advancing head.json or revisions", async () => {
    const root = tempRoot();
    const ref = await openConfirmedWorkspace(root, "ws-ingest-corrupt");
    writeFileSync(join(ref.dir, SIDECAR_FILE), "{not valid json");
    const priorPath = join(root, "prior-2024.txt");
    writeFileSync(priorPath, PRIOR_2024_1040_TEXT);

    const headBefore = readHead(ref);
    if (!headBefore.ok) throw new Error(headBefore.error);
    const revisionsBefore = listRevisionNumbers(ref);

    const failed = await dispatchLocalIngestFiles(
      { workspace: "ws-ingest-corrupt", expectedRevision: 1, paths: [priorPath] },
      { root, now: NOW },
    );
    expect(failed.isError).toBe(true);
    expect(parsePayload(failed).error).toBe("Invalid workspace sidecar: not valid JSON.");

    const headAfter = readHead(ref);
    if (!headAfter.ok) throw new Error(headAfter.error);
    expect(headAfter.value).toEqual(headBefore.value);
    expect(listRevisionNumbers(ref)).toEqual(revisionsBefore);
  });

  it("rejects taxharness_submit_extraction with a prior-year Form 1040 on corrupt sidecar without advancing head.json or revisions", async () => {
    const root = tempRoot();
    const ref = await openConfirmedWorkspace(root, "ws-submit-corrupt");
    writeFileSync(join(ref.dir, SIDECAR_FILE), "{not valid json");

    const headBefore = readHead(ref);
    if (!headBefore.ok) throw new Error(headBefore.error);
    const revisionsBefore = listRevisionNumbers(ref);

    const failed = await dispatchLocalSubmitExtraction(
      {
        workspace: "ws-submit-corrupt",
        expectedRevision: 1,
        documents: [
          {
            sourcePath: "/docs/2024-form-1040.pdf",
            priorYearForm1040: { taxYear: 2024, adjustedGrossIncome: "142000.00", shortTermLossCarryforward: "1500.00" },
          },
        ],
      },
      { root, now: NOW },
    );
    expect(failed.isError).toBe(true);
    expect(parsePayload(failed).error).toBe("Invalid workspace sidecar: not valid JSON.");

    const headAfter = readHead(ref);
    if (!headAfter.ok) throw new Error(headAfter.error);
    expect(headAfter.value).toEqual(headBefore.value);
    expect(listRevisionNumbers(ref)).toEqual(revisionsBefore);
  });
});

it.each([true, false])("restores the original sidecar after revision storage fails (existing %s)", async (existing) => {
  const root = tempRoot();
  const workspace = "rollback";
  const input = cleanReturn({ state: "none" });
  okPayload(await dispatchWorkspaceTool("taxharness_workspace_open", { workspace, input }, { root, now: NOW }));
  const resolved = resolveWorkspaceRef(workspace, root);
  if (!resolved.ok) throw new Error(resolved.error);
  const ref = resolved.value;
  const path = join(ref.dir, SIDECAR_FILE);
  const original = '{"schemaVersion":1,"prior":{"priorTaxYear":2024}}';
  if (existing) writeFileSync(path, original);
  else rmSync(path, { force: true });
  renameSync(join(ref.dir, "revisions"), join(ref.dir, "offline"));
  const before = readdirSync(ref.dir);
  const head = readHead(ref);
  const result = commitRevisionWithSidecar(ref, 1, { parent: 1, op: "edit", input, changes: [], createdAt: NOW() }, (current) => ({
    ...current,
    expected: [],
  }));
  expect(result.ok).toBe(false);
  expect(readHead(ref)).toEqual(head);
  expect(readdirSync(ref.dir)).toEqual(before);
  if (existing) expect(readFileSync(path, "utf8")).toBe(original);
});

it("invalidates earlier warning reviews when resolving an unread page", async () => {
  const root = tempRoot();
  const workspace = "confirm-review";
  const input = cleanReturn({ state: "none", unreadPages: [{ document: 1, page: 2, reason: "unverified_read" }] });
  okPayload(await dispatchWorkspaceTool("taxharness_workspace_open", { workspace, input }, { root, now: NOW }));
  const reviewed = okPayload(
    await dispatchWorkspaceTool(
      "taxharness_workspace_confirm",
      { workspace, reviewedWarnings: ["FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED"] },
      { root, now: NOW },
    ),
  );
  expect(reviewed.reviewedWarnings).toHaveLength(1);
  const resolved = okPayload(
    await dispatchWorkspaceTool("taxharness_workspace_confirm", { workspace, resolveUnreadPageIndices: [0] }, { root, now: NOW }),
  );
  expect(resolved.reviewedWarnings).toEqual([]);
  expect(resolved.confirmations).not.toHaveProperty("reviewedWarnings");
});
