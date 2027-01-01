import { existsSync } from "node:fs";
import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { expect } from "vitest";
import { z } from "zod";
import type { HeadlessClient } from "./mcp-headless-client.js";

function interestReturn(interestCents: number) {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    roundingMode: "wholeDollar",
    federalDependentCredits: { dependents: [] },
    form1099Ints: [{ id: "synthetic-interest", payer: "Synthetic Journey Bank", box1InterestCents: interestCents }],
  };
}

export async function annualTransitions(client: HeadlessClient, dir: string, semanticChecks: Set<string>): Promise<void> {
  const source = join(dir, "previous-year");
  const next = join(dir, "next-year");
  const outputDir = join(dir, "amendment-packet");
  const corrected = interestReturn(228_000);
  const original = { ...corrected, form1099Ints: [] };
  await client.call("taxharness_workspace_open", { workspace: source, input: corrected });
  const before = await client.call("taxharness_workspace_status", { workspace: source, includeInput: true });
  expect(before.input).toEqual(corrected);
  const args = { workspace: next, rollForwardFrom: source };
  expect(await client.call("taxharness_roll_forward", args)).toMatchObject({ created: true, continuity: { sourceYear: 2025 } });
  const after = await client.call("taxharness_workspace_status", { workspace: next, includeInput: true });
  expect(after.input).toMatchObject({
    taxYear: 2026,
    filingStatus: "single",
    state: "none",
    roundingMode: "wholeDollar",
    form2210: { priorYearAgiCents: 228_000, priorYearTaxCents: 0 },
    carryoverLedger: { sourceYear: 2025, expectedDocuments: [{ form: "interest", issuer: "Synthetic Journey Bank" }] },
  });
  expect(await client.call("taxharness_calculate", { workspace: next })).toMatchObject({
    federal: { agiCents: 0, totalTaxCents: 0 },
    invariants: [],
  });
  const priorTextPath = join(dir, "prior-2025-1040.txt");
  await writeFile(
    priorTextPath,
    ["Form 1040 (2025)", "Filing Status: Single", "Line 2b Taxable interest: $2,280", "Line 11 Adjusted gross income: $2,280"].join("\n"),
    { flag: "wx", mode: 0o600 },
  );
  await client.call("taxharness_ingest_files", { paths: [priorTextPath], workspace: next });
  const gaps = await client.call("taxharness_check_gaps", { workspace: next });
  expect(gaps).toHaveProperty("clues");
  expect(await client.error("taxharness_roll_forward", args)).toHaveProperty("error");
  expect(await client.call("taxharness_workspace_status", { workspace: source, includeInput: true })).toEqual(before);
  const amendment = { original, previouslyAdjusted: false, paidCents: 0, overpaymentCents: 0, reason: "income", confirmed: true };
  const request = { workspace: source, amendment };
  const preview = await client.call("taxharness_amend_return", request);
  expect(preview.report).toMatchObject({
    rows: expect.arrayContaining([{ line: "1", originalCents: 0, changeCents: 228_000, correctedCents: 228_000 }]),
  });
  const blocked = await client.error("taxharness_amend_return", {
    ...request,
    amendment: { ...amendment, confirmed: false },
    packet: true,
    outputDir,
  });
  expect(blocked).toHaveProperty("error");
  const emitted = await client.call("taxharness_amend_return", { ...request, packet: true, outputDir });
  expect(emitted).toMatchObject({
    packet: "f1040x-packet.pdf",
    forms: ["f1040x", "f1040", "f1040sb"],
    pageCount: 6,
    report: preview.report,
  });
  const file = join(outputDir, "f1040x-packet.pdf");
  const pdf = await PDFDocument.load(await readFile(file));
  expect(pdf.getPageCount()).toBe(6);
  expect(pdf.getForm().getTextField("f1040.topmostSubform[0].Page1[0].f1_59[0]").getText()).toBe("2,280");
  expect((await stat(file)).mode & 0o777).toBe(0o600);

  const draftUnreadyWorkspace = join(dir, "unready-amend-draft");
  const unreadyDraftInput = {
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    roundingMode: "cents",
    form1099Ints: [{ id: "draft-int", payer: "Synthetic Draft Bank", box1InterestCents: 228_000 }],
  };
  await client.call("taxharness_workspace_open", { workspace: draftUnreadyWorkspace, input: unreadyDraftInput });
  const unreadyOutputDir = join(dir, "unready-draft-out");
  const unreadyBlocked = await client.error("taxharness_amend_return", {
    workspace: draftUnreadyWorkspace,
    amendment: {
      original: { ...unreadyDraftInput, form1099Ints: [] },
      previouslyAdjusted: false,
      paidCents: 0,
      overpaymentCents: 0,
      reason: "income",
      confirmed: true,
    },
    outputDir: unreadyOutputDir,
  });
  expect(unreadyBlocked).toMatchObject({
    error: "export_blocked_not_ready",
    reasons: expect.arrayContaining([expect.objectContaining({ code: expect.any(String) })]),
  });
  expect(existsSync(join(unreadyOutputDir, "f1040x-draft.pdf"))).toBe(false);

  const readyDraftDir = join(dir, "ready-draft-out");
  const readyDraft = await client.call("taxharness_amend_return", { ...request, outputDir: readyDraftDir });
  expect(readyDraft).toMatchObject({ draft: "f1040x-draft.pdf" });
  const draftFile = join(readyDraftDir, "f1040x-draft.pdf");
  expect((await readFile(draftFile)).subarray(0, 5).toString()).toBe("%PDF-");

  const carryforwardDir = join(dir, "carryforward-export");
  const carryforward = await client.call("taxharness_workspace_export_carryforward", { workspace: source, outputDir: carryforwardDir });
  const carryforwardParsed = z
    .object({ path: z.string(), priorTaxYear: z.number(), nextTaxYear: z.number(), bytes: z.number().int().positive() })
    .parse(carryforward);
  expect(carryforwardParsed.priorTaxYear).toBe(2025);
  expect(carryforwardParsed.nextTaxYear).toBe(2026);
  const carryforwardJson = z.record(z.string(), z.unknown()).parse(JSON.parse(await readFile(carryforwardParsed.path, "utf8")));
  expect(carryforwardJson.priorTaxYear).toBe(2025);
  expect(carryforwardJson.priorYearAgiCents).toBe(228_000);
  expect((await stat(carryforwardParsed.path)).mode & 0o777).toBe(0o600);

  const hubParent = await client.call("taxharness_hub_manage", {
    action: "create_return",
    householdLabel: "Transitions Household",
    taxYear: 2024,
    label: "2024 Original",
    input: { ...corrected, taxYear: 2024 },
  });
  const hubParentId = z.object({ workspaceId: z.string() }).parse(hubParent.entry).workspaceId;
  const hubChild = await client.call("taxharness_roll_forward", { workspace: "2025 Draft", rollForwardFrom: hubParentId });
  const hubChildId = z.object({ workspaceId: z.string(), rolledForwardFrom: z.literal(hubParentId) }).parse(hubChild.entry).workspaceId;
  const lineage = await client.call("taxharness_hub_lineage", { workspace: hubChildId, against: hubParentId });
  expect(lineage).toMatchObject({
    lineage: { kind: "rolled_forward", parentId: hubParentId, stale: false },
    diff: { priorYear: 2024, currentYear: 2025 },
  });

  semanticChecks.add("workspace-amendment");
}

