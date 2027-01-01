import { spawn } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { handleMcpRequest } from "../../src/mcp/core/server.js";
import { reconcileWorkspaceSidecarUnlocked } from "../../src/mcp/workspace/sidecar.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { withFileLock } from "../../src/workspace/lock.js";
import { DEFAULT_MAX_REVISIONS, selectRetainedRevisions } from "../../src/workspace/retention.js";
import { initWorkspace, readRevision } from "../../src/workspace/revisions.js";
import { listRevisionNumbers, resolveWorkspaceRef } from "../../src/workspace/store.js";
import { mergeInputs } from "../../src/workspace/three-way-merge.js";
import { MCP_LOCAL_SERVER } from "../helpers/mcp-server.js";

const roots: string[] = [];
const NOW = () => "2026-01-01T00:00:00.000Z";
function tempRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-workspace-")));
  roots.push(root);
  return root;
}
afterEach(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots.length = 0;
});
function payloadOf(result: McpToolCallResult): Record<string, unknown> {
  return JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown>;
}
async function call(root: string, name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const result = await dispatchWorkspaceTool(name, args, { root, now: NOW });
  const payload = payloadOf(result);
  expect(result.isError, JSON.stringify(payload)).toBeUndefined();
  return payload;
}
async function callError(root: string, name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const result = await dispatchWorkspaceTool(name, args, { root, now: NOW });
  expect(result.isError).toBe(true);
  return payloadOf(result);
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
function oracleRefund(input: unknown): { federal: number; agi: number } {
  const result = calculateReturn(TaxReturnInputSchema.parse(input));
  return { federal: result.federal.refundOrOwedCents, agi: result.federal.agiCents };
}

const BASE = { taxYear: 2025, filingStatus: "single", state: "NC", roundingMode: "wholeDollar" };
const cents = fc.integer({ min: 0, max: 40_000_000 });
const w2Record = (id: string) =>
  fc
    .record({ wages: cents, withheld: fc.integer({ min: 0, max: 5_000_000 }) })
    .map(({ wages, withheld }) => ({
      id,
      owner: "primary",
      employer: `Employer ${id}`,
      box1WagesCents: wages,
      box2FedWithheldCents: Math.min(withheld, wages),
    }));
const intRecord = (id: string) => cents.map((interest) => ({ id, payer: `Bank ${id}`, box1InterestCents: interest }));

const validPatch = fc.oneof(
  w2Record("w2-new").map((record) => [{ op: "add", collection: "w2s", record }]),
  intRecord("int-new").map((record) => [{ op: "add", collection: "form1099Ints", record }]),
  cents.map((wages) => [{ op: "update", collection: "w2s", id: "w2-base", changes: { box1WagesCents: wages, box2FedWithheldCents: 0 } }]),
  fc.constant([{ op: "remove", collection: "w2s", id: "w2-base" }]),
  fc.constantFrom("single", "mfj", "hoh", "mfs").map((value) => [{ op: "set", field: "filingStatus", value }]),
  fc.constant([{ op: "set", field: "federalDependentCredits", value: { dependents: [] } }]),
  fc.integer({ min: -5_000_000, max: 5_000_000 }).map((value) => [{ op: "set", field: "scheduleCNetProfitCents", value }]),
);

const invalidOp = fc.constantFrom(
  { op: "add", collection: "form1099Ints", record: { id: "int-bad", payer: "Bad Bank", box1InterestCents: "1,000" } },
  { op: "update", collection: "w2s", id: "missing", changes: { box1WagesCents: 1 } },
  { op: "add", collection: "w2s", record: { id: "w2-base", owner: "primary", employer: "Dup", box1WagesCents: 1 } },
  { op: "add", collection: "w2s", record: { id: "w2-x", owner: "primary", employer: "X", box1WagesCents: 1, boxNinetyNine: 5 } },
  { op: "set", field: "taxYear", value: 1999 },
  { op: "set", field: "w2s", value: "not-an-array" },
  { op: "remove", collection: "w2s", index: 99 },
  { op: "explode", collection: "w2s" },
);

async function seeded(root: string, wages: number, withheld: number): Promise<void> {
  const input = {
    ...BASE,
    w2s: [{ id: "w2-base", owner: "primary", employer: "Base Co", box1WagesCents: wages, box2FedWithheldCents: withheld }],
  };
  await call(root, "taxharness_workspace_open", { workspace: "ws", input });
}

describe("Ledger workspace patch/undo invertibility", () => {
  it("restores byte-identical input and cent-identical totals after patch then undo, and redo re-applies the patch", async () => {
    await fc.assert(
      fc.asyncProperty(cents, fc.integer({ min: 0, max: 2_000_000 }), validPatch, async (wages, withheld, operations) => {
        const root = tempRoot();
        await seeded(root, wages, Math.min(withheld, wages));
        const before = await call(root, "taxharness_workspace_status", { workspace: "ws", includeInput: true });
        const patched = await call(root, "taxharness_workspace_patch", { workspace: "ws", operations });
        const patchedStatus = await call(root, "taxharness_workspace_status", { workspace: "ws", includeInput: true });
        if (patched.revision === before.revision) {
          expect(patched).toMatchObject({ applied: 0, delta: null, canUndo: false, canRedo: false });
          expect(patchedStatus).toEqual(before);
          return;
        }
        const undone = await call(root, "taxharness_workspace_undo", { workspace: "ws" });
        const after = await call(root, "taxharness_workspace_status", { workspace: "ws", includeInput: true });
        expect(JSON.stringify(after.input)).toBe(JSON.stringify(before.input));
        expect(after.totals).toEqual(before.totals);
        expect(oracleRefund(after.input)).toEqual(oracleRefund(before.input));
        expect(after.revision).toBe(1);
        expect(after.canRedo).toBe(true);
        const forward = (patched.delta as { refundOrOwedDeltaCents: number }).refundOrOwedDeltaCents;
        const backward = (undone.delta as { refundOrOwedDeltaCents: number }).refundOrOwedDeltaCents;
        expect(backward + forward).toBe(0);
        await call(root, "taxharness_workspace_redo", { workspace: "ws" });
        const redone = await call(root, "taxharness_workspace_status", { workspace: "ws", includeInput: true });
        expect(JSON.stringify(redone.input)).toBe(JSON.stringify(patchedStatus.input));
        expect(redone.totals).toEqual(patchedStatus.totals);
      }),
      { numRuns: 25 },
    );
  });

  it("matches the patch delta to an independent before/after engine run", async () => {
    await fc.assert(
      fc.asyncProperty(cents, validPatch, async (wages, operations) => {
        const root = tempRoot();
        await seeded(root, wages, 0);
        const before = await call(root, "taxharness_workspace_status", { workspace: "ws", includeInput: true });
        const patched = await call(root, "taxharness_workspace_patch", { workspace: "ws", operations });
        const after = await call(root, "taxharness_workspace_status", { workspace: "ws", includeInput: true });
        const a = oracleRefund(before.input);
        const b = oracleRefund(after.input);
        const delta = patched.delta as { federal: Array<{ field: string; deltaCents: number }> } | null;
        const agi = delta?.federal.find((change) => change.field === "agiCents")?.deltaCents ?? 0;
        const refund = delta?.federal.find((change) => change.field === "refundOrOwedCents")?.deltaCents ?? 0;
        expect(agi).toBe(b.agi - a.agi);
        expect(refund).toBe(b.federal - a.federal);
      }),
      { numRuns: 25 },
    );
  });

  it("never reuses revision numbers: a patch after undo appends and clears redo", async () => {
    const root = tempRoot();
    await seeded(root, 5_000_000, 0);
    await call(root, "taxharness_workspace_patch", { workspace: "ws", operations: [{ op: "set", field: "filingStatus", value: "hoh" }] });
    await call(root, "taxharness_workspace_undo", { workspace: "ws" });
    const branch = await call(root, "taxharness_workspace_patch", {
      workspace: "ws",
      operations: [{ op: "set", field: "filingStatus", value: "mfj" }],
    });
    expect(branch.revision).toBe(3);
    expect(branch.canRedo).toBe(false);
    expect(readdirSync(join(root, "ws", "revisions")).sort()).toEqual(["000001.json", "000002.json", "000003.json"]);
    expect(await callError(root, "taxharness_workspace_redo", { workspace: "ws" })).toMatchObject({ error: "Nothing to redo." });
    const status = await call(root, "taxharness_workspace_status", { workspace: "ws" });
    expect((status.history as Array<{ revision: number }>).map((entry) => entry.revision)).toEqual([3, 1]);
    await call(root, "taxharness_workspace_undo", { workspace: "ws" });
    expect(await callError(root, "taxharness_workspace_undo", { workspace: "ws" })).toMatchObject({ error: "Nothing to undo." });
  });
});
describe("Ledger workspace atomic rollback", () => {
  it("leaves every workspace byte unchanged when any operation in a patch is invalid", async () => {
    await fc.assert(
      fc.asyncProperty(validPatch, invalidOp, fc.boolean(), async (prefix, bad, badFirst) => {
        const root = tempRoot();
        await seeded(root, 6_000_000, 100_000);
        const tree = snapshotTree(join(root, "ws"));
        const operations = badFirst ? [bad, ...prefix] : [...prefix, bad];
        const rejected = await callError(root, "taxharness_workspace_patch", { workspace: "ws", operations });
        expect(rejected.revision).toBe(1);
        expect(snapshotTree(join(root, "ws"))).toEqual(tree);
      }),
      { numRuns: 40 },
    );
  }, 20_000);
  it("rejects a stale expectedRevision without writing", async () => {
    const root = tempRoot();
    await seeded(root, 1_000_000, 0);
    const tree = snapshotTree(join(root, "ws"));
    const stale = await callError(root, "taxharness_workspace_patch", {
      workspace: "ws",
      expectedRevision: 7,
      operations: [{ op: "set", field: "filingStatus", value: "hoh" }],
    });
    expect(stale.revision).toBe(1);
    expect(snapshotTree(join(root, "ws"))).toEqual(tree);
  });
});
describe("Ledger workspace storage boundary", () => {
  it("writes only 0o600 files inside 0o700 directories and leaves no temp files", async () => {
    const root = tempRoot();
    await seeded(root, 7_000_000, 0);
    await call(root, "taxharness_workspace_patch", { workspace: "ws", operations: [{ op: "set", field: "filingStatus", value: "hoh" }] });
    await call(root, "taxharness_workspace_undo", { workspace: "ws" });
    const check = (dir: string) => {
      expect(statSync(dir).mode & 0o777).toBe(0o700);
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        expect(entry.name.startsWith(".tmp-")).toBe(false);
        const path = join(dir, entry.name);
        if (entry.isDirectory()) check(path);
        else expect(statSync(path).mode & 0o777).toBe(0o600);
      }
    };
    check(join(root, "ws"));
  });
  it("rejects relative, traversal, symlinked, malformed and foreign workspace locations", async () => {
    const root = tempRoot();
    const target = join(root, "real");
    mkdirSync(target);
    symlinkSync(target, join(root, "link"));
    mkdirSync(join(root, "foreign"));
    writeFileSync(join(root, "foreign", "notes.txt"), "x");
    for (const workspace of ["relative/dir", "../escape", `${root}/../x`, join(root, "link", "ws"), "bad id!", "", join(root, "foreign")]) {
      await callError(root, "taxharness_workspace_open", { workspace, taxYear: 2025 });
    }
    expect(readdirSync(target)).toEqual([]);
    expect(readFileSync(join(root, "foreign", "notes.txt"), "utf8")).toBe("x");
  });
  it("creates a blank return only from taxYear, filingStatus and state together", async () => {
    const root = tempRoot();
    await callError(root, "taxharness_workspace_open", { workspace: "blank", taxYear: 2025 });
    await callError(root, "taxharness_workspace_open", { workspace: "blank", taxYear: 2025, filingStatus: "single" });
    await call(root, "taxharness_workspace_open", { workspace: "blank", taxYear: 2025, filingStatus: "single", state: "TX" });
    const status = await call(root, "taxharness_workspace_status", { workspace: "blank", includeInput: true });
    expect(status.input).toMatchObject({ taxYear: 2025, filingStatus: "single", state: "TX" });
    expect(status.input).not.toHaveProperty("federalDependentCredits");
    expect(status.blockingReasons).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: "DEPENDENT_CREDIT_DEPENDENT_ROSTER" })]),
    );
    expect(status.blockingReasons).not.toEqual(expect.arrayContaining([expect.objectContaining({ code: "CENTS_ESTIMATE" })]));
  });
  it("opens a workspace inside an existing empty folder without touching its parent", async () => {
    const root = tempRoot();
    const target = join(root, "chosen");
    mkdirSync(target);
    await call(root, "taxharness_workspace_open", { workspace: target, input: BASE });
    expect(readdirSync(root)).toEqual(["chosen"]);
    expect(readdirSync(target).sort()).toEqual(["head.json", "revisions", "workspace.json"]);
    expect(statSync(target).mode & 0o777).toBe(0o700);
    expect((await call(root, "taxharness_workspace_status", { workspace: target })).revision).toBe(1);
  });
  it("works under a symlinked workspace root and never lets an update duplicate an id", async () => {
    const real = tempRoot();
    const linkParent = tempRoot();
    symlinkSync(real, join(linkParent, "root"));
    const root = join(linkParent, "root", "nested");
    const w2 = (id: string) => ({ id, owner: "primary", employer: id, box1WagesCents: 100_000, box2FedWithheldCents: 0 });
    await call(root, "taxharness_workspace_open", { workspace: "ws", input: { ...BASE, w2s: [w2("a"), w2("b")] } });
    expect(readdirSync(join(real, "nested"))).toEqual(["ws"]);
    for (const operation of [
      { op: "update", collection: "w2s", index: 1, changes: { id: "a" } },
      { op: "update", collection: "w2s", id: "b", changes: { id: "a" } },
    ]) {
      await callError(root, "taxharness_workspace_patch", { workspace: "ws", operations: [operation] });
    }
    expect((await call(root, "taxharness_workspace_status", { workspace: "ws" })).revision).toBe(1);
  });
  it("refuses to overwrite an existing workspace on open and reports not-found for unknown ids", async () => {
    const root = tempRoot();
    await seeded(root, 1_000, 0);
    const tree = snapshotTree(join(root, "ws"));
    await callError(root, "taxharness_workspace_open", { workspace: "ws", taxYear: 2025, filingStatus: "single", state: "TX" });
    expect(snapshotTree(join(root, "ws"))).toEqual(tree);
    expect((await call(root, "taxharness_workspace_open", { workspace: "ws" })).created).toBe(false);
    await callError(root, "taxharness_workspace_status", { workspace: "nope" });
  });
});
function runStdio(lines: readonly string[], env: Record<string, string>): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn("bun", [MCP_LOCAL_SERVER, "--tool-mode=full"], {
      cwd: process.cwd(),
      env: { ...process.env, ...env },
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
    child.on("close", () => resolvePromise({ stdout, stderr }));
    child.stdin.write(`${lines.join("\n")}\n`);
    child.stdin.end();
  });
}
describe("Ledger workspace over stdio", () => {
  it("advertises and serves the workspace guide in one stdio process", async () => {
    const uri = "taxharness://guides/workspace";
    expect(handleMcpRequest({ jsonrpc: "2.0", id: 3, method: "resources/read", params: { uri } })).toMatchObject({
      error: { message: "Resource not found." },
    });
    const resource = { uri, mimeType: "text/markdown" };
    const { stdout, stderr } = await runStdio(
      [
        { id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } },
        { id: 2, method: "resources/list" },
        { id: 3, method: "resources/read", params: { uri } },
      ].map((msg) => JSON.stringify({ jsonrpc: "2.0", ...msg })),
      { TAXHARNESS_WORKSPACE_DIR: tempRoot() },
    );
    expect(stderr).toBe("");
    const responses = stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(responses).toMatchObject([
      { id: 1, result: { instructions: expect.stringContaining(uri) } },
      { id: 2, result: { resources: expect.arrayContaining([expect.objectContaining(resource)]) } },
      { id: 3, result: { contents: [{ ...resource, text: expect.stringContaining("expectedRevision") }] } },
    ]);
  });
  it("lists workspace tools, lets existing tools read a workspace, and writes nothing private outside tool responses", async () => {
    const root = tempRoot();
    const secret = "Zylpha Quindle Payroll";
    const intent = "Synthetic note not stored in revision history";
    const request = (id: number, name: string, args: unknown) =>
      JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
    const input = {
      ...BASE,
      w2s: [{ id: "w2-1", owner: "primary", employer: secret, box1WagesCents: 8_000_000, box2FedWithheldCents: 900_000 }],
    };
    const { stdout, stderr } = await runStdio(
      [
        JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
        request(2, "taxharness_workspace_open", { workspace: "household", input }),
        request(3, "taxharness_calculate", { workspace: "household" }),
        request(4, "taxharness_workspace_patch", {
          workspace: "household",
          intent,
          operations: [{ op: "remove", collection: "w2s", id: "w2-1" }],
        }),
      ],
      { TAXHARNESS_WORKSPACE_DIR: root },
    );
    expect(stderr).toBe("");
    const responses = stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { id: number; result: Record<string, unknown> });
    expect(responses.map((response) => response.id)).toEqual([1, 2, 3, 4]);
    const names = (responses[0]!.result.tools as Array<{ name: string; inputSchema: { properties: Record<string, unknown> } }>).map(
      (tool) => tool.name,
    );
    expect(names).toEqual(
      expect.arrayContaining([
        "taxharness_workspace_open",
        "taxharness_workspace_patch",
        "taxharness_workspace_undo",
        "taxharness_workspace_status",
      ]),
    );
    const calculate = (responses[2]!.result as { structuredContent: { federal: { refundOrOwedCents: number } } }).structuredContent;
    expect(calculate.federal.refundOrOwedCents).toBe(oracleRefund(input).federal);
    expect(stdout.split("\n").filter((line) => line.length > 0 && !line.startsWith('{"jsonrpc":"2.0"'))).toEqual([]);
    const tree = snapshotTree(join(root, "household"));
    expect(tree["revisions/000001.json"]).toContain(secret);
    expect(Object.keys(tree)).toContain("revisions/000002.json");
    expect(JSON.stringify(tree)).not.toContain(intent);
    expect(stdout).not.toContain(intent);
  });
});

