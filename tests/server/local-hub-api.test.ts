import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { PDFDocument } from "pdf-lib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readCanonicalZip, writeCanonicalZip } from "../../src/export/workpaper/workpaper-zip.js";
import { JSON_BODY_MAX_BYTES } from "../../src/security/limits.js";
import { createApp } from "../../src/server/app.js";
import { createHousehold, createHubReturn } from "../../src/workspace/hub.js";

const roots: string[] = [];
function tempRoot(): string {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-hub-api-")));
  roots.push(base);
  return join(base, "workspaces");
}
afterEach(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots.length = 0;
});

const at = (value: unknown, ...path: (string | number)[]): unknown =>
  path.reduce<unknown>((acc, key) => (typeof acc === "object" && acc !== null ? Reflect.get(acc, key) : undefined), value);
const num = (value: unknown, ...path: (string | number)[]): number => Number(at(value, ...path));
const app = createApp();
const LOOPBACK = { host: "127.0.0.1:8787", "x-taxharness-request": "1" };
const PRIVATE = ["Jordan Example", "123-45-6789"];
const sampleInput = (taxYear: number, wagesCents: number, priorShortTermLossCents = 0) => ({
  taxYear,
  filingStatus: "single",
  state: "NC",
  w2s: [{ id: "w1", owner: "primary", employer: "Jordan Example", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
  priorShortTermLossCarryforwardCents: priorShortTermLossCents,
});

async function call(root: string | undefined, method: string, path: string, body?: unknown, headers: Record<string, string> = LOOPBACK) {
  const init: RequestInit = {
    method,
    headers: {
      ...(body !== undefined && { "content-type": body instanceof Uint8Array ? "application/zip" : "application/json" }),
      ...headers,
    },
  };
  if (body instanceof Uint8Array) init.body = body.slice();
  else if (body !== undefined) init.body = JSON.stringify(body);
  const response = await app.request(path, init, root === undefined ? {} : { TAXHARNESS_HUB_ROOT: root });
  const type = response.headers.get("content-type") ?? "";
  const payload = type.includes("json") ? await response.json() : new Uint8Array(await response.arrayBuffer());
  if (type.includes("json") && root) expect(JSON.stringify(payload)).not.toContain(root);
  if (response.status >= 400) for (const value of PRIVATE) expect(JSON.stringify(payload)).not.toContain(value);
  return { status: response.status, payload: payload as unknown, headers: response.headers };
}

async function createReturn(root: string, taxYear = 2025, input: unknown = sampleInput(taxYear, 5_000_000)) {
  const created = await call(root, "POST", "/api/hub/workspaces", { householdLabel: "Home", taxYear, label: String(taxYear), input });
  expect(created.status).toBe(201);
  return { entry: { workspaceId: String(at(created.payload, "entry", "workspaceId")) } };
}

describe("local Returns Hub API: loopback and CSRF guards", () => {
  it("refuses non-loopback hosts, foreign origins and mutating calls without the CSRF header before touching the hub", async () => {
    const root = tempRoot();
    const routes: [string, string][] = [
      ["GET", "/api/hub/workspaces"],
      ["POST", "/api/hub/workspaces"],
      ["GET", "/api/hub/workspaces/r2025-abc"],
      ["PATCH", "/api/hub/workspaces/r2025-abc"],
      ["DELETE", "/api/hub/workspaces/r2025-abc?revision=1"],
      ["PATCH", "/api/hub/households/h-abc"],
      ["GET", "/api/hub/workspaces/r2025-abc/diff?against=r2024-abc"],
      ["GET", "/api/hub/workspaces/r2025-abc/events"],
      ["POST", "/api/hub/workspaces/r2025-abc/roll-forward"],
      ["POST", "/api/hub/workspaces/r2025-abc/workpaper"],
      ["POST", "/api/hub/workpaper/verify"],
    ];
    for (const [method, path] of routes) {
      expect(
        (await call(root, method, path, method === "GET" ? undefined : {}, { host: "taxharness.test", "x-taxharness-request": "1" }))
          .status,
      ).toBe(403);
      expect((await call(root, method, path, method === "GET" ? undefined : {}, { ...LOOPBACK, origin: "https://evil.test" })).status).toBe(
        403,
      );
      if (method !== "GET") expect((await call(root, method, path, {}, { host: "127.0.0.1:8787" })).status).toBe(403);
    }
    expect((await call(root, "GET", "/api/hub/workspaces")).payload).toEqual({ revision: 0, households: [] });
    expect((await call(undefined, "GET", "/api/hub/workspaces")).status).toBe(503);
  });

  it("caps request bodies and rejects malformed ids without leaking paths", async () => {
    const root = tempRoot();
    const big = new TextEncoder().encode(`{"label":"${"x".repeat(JSON_BODY_MAX_BYTES)}"}`);
    expect((await call(root, "POST", "/api/hub/workspaces", big, { ...LOOPBACK, "content-type": "application/json" })).status).toBe(413);
    for (const id of ["..", "..%2F..%2Fetc", "%2Fetc%2Fpasswd", "a.b"]) {
      expect((await call(root, "GET", `/api/hub/workspaces/${id}`)).status).toBe(404);
    }
    expect((await call(root, "POST", "/api/hub/workspaces", { taxYear: 2025, label: "x" })).status).toBe(400);
  });
});

describe("local Returns Hub API: optimistic concurrency", () => {
  it("applies a change only with the current revision and answers 409 for any stale one", async () => {
    const root = tempRoot();
    const { entry } = await createReturn(root);
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.tuple(fc.integer({ min: -2, max: 2 }), fc.constantFrom("draft", "ready", "filed", "amended")), {
          minLength: 1,
          maxLength: 6,
        }),
        async (steps) => {
          for (const [offset, status] of steps) {
            const current = {
              revision: num((await call(root, "GET", `/api/hub/workspaces/${entry.workspaceId}`)).payload, "entry", "revision"),
            };
            const response = await call(root, "PATCH", `/api/hub/workspaces/${entry.workspaceId}`, {
              expectedRevision: Math.max(1, current.revision + offset),
              status,
            });
            if (offset === 0 || (current.revision + offset < 1 && current.revision === 1)) {
              expect(response.status).toBe(200);
              expect(at(response.payload, "entry")).toMatchObject({ status, revision: current.revision + 1 });
            } else {
              expect(response.status).toBe(409);
              expect(response.payload).toEqual({
                error: "revision_conflict",
                latest: { revision: current.revision, head: 1, updatedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) },
              });
              expect(num((await call(root, "GET", `/api/hub/workspaces/${entry.workspaceId}`)).payload, "entry", "revision")).toBe(
                current.revision,
              );
            }
          }
        },
      ),
      { numRuns: 8 },
    );
  });

  it("saves return input only against the current workspace head", async () => {
    const root = tempRoot();
    const { entry } = await createReturn(root);
    const read = await call(root, "GET", `/api/hub/workspaces/${entry.workspaceId}`);
    const stale = await call(root, "PATCH", `/api/hub/workspaces/${entry.workspaceId}`, {
      expectedRevision: num(read.payload, "entry", "revision"),
      input: { expectedHead: num(read.payload, "head") + 1, value: sampleInput(2025, 1) },
    });
    expect(stale.status).toBe(409);
    const saved = await call(root, "PATCH", `/api/hub/workspaces/${entry.workspaceId}`, {
      expectedRevision: num(read.payload, "entry", "revision"),
      input: { expectedHead: num(read.payload, "head"), value: sampleInput(2025, 7_000_000) },
    });
    expect(saved.status).toBe(200);
    expect(num(saved.payload, "head")).toBe(num(read.payload, "head") + 1);
    expect((await call(root, "GET", `/api/hub/workspaces/${entry.workspaceId}`)).payload).toMatchObject({
      input: { w2s: [{ box1WagesCents: 7_000_000 }] },
    });
  });

  it("deletes only with the current revision and refuses a parent that has a rolled-forward child", async () => {
    const root = tempRoot();
    const { entry } = await createReturn(root, 2024, sampleInput(2024, 5_000_000, 900_000));
    const rolled = await call(root, "POST", `/api/hub/workspaces/${entry.workspaceId}/roll-forward`, {});
    expect(rolled.status).toBe(201);
    expect(num(rolled.payload, "preview", "totals", "capital_loss")).toBe(600_000);
    expect(at(rolled.payload, "preview", "seed")).toBeUndefined();
    const child = String(at(rolled.payload, "entry", "workspaceId"));
    expect(at((await call(root, "GET", `/api/hub/workspaces/${child}`)).payload, "lineage")).toMatchObject({
      kind: "rolled_forward",
      stale: false,
    });
    expect((await call(root, "DELETE", `/api/hub/workspaces/${entry.workspaceId}?revision=1`)).status).toBe(422);
    expect((await call(root, "DELETE", `/api/hub/workspaces/${child}?revision=2`)).status).toBe(409);
    expect((await call(root, "DELETE", `/api/hub/workspaces/${child}?revision=1`)).status).toBe(200);
    expect((await call(root, "DELETE", `/api/hub/workspaces/${entry.workspaceId}?revision=1`)).status).toBe(200);
    expect(at((await call(root, "GET", "/api/hub/workspaces")).payload, "households", 0, "returns")).toEqual([]);
  });
});

