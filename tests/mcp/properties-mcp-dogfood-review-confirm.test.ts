import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { handleMcpRequest } from "../../src/mcp/core/server.js";
import { dispatchLocalIngestFiles } from "../../src/mcp/ingest/tool.js";
import { dispatchLocalReasoningTool } from "../../src/mcp/reasoning/reasoning.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { WORKSPACE_TOOLS } from "../../src/mcp/workspace/defs.js";
import { dispatchWorkspaceTool, resolveLocalToolArgs } from "../../src/mcp/workspace/tools.js";
import { runProperty } from "../helpers/property-harness.js";

const CODE = "EXTRACTION_NEEDS_REVIEW";
const WS = "review";
const dirs: string[] = [];

const Coded = z.looseObject({ code: z.string(), message: z.string(), confirmable: z.boolean().optional() });
const Review = z.looseObject({
  code: z.string(),
  message: z.string(),
  pathDigest: z.string().nullable(),
  pageNumber: z.number().optional(),
  revision: z.number().optional(),
  documentId: z.string().optional(),
});
const Body = z.looseObject({
  error: z.string().optional(),
  revision: z.number().optional(),
  filingReadiness: z.string().optional(),
  readinessStatus: z.string().optional(),
  readyToFile: z.boolean().optional(),
  needs_review: z.array(Review).default([]),
  readiness: z.looseObject({ needsReviewCount: z.number().optional(), blockingReasonCount: z.number().optional() }).default({}),
  blockingReasons: z.array(Coded).default([]),
  warnings: z.array(Coded).default([]),
  reviewQueue: z.array(Coded.extend({ category: z.string() })).default([]),
  confirmedWarnings: z.array(Coded).default([]),
  activeConfirmableWarnings: z.array(z.string()).optional(),
  reviewedWarnings: z.array(z.string()).optional(),
});

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const codes = (items: readonly { code: string }[]) => items.map(({ code }) => code);
const parse = (result: { content: Array<{ text: string }> }) => Body.parse(JSON.parse(result.content[0]?.text ?? "{}"));

async function openWorkspace(input: Record<string, unknown> = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-review-")));
  dirs.push(root);
  const run = async (tool: string, args: Record<string, unknown> = {}) =>
    parse(await dispatchWorkspaceTool(`taxharness_workspace_${tool}`, { workspace: WS, ...args }, { root }));
  const submit = async (documents: Record<string, unknown>[]) =>
    parse(await dispatchLocalSubmitExtraction({ workspace: WS, documents }, { root }));
  const gaps = async () => parse(await dispatchLocalReasoningTool("taxharness_check_gaps", { workspace: WS }, root));
  const plan = async () => {
    const resolved = await resolveLocalToolArgs("taxharness_filing_plan", { workspace: WS }, root);
    if (!resolved.ok) throw new Error(resolved.error);
    const response = handleMcpRequest({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "taxharness_filing_plan", arguments: resolved.args },
    });
    return Body.parse(z.object({ result: z.object({ structuredContent: z.unknown() }) }).parse(response).result.structuredContent);
  };
  const opened = await run("open", {
    input: {
      taxYear: 2025,
      filingStatus: "single",
      state: "TX",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      ...input,
    },
  });
  expect(opened.error).toBeUndefined();
  return { root, run, submit, gaps, plan };
}

const page = (documentId: string, pageNumber: number, legibility: string, box1Interest = "25.00") => ({
  documentId,
  pageNumber,
  legibility,
  taxYear: 2025,
  form1099Ints: [{ payerOrEmployerName: "Bank One", box1Interest }],
});