describe("Workspace patch preserves draft history", () => {
  it("rejects duplicate collection IDs on workspace open without writing any files", async () => {
    const root = tempRoot();
    const first = { id: "dup-w2", owner: "primary", employer: "First", box1WagesCents: 800_000, box2FedWithheldCents: 0 };
    const second = { ...first, employer: "Second", box1WagesCents: 900_000 };
    const rejectedW2 = await callError(root, "taxharness_workspace_open", {
      workspace: "dup-ws",
      input: { ...BASE, w2s: [first, second] },
    });
    expect(rejectedW2.issues).toEqual([{ path: "w2s.1.id", message: expect.stringContaining('Duplicate id "[redacted]"') }]);
    expect(readdirSync(root)).toEqual([]);
    const studentA = { id: "stu-1", creditType: "aotc", qualifiedExpensesCents: 200_000 };
    const studentB = { id: "stu-1", creditType: "llc", qualifiedExpensesCents: 150_000 };
    const rejectedNested = await callError(root, "taxharness_workspace_open", {
      workspace: "dup-nested",
      input: { ...BASE, form8863: { students: [studentA, studentB] } },
    });
    expect(rejectedNested.issues).toEqual([{ path: "form8863.students.1.id", message: expect.stringContaining('"[redacted]"') }]);
    expect(readdirSync(root)).toEqual([]);
  });
  it("rejects ambiguous ID updates and removals on legacy duplicate-ID workspaces, and allows index recovery", async () => {
    const root = tempRoot();
    const workspace = "ws";
    const first = { id: "shared", owner: "primary", employer: "First", box1WagesCents: 800_000, box2FedWithheldCents: 0 };
    const second = { ...first, employer: "Second", box1WagesCents: 900_000 };
    const ref = resolveWorkspaceRef(workspace, root);
    if (!ref.ok) throw new Error(ref.error);
    initWorkspace(ref.value, { ...BASE, w2s: [first, second] }, NOW());
    const before = snapshotTree(join(root, workspace));
    for (const operation of [
      { op: "update", collection: "w2s", id: "shared", changes: { box1WagesCents: 100 } },
      { op: "remove", collection: "w2s", id: "shared" },
    ]) {
      const rejected = await callError(root, "taxharness_workspace_patch", { workspace, operations: [operation] });
      expect(rejected.issues).toEqual([{ path: "operations.0", message: expect.stringContaining("Multiple records share that id") }]);
      expect(snapshotTree(join(root, workspace))).toEqual(before);
    }
    const renamed = await call(root, "taxharness_workspace_patch", {
      workspace,
      operations: [{ op: "update", collection: "w2s", index: 1, changes: { id: "w2-second" } }],
    });
    expect(renamed.revision).toBe(2);
    const uniqueIndexRejected = await callError(root, "taxharness_workspace_patch", {
      workspace,
      operations: [{ op: "update", collection: "w2s", index: 1, changes: { box1WagesCents: 950_000 } }],
    });
    expect(uniqueIndexRejected.issues).toEqual([{ path: "operations.0", message: expect.stringContaining("select it by id") }]);
    const updatedById = await call(root, "taxharness_workspace_patch", {
      workspace,
      operations: [{ op: "update", collection: "w2s", id: "w2-second", changes: { box1WagesCents: 950_000 } }],
    });
    expect(updatedById.revision).toBe(3);
    const status = await call(root, "taxharness_workspace_status", { workspace, includeInput: true });
    const baseInput = status.input as Record<string, unknown>;
    const ours = { ...baseInput, w2s: [first, { ...second, id: "w2-second", box1WagesCents: 960_000 }] };
    const theirs = {
      ...baseInput,
      w2s: [
        { ...first, box1WagesCents: 810_000 },
        { ...second, id: "w2-second", box1WagesCents: 950_000 },
      ],
    };
    const merged = mergeInputs(baseInput, ours, theirs);
    expect(merged.ok).toBe(true);
    const removeRef = resolveWorkspaceRef("ws-remove", root);
    if (!removeRef.ok) throw new Error(removeRef.error);
    initWorkspace(removeRef.value, { ...BASE, w2s: [first, second] }, NOW());
    const removed = await call(root, "taxharness_workspace_patch", {
      workspace: "ws-remove",
      operations: [{ op: "remove", collection: "w2s", index: 1 }],
    });
    expect(removed.revision).toBe(2);
  });
  it("prunes revisions beyond the retention cap while preserving undo, redo, and active head chain", async () => {
    const root = tempRoot();
    await seeded(root, 1_000_000, 0);
    const total = DEFAULT_MAX_REVISIONS + 5;
    for (let i = 2; i <= total; i += 1) {
      await call(root, "taxharness_workspace_patch", {
        workspace: "ws",
        operations: [{ op: "update", collection: "w2s", id: "w2-base", changes: { box1WagesCents: 1_000_000 + i } }],
      });
    }
    const ref = resolveWorkspaceRef("ws", root);
    if (!ref.ok) throw new Error(ref.error);
    const retained = listRevisionNumbers(ref.value);
    expect(retained).toHaveLength(DEFAULT_MAX_REVISIONS);
    expect(retained[0]).toBe(6);
    expect(retained.at(-1)).toBe(total);
    const undone = await call(root, "taxharness_workspace_undo", { workspace: "ws", steps: 100 });
    expect(undone.revision).toBe(total - 100);
    expect(undone.canRedo).toBe(true);
    const redone = await call(root, "taxharness_workspace_redo", { workspace: "ws", steps: 100 });
    expect(redone.revision).toBe(total);
    await call(root, "taxharness_workspace_undo", { workspace: "ws", steps: 100 });
    const oldest = await call(root, "taxharness_workspace_undo", { workspace: "ws", steps: 100 });
    expect(oldest.revision).toBe(retained[0]);
    expect(oldest.canUndo).toBe(false);
    expect(await callError(root, "taxharness_workspace_undo", { workspace: "ws" })).toMatchObject({ error: "Nothing to undo." });
    const parents = new Map<number, number | null>(Array.from({ length: 6 }, (_, i) => [i + 1, i === 0 ? null : i]));
    const keptWithRedo = selectRetainedRevisions({ head: 4, redo: [6, 5] }, (rev) => parents.get(rev) ?? null, 3);
    expect([...keptWithRedo].sort((a, b) => a - b)).toEqual([2, 3, 4, 5, 6]);
  }, 20_000);
  it("preserves redo after a successful patch with no net change", async () => {
    const root = tempRoot();
    const workspace = "ws";
    await seeded(root, 800_000, 0);
    const setStatus = (value: string) => [{ op: "set", field: "filingStatus", value }];
    await call(root, "taxharness_workspace_patch", { workspace, operations: setStatus("mfj") });
    await call(root, "taxharness_workspace_undo", { workspace });
    const before = snapshotTree(join(root, workspace));
    const result = await call(root, "taxharness_workspace_patch", { workspace, operations: setStatus("single") });
    expect(result).toMatchObject({ applied: 0, changes: [], delta: null, revision: 1, canRedo: true });
    expect(result.input).toBeUndefined();
    expect(snapshotTree(join(root, workspace))).toEqual(before);
    const redone = await call(root, "taxharness_workspace_redo", { workspace });
    expect(redone.revision).toBe(2);
  });
});

