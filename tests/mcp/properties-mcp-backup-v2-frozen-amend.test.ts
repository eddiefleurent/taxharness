import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { amendReturn } from "../../src/mcp/packet/amend.js";
import { readWorkspaceSidecar, updateWorkspaceSidecar } from "../../src/mcp/workspace/sidecar.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { AuditInputSchema } from "../../src/tax/index.js";
import { createArchive } from "../../src/ui/amend/filed-archive.js";
import { parseSnapshot, serializeSnapshot } from "../../src/workspace/return-snapshot.js";
import { resolveWorkspaceRef } from "../../src/workspace/store.js";
import { runAsyncProperty, type SeededRng } from "../helpers/property-harness.js";

const NOW = () => "2026-03-15T12:00:00.000Z";
const recordSchema = z.record(z.string(), z.unknown());
const amendmentPayloadSchema = z.object({
  report: z.object({
    rows: z.array(z.object({ line: z.string(), originalCents: z.number(), changeCents: z.number(), correctedCents: z.number() })),
  }),
});

function interestInput(cents: number) {
  return AuditInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    roundingMode: "wholeDollar",
    federalDependentCredits: { dependents: [] },
    form1099Ints: [{ id: "int-1", payer: "Synthetic Bank", box1InterestCents: cents }],
  });
}

function payloadOf(result: McpToolCallResult): Record<string, unknown> {
  expect(result.isError, result.content[0]?.text).toBeUndefined();
  return recordSchema.parse(JSON.parse(result.content[0]?.text ?? "{}"));
}

function tempRoot(): string {
  return realpathSync(mkdtempSync(join(tmpdir(), "taxharness-backup-amend-")));
}

function workspaceName(rng: SeededRng): string {
  return `backup-${rng.digits(6)}`;
}