export async function secondOpinion(client: HeadlessClient, dir: string): Promise<void> {
  const workspace = join(dir, "opinion");
  const input = interestReturn(228_000);
  await client.call("taxharness_workspace_open", { workspace, input });
  const consistent = await client.call("taxharness_cross_check", { workspace, filedLines: { taxYear: 2025, "11": 228_000, "24": 0 } });
  expect(consistent).toMatchObject({ matched: true, taxYearMismatch: false, summary: { matchedCount: 2, mismatchCount: 0 } });
  const changed = await client.call("taxharness_cross_check", { workspace, filedLines: { taxYear: 2025, "11": 224_600, "24": 0 } });
  expect(changed).toMatchObject({ matched: false, taxYearMismatch: false, summary: { matchedCount: 1, mismatchCount: 1 } });
  const lines = [{ form: "Schedule B", line: "4", amountCents: 228_000 }];
  const confirmed = await client.call("taxharness_second_opinion", {
    workspace,
    packet: { taxYear: 2025, input, inputsConfirmed: true, lines },
  });
  expect(confirmed).toMatchObject({
    compared: 1,
    differences: 0,
    replayed: true,
    rows: [{ status: "match", workspaceCents: 228_000, filedCents: 228_000, replayCents: 228_000, deltaCents: 0 }],
  });
  const differentInput = interestReturn(224_600);
  const discrepancy = await client.call("taxharness_second_opinion", {
    workspace,
    packet: {
      taxYear: 2025,
      input: differentInput,
      inputsConfirmed: true,
      lines: [{ form: "Schedule B", line: "4", amountCents: 224_600 }],
    },
  });
  expect(discrepancy).toMatchObject({
    compared: 1,
    differences: 1,
    replayed: true,
    rows: [{ status: "input_mismatch", workspaceCents: 228_000, filedCents: 224_600, replayCents: 224_600, deltaCents: 3400 }],
  });

  const packetDir = join(dir, "second-opinion-packet");
  await client.call("taxharness_filing_packet", { workspace, outputDir: packetDir });
  const packetPdfPath = join(packetDir, "01-federal-1040-packet.pdf");
  const fromPdf = await client.call("taxharness_second_opinion", { workspace, packetPdfPath });
  expect(fromPdf).toMatchObject({
    differences: 0,
    unresolved: 0,
    replayed: false,
    extractedFormCount: 2,
    rows: expect.arrayContaining([
      expect.objectContaining({ form: "Form 1040", line: "11a", status: "match", workspaceCents: 228_000, filedCents: 228_000 }),
      expect.objectContaining({ form: "Schedule B", line: "4", status: "match", workspaceCents: 228_000, filedCents: 228_000 }),
    ]),
  });
  expect(fromPdf.extractedLineCount).toBe(fromPdf.supplied);
  expect(fromPdf.compared).toBeGreaterThan(0);
  expect(typeof fromPdf.skippedFieldCount).toBe("number");

  const reconciled = await client.call("taxharness_reconcile_external", {
    workspace,
    external: { federal: { agiCents: 228_000, taxableIncomeCents: 0, totalTaxCents: 0, totalWithheldCents: 0, refundOrOwedCents: 0 } },
  });
  expect(reconciled).toMatchObject({ matched: true, readyToSubmit: true });

  const mismatchedExternal = await client.call("taxharness_reconcile_external", {
    workspace,
    external: { federal: { agiCents: 250_000, taxableIncomeCents: 0, totalTaxCents: 0, totalWithheldCents: 0, refundOrOwedCents: 0 } },
  });
  expect(mismatchedExternal).toMatchObject({ matched: false, readyToSubmit: false });
}