describe("local Returns Hub API: households, amendments and status", () => {
  it("renames a household with a clean label and answers 404 or 400 without touching the index", async () => {
    const root = tempRoot();
    await createReturn(root);
    const householdId = String(at((await call(root, "GET", "/api/hub/workspaces")).payload, "households", 0, "id"));
    const renamed = await call(root, "PATCH", `/api/hub/households/${householdId}`, { label: "  Smith family  " });
    expect(renamed.status).toBe(200);
    expect(renamed.payload).toMatchObject({ household: { id: householdId, label: "Smith family" } });
    const revision = num((await call(root, "GET", "/api/hub/workspaces")).payload, "revision");
    expect((await call(root, "PATCH", "/api/hub/households/h-missing00000", { label: "x" })).payload).toEqual({ error: "not_found" });
    expect((await call(root, "PATCH", "/api/hub/households/..", { label: "x" })).status).toBe(404);
    expect((await call(root, "PATCH", `/api/hub/households/${householdId}`, { label: "" })).status).toBe(400);
    expect((await call(root, "PATCH", `/api/hub/households/${householdId}`, { label: "x", extra: 1 })).status).toBe(400);
    expect((await call(root, "PATCH", `/api/hub/households/${householdId}`, { label: "bad\u0007name" })).status).toBe(422);
    const listing = (await call(root, "GET", "/api/hub/workspaces")).payload;
    expect(num(listing, "revision")).toBe(revision);
    expect(at(listing, "households", 0, "label")).toBe("Smith family");
  });

  it("walks a return through every status and creates an amendment seeded from the filed return", async () => {
    const root = tempRoot();
    const { entry } = await createReturn(root, 2025, sampleInput(2025, 6_400_000));
    let revision = 1;
    for (const status of ["ready", "filed", "amended", "draft", "filed"] as const) {
      const patched = await call(root, "PATCH", `/api/hub/workspaces/${entry.workspaceId}`, { expectedRevision: revision, status });
      expect(patched.status).toBe(200);
      expect(at(patched.payload, "entry", "status")).toBe(status);
      revision += 1;
    }
    const parent = (await call(root, "GET", `/api/hub/workspaces/${entry.workspaceId}`)).payload;
    const householdId = String(at(parent, "entry", "householdId"));
    const created = await call(root, "POST", "/api/hub/workspaces", {
      householdId,
      taxYear: 2025,
      label: "2025 (amended)",
      amendedFrom: entry.workspaceId,
    });
    expect(created.status).toBe(201);
    expect(at(created.payload, "entry")).toMatchObject({ amendedFrom: entry.workspaceId, status: "draft", taxYear: 2025 });
    const amendment = (await call(root, "GET", `/api/hub/workspaces/${String(at(created.payload, "entry", "workspaceId"))}`)).payload;
    expect(at(amendment, "input")).toEqual(at(parent, "input"));
    expect(at(amendment, "lineage")).toEqual({ kind: "amendment", parentId: entry.workspaceId });
    expect(at((await call(root, "GET", `/api/hub/workspaces/${entry.workspaceId}`)).payload, "entry", "status")).toBe("filed");
  });

  it("refuses amendments of a missing return, another year or another household without creating anything", async () => {
    const root = tempRoot();
    const { entry } = await createReturn(root);
    const householdId = String(at((await call(root, "GET", "/api/hub/workspaces")).payload, "households", 0, "id"));
    const other = await call(root, "POST", "/api/hub/workspaces", { householdLabel: "Other", taxYear: 2025, label: "Other 2025" });
    const otherHousehold = String(at(other.payload, "householdId"));
    const revision = num((await call(root, "GET", "/api/hub/workspaces")).payload, "revision");
    const attempts: [unknown, number, string][] = [
      [{ householdId, taxYear: 2025, label: "x", amendedFrom: "r2025-missing00000" }, 404, "not_found"],
      [{ householdId, taxYear: 2024, label: "x", amendedFrom: entry.workspaceId }, 422, "hub_rule"],
      [{ householdId: otherHousehold, taxYear: 2025, label: "x", amendedFrom: entry.workspaceId }, 422, "hub_rule"],
      [{ householdLabel: "New", taxYear: 2025, label: "x", amendedFrom: entry.workspaceId }, 422, "hub_rule"],
    ];
    for (const [body, status, error] of attempts) {
      const response = await call(root, "POST", "/api/hub/workspaces", body);
      expect(response.status).toBe(status);
      expect(response.payload).toEqual({ error });
    }
    expect(num((await call(root, "GET", "/api/hub/workspaces")).payload, "revision")).toBe(revision);
  });
});