describe("Workspace lock recovery and metadata diagnostics", () => {
  it("never steals a live local lock solely because of its timestamp", () => {
    const lock = join(tempRoot(), ".lock");
    withFileLock(lock, () => {
      utimesSync(lock, 1, 1);
      expect(() => withFileLock(lock, () => "stolen")).toThrow("Workspace is busy.");
    });
  });
  it("recovers from 0-byte lock, stale .lock.break, and brief live-lock contention", async () => {
    const root = tempRoot();
    const lock = join(root, ".lock");
    const staleAt = new Date(Date.now() - 3_000);
    writeFileSync(lock, "");
    utimesSync(lock, staleAt, staleAt);
    expect(withFileLock(lock, () => "recovered")).toBe("recovered");

    writeFileSync(lock, "");
    writeFileSync(`${lock}.break`, "");
    utimesSync(lock, staleAt, staleAt);
    utimesSync(`${lock}.break`, staleAt, staleAt);
    expect(withFileLock(lock, () => "retried")).toBe("retried");

    const script = `import { writeFileSync, unlinkSync } from "node:fs"; const p = process.argv[1]; writeFileSync(p, process.argv[2]); console.log("READY"); setTimeout(() => { unlinkSync(p); }, 40);`;
    const lockBody = `${(await import("node:os")).hostname().replace(/\s/g, "_").slice(0, 64) || "unknown-host"} ${process.pid} ${Math.round(Date.now() / 1000 - process.uptime())} 00000000-0000-4000-8000-000000000001`;
    const child = spawn("bun", ["-e", script, lock, lockBody], { stdio: ["ignore", "pipe", "pipe"] });
    await new Promise<void>((res) => child.stdout.once("data", () => res()));
    expect(withFileLock(lock, () => "after-backoff")).toBe("after-backoff");
    await new Promise<void>((res) => child.on("close", () => res()));
  });

  it("reports canUndo false with historyWarning when parent revision is missing, and consistent corrupt metadata errors", async () => {
    const root = tempRoot();
    await seeded(root, 5_000_000, 0);
    await call(root, "taxharness_workspace_patch", { workspace: "ws", operations: [{ op: "set", field: "filingStatus", value: "hoh" }] });
    rmSync(join(root, "ws", "revisions", "000001.json"));
    const status = await call(root, "taxharness_workspace_status", { workspace: "ws" });
    expect(status.canUndo).toBe(false);
    expect(status.historyWarning).toContain("revision 1");
    rmSync(join(root, "ws", "workspace.json"));
    const statusMissing = await callError(root, "taxharness_workspace_status", { workspace: "ws" });
    const openMissing = await callError(root, "taxharness_workspace_open", { workspace: "ws" });
    expect(statusMissing.error).toBe(openMissing.error);
    expect(statusMissing.error).toContain("Workspace metadata is missing or corrupted");
    writeFileSync(join(root, "ws", "workspace.json"), "{broken");
    const statusBroken = await callError(root, "taxharness_workspace_status", { workspace: "ws" });
    const openBroken = await callError(root, "taxharness_workspace_open", { workspace: "ws" });
    expect(statusBroken.error).toBe(openBroken.error);
    expect(statusBroken.error).toContain("Workspace metadata is missing or corrupted");
  });
  it("rolls back sidecar.json when undo writeHead fails and surfaces sidecarWarning on undo/redo with corrupt sidecar", async () => {
    const root = tempRoot();
    await seeded(root, 5_000_000, 0);
    await call(root, "taxharness_workspace_patch", { workspace: "ws", operations: [{ op: "set", field: "filingStatus", value: "hoh" }] });
    const ref = resolveWorkspaceRef("ws", root);
    if (!ref.ok) throw new Error(ref.error);
    const rev1 = readRevision(ref.value, 1);
    if (!rev1.ok) throw new Error(rev1.error);
    const sidecarPath = join(ref.value.dir, "sidecar.json");
    const initialSidecar = `${JSON.stringify({ schemaVersion: 1, confirmations: { resolvedUnreadPages: ["rev:2|doc:1:blurry"], confirmedW2Owners: {} } }, null, 2)}\n`;
    writeFileSync(sidecarPath, initialSidecar);
    const failCommit = () => {
      throw new Error("writeHead failed");
    };
    expect(() => reconcileWorkspaceSidecarUnlocked(ref.value, rev1.value, failCommit)).toThrow("writeHead failed");
    expect(readFileSync(sidecarPath, "utf8")).toBe(initialSidecar);
    expect(readdirSync(ref.value.dir).filter((name) => name.startsWith(".tmp-"))).toEqual([]);
    writeFileSync(sidecarPath, "{broken");
    const expectCorrupt = { sidecarStatus: "corrupt", sidecarWarning: expect.stringContaining("repairSidecar") };
    expect(await call(root, "taxharness_workspace_undo", { workspace: "ws" })).toMatchObject({
      revision: 1,
      canRedo: true,
      ...expectCorrupt,
    });
    expect(readFileSync(sidecarPath, "utf8")).toBe("{broken");
    expect(await call(root, "taxharness_workspace_redo", { workspace: "ws" })).toMatchObject({
      revision: 2,
      canRedo: false,
      ...expectCorrupt,
    });
    expect(readFileSync(sidecarPath, "utf8")).toBe("{broken");
  });
});
