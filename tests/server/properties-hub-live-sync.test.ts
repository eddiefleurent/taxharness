import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { createApp } from "../../src/server/app.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const app = createApp();
const LOOPBACK = { host: "127.0.0.1:8787", "x-taxharness-request": "1", "content-type": "application/json" };
const EMPLOYER = "Jordan Example Works";
const LABEL = "Private household label";
const EntrySchema = z.object({ workspaceId: z.string(), revision: z.number(), updatedAt: z.string() });
const CreatedSchema = z.object({ entry: EntrySchema });
const ReadSchema = z.object({ entry: EntrySchema, head: z.number(), input: z.record(z.string(), z.unknown()) });
const PatchedSchema = z.object({ head: z.number(), adjusted: z.boolean().optional() });
const ConflictSchema = z.strictObject({
  error: z.literal("revision_conflict"),
  latest: z.strictObject({ revision: z.number(), head: z.number(), updatedAt: z.string() }),
});
const EventSchema = z.strictObject({
  type: z.literal("workspace_changed"),
  workspaceId: z.string(),
  revision: z.number().int(),
  updatedAt: z.iso.datetime(),
});
const CheckoffEventSchema = z.strictObject({ type: z.literal("checkoffs_changed"), workspaceId: z.string() });
const AnyEventSchema = z.union([EventSchema, CheckoffEventSchema]);

const inputWith = (wagesCents: number, extra: Record<string, unknown> = {}) => ({
  taxYear: 2025,
  filingStatus: "single",
  state: "NC",
  w2s: [{ id: "w1", owner: "primary", employer: EMPLOYER, box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
  ...extra,
});

async function call(root: string, method: string, path: string, body?: unknown, init: RequestInit = {}): Promise<Response> {
  const request = { method, headers: LOOPBACK, ...(body === undefined ? {} : { body: JSON.stringify(body) }), ...init };
  return app.request(path, request, { TAXHARNESS_HUB_ROOT: root });
}

async function createReturn(wagesCents = 5_000_000) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-hub-live-")));
  roots.push(base);
  const root = join(base, "workspaces");
  const body = { householdLabel: LABEL, taxYear: 2025, label: LABEL, input: inputWith(wagesCents) };
  const created = CreatedSchema.parse(await (await call(root, "POST", "/api/hub/workspaces", body)).json());
  const id = created.entry.workspaceId;
  const path = `/api/hub/workspaces/${id}`;
  return {
    root,
    id,
    path,
    read: async () => ReadSchema.parse(await (await call(root, "GET", path)).json()),
    save: (expectedHead: number, value: unknown, extra: Record<string, unknown> = {}) =>
      call(root, "PATCH", path, { ...extra, input: { expectedHead, value } }),
  };
}

async function mcpSetWages(root: string, workspace: string, wagesCents: number): Promise<void> {
  const operations = [{ op: "update", collection: "w2s", id: "w1", changes: { box1WagesCents: wagesCents } }];
  const result = await dispatchWorkspaceTool("taxharness_workspace_patch", { workspace, operations }, { root });
  if (result.isError) throw new Error(JSON.stringify(result.content));
}

function readEvents(response: Response) {
  if (!response.body) throw new Error("The event stream has no body");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let raw = "";
  let consumed = 0;
  const next = async () => {
    for (;;) {
      const end = raw.indexOf("\n\n", consumed);
      if (end >= 0) {
        const frame = raw.slice(consumed, end);
        consumed = end + 2;
        if (frame.startsWith("data: ")) return AnyEventSchema.parse(JSON.parse(frame.slice(6)));
        continue;
      }
      const chunk = await reader.read();
      if (chunk.done) return null;
      raw += decoder.decode(chunk.value, { stream: true });
    }
  };
  return { next, reader, raw: () => raw };
}

const liveHandles = () => process.getActiveResourcesInfo().filter((kind) => kind === "FSEventWrap" || kind === "Timeout").length;

async function handlesSettleAt(expected: number): Promise<number> {
  for (let round = 0; round < 40 && liveHandles() > expected; round++) await new Promise((resolve) => setImmediate(resolve));
  return liveHandles();
}

describe("Hub live sync: optimistic revision locking", () => {
  it("accepts a save only against the current head and otherwise answers 409 with the latest revision metadata", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.record({ offset: fc.integer({ min: -1, max: 1 }), wages: fc.integer({ min: 1, max: 900_000 }), mcp: fc.boolean() }), {
          minLength: 1,
          maxLength: 5,
        }),
        async (steps) => {
          const hub = await createReturn(1_000_000);
          let head = 1;
          let stored = 1_000_000;
          for (const [index, { offset, wages, mcp }] of steps.entries()) {
            const unique = (index + 2) * 1_000_000 + wages;
            if (mcp) {
              await mcpSetWages(hub.root, hub.id, unique);
              head += 1;
              stored = unique;
            }
            const expected = Math.max(1, head + offset);
            const response = await hub.save(expected, inputWith(unique + 1));
            if (expected === head) {
              expect(response.status).toBe(200);
              head += 1;
              stored = unique + 1;
              expect(PatchedSchema.parse(await response.json()).head).toBe(head);
            } else {
              expect(response.status).toBe(409);
              const text = await response.text();
              expect(ConflictSchema.parse(JSON.parse(text)).latest).toMatchObject({ revision: 1, head });
              for (const secret of [EMPLOYER, LABEL, hub.root]) expect(text).not.toContain(secret);
            }
            const read = await hub.read();
            expect(read.head).toBe(head);
            expect(read.input).toMatchObject({ w2s: [{ box1WagesCents: stored }] });
          }
        },
      ),
      { numRuns: 8 },
    );
  });

  it("still honors expectedRevision and never lets a metadata change through without it", async () => {
    const hub = await createReturn();
    expect((await hub.save(1, inputWith(1), { expectedRevision: 2 })).status).toBe(409);
    expect((await hub.save(1, inputWith(1), { status: "ready" })).status).toBe(400);
    expect((await call(hub.root, "PATCH", hub.path, { label: "Renamed" })).status).toBe(400);
    expect((await call(hub.root, "PATCH", hub.path, {})).status).toBe(400);
    expect((await hub.save(1, inputWith(2), { expectedRevision: 1 })).status).toBe(200);
  });

  it("reports when an attestation was stripped, and keeps it when the same return is sent again", async () => {
    const hub = await createReturn();
    const reviewed = inputWith(6_000_000, { reviewedWarnings: ["AMT_FORM_6251_TRIGGERED"] });
    const first = PatchedSchema.parse(await (await hub.save(1, reviewed)).json());
    expect(first).toEqual({ head: 2, adjusted: true });
    expect((await hub.read()).input).not.toHaveProperty("reviewedWarnings");
    expect(PatchedSchema.parse(await (await hub.save(2, reviewed)).json())).toEqual({ head: 3 });
    expect((await hub.read()).input).toMatchObject({ reviewedWarnings: ["AMT_FORM_6251_TRIGGERED"] });
  });
});

