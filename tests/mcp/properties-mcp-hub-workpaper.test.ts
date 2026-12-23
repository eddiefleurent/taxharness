import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { readCanonicalZip } from "../../src/export/workpaper/workpaper-zip.js";
import { compactToolDefinitions } from "../../src/mcp/core/tool-list.js";
import { resolveStdioTools } from "../../src/mcp/server.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { app } from "../../src/server/app.js";
import { createHousehold, createHubReturn, saveHubReturnInput } from "../../src/workspace/hub.js";
import { rollForwardHubReturn } from "../../src/workspace/lineage.js";
import { HEADLESS_CAPABILITY_MANIFEST, validateCapabilityManifest } from "../helpers/capability-manifest.js";
import { MCP_LOCAL_SERVER } from "../helpers/mcp-server.js";

const NOW = "2026-05-01T00:00:00.000Z";
const SECRET = "Jordan Example";
const bases: string[] = [];
function tempBase(): string {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-mcp-hub-")));
  bases.push(base);
  return base;
}
afterEach(() => {
  for (const base of bases) rmSync(base, { recursive: true, force: true });
  bases.length = 0;
});
const input = (taxYear: number, wagesCents: number, priorShortTermLossCents = 0) => ({
  taxYear,
  filingStatus: "single",
  state: "NC",
  w2s: [{ id: "w1", owner: "primary", employer: SECRET, box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
  priorShortTermLossCarryforwardCents: priorShortTermLossCents,
});
async function call(root: string, name: string, args: Record<string, unknown>) {
  const result = await dispatchWorkspaceTool(name, args, { root, now: () => NOW });
  const payload = JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown>;
  return { isError: result.isError === true, payload };
}
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

describe("Returns Hub MCP tools (stdio dispatch)", () => {
  it("lists, archives with revision checks, and reports lineage with stale detection and a prior-year cent diff", async () => {
    const base = tempBase();
    const root = join(base, "ws");
    const household = createHousehold(root, "Home", NOW).id;
    const parent = createHubReturn(root, {
      householdId: household,
      taxYear: 2024,
      label: "2024",
      input: input(2024, 6_000_000, 800_000),
      now: NOW,
    });
    const { entry: child } = rollForwardHubReturn(root, parent.workspaceId, { now: NOW });
    const listed = await call(root, "taxharness_hub_list", {});
    expect(listed.payload).toMatchObject({
      revision: 3,
      households: [{ id: household, returns: [{ workspaceId: child.workspaceId }, { workspaceId: parent.workspaceId }] }],
    });
    expect((await call(root, "taxharness_hub_lineage", { workspace: child.workspaceId })).payload).toMatchObject({
      lineage: { kind: "rolled_forward", stale: false, parentHeadChanged: false },
      timeline: { years: [{ taxYear: 2024 }, { taxYear: 2025 }], missingYears: [] },
      diff: { priorYear: 2024, currentYear: 2025 },
    });
    saveHubReturnInput(root, parent.workspaceId, 1, input(2024, 6_000_000, 1_000_000), NOW);
    const stale = await call(root, "taxharness_hub_lineage", { workspace: child.workspaceId });
    expect(stale.payload).toMatchObject({
      lineage: { stale: true, deltas: [{ kind: "shortTerm", recordedCents: 500_000, currentCents: 700_000, deltaCents: 200_000 }] },
    });
    expect((await call(root, "taxharness_hub_archive", { workspace: parent.workspaceId, expectedRevision: 2 })).isError).toBe(true);
    expect((await call(root, "taxharness_hub_archive", { workspace: parent.workspaceId, expectedRevision: 1 })).payload).toMatchObject({
      entry: { revision: 2, archivedAt: NOW },
    });
    expect((await call(root, "taxharness_hub_list", {})).payload).toMatchObject({
      households: [{ returns: [{ workspaceId: child.workspaceId }] }],
    });
    expect((await call(root, "taxharness_hub_list", { archived: true, extra: 1 })).isError).toBe(true);
    expect((await call(root, "taxharness_hub_lineage", { workspace: "../etc" })).isError).toBe(true);
  });

  it("exports a 0600 workpaper ZIP that verifies by path and by base64, and refuses tampered or ambiguous bundles", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: 30_000_000 }),
        fc.constantFrom("full", "redacted"),
        fc.nat(),
        async (wages, mode, flip) => {
          const base = tempBase();
          const root = join(base, "ws");
          const household = createHousehold(root, "Home", NOW).id;
          const entry = createHubReturn(root, {
            householdId: household,
            taxYear: 2025,
            label: "2025",
            input: input(2025, wages),
            now: NOW,
          });
          const exported = await call(root, "taxharness_workspace_export_workpaper", {
            workspace: entry.workspaceId,
            mode,
            outputDir: join(base, "out"),
          });
          expect(exported.isError).toBe(false);
          const path = String(exported.payload.path);
          expect(statSync(path).mode & 0o777).toBe(0o600);
          const bytes = new Uint8Array(readFileSync(path));
          if (mode === "redacted") expect(Buffer.from(bytes).toString("latin1")).not.toContain(SECRET);
          expect((await call(root, "taxharness_workpaper_verify", { bundlePath: path })).payload).toMatchObject({
            ok: true,
            mode,
            recomputation: { driftCents: 0 },
          });
          expect((await call(root, "taxharness_workpaper_verify", { bundleBase64: b64(bytes) })).payload).toMatchObject({ ok: true });
          const tampered = bytes.slice();
          tampered[flip % tampered.length]! ^= 0x40;
          const tamperedPath = join(base, "tampered.zip");
          writeFileSync(tamperedPath, tampered);
          const rejected = await call(root, "taxharness_workpaper_verify", { bundlePath: tamperedPath });
          expect(rejected.isError).toBe(true);
          expect(rejected.payload.ok).toBe(false);
          expect((await call(root, "taxharness_workpaper_verify", { bundlePath: path, bundleBase64: b64(bytes) })).isError).toBe(true);
          expect(
            (await call(root, "taxharness_workspace_export_workpaper", { workspace: entry.workspaceId, mode, outputPath: path })).isError,
          ).toBe(true);
        },
      ),
      { numRuns: 6 },
    );
  });
});

