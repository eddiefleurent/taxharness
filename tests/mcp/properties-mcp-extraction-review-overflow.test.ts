import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { handleMcpRequest } from "../../src/mcp/core/server.js";
import { dispatchLocalFilingPacket } from "../../src/mcp/packet/filing-packet.js";
import { dispatchLocalTxfWithOutputPath } from "../../src/mcp/packet/txf-output.js";
import { dispatchLocalReasoningTool } from "../../src/mcp/reasoning/reasoning.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { appendSidecarEntries, withExtractionReviewEntries } from "../../src/mcp/workspace/extraction-review.js";
import { dispatchWorkspaceTool, resolveLocalToolArgs } from "../../src/mcp/workspace/tools.js";
import { LOCAL_COMPLEXITY_LIMITS } from "../../src/workspace/local-limits.js";
import { type WorkspaceSidecar, WorkspaceSidecarSchema } from "../../src/workspace/sidecar-store.js";
import { testWithOfficialForms as test } from "../helpers/official-forms.js";
import { runProperty } from "../helpers/property-harness.js";

const CODE = "EXTRACTION_NEEDS_REVIEW";
const WS = "overflow";
const CAP = 500;
const dirs: string[] = [];

const Coded = z.looseObject({ code: z.string(), message: z.string(), confirmable: z.boolean().optional() });
const Review = z.looseObject({ code: z.string(), message: z.string(), overflowCount: z.number().optional() });
const Body = z.looseObject({
  error: z.string().optional(),
  status: z.string().optional(),
  reasons: z.array(Coded).default([]),
  filingReadiness: z.string().optional(),
  readinessStatus: z.string().optional(),
  readyToFile: z.boolean().optional(),
  needs_review: z.array(Review).default([]),
  readiness: z.looseObject({ needsReviewCount: z.number().optional(), blockingReasonCount: z.number().optional() }).default({}),
  blockingReasons: z.array(Coded).default([]),
  files: z.array(z.unknown()).default([]),
  txf: z.string().optional(),
});
type ParsedBody = z.infer<typeof Body>;

const Rpc = z.object({ result: z.object({ content: z.array(z.object({ text: z.string() })) }) });
const parse = (result: { content: Array<{ text: string }> }) => Body.parse(JSON.parse(result.content[0]?.text ?? "{}"));
const codes = (items: readonly { code: string }[]) => items.map(({ code }) => code);
const accountedFor = (body: ParsedBody) => body.needs_review.reduce((sum, { overflowCount }) => sum + (overflowCount ?? 1), 0);

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-overflow-")));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function openWorkspace() {
  const root = tempDir();
  const run = async (tool: string, args: Record<string, unknown> = {}) =>
    parse(await dispatchWorkspaceTool(`taxharness_workspace_${tool}`, { workspace: WS, ...args }, { root }));
  const submit = async (documents: Record<string, unknown>[]) =>
    parse(await dispatchLocalSubmitExtraction({ workspace: WS, documents }, { root }));
  const resolveArgs = async (name: string, extra: Record<string, unknown> = {}) => {
    const resolved = await resolveLocalToolArgs(name, { workspace: WS, ...extra }, root);
    if (!resolved.ok) throw new Error(resolved.error);
    if (typeof resolved.args !== "object" || resolved.args === null) throw new Error("Expected resolved arguments");
    return { ...resolved.args };
  };
  const core = async (name: string) => {
    const response = handleMcpRequest(
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: await resolveArgs(name) } },
      { complexityLimits: LOCAL_COMPLEXITY_LIMITS, localStdio: true, headless: true },
    );
    return parse(Rpc.parse(response).result);
  };
  const gaps = async () => parse(await dispatchLocalReasoningTool("taxharness_check_gaps", { workspace: WS }, root));
  const packet = async (outputDir: string) =>
    parse(await dispatchLocalFilingPacket(await resolveArgs("taxharness_filing_packet", { outputDir }), LOCAL_COMPLEXITY_LIMITS));
  const txfFile = async (outputPath: string) =>
    parse(dispatchLocalTxfWithOutputPath({ ...(await resolveArgs("taxharness_txf")), outputPath }));
  const opened = await run("open", {
    input: { taxYear: 2025, filingStatus: "single", state: "TX", roundingMode: "wholeDollar", federalDependentCredits: { dependents: [] } },
  });
  expect(opened.error).toBeUndefined();
  return { root, run, submit, core, gaps, packet, txfFile };
}

const unreadable = (batch: string, count: number) =>
  Array.from({ length: count }, (_, index) => ({ documentId: `${batch}-${index}`, pageNumber: 1, legibility: "illegible" }));