describe("local Returns Hub API: line-by-line return diff", () => {
  it("diffs any two returns in a household in cents with before, after and delta from independent wage arithmetic", async () => {
    const root = tempRoot();
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 50_000_000 }), fc.integer({ min: 0, max: 50_000_000 }), async (wagesA, wagesB) => {
        const first = await createReturn(root, 2025, sampleInput(2025, wagesA));
        const householdId = String(
          at((await call(root, "GET", `/api/hub/workspaces/${first.entry.workspaceId}`)).payload, "entry", "householdId"),
        );
        const second = await call(root, "POST", "/api/hub/workspaces", {
          householdId,
          taxYear: 2025,
          label: "B",
          input: sampleInput(2025, wagesB),
        });
        const secondId = String(at(second.payload, "entry", "workspaceId"));
        const diff = await call(root, "GET", `/api/hub/workspaces/${secondId}/diff?against=${first.entry.workspaceId}`);
        expect(diff.status).toBe(200);
        for (const value of PRIVATE) expect(JSON.stringify(diff.payload)).not.toContain(value);
        expect(at(diff.payload, "before")).toEqual({ workspaceId: first.entry.workspaceId, taxYear: 2025 });
        expect(at(diff.payload, "after")).toEqual({ workspaceId: secondId, taxYear: 2025 });
        const lines = at(diff.payload, "lines");
        if (!Array.isArray(lines)) throw new Error("lines missing");
        expect(lines.find((line) => at(line, "key") === "wages")).toEqual({
          key: "wages",
          label: "Wages",
          beforeCents: wagesA,
          afterCents: wagesB,
          deltaCents: wagesB - wagesA,
        });
        for (const line of lines) {
          expect(num(line, "deltaCents")).toBe(num(line, "afterCents") - num(line, "beforeCents"));
          for (const field of ["beforeCents", "afterCents", "deltaCents"]) expect(Number.isSafeInteger(num(line, field))).toBe(true);
        }
        expect(num(diff.payload, "changed")).toBe(lines.filter((line) => num(line, "deltaCents") !== 0).length);
        if (wagesA === wagesB) expect(num(diff.payload, "changed")).toBe(0);
        else expect(num(diff.payload, "changed")).toBeGreaterThan(0);
      }),
      { numRuns: 6 },
    );
  });

  it("rejects a missing or self comparison, unknown ids and other households with clean codes and no private data", async () => {
    const root = tempRoot();
    const { entry } = await createReturn(root);
    const other = await call(root, "POST", "/api/hub/workspaces", {
      householdLabel: "Other",
      taxYear: 2025,
      label: "Other 2025",
      input: sampleInput(2025, 1_000_000),
    });
    const otherId = String(at(other.payload, "entry", "workspaceId"));
    const blank = createHubReturn(root, {
      householdId: String(at((await call(root, "GET", `/api/hub/workspaces/${entry.workspaceId}`)).payload, "entry", "householdId")),
      taxYear: 2025,
      label: "Blank",
      input: { taxYear: 2025, filingStatus: "not-a-status" },
      now: "2026-05-01T00:00:00.000Z",
    });
    const blankId = blank.workspaceId;
    const cases: [string, number, string][] = [
      [`/api/hub/workspaces/${entry.workspaceId}/diff`, 400, "invalid_input"],
      [`/api/hub/workspaces/${entry.workspaceId}/diff?against=${entry.workspaceId}`, 400, "invalid_input"],
      [`/api/hub/workspaces/${entry.workspaceId}/diff?against=..%2Fetc`, 404, "not_found"],
      [`/api/hub/workspaces/${entry.workspaceId}/diff?against=r2025-missing00000`, 404, "not_found"],
      [`/api/hub/workspaces/r2025-missing00000/diff?against=${entry.workspaceId}`, 404, "not_found"],
      [`/api/hub/workspaces/${entry.workspaceId}/diff?against=${otherId}`, 422, "cross_household"],
      [`/api/hub/workspaces/${entry.workspaceId}/diff?against=${blankId}`, 422, "not_calculable"],
    ];
    for (const [path, status, error] of cases) {
      const response = await call(root, "GET", path);
      expect(response.status).toBe(status);
      expect(response.payload).toEqual({ error });
    }
  });
});