describe("workpaper verify over HTTP MCP and the stdio server", () => {
  const verifyOverHttp = async (bundleBase64: string) => {
    const response = await app.fetch(
      new Request("http://127.0.0.1/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 9,
          method: "tools/call",
          params: { name: "taxharness_workpaper_verify", arguments: { bundleBase64 } },
        }),
      }),
      {},
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { result: { isError?: boolean; content: { text: string }[] } };
    return { isError: body.result.isError === true, payload: JSON.parse(body.result.content[0]?.text ?? "{}") as Record<string, unknown> };
  };

  it("verifies a genuine bundle statelessly over HTTP and rejects invalid base64 or a corrupted archive", async () => {
    const base = tempBase();
    const root = join(base, "ws");
    const entry = createHubReturn(root, {
      householdId: createHousehold(root, "Home", NOW).id,
      taxYear: 2025,
      label: "2025",
      input: input(2025, 4_200_000),
      now: NOW,
    });
    const exported = await call(root, "taxharness_workspace_export_workpaper", {
      workspace: entry.workspaceId,
      mode: "redacted",
      outputDir: base,
    });
    const bytes = new Uint8Array(readFileSync(String(exported.payload.path)));
    expect((await verifyOverHttp(b64(bytes))).payload).toMatchObject({ ok: true, mode: "redacted" });
    expect((await verifyOverHttp("not base64!")).isError).toBe(true);
    expect((await verifyOverHttp(b64(bytes.slice(0, bytes.length - 5)))).payload).toMatchObject({ ok: false });
  });

  it("advertises the five hub and workpaper tools over stdio and answers taxharness_hub_list there", async () => {
    const base = tempBase();
    const lines = [
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "t", version: "1" } },
      },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "taxharness_hub_list", arguments: {} } },
    ].map((line) => JSON.stringify(line));
    const stdout = await new Promise<string>((done, reject) => {
      const child = spawn("bun", [MCP_LOCAL_SERVER, "--no-ui-bridge", "--tool-mode=full"], {
        env: { ...process.env, TAXHARNESS_WORKSPACE_DIR: join(base, "ws") },
        stdio: ["pipe", "pipe", "pipe"],
      });
      let out = "";
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        out += chunk;
      });
      child.on("error", reject);
      child.on("close", () => done(out));
      child.stdin.end(`${lines.join("\n")}\n`);
    });
    const responses = stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const names = responses[1].result.tools.map((tool: { name: string }) => tool.name);
    for (const name of [
      "taxharness_hub_list",
      "taxharness_hub_manage",
      "taxharness_hub_archive",
      "taxharness_hub_lineage",
      "taxharness_workspace_export_workpaper",
      "taxharness_workpaper_verify",
    ]) {
      expect(names.filter((candidate: string) => candidate === name)).toEqual([name]);
    }
    expect(
      responses[1].result.tools.find((tool: { name: string }) => tool.name === "taxharness_workpaper_verify").inputSchema.properties,
    ).toHaveProperty("bundlePath");
    expect(JSON.parse(responses[2].result.content[0].text)).toEqual({ revision: 0, households: [] });
  }, 30_000);
});