const legible = (documentId: string, box1Interest: string, legibility = "clear") => ({
  documentId,
  pageNumber: 1,
  legibility,
  taxYear: 2025,
  form1099Ints: [{ payerOrEmployerName: "Bank One", box1Interest }],
});

async function overflowing() {
  const workspace = await openWorkspace();
  let submitted = 0;
  for (const batch of ["a", "b", "c"]) {
    const body = await workspace.submit(unreadable(batch, 200));
    expect(body.error).toBeUndefined();
    submitted += body.needs_review.length;
  }
  expect(submitted).toBeGreaterThan(CAP);
  return { ...workspace, submitted };
}

describe("extraction review overflow", () => {
  it("property: stored history accounts for every finding however batches and notices interleave", () => {
    runProperty({
      name: "review conservation",
      runs: 60,
      baseSeed: 0x0f10,
      generate: (rng) => Array.from({ length: rng.int(1, 8) }, () => ({ review: rng.int(0, 2) > 0, count: rng.int(1, 420) })),
      check: (batches) => {
        let sidecar: WorkspaceSidecar = { schemaVersion: 1 };
        let findings = 0;
        let notices = 0;
        let newest = "";
        for (const [batch, { review, count }] of batches.entries()) {
          const messages = Array.from({ length: count }, (_, index) => `${review ? "finding" : "notice"} ${batch}-${index}`);
          if (review) {
            findings += count;
            newest = messages.at(-1) ?? "";
            const added = messages.map((message, index) => ({ code: "legibility", message, pathDigest: null, pageNumber: index + 1 }));
            sidecar = withExtractionReviewEntries(sidecar, added, batch + 1);
          } else {
            notices += count;
            sidecar = appendSidecarEntries(
              sidecar,
              messages.map((message) => ({ message, revision: batch + 1 })),
            );
          }
          const entries = WorkspaceSidecarSchema.parse(sidecar).ingestWarnings ?? [];
          const listed = entries.filter(({ message }) => message.startsWith("finding "));
          const folded = entries.filter(({ message }) => message.includes("older extraction review finding"));
          const foldedCount = folded.reduce((sum, { message }) => sum + Number.parseInt(message, 10), 0);
          expect(listed.length + foldedCount).toBe(findings);
          expect(folded).toHaveLength(findings > CAP ? 1 : 0);
          expect(folded.every(({ revision }) => revision === undefined)).toBe(true);
          expect(entries).toHaveLength(Math.min(CAP, findings + notices));
          if (findings > 0) expect(listed.at(-1)?.message).toBe(newest);
        }
      },
    });
  });

  it("keeps the exact limit listed and folds only the finding past it", () => {
    const finding = (index: number) => ({ code: "legibility", message: `finding ${index}`, pathDigest: null });
    const full = withExtractionReviewEntries(
      { schemaVersion: 1 },
      Array.from({ length: CAP }, (_, index) => finding(index)),
      1,
    );
    expect(full.ingestWarnings?.map(({ message }) => message)).toEqual(Array.from({ length: CAP }, (_, index) => `finding ${index}`));
    const over = withExtractionReviewEntries(full, [finding(CAP)], 2);
    expect(over.ingestWarnings?.[0]?.message).toMatch(/^2 older .*[Mm]anually compare every submitted source document/);
    expect(over.ingestWarnings?.slice(1).map(({ message }) => message)).toEqual(
      Array.from({ length: CAP - 1 }, (_, index) => `finding ${index + 2}`),
    );
  });

  it("reports the full count and blocks until confirmed, across reopen", async () => {
    const { root, run, submitted } = await overflowing();
    for (const body of [await run("status"), await run("open")]) {
      expect(body.needs_review).toHaveLength(CAP);
      expect(accountedFor(body)).toBe(submitted);
      const blocker = body.blockingReasons.find(({ code }) => code === CODE);
      expect(blocker?.message).toContain(`${submitted} extraction findings`);
      expect(body.filingReadiness).toBe("draft");
    }
    expect(readFileSync(join(root, WS, "sidecar.json"), "utf8")).not.toMatch(/"a-0"/);
    await run("confirm", { confirmWarnings: [CODE] });
    for (const body of [await run("status"), await run("open")]) {
      expect(body.needs_review).toEqual([]);
      expect(body.filingReadiness).toBe("ready");
    }
    await run("confirm", { unconfirmWarnings: [CODE] });
    expect(accountedFor(await run("status"))).toBe(submitted);
  });

  it("still blocks an earlier revision whose own finding was displaced on another branch", async () => {
    const { run, submit } = await openWorkspace();
    await submit([legible("early", "25.00", "degraded")]);
    await submit([legible("later", "40.00")]);
    for (const batch of ["a", "b", "c"]) await submit(unreadable(batch, 200));
    const undone = await run("undo");
    expect(undone.filingReadiness).toBe("draft");
    expect(undone.readiness.needsReviewCount).toBe(1);
    expect((await run("status")).needs_review.map(({ code }) => code)).toEqual(["review_overflow"]);
    const branched = await run("patch", { operations: [{ op: "set", field: "filingStatus", value: "hoh" }] });
    expect(branched.filingReadiness).toBe("draft");
    expect(branched.readiness.needsReviewCount).toBe(1);
    await run("confirm", { confirmWarnings: [CODE] });
    expect(codes((await run("status")).blockingReasons)).not.toContain(CODE);
    expect((await run("undo")).readiness.needsReviewCount).toBe(1);
    expect((await run("redo")).readiness.needsReviewCount).toBeUndefined();
  });

  it("reopens a confirmed overflow on new findings and on return edits", async () => {
    const { run, submit, submitted } = await overflowing();
    await run("confirm", { confirmWarnings: [CODE] });
    const added = await submit(unreadable("d", 1));
    const reopened = await run("status");
    expect(reopened.filingReadiness).toBe("draft");
    expect(accountedFor(reopened)).toBe(submitted + added.needs_review.length);
    await run("confirm", { confirmWarnings: [CODE] });
    expect((await run("status")).filingReadiness).toBe("ready");
    const edited = await run("patch", { operations: [{ op: "set", field: "filingStatus", value: "hoh" }] });
    expect(edited.filingReadiness).toBe("draft");
    expect(Number(edited.readiness.needsReviewCount)).toBeGreaterThan(0);
  });
});