describe("headless MCP Backup v2 and frozen amendments", () => {
  it("round-trips sidecar metadata and archived filed returns through headless Backup v2 export and import", async () => {
    await runAsyncProperty({
      name: "Backup v2 sidecar metadata and archived returns round-trip",
      runs: 6,
      baseSeed: 0xbac_0001,
      generate: (rng) => ({
        interestCents: rng.int(5_000, 500_000),
        frozenInterestCents: rng.int(5_000, 500_000),
        workspace: workspaceName(rng),
        digest: rng.digits(64),
      }),
      check: async ({ interestCents, frozenInterestCents, workspace, digest }) => {
        const root = tempRoot();
        try {
          const input = { ...interestInput(interestCents), unreadPages: [{ document: 0, page: 1, reason: "unverified_read" }] };
          payloadOf(await dispatchWorkspaceTool("taxharness_workspace_open", { workspace, input }, { root, now: NOW }));
          payloadOf(
            await dispatchWorkspaceTool(
              "taxharness_workspace_confirm",
              { workspace, expectedRevision: 1, resolveUnreadPageIndices: [0] },
              { root, now: NOW },
            ),
          );
          const ref = resolveWorkspaceRef(workspace, root);
          if (!ref.ok) throw new Error(ref.error);
          const archived = await createArchive(
            interestInput(frozenInterestCents),
            calculateReturn(interestInput(frozenInterestCents)),
            "older-build",
          );
          const priorSummary = {
            source: "carryforward_json" as const,
            priorTaxYear: 2024,
            agiCents: 80_000,
            shortTermLossCarryforwardCents: 0,
            longTermLossCarryforwardCents: 0,
            qbiLossCarryforwardCents: 0,
            charitableCarryoverCents: 0,
            detectedPayers: [],
            hadBrokerage: false,
            hadBankInterest: true,
            hadSideGig: false,
            hadRetirement: false,
          };
          const updated = updateWorkspaceSidecar(ref.value, (current) => ({
            ...current,
            answers: { states: "no", jobs: "1" },
            inventory: [{ form: "primaryW2", issuer: "Synthetic Employer", status: "expected" }],
            expected: ["w2", "bank_interest"],
            prior: { priorTaxYear: 2024, hadBankInterest: true },
            priorSummary,
            filingProgress: { federal: "pending", NC: "rejected" },
            submittedPathDigests: [digest],
            archivedReturns: [archived],
          }));
          expect(updated.ok).toBe(true);

          const snapshotPath = join(root, "backup.taxharness.json");
          const exported = payloadOf(
            await dispatchWorkspaceTool(
              "taxharness_workspace_export_snapshot",
              { workspace, outputPath: snapshotPath },
              { root, now: NOW },
            ),
          );
          expect(exported.filename).toBe("backup.taxharness.json");
          const original = await parseSnapshot(readFileSync(snapshotPath, "utf8"));
          expect(original.ok).toBe(true);
          if (!original.ok) return;
          expect(original.value.answers).toEqual({ states: "no", jobs: "1" });
          expect(original.value.inventory).toEqual([{ form: "primaryW2", issuer: "Synthetic Employer", status: "expected" }]);
          expect(original.value.expectedIncomeTypes).toEqual(["w2", "bank_interest"]);
          expect(original.value.prior).toEqual({ priorTaxYear: 2024, hadBankInterest: true });
          expect(original.value.priorSummary).toEqual(priorSummary);
          expect(original.value.filingProgress).toEqual({ federal: "pending", NC: "rejected" });
          expect(original.value.submittedPathDigests).toEqual([digest]);
          expect(original.value.archivedReturns).toEqual([archived]);
          expect(original.value.confirmations["unreadPage:rev:1|0:1:unverified_read"]).toBe("resolved");

          const restoredWorkspace = `${workspace}-restored`;
          const opened = payloadOf(
            await dispatchWorkspaceTool(
              "taxharness_workspace_open",
              { workspace: restoredWorkspace, inputPath: snapshotPath },
              { root, now: NOW },
            ),
          );
          expect(opened.created).toBe(true);
          expect(opened.revision).toBe(1);
          const restoredRef = resolveWorkspaceRef(restoredWorkspace, root);
          if (!restoredRef.ok) throw new Error(restoredRef.error);
          const restoredSidecar = readWorkspaceSidecar(restoredRef.value);
          expect(restoredSidecar.ok).toBe(true);
          if (!restoredSidecar.ok) return;
          expect(restoredSidecar.value.answers).toEqual({ states: "no", jobs: "1" });
          expect(restoredSidecar.value.inventory).toEqual([{ form: "primaryW2", issuer: "Synthetic Employer", status: "expected" }]);
          expect(restoredSidecar.value.expected).toEqual(["w2", "bank_interest"]);
          expect(restoredSidecar.value.prior).toEqual({ priorTaxYear: 2024, hadBankInterest: true });
          expect(restoredSidecar.value.priorSummary).toEqual(priorSummary);
          expect(restoredSidecar.value.filingProgress).toEqual({ federal: "pending", NC: "rejected" });
          expect(restoredSidecar.value.submittedPathDigests).toEqual([digest]);
          expect(restoredSidecar.value.archivedReturns).toEqual([archived]);

          const secondPath = join(root, "restored.taxharness.json");
          payloadOf(
            await dispatchWorkspaceTool(
              "taxharness_workspace_export_snapshot",
              { workspace: restoredWorkspace, outputPath: secondPath },
              { root, now: NOW },
            ),
          );
          const reparsed = await parseSnapshot(readFileSync(secondPath, "utf8"));
          expect(reparsed).toEqual(original);
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      },
    });
  });

  it("accepts archived filed returns in SnapshotV2BodySchema under supported field aliases", async () => {
    const archive = await createArchive(interestInput(120_000), calculateReturn(interestInput(120_000)), "older-build");
    const serialized = await serializeSnapshot({
      options: { taxYear: 2025, filingStatus: "single", state: "none", roundingMode: "wholeDollar" },
      taxInput: interestInput(120_000),
      confirmations: {},
      importWarnings: [],
      filedArchives: [archive],
      archivedFiledReturns: [archive.body],
      archivedReturns: [archive],
      filedReturns: [archive],
      archives: [archive],
    });
    expect(serialized.ok).toBe(true);
    if (!serialized.ok) return;
    const parsed = await parseSnapshot(serialized.value);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.filedArchives).toEqual([archive]);
    expect(parsed.value.archivedFiledReturns).toEqual([archive.body]);
    expect(parsed.value.archivedReturns).toEqual([archive]);
    expect(parsed.value.filedReturns).toEqual([archive]);
    expect(parsed.value.archives).toEqual([archive]);
  });

  it("taxharness_amend_return preserves frozen filed values in Column A instead of recalculating the baseline", async () => {
    await runAsyncProperty({
      name: "frozen filed values drive Form 1040-X Column A",
      runs: 8,
      baseSeed: 0xf0_0001,
      generate: (rng) => ({
        originalInputCents: rng.int(1_000, 200_000),
        frozenInputCents: rng.int(201_000, 800_000),
        correctedCents: rng.int(801_000, 1_500_000),
        mode: rng.int(0, 3),
      }),
      check: async ({ originalInputCents, frozenInputCents, correctedCents, mode }) => {
        const originalInput = interestInput(originalInputCents);
        const frozenSource = interestInput(frozenInputCents);
        const correctedInput = interestInput(correctedCents);
        const archive = await createArchive(originalInput, calculateReturn(frozenSource), "older-build");
        const amendment = {
          original: originalInput,
          previouslyAdjusted: false,
          paidCents: 0,
          overpaymentCents: 0,
          reason: "income",
          confirmed: true,
        };
        const request =
          mode === 0
            ? { input: correctedInput, amendment, filedValues: archive.body.values }
            : mode === 1
              ? { input: correctedInput, amendment: { ...amendment, filedValues: archive.body.values } }
              : mode === 2
                ? { input: correctedInput, amendment, filedArchive: archive }
                : { input: correctedInput, amendment: { ...amendment, filedArchive: archive } };
        const frozenAgiCents = calculateReturn(frozenSource).federal.agiCents;
        const correctedAgiCents = calculateReturn(correctedInput).federal.agiCents;
        const result = await dispatchWorkspaceTool("taxharness_amend_return", request);
        const parsed = amendmentPayloadSchema.parse(payloadOf(result));
        const row = parsed.report.rows.find((entry) => entry.line === "1");
        expect(row).toEqual({
          line: "1",
          originalCents: frozenAgiCents,
          changeCents: correctedAgiCents - frozenAgiCents,
          correctedCents: correctedAgiCents,
        });
        expect(calculateReturn(originalInput).federal.agiCents).not.toBe(frozenAgiCents);
      },
    });
  });

  it("amendReturn accepts frozen filed values directly and rejects mismatched archive years", async () => {
    const originalInput = interestInput(50_000);
    const correctedInput = interestInput(260_000);
    const archive = await createArchive(originalInput, calculateReturn(interestInput(150_000)), "older-build");
    const amendment = {
      original: originalInput,
      previouslyAdjusted: false,
      paidCents: 0,
      overpaymentCents: 0,
      reason: "income",
      confirmed: true,
    };
    const result = await amendReturn({ input: correctedInput, amendment, filedValues: archive.body.values });
    const parsed = amendmentPayloadSchema.parse(recordSchema.parse(JSON.parse(result.content[0]?.text ?? "{}")));
    expect(parsed.report.rows.find((entry) => entry.line === "1")).toEqual({
      line: "1",
      originalCents: 150_000,
      changeCents: 110_000,
      correctedCents: 260_000,
    });
    const mismatch = await amendReturn({
      input: { ...correctedInput, taxYear: 2024 },
      amendment: { ...amendment, original: { ...originalInput, taxYear: 2024 } },
      filedArchive: archive,
    });
    expect(mismatch.isError).toBe(true);
  });
});