describe("Returns Hub lifecycle, lineage, workpaper, and sidecar MCP parity", () => {
  const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

  it("manages households, returns, statuses, amendments, roll-forwards, and child-guarded deletions via taxharness_hub_manage", async () => {
    const base = tempBase();
    const root = join(base, "ws");

    const hh = await call(root, "taxharness_hub_manage", { action: "create_household", label: "Smith" });
    expect(hh.isError).toBe(false);
    const householdId = z.object({ id: z.string() }).parse(hh.payload.household).id;

    const renamed = await call(root, "taxharness_hub_manage", { action: "rename_household", householdId, label: "Smith Family" });
    expect(renamed.isError).toBe(false);
    expect(renamed.payload).toMatchObject({ household: { id: householdId, label: "Smith Family" } });

    const created = await call(root, "taxharness_hub_manage", {
      action: "create_return",
      householdId,
      taxYear: 2024,
      label: "2024 Original",
      input: input(2024, 7_000_000, 900_000),
    });
    expect(created.isError).toBe(false);
    const parentId = z.object({ workspaceId: z.string() }).parse(created.payload.entry).workspaceId;

    let rev = 1;
    for (const status of ["ready", "filed", "amended", "draft", "filed"] as const) {
      expect(
        (await call(root, "taxharness_hub_manage", { action: "update_return", workspace: parentId, expectedRevision: rev + 1, status }))
          .isError,
      ).toBe(true);
      const updated = await call(root, "taxharness_hub_manage", {
        action: "update_return",
        workspace: parentId,
        expectedRevision: rev,
        status,
      });
      expect(updated.isError).toBe(false);
      expect(updated.payload).toMatchObject({ entry: { status, revision: rev + 1 } });
      rev += 1;
    }

    const relabeled = await call(root, "taxharness_hub_manage", {
      action: "update_return",
      workspace: parentId,
      expectedRevision: rev,
      label: "2024 Filed",
      archived: false,
    });
    expect(relabeled.isError).toBe(false);
    rev += 1;

    const rolled = await call(root, "taxharness_hub_manage", { action: "roll_forward", workspace: parentId, label: "2025 Roll" });
    expect(rolled.isError).toBe(false);
    const childId = z.object({ workspaceId: z.string() }).parse(rolled.payload.entry).workspaceId;
    expect(rolled.payload).toMatchObject({
      entry: { taxYear: 2025, rolledForwardFrom: parentId, rolloverBasis: { parentHead: 1 } },
      preview: { sourceYear: 2024, targetYear: 2025 },
    });

    const amended = await call(root, "taxharness_hub_manage", {
      action: "create_amendment",
      workspace: parentId,
      label: "2024 Amended",
      input: input(2024, 8_200_000, 900_000),
    });
    expect(amended.isError).toBe(false);
    const amendId = z.object({ workspaceId: z.string() }).parse(amended.payload.entry).workspaceId;
    expect(amended.payload).toMatchObject({ entry: { taxYear: 2024, amendedFrom: parentId } });

    expect(
      (await call(root, "taxharness_hub_manage", { action: "delete_return", workspace: parentId, expectedRevision: rev })).isError,
    ).toBe(true);
    expect((await call(root, "taxharness_hub_manage", { action: "delete_return", workspace: amendId, expectedRevision: 99 })).isError).toBe(
      true,
    );
    expect(
      (await call(root, "taxharness_hub_manage", { action: "delete_return", workspace: amendId, expectedRevision: 1 })).payload,
    ).toEqual({ deleted: amendId });
    expect(
      (await call(root, "taxharness_hub_manage", { action: "delete_return", workspace: childId, expectedRevision: 1 })).payload,
    ).toEqual({ deleted: childId });
    expect(
      (await call(root, "taxharness_hub_manage", { action: "delete_return", workspace: parentId, expectedRevision: rev })).payload,
    ).toEqual({ deleted: parentId });

    expect((await call(root, "taxharness_hub_manage", { action: "create_household", label: "X", extra: 1 })).isError).toBe(true);
    expect((await call(root, "taxharness_hub_manage", { action: "nope" })).isError).toBe(true);
  });

  it("delegates taxharness_roll_forward to rollForwardHubReturn for hub returns while preserving standalone behavior", async () => {
    const base = tempBase();
    const root = join(base, "ws");

    const hh = createHousehold(root, "Hub", NOW).id;
    const parent = createHubReturn(root, {
      householdId: hh,
      taxYear: 2024,
      label: "2024",
      input: input(2024, 6_000_000, 700_000),
      now: NOW,
    });
    const hubRolled = await call(root, "taxharness_roll_forward", { workspace: "2025 Draft", rollForwardFrom: parent.workspaceId });
    expect(hubRolled.isError).toBe(false);
    const childId = String(hubRolled.payload.workspace);
    expect(hubRolled.payload).toMatchObject({
      created: true,
      entry: { workspaceId: childId, rolledForwardFrom: parent.workspaceId, rolloverBasis: { parentHead: 1 } },
    });
    const lineage = await call(root, "taxharness_hub_lineage", { workspace: childId });
    expect(lineage.isError).toBe(false);
    expect(lineage.payload).toMatchObject({ lineage: { kind: "rolled_forward", parentId: parent.workspaceId, stale: false } });

    const standalone = await call(root, "taxharness_workspace_open", { workspace: "standalone-2024", input: input(2024, 5_000_000) });
    expect(standalone.isError).toBe(false);
    const standaloneRolled = await call(root, "taxharness_roll_forward", {
      workspace: "standalone-2025",
      rollForwardFrom: "standalone-2024",
    });
    expect(standaloneRolled.isError).toBe(false);
    expect(standaloneRolled.payload).toMatchObject({ created: true, revision: 1 });
    expect(standaloneRolled.payload.entry).toBeUndefined();
  });

  it("supports arbitrary same-household lineage diffs and rejects cross-household, self, invalid, or unknown arguments", async () => {
    const base = tempBase();
    const root = join(base, "ws");

    const hhA = createHousehold(root, "A", NOW).id;
    const hhB = createHousehold(root, "B", NOW).id;
    const r1 = createHubReturn(root, { householdId: hhA, taxYear: 2024, label: "A1", input: input(2024, 5_000_000), now: NOW });
    const r2 = createHubReturn(root, { householdId: hhA, taxYear: 2024, label: "A2", input: input(2024, 6_500_000), now: NOW });
    const other = createHubReturn(root, { householdId: hhB, taxYear: 2024, label: "B1", input: input(2024, 4_000_000), now: NOW });

    const diff = await call(root, "taxharness_hub_lineage", { workspace: r2.workspaceId, against: r1.workspaceId });
    expect(diff.isError).toBe(false);
    const { lines } = z
      .object({
        lines: z.array(
          z.object({ key: z.string(), label: z.string(), beforeCents: z.number(), afterCents: z.number(), deltaCents: z.number() }),
        ),
      })
      .parse(diff.payload.diff);
    expect(lines.find((line) => line.key === "wages")).toEqual({
      key: "wages",
      label: "Wages",
      beforeCents: 5_000_000,
      afterCents: 6_500_000,
      deltaCents: 1_500_000,
    });

    expect((await call(root, "taxharness_hub_lineage", { workspace: r2.workspaceId, against: other.workspaceId })).isError).toBe(true);
    expect((await call(root, "taxharness_hub_lineage", { workspace: r2.workspaceId, against: r2.workspaceId })).isError).toBe(true);
    expect((await call(root, "taxharness_hub_lineage", { workspace: r2.workspaceId, extra: true })).isError).toBe(true);
    expect((await call(root, "taxharness_hub_lineage", { workspace: r2.workspaceId, against: "../etc" })).isError).toBe(true);
  });

  it("embeds the federal filing packet PDF when includeFilingPacket is true in full mode and rejects redacted or missing templates", async () => {
    const base = tempBase();
    const root = join(base, "ws");
    const hh = createHousehold(root, "Home", NOW).id;
    const ready2024 = {
      taxYear: 2024,
      filingStatus: "single",
      state: "TX",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: SECRET, box1WagesCents: 10_000_000, box2FedWithheldCents: 2_500_000 }],
    };
    const r2024 = createHubReturn(root, { householdId: hh, taxYear: 2024, label: "2024", input: ready2024, now: NOW });

    const redacted = await call(root, "taxharness_workspace_export_workpaper", {
      workspace: r2024.workspaceId,
      mode: "redacted",
      includeFilingPacket: true,
      outputDir: join(base, "redacted-out"),
    });
    expect(redacted.isError).toBe(true);

    const full = await call(root, "taxharness_workspace_export_workpaper", {
      workspace: r2024.workspaceId,
      mode: "full",
      includeFilingPacket: true,
      outputDir: join(base, "full-out"),
    });
    expect(full.isError).toBe(false);
    const bytes = new Uint8Array(readFileSync(String(full.payload.path)));
    const verified = await call(root, "taxharness_workpaper_verify", { bundlePath: String(full.payload.path) });
    expect(verified.isError).toBe(false);
    expect(verified.payload).toMatchObject({ ok: true, mode: "full" });
    const zip = readCanonicalZip(bytes);
    expect(zip.ok).toBe(true);
    if (zip.ok) {
      const pdf = zip.entries.find((entry) => entry.path.endsWith(".pdf"));
      expect(pdf?.path).toMatch(/\.pdf$/);
      expect(new TextDecoder().decode(pdf?.bytes.subarray(0, 5))).toBe("%PDF-");
    }

    const r2025 = createHubReturn(root, {
      householdId: hh,
      taxYear: 2025,
      label: "2025",
      input: { ...ready2024, taxYear: 2025 },
      now: NOW,
    });
    const missing = await call(root, "taxharness_workspace_export_workpaper", {
      workspace: r2025.workspaceId,
      mode: "full",
      includeFilingPacket: true,
      outputDir: join(base, "missing-out"),
    });
    if (missing.isError) {
      expect(String(missing.payload.error)).toMatch(/templates|fetch-forms/i);
    }
  });

  it("produces byte-identical HTTP and MCP workpaper ZIP SHA-256 hashes when legacy sidecar.json confirmations exist", async () => {
    const base = tempBase();
    const root = join(base, "ws");
    const hh = createHousehold(root, "Sidecar", NOW).id;
    const entry = createHubReturn(root, {
      householdId: hh,
      taxYear: 2025,
      label: "2025",
      input: {
        taxYear: 2025,
        filingStatus: "single",
        state: "NC",
        roundingMode: "wholeDollar",
        federalDependentCredits: { dependents: [] },
        w2s: [{ id: "w1", owner: "primary", employer: SECRET, box1WagesCents: 8_000_000, box2FedWithheldCents: 1_200_000 }],
      },
      now: NOW,
    });
    writeFileSync(
      join(root, entry.workspaceId, "sidecar.json"),
      JSON.stringify({
        schemaVersion: 1,
        confirmations: { resolvedUnreadPages: [], confirmedW2Owners: {}, reviewedWarnings: ["STATE_W2_STATE_MISMATCH"] },
      }),
    );

    const mcpOut = await call(root, "taxharness_workspace_export_workpaper", {
      workspace: entry.workspaceId,
      mode: "full",
      outputDir: join(base, "mcp-zip"),
    });
    expect(mcpOut.isError).toBe(false);
    const mcpBytes = new Uint8Array(readFileSync(String(mcpOut.payload.path)));

    const httpResp = await app.request(
      `/api/hub/workspaces/${entry.workspaceId}/workpaper`,
      {
        method: "POST",
        headers: { host: "127.0.0.1:8787", "x-taxharness-request": "1", "content-type": "application/json" },
        body: JSON.stringify({ mode: "full" }),
      },
      { TAXHARNESS_HUB_ROOT: root },
    );
    expect(httpResp.status).toBe(200);
    const httpBytes = new Uint8Array(await httpResp.arrayBuffer());

    expect(sha256(httpBytes)).toBe(sha256(mcpBytes));
    expect(httpBytes).toEqual(mcpBytes);
  });

  it("lists all 38 full-mode tools and validates the capability manifest with all hub capabilities covered", () => {
    const listed = compactToolDefinitions(resolveStdioTools(false));
    expect(listed.length).toBe(38);
    const summary = validateCapabilityManifest();
    expect(summary.ok).toBe(true);
    for (const id of ["returns-hub", "household-lineage", "audit-workpapers"]) {
      expect(HEADLESS_CAPABILITY_MANIFEST.find((item) => item.id === id)?.status).toBe("covered");
    }
  });
});