describe("extraction review gating parity", () => {
  test.each([
    ["one finding", 1],
    ["overflowed findings", 600],
  ])(
    "%s blocks every readiness and export tool until confirmed",
    async (_label, count) => {
      const { run, submit, core, gaps, packet, txfFile } = await openWorkspace();
      await submit([legible("clean", "25.00")]);
      const readiness = async () => [
        await run("status"),
        await gaps(),
        await core("taxharness_filing_plan"),
        await core("taxharness_validate"),
        await core("taxharness_calculate"),
      ];
      for (const body of await readiness()) expect(body.filingReadiness ?? body.readinessStatus).toBe("ready");

      for (let sent = 0; sent < count; sent += 200) await submit(unreadable(`batch-${sent}`, Math.min(200, count - sent)));
      const pending = await readiness();
      for (const body of pending) {
        expect(body.filingReadiness ?? body.readinessStatus).toBe("draft");
        expect(body.blockingReasons.filter(({ code }) => code === CODE).map(({ confirmable }) => confirmable)).toEqual([true]);
        expect(body.needs_review).toEqual(pending[0]?.needs_review);
      }
      expect(pending[2]?.readyToFile).toBe(false);
      const out = tempDir();
      const txfPath = join(out, "return.txf");
      const blockedDir = join(out, "blocked");
      const refusals = [
        await packet(blockedDir),
        await core("taxharness_txf"),
        await txfFile(txfPath),
        await core("taxharness_transfer_sheet"),
      ];
      for (const refusal of refusals) {
        expect(refusal.error).toBe("Export blocked: return is not filing-ready.");
        expect(refusal.status).toBe("draft");
        expect(codes(refusal.reasons)).toEqual([CODE]);
        expect(refusal.reasons[0]?.message).toContain("taxharness_workspace_confirm");
      }
      expect(existsSync(blockedDir)).toBe(false);
      expect(existsSync(txfPath)).toBe(false);

      await run("confirm", { confirmWarnings: [CODE] });
      for (const body of await readiness()) {
        expect(body.filingReadiness ?? body.readinessStatus).toBe("ready");
        expect(body.needs_review).toEqual([]);
        expect(codes(body.blockingReasons)).not.toContain(CODE);
      }
      expect((await core("taxharness_filing_plan")).readyToFile).toBe(true);
      const readyDir = join(out, "ready");
      const exported = await packet(readyDir);
      expect(exported.error).toBeUndefined();
      expect(exported.files.length).toBeGreaterThan(0);
      expect(readdirSync(readyDir)).toHaveLength(exported.files.length);
      expect((await core("taxharness_txf")).txf).toContain("V042");
      expect((await txfFile(txfPath)).error).toBeUndefined();
      expect(existsSync(txfPath)).toBe(true);
      expect((await core("taxharness_transfer_sheet")).error).toBeUndefined();
    },
    60_000,
  );
});