describe("local Returns Hub API: workpaper export and verification", () => {
  it("exports a deterministic workpaper ZIP that the verify route accepts, and rejects a tampered copy", async () => {
    const root = tempRoot();
    const { entry } = await createReturn(root);
    for (const mode of ["full", "redacted"] as const) {
      const first = await call(root, "POST", `/api/hub/workspaces/${entry.workspaceId}/workpaper`, { mode });
      const second = await call(root, "POST", `/api/hub/workspaces/${entry.workspaceId}/workpaper`, { mode });
      expect(first.status).toBe(200);
      expect(first.headers.get("content-type")).toBe("application/zip");
      const zip = first.payload as unknown as Uint8Array;
      expect(zip).toEqual(second.payload);
      const verified = await call(root, "POST", "/api/hub/workpaper/verify", zip);
      expect(verified.status).toBe(200);
      expect(verified.payload).toMatchObject({ ok: true, mode, recomputation: { status: "match", driftCents: 0 } });
      const read = readCanonicalZip(zip);
      if (!read.ok) throw new Error(read.error);
      const snapshot = read.entries.find((e) => e.path === "return-snapshot.taxharness.json")!;
      snapshot.bytes = new TextEncoder().encode(new TextDecoder().decode(snapshot.bytes).replace("5000000", "5000001"));
      const tampered = await call(root, "POST", "/api/hub/workpaper/verify", writeCanonicalZip(read.entries));
      expect(tampered.status).toBe(422);
      expect(tampered.payload).toMatchObject({ ok: false, error: "artifact_hash_mismatch" });
      if (mode === "redacted") expect(new TextDecoder().decode(zip)).not.toContain("Jordan Example");
    }
    expect(
      (await call(root, "POST", `/api/hub/workspaces/${entry.workspaceId}/workpaper`, { mode: "redacted", includeFilingPacket: true }))
        .status,
    ).toBe(422);
    expect((await call(root, "POST", "/api/hub/workpaper/verify", new Uint8Array([1, 2, 3]))).payload).toMatchObject({
      ok: false,
      error: "not_a_workpaper_zip",
    });
  });

  it("embeds the filing packet PDF directly without HTTP loopback and propagates render errors", async () => {
    const root = tempRoot();
    const fetchSpy = vi.spyOn(app, "fetch");
    try {
      const readyInput = {
        taxYear: 2024,
        filingStatus: "single",
        state: "TX",
        roundingMode: "wholeDollar",
        federalDependentCredits: { dependents: [] },
        w2s: [{ id: "w1", owner: "primary", employer: "Jordan Example", box1WagesCents: 10_000_000, box2FedWithheldCents: 2_500_000 }],
      };
      const prior = await createReturn(root, 2024, readyInput);
      const directPdf = await call(root, "POST", "/api/export/pdf", readyInput);
      expect(directPdf.status).toBe(200);
      expect(directPdf.headers.get("content-type")).toBe("application/pdf");
      expect(directPdf.headers.get("content-disposition")).toBe('attachment; filename="taxharness-2024-transfer-sheet.pdf"');

      fetchSpy.mockClear();
      const withPacket = await call(root, "POST", `/api/hub/workspaces/${prior.entry.workspaceId}/workpaper`, {
        mode: "full",
        includeFilingPacket: true,
      });
      expect(withPacket.status).toBe(200);
      expect(withPacket.headers.get("content-type")).toBe("application/zip");
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      const zipBytes = withPacket.payload;
      if (!(zipBytes instanceof Uint8Array)) throw new Error("expected zip bytes");
      const read = readCanonicalZip(zipBytes);
      if (!read.ok) throw new Error(read.error);
      const pdfEntry = read.entries.find((entry) => entry.path.endsWith(".pdf"));
      if (!pdfEntry) throw new Error("expected filing packet PDF in workpaper zip");
      if (!(directPdf.payload instanceof Uint8Array)) throw new Error("expected pdf bytes");
      expect(new TextDecoder().decode(pdfEntry.bytes.subarray(0, 5))).toBe("%PDF-");
      expect(new TextDecoder().decode(directPdf.payload.subarray(0, 5))).toBe("%PDF-");
      const [embeddedDoc, directDoc] = await Promise.all([PDFDocument.load(pdfEntry.bytes), PDFDocument.load(directPdf.payload)]);
      expect(embeddedDoc.getPageCount()).toBe(directDoc.getPageCount());
      expect(Math.abs(pdfEntry.bytes.byteLength - directPdf.payload.byteLength)).toBeLessThanOrEqual(64);

      const current = await createReturn(root, 2025, { ...readyInput, taxYear: 2025 });
      fetchSpy.mockClear();
      const missingTemplates = await call(root, "POST", `/api/hub/workspaces/${current.entry.workspaceId}/workpaper`, {
        mode: "full",
        includeFilingPacket: true,
      });
      expect(missingTemplates.status).toBe(422);
      expect(missingTemplates.payload).toEqual({ error: "filing_packet_unavailable", reason: "irs_template_unavailable" });
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      const invalidHousehold = createHousehold(root, "Invalid", "2026-05-01T00:00:00.000Z").id;
      const invalidEntry = createHubReturn(root, {
        householdId: invalidHousehold,
        taxYear: 2025,
        label: "2025",
        input: { taxYear: 2025, filingStatus: "not-a-status" },
        now: "2026-05-01T00:00:00.000Z",
      });
      fetchSpy.mockClear();
      const invalidPacket = await call(root, "POST", `/api/hub/workspaces/${invalidEntry.workspaceId}/workpaper`, {
        mode: "full",
        includeFilingPacket: true,
      });
      expect(invalidPacket.status).toBe(422);
      expect(invalidPacket.payload).toEqual({ error: "filing_packet_unavailable", reason: "invalid_input" });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