describe("Hub live sync: revision event stream", () => {
  it("emits the current revision and then every MCP write, undo and Hub save without return data", async () => {
    const hub = await createReturn();
    const response = await call(hub.root, "GET", `${hub.path}/events`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("no-store, no-transform");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    const events = readEvents(response);
    expect(await events.next()).toMatchObject({ workspaceId: hub.id, revision: 1 });
    await mcpSetWages(hub.root, hub.id, 7_654_321);
    expect(await events.next()).toMatchObject({ workspaceId: hub.id, revision: 2 });
    expect((await hub.save(2, inputWith(8_765_432))).status).toBe(200);
    expect(await events.next()).toMatchObject({ workspaceId: hub.id, revision: 3 });
    const undone = await dispatchWorkspaceTool("taxharness_workspace_undo", { workspace: hub.id }, { root: hub.root });
    expect(undone.isError).toBeUndefined();
    expect(await events.next()).toMatchObject({ workspaceId: hub.id, revision: 2 });
    for (const secret of [EMPLOYER, LABEL, "7654321", "8765432", hub.root, "w2s", "taxYear"]) expect(events.raw()).not.toContain(secret);
    await events.reader.cancel();
  });

  it("shares watchers per workspace and releases every watcher and timer when readers cancel or requests abort", async () => {
    const hub = await createReturn();
    const idle = await handlesSettleAt(0);
    for (const teardown of ["cancel", "abort"] as const) {
      const expectedInitial = teardown === "cancel" ? 1 : 2;
      const controllers = Array.from({ length: 4 }, () => new AbortController());
      const streams = [];
      for (const { signal } of controllers) {
        const response = await call(hub.root, "GET", `${hub.path}/events`, undefined, { signal });
        expect(response.status).toBe(200);
        const events = readEvents(response);
        expect(await events.next()).toMatchObject({ revision: expectedInitial });
        streams.push(events);
      }
      const activeHandles = liveHandles();
      expect(activeHandles).toBeGreaterThanOrEqual(idle + 2);
      expect(activeHandles).toBeLessThan(idle + 8);
      await mcpSetWages(hub.root, hub.id, teardown === "cancel" ? 6_111_111 : 6_222_222);
      const expectedRev = teardown === "cancel" ? 2 : 3;
      for (const events of streams) expect(await events.next()).toMatchObject({ workspaceId: hub.id, revision: expectedRev });
      const checkoffValue = teardown === "cancel" ? "a1" : "b2";
      expect(
        (await call(hub.root, "PATCH", hub.path, { checkoffs: { provider: "paper", set: { row1: checkoffValue }, remove: [] } })).status,
      ).toBe(200);
      for (const events of streams) expect(await events.next()).toEqual({ type: "checkoffs_changed", workspaceId: hub.id });
      if (teardown === "cancel") for (const { reader } of streams) await reader.cancel();
      else {
        for (const controller of controllers) controller.abort();
        for (const events of streams) expect(await events.next()).toBeNull();
      }
      expect(await handlesSettleAt(idle)).toBeLessThanOrEqual(idle);
    }
    expect((await call(hub.root, "HEAD", `${hub.path}/events`)).status).toBe(200);
    const aborted = new AbortController();
    aborted.abort();
    const abortedResponse = await call(hub.root, "GET", `${hub.path}/events`, undefined, { signal: aborted.signal });
    expect(abortedResponse.status).toBe(200);
    expect(await readEvents(abortedResponse).next()).toBeNull();
    expect(await handlesSettleAt(idle)).toBeLessThanOrEqual(idle);
  });

  it("caps per-workspace and total SSE connections with 429 and reclaims slots on disconnect without leaking HEAD or aborted requests", async () => {
    const hub = await createReturn();
    const idle = await handlesSettleAt(0);
    const openStreams: Array<{ reader: ReadableStreamDefaultReader<Uint8Array> }> = [];
    try {
      for (let i = 0; i < 4; i++) {
        const response = await call(hub.root, "GET", `${hub.path}/events`);
        expect(response.status).toBe(200);
        const events = readEvents(response);
        expect(await events.next()).toMatchObject({ revision: 1 });
        openStreams.push(events);
      }
      const fifth = await call(hub.root, "GET", `${hub.path}/events`);
      expect(fifth.status).toBe(429);
      expect(fifth.headers.get("cache-control")).toBe("no-store");
      expect(await fifth.json()).toEqual({ error: "too_many_connections" });

      expect((await call(hub.root, "HEAD", `${hub.path}/events`)).status).toBe(200);
      const aborted = new AbortController();
      aborted.abort();
      const abortedRes = await call(hub.root, "GET", `${hub.path}/events`, undefined, { signal: aborted.signal });
      expect(abortedRes.status).toBe(200);
      expect(await readEvents(abortedRes).next()).toBeNull();

      await openStreams.pop()?.reader.cancel();
      const reopened = await call(hub.root, "GET", `${hub.path}/events`);
      expect(reopened.status).toBe(200);
      const reopenedEvents = readEvents(reopened);
      expect(await reopenedEvents.next()).toMatchObject({ revision: 1 });
      openStreams.push(reopenedEvents);

      const extraHubs = [await createReturn(), await createReturn(), await createReturn()];
      const fifthHub = await createReturn();
      for (const other of extraHubs) {
        for (let i = 0; i < 4; i++) {
          const response = await call(other.root, "GET", `${other.path}/events`);
          expect(response.status).toBe(200);
          const events = readEvents(response);
          expect(await events.next()).toMatchObject({ revision: 1 });
          openStreams.push(events);
        }
      }
      const seventeenth = await call(fifthHub.root, "GET", `${fifthHub.path}/events`);
      expect(seventeenth.status).toBe(429);
      expect(seventeenth.headers.get("cache-control")).toBe("no-store");
      expect(await seventeenth.json()).toEqual({ error: "too_many_connections" });

      await openStreams.pop()?.reader.cancel();
      const recovered = await call(fifthHub.root, "GET", `${fifthHub.path}/events`);
      expect(recovered.status).toBe(200);
      const recoveredEvents = readEvents(recovered);
      expect(await recoveredEvents.next()).toMatchObject({ revision: 1 });
      openStreams.push(recoveredEvents);
    } finally {
      for (const { reader } of openStreams) await reader.cancel();
    }
    expect(await handlesSettleAt(idle)).toBeLessThanOrEqual(idle);
  });

  it("is loopback-only and answers 404 for unknown, malformed or deleted returns", async () => {
    const hub = await createReturn();
    const events = `${hub.path}/events`;
    const evilHost = { headers: { host: "taxharness.test" } };
    const evilOrigin = { headers: { ...LOOPBACK, origin: "https://evil.test" } };
    for (const init of [evilHost, evilOrigin]) expect((await call(hub.root, "GET", events, undefined, init)).status).toBe(403);
    expect((await app.request(events, { headers: LOOPBACK }, {})).status).toBe(503);
    for (const id of ["r2025-missing", "bad.id"]) {
      expect((await call(hub.root, "GET", `/api/hub/workspaces/${id}/events`)).status).toBe(404);
    }
    expect((await call(hub.root, "DELETE", `${hub.path}?revision=1`)).status).toBe(200);
    expect((await call(hub.root, "GET", events)).status).toBe(404);
  });
});

it("protects a newly filed return from background writes while allowing explicit saves", async () => {
  const { root, path, read, save } = await createReturn();
  expect((await call(root, "PATCH", path, { expectedRevision: 1, status: "filed" })).status).toBe(200);
  const value = inputWith(123456);
  expect((await call(root, "PATCH", path, { input: { automatic: true, expectedHead: 1, value } })).status).toBe(412);
  expect((await read()).head).toBe(1);
  expect((await save(1, value)).status).toBe(200);
  expect((await read()).head).toBe(2);
});
