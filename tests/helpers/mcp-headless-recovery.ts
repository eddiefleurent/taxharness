import { existsSync } from "node:fs";
import { readFile, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { expect } from "vitest";
import { z } from "zod";
import { type HeadlessClient, startHeadless } from "./mcp-headless-client.js";

const batchScope = { payerOrEmployerName: "Crash Broker", term: "short", covered: false, form8949Box: "B", source: "1099-b" };

export async function workspaceRecovery(client: HeadlessClient, dir: string, recoveryChecks: Set<string>): Promise<void> {
  const workspace = "recovery";
  const input = {
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    roundingMode: "wholeDollar",
    federalDependentCredits: { dependents: [] },
    w2s: [
      {
        id: "recovery-w2",
        owner: "primary",
        employer: "Synthetic Recovery Employer",
        box1WagesCents: 6_000_000,
        box2FedWithheldCents: 800_000,
      },
    ],
  };
  const statusArgs = { workspace, includeInput: true };
  const patch = (value: string, expectedRevision: number) => ({
    workspace,
    expectedRevision,
    operations: [{ op: "set", field: "state", value }],
  });

  expect(await client.call("taxharness_workspace_open", { workspace, input })).toMatchObject({ created: true, revision: 1 });
  expect(await client.call("taxharness_workspace_patch", patch("NC", 1))).toMatchObject({ revision: 2, applied: 1 });

  await client.kill();
  const restarted = await startHeadless(dir, client.calls);
  try {
    expect(await restarted.call("taxharness_workspace_open", { workspace })).toMatchObject({ created: false, revision: 2 });
    expect(await restarted.call("taxharness_workspace_status", statusArgs)).toMatchObject({
      revision: 2,
      input: { ...input, state: "NC" },
    });
    recoveryChecks.add("sigkill-restart");

    expect(await restarted.call("taxharness_workspace_patch", patch("NC", 2))).toMatchObject({ revision: 2, applied: 0 });
    const competitor = await startHeadless(dir, client.calls);
    try {
      const attempts = await Promise.allSettled([
        restarted.call("taxharness_workspace_patch", patch("VA", 2)),
        competitor.call("taxharness_workspace_patch", patch("SC", 2)),
      ]);
      expect(attempts.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
      const [first, second] = attempts;
      const winner = first?.status === "fulfilled" ? "VA" : "SC";
      const loser = first?.status === "rejected" ? first : second;
      expect(loser?.status).toBe("rejected");
      if (loser?.status !== "rejected") throw new Error("Expected one losing writer");
      expect(String(loser.reason)).toMatch(/"conflict":true|"busy":true/);
      const persisted = await competitor.call("taxharness_workspace_status", statusArgs);
      expect(persisted).toMatchObject({
        revision: 3,
        input: { ...input, state: winner },
        history: [
          expect.objectContaining({ revision: 3 }),
          expect.objectContaining({ revision: 2 }),
          expect.objectContaining({ revision: 1 }),
        ],
      });
      expect(await competitor.error("taxharness_workspace_patch", patch("GA", 2))).toMatchObject({ revision: 3, conflict: true });
      expect(await competitor.call("taxharness_workspace_patch", patch("GA", 3))).toMatchObject({ revision: 4, applied: 1 });
      expect(await restarted.call("taxharness_workspace_status", statusArgs)).toMatchObject({
        revision: 4,
        input: { ...input, state: "GA" },
      });
    } finally {
      await competitor.stop();
    }

    const workspaceDir = join(dir, "workspaces", workspace);
    const lockPath = join(workspaceDir, ".lock");
    await writeFile(lockPath, "", { mode: 0o600 });
    expect(await restarted.error("taxharness_workspace_patch", patch("TX", 4))).toMatchObject({ busy: true });
    const staleDate = new Date(Date.now() - 60_000);
    await utimes(lockPath, staleDate, staleDate);
    expect(await restarted.call("taxharness_workspace_patch", patch("TX", 4))).toMatchObject({ revision: 5, applied: 1 });
    expect(existsSync(lockPath)).toBe(false);
    recoveryChecks.add("zero-byte-lock-recovery");

    const breakerPath = `${lockPath}.break`;
    await writeFile(lockPath, "", { mode: 0o600 });
    await writeFile(breakerPath, "", { mode: 0o600 });
    await utimes(lockPath, staleDate, staleDate);
    expect(await restarted.error("taxharness_workspace_patch", patch("none", 5))).toMatchObject({ busy: true });
    await utimes(breakerPath, staleDate, staleDate);
    expect(await restarted.call("taxharness_workspace_patch", patch("none", 5))).toMatchObject({ revision: 6, applied: 1 });
    expect(existsSync(lockPath)).toBe(false);
    expect(existsSync(breakerPath)).toBe(false);
    recoveryChecks.add("stale-lock-break-recovery");

    const pdfPath = join(dir, "staged-recovery.pdf");
    const pdf = await PDFDocument.create();
    pdf.addPage().drawText("1099-B 2025: one lot; total proceeds 55.00; total basis 20.00", { x: 12, y: 720, size: 9 });
    pdf.addPage().drawText("Crash Lot: sale proceeds 55.00; cost basis 20.00", { x: 12, y: 720, size: 9 });
    await writeFile(pdfPath, await pdf.save(), { flag: "wx", mode: 0o600 });
    const triage = await restarted.call("taxharness_ingest_files", { paths: [pdfPath], pdfPages: { mode: "triage" } });
    const documentId = z.string().min(1).parse(triage.documentId);
    const started = await restarted.call("taxharness_submit_extraction", {
      batch: { action: "start", documentId, draft: { taxYear: 2025, filingStatus: "single", state: "none", roundingMode: "cents" } },
    });
    const token = z.string().min(1).parse(started.token);
    expect(
      await restarted.call("taxharness_submit_extraction", {
        batch: {
          action: "append",
          token,
          documents: [
            { documentId, pageNumber: 1, form1099BSummaries: [{ ...batchScope, rowCount: 1, proceeds: "55.00", basis: "20.00" }] },
          ],
        },
      }),
    ).toMatchObject({ pagesReceived: 1, pagesComplete: 1 });

    await restarted.kill();
    const afterCrash = await startHeadless(dir, client.calls, { cwd: dir });
    try {
      expect(
        await afterCrash.call("taxharness_submit_extraction", {
          batch: {
            action: "append",
            token,
            documents: [
              { documentId, pageNumber: 2, capitalLots: [{ ...batchScope, description: "Crash Lot", proceeds: "55.00", basis: "20.00" }] },
            ],
          },
        }),
      ).toMatchObject({ pagesReceived: 2, pagesComplete: 2 });
      const finalized = await afterCrash.call("taxharness_submit_extraction", { batch: { action: "finalize", token } });
      expect(finalized).toMatchObject({ appliedCount: 1, reviewCount: 0, resultOffset: 0 });
      const readBack = await afterCrash.call("taxharness_submit_extraction", { batch: { action: "read", token, offset: 0 } });
      const parsedPayload = z
        .object({ appliedCount: z.number(), draft: z.object({ capitalLots: z.array(z.object({ proceedsCents: z.number() })) }) })
        .parse(JSON.parse(z.string().parse(readBack.json)));
      expect(parsedPayload.appliedCount).toBe(1);
      expect(parsedPayload.draft.capitalLots[0]?.proceedsCents).toBe(5_500);
      recoveryChecks.add("staged-batch-restart");

      const packetDir = join(dir, "external-cwd-packet");
      const packet = await afterCrash.call("taxharness_filing_packet", { workspace, outputDir: packetDir });
      expect(packet.identityPrefilled).toBe(false);
      const loadedPdf = await PDFDocument.load(await readFile(join(packetDir, "01-federal-1040-packet.pdf")));
      expect(loadedPdf.getPageCount()).toBeGreaterThanOrEqual(2);
      recoveryChecks.add("non-root-cwd-pdf-export");

      const hubCreated = await afterCrash.call("taxharness_hub_manage", {
        action: "create_return",
        householdLabel: "Recovery Household",
        taxYear: 2025,
        label: "2025 Recovery",
        input,
      });
      const hubEntry = z.object({ workspaceId: z.string(), revision: z.number().int() }).parse(hubCreated.entry);
      const hubListed = await afterCrash.call("taxharness_hub_list", {});
      expect(hubListed.households).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            label: "Recovery Household",
            returns: expect.arrayContaining([expect.objectContaining({ workspaceId: hubEntry.workspaceId })]),
          }),
        ]),
      );
      const archived = await afterCrash.call("taxharness_hub_archive", {
        workspace: hubEntry.workspaceId,
        expectedRevision: hubEntry.revision,
        archived: true,
      });
      expect(archived.entry).toMatchObject({ workspaceId: hubEntry.workspaceId, revision: hubEntry.revision + 1 });
    } finally {
      await afterCrash.stop();
    }
  } finally {
    await restarted.stop();
  }
}