describe("persisted extraction review", () => {
  it("property: every unclear page stays visible and blocks readiness until confirmed", async () => {
    const cases: string[][] = [];
    runProperty({
      name: "legibility mixes",
      runs: 12,
      baseSeed: 0xd06f00d,
      generate: (rng) =>
        Array.from({ length: rng.int(1, 5) }, () => (rng.int(0, 1) === 0 ? "clear" : rng.int(0, 1) ? "degraded" : "illegible")),
      check: (mix) => {
        cases.push(mix);
      },
    });
    cases.push(["degraded"], ["clear"]);
    for (const mix of cases) {
      const { run, submit, gaps, plan } = await openWorkspace();
      const submitted = await submit(mix.map((legibility, index) => page(`doc-${index}`, index + 1, legibility, `${index + 20}.00`)));
      expect(submitted.error).toBeUndefined();
      const unclear = mix.flatMap((legibility, index) => (legibility === "clear" ? [] : [index + 1]));
      const [status, queue, filing] = [await run("status"), await gaps(), await plan()];
      expect(submitted.needs_review.map((item) => item.documentId)).toEqual(unclear.map((number) => `doc-${number - 1}`));
      for (const body of [status, queue, filing]) {
        expect(body.needs_review.map(({ code, pageNumber }) => [code, pageNumber])).toEqual(
          unclear.map((number) => ["legibility", number]),
        );
        expect(body.needs_review.map(({ pathDigest }) => pathDigest)).toEqual(submitted.needs_review.map(({ pathDigest }) => pathDigest));
        expect(codes(body.blockingReasons).includes(CODE)).toBe(unclear.length > 0);
        expect(body.filingReadiness ?? body.readinessStatus).toBe(unclear.length > 0 ? "draft" : "ready");
      }
      expect(filing.readyToFile).toBe(unclear.length === 0);
      expect(queue.reviewQueue.filter(({ code }) => code === CODE).map(({ category, confirmable }) => [category, confirmable])).toEqual(
        unclear.length > 0 ? [["blocking", true]] : [],
      );
      if (unclear.length === 0) continue;

      const confirmed = await run("confirm", { confirmWarnings: [CODE] });
      expect(confirmed.reviewedWarnings).toContain(CODE);
      expect(confirmed.activeConfirmableWarnings).not.toContain(CODE);
      for (const body of [await run("status"), await gaps(), await plan()]) {
        expect(body.needs_review).toEqual([]);
        expect(body.filingReadiness ?? body.readinessStatus).toBe("ready");
      }
      expect(codes((await gaps()).confirmedWarnings)).toContain(CODE);

      await run("confirm", { unconfirmWarnings: [CODE] });
      expect((await run("status")).needs_review).toHaveLength(unclear.length);
    }
  });

  it("follows undo, redo and branches, and reopens only for new findings", async () => {
    const { run, submit } = await openWorkspace();
    const pending = async () => (await run("status")).needs_review.map(({ pageNumber }) => pageNumber);
    await submit([page("a", 1, "degraded")]);
    expect((await run("undo")).readiness.needsReviewCount).toBeUndefined();
    expect(await pending()).toEqual([]);
    const redone = await run("redo");
    expect(redone.filingReadiness).toBe("draft");
    expect(redone.readiness.needsReviewCount).toBe(1);
    expect(await pending()).toEqual([1]);

    await run("confirm", { confirmWarnings: [CODE] });
    const replayed = await submit([page("a", 1, "degraded")]);
    expect(replayed.error).toBeUndefined();
    expect(await pending()).toEqual([]);
    await submit([page("a", 2, "degraded")]);
    expect(await pending()).toEqual([1, 2]);

    const patched = await run("patch", { operations: [{ op: "set", field: "filingStatus", value: "hoh" }] });
    expect(patched.filingReadiness).toBe("draft");
    expect(patched.readiness.needsReviewCount).toBe(2);
    await run("undo", { steps: 100 });
    await run("patch", { operations: [{ op: "set", field: "filingStatus", value: "mfs" }] });
    expect(await pending()).toEqual([]);
  });

  it("keeps findings from submissions that change no return data, without storing names", async () => {
    const { root, run, submit } = await openWorkspace();
    const { revision } = await submit([page("clean", 1, "clear")]);
    const submitted = await submit([
      { sourcePath: "/home/jane-private/w2.png", documentId: "jane 123-45-6789", pageNumber: 4, legibility: "illegible" },
    ]);
    expect(submitted.revision).toBe(revision);
    expect(submitted.needs_review[0]?.documentId).toContain("jane");
    expect(JSON.stringify(submitted)).not.toContain("123-45-6789");
    expect((await run("status")).needs_review).toEqual([
      expect.objectContaining({ code: "legibility", pageNumber: 4, revision, pathDigest: submitted.needs_review[0]?.pathDigest }),
    ]);
    expect(readFileSync(join(root, WS, "sidecar.json"), "utf8")).not.toMatch(/jane|w2\.png|123-45/);
  });

  it("keeps extraction findings when later file warnings fill the shared history", async () => {
    const { root, run, submit } = await openWorkspace();
    await submit([page("a", 1, "degraded")]);
    const path = join(root, WS, "sidecar.json");
    const sidecar = z.looseObject({ ingestWarnings: z.array(z.unknown()) }).parse(JSON.parse(readFileSync(path, "utf8")));
    const filler = Array.from({ length: 499 }, () => ({ message: "Skipped file.", revision: 1 }));
    writeFileSync(path, JSON.stringify({ ...sidecar, ingestWarnings: [...sidecar.ingestWarnings, ...filler] }));
    const image = join(root, "scan.png");
    writeFileSync(image, "x");
    await dispatchLocalIngestFiles({ paths: [image], workspace: WS }, { root });
    const stored = z.object({ ingestWarnings: z.array(z.unknown()) }).parse(JSON.parse(readFileSync(path, "utf8")));
    expect(stored.ingestWarnings).toHaveLength(500);
    expect((await run("status")).needs_review).toHaveLength(1);
  });
});

describe("confirmable warning metadata", () => {
  const HSA = "FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED";
  const input = { form1099SAs: [{ owner: "primary", box1GrossDistributionCents: 150_000 }] };

  it("flags every warning and names the confirmable ones when a code is refused", async () => {
    const { run, gaps, plan, submit } = await openWorkspace(input);
    await submit([page("a", 1, "degraded")]);
    const [status, filing, queue] = [await run("status"), await plan(), await gaps()];
    for (const warnings of [status.warnings, filing.warnings, queue.reviewQueue.filter(({ category }) => category !== "manual")]) {
      expect(warnings.length).toBeGreaterThan(0);
      for (const warning of warnings) expect(warning.confirmable, warning.code).toBeTypeOf("boolean");
      expect(warnings.find(({ code }) => code === HSA)?.confirmable).toBe(true);
    }

    const refused = await run("confirm", { confirmWarnings: ["FORM_2210_ANNUAL_TOTALS_ONLY"] });
    expect(refused.error).toContain("cannot be confirmed via confirmWarnings");
    expect(refused.error).toContain(HSA);
    expect(refused.activeConfirmableWarnings).toEqual([CODE, HSA].sort());

    const partial = await run("confirm", { confirmWarnings: [CODE] });
    expect(partial.activeConfirmableWarnings).toEqual([HSA]);
    const unknown = await run("confirm", { confirmWarnings: ["NOT_REAL"] });
    expect(unknown.error).not.toContain("NOT_REAL");
    expect(unknown.activeConfirmableWarnings).toEqual([HSA]);
  });

  it("publishes the shapes confirm accepts", () => {
    const confirm = WORKSPACE_TOOLS.find(({ name }) => name === "taxharness_workspace_confirm");
    expect(confirm?.inputSchema.properties).toMatchObject({
      confirmW2Owners: {
        items: {
          properties: { id: { type: "string" }, index: { type: "integer" }, owner: { enum: ["primary", "spouse"] } },
          required: ["owner"],
          oneOf: [{ required: ["id"] }, { required: ["index"] }],
        },
      },
      confirmCarryoverLedger: { required: ["sourceYear", "entryCount"] },
      filingProgress: { additionalProperties: { enum: ["unknown", "pending", "rejected", "accepted"] } },
    });
  });
});
