import { mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { createApp } from "../../src/server/app.js";
import { hubEventWatcherSnapshot } from "../../src/server/hub-events.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import type { HubSyncApi } from "../../src/ui/hub/hub-client.js";
import { createHubSync, type HubSyncStatus } from "../../src/ui/hub/hub-sync.js";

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
  hubRevision: z.number().int().optional(),
  status: z.enum(["draft", "ready", "filed", "amended"]).optional(),
  archived: z.boolean().optional(),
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

const IDLE_SNAPSHOT = { active: false, subscribers: 0, hasWatcher: false, activeTimers: 0 };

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
    expect(hubEventWatcherSnapshot(hub.root, hub.id)).toEqual(IDLE_SNAPSHOT);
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
      expect(hubEventWatcherSnapshot(hub.root, hub.id)).toMatchObject({ active: true, subscribers: 4, activeTimers: 2 });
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
      expect(hubEventWatcherSnapshot(hub.root, hub.id)).toEqual(IDLE_SNAPSHOT);
    }
    expect((await call(hub.root, "HEAD", `${hub.path}/events`)).status).toBe(200);
    const aborted = new AbortController();
    aborted.abort();
    const abortedResponse = await call(hub.root, "GET", `${hub.path}/events`, undefined, { signal: aborted.signal });
    expect(abortedResponse.status).toBe(200);
    expect(await readEvents(abortedResponse).next()).toBeNull();
    expect(hubEventWatcherSnapshot(hub.root, hub.id)).toEqual(IDLE_SNAPSHOT);
  });

  it("enforces per-workspace and global SSE caps with 429 and Retry-After across randomized connection lifecycles", async () => {
    const hubs = await Promise.all(Array.from({ length: 5 }, () => createReturn()));
    for (const target of hubs) expect(hubEventWatcherSnapshot(target.root, target.id)).toEqual(IDLE_SNAPSHOT);
    const assertTooMany = async (response: Response, root: string) => {
      expect(response.status).toBe(429);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("retry-after")).toBe("5");
      const text = await response.text();
      expect(JSON.parse(text)).toEqual({ error: "too_many_connections" });
      for (const secret of [EMPLOYER, LABEL, root]) expect(text).not.toContain(secret);
    };

    const seededStreams: Array<{ reader: ReadableStreamDefaultReader<Uint8Array> }> = [];
    try {
      for (let w = 0; w < 4; w++) {
        const target = hubs[w];
        if (!target) throw new Error("Missing workspace fixture");
        for (let i = 0; i < 4; i++) {
          const res = await call(target.root, "GET", `${target.path}/events`);
          expect(res.status).toBe(200);
          const events = readEvents(res);
          expect(await events.next()).toMatchObject({ workspaceId: target.id, revision: 1 });
          seededStreams.push(events);
        }
        await assertTooMany(await call(target.root, "GET", `${target.path}/events`), target.root);
      }
      const fifth = hubs[4];
      if (!fifth) throw new Error("Missing fifth workspace fixture");
      await assertTooMany(await call(fifth.root, "GET", `${fifth.path}/events`), fifth.root);
      expect((await call(fifth.root, "GET", "/api/hub/workspaces/r2025-missing/events")).status).toBe(404);
      expect((await call(fifth.root, "HEAD", `${fifth.path}/events`)).status).toBe(200);
      await seededStreams.pop()?.reader.cancel();
      const recovered = await call(fifth.root, "GET", `${fifth.path}/events`);
      expect(recovered.status).toBe(200);
      const recoveredEvents = readEvents(recovered);
      expect(await recoveredEvents.next()).toMatchObject({ workspaceId: fifth.id, revision: 1 });
      seededStreams.push(recoveredEvents);
    } finally {
      for (const { reader } of seededStreams) await reader.cancel();
    }
    for (const target of hubs) expect(hubEventWatcherSnapshot(target.root, target.id)).toEqual(IDLE_SNAPSHOT);

    const stepArb = fc.record({
      op: fc.constantFrom("connect", "cancel", "abort", "head", "preAborted"),
      workspace: fc.integer({ min: 0, max: 4 }),
    });
    await fc.assert(
      fc.asyncProperty(fc.array(stepArb, { minLength: 10, maxLength: 35 }), async (steps) => {
        const openByWs: Array<Array<{ reader: ReadableStreamDefaultReader<Uint8Array>; controller: AbortController }>> = Array.from(
          { length: 5 },
          () => [],
        );
        let totalOpen = 0;
        try {
          for (const { op, workspace } of steps) {
            const target = hubs[workspace];
            const bucket = openByWs[workspace];
            if (!target || !bucket) throw new Error("Invalid workspace index");
            if (op === "connect") {
              const controller = new AbortController();
              const response = await call(target.root, "GET", `${target.path}/events`, undefined, { signal: controller.signal });
              if (totalOpen >= 16 || bucket.length >= 4) {
                await assertTooMany(response, target.root);
              } else {
                expect(response.status).toBe(200);
                const events = readEvents(response);
                expect(await events.next()).toMatchObject({ workspaceId: target.id, revision: 1 });
                bucket.push({ reader: events.reader, controller });
                totalOpen += 1;
              }
            } else if (op === "cancel" && bucket.length > 0) {
              const item = bucket.pop();
              if (item) {
                await item.reader.cancel();
                totalOpen -= 1;
              }
            } else if (op === "abort" && bucket.length > 0) {
              const item = bucket.pop();
              if (item) {
                item.controller.abort();
                expect(await item.reader.read()).toEqual({ done: true, value: undefined });
                totalOpen -= 1;
              }
            } else if (op === "head") {
              expect((await call(target.root, "HEAD", `${target.path}/events`)).status).toBe(200);
            } else if (op === "preAborted") {
              const controller = new AbortController();
              controller.abort();
              const response = await call(target.root, "GET", `${target.path}/events`, undefined, { signal: controller.signal });
              expect(response.status).toBe(200);
              expect(await readEvents(response).next()).toBeNull();
            }
          }
        } finally {
          for (const bucket of openByWs) {
            for (const item of bucket) await item.reader.cancel();
          }
        }
        for (const target of hubs) expect(hubEventWatcherSnapshot(target.root, target.id)).toEqual(IDLE_SNAPSHOT);
      }),
      { numRuns: 12 },
    );
  });

  it("isolates workspace events and closes active streams immediately when a workspace is deleted", async () => {
    const hubA = await createReturn(5_000_000);
    const hubBCreated = CreatedSchema.parse(
      await (
        await call(hubA.root, "POST", "/api/hub/workspaces", {
          householdLabel: "Second household",
          taxYear: 2025,
          label: "Second return",
          input: inputWith(4_000_000),
        })
      ).json(),
    );
    const hubBId = hubBCreated.entry.workspaceId;
    const hubBPath = `/api/hub/workspaces/${hubBId}`;
    expect(hubEventWatcherSnapshot(hubA.root, hubA.id)).toEqual(IDLE_SNAPSHOT);
    expect(hubEventWatcherSnapshot(hubA.root, hubBId)).toEqual(IDLE_SNAPSHOT);
    const streamsA = [];
    const streamB = readEvents(await call(hubA.root, "GET", `${hubBPath}/events`));
    try {
      expect(await streamB.next()).toMatchObject({ workspaceId: hubBId, revision: 1 });
      for (let i = 0; i < 4; i++) {
        const res = await call(hubA.root, "GET", `${hubA.path}/events`);
        expect(res.status).toBe(200);
        const events = readEvents(res);
        expect(await events.next()).toMatchObject({ workspaceId: hubA.id, revision: 1 });
        streamsA.push(events);
      }
      expect(
        (await call(hubA.root, "PATCH", hubA.path, { checkoffs: { provider: "paper", set: { row1: "a1" }, remove: [] } })).status,
      ).toBe(200);
      for (const events of streamsA) expect(await events.next()).toEqual({ type: "checkoffs_changed", workspaceId: hubA.id });
      await mcpSetWages(hubA.root, hubA.id, 5_555_555);
      for (const events of streamsA) expect(await events.next()).toMatchObject({ workspaceId: hubA.id, revision: 2 });

      expect((await call(hubA.root, "DELETE", `${hubA.path}?revision=1`)).status).toBe(200);
      for (const events of streamsA) expect(await events.next()).toBeNull();
      expect(hubEventWatcherSnapshot(hubA.root, hubA.id)).toEqual(IDLE_SNAPSHOT);
      expect(hubEventWatcherSnapshot(hubA.root, hubBId)).toMatchObject({ active: true, subscribers: 1, activeTimers: 2 });
      expect((await call(hubA.root, "GET", `${hubA.path}/events`)).status).toBe(404);

      const aliasRoot = join(mkdtempSync(join(tmpdir(), "taxharness-hub-alias-")), "workspaces");
      roots.push(join(aliasRoot, ".."));
      symlinkSync(hubA.root, aliasRoot);
      const extraB = [];
      try {
        for (let i = 0; i < 3; i++) {
          const res = await call(aliasRoot, "GET", `${hubBPath}/events`);
          expect(res.status).toBe(200);
          const events = readEvents(res);
          expect(await events.next()).toMatchObject({ workspaceId: hubBId, revision: 1 });
          extraB.push(events);
        }
        const fifthViaAlias = await call(aliasRoot, "GET", `${hubBPath}/events`);
        expect(fifthViaAlias.status).toBe(429);
        expect(fifthViaAlias.headers.get("retry-after")).toBe("5");
        await mcpSetWages(hubA.root, hubBId, 4_444_444);
        expect(await streamB.next()).toMatchObject({ workspaceId: hubBId, revision: 2 });
        for (const events of extraB) expect(await events.next()).toMatchObject({ workspaceId: hubBId, revision: 2 });
      } finally {
        for (const events of extraB) await events.reader.cancel();
      }
      expect(streamB.raw()).not.toContain(hubA.id);
    } finally {
      for (const events of streamsA) await events.reader.cancel();
      await streamB.reader.cancel();
    }
    expect(hubEventWatcherSnapshot(hubA.root, hubA.id)).toEqual(IDLE_SNAPSHOT);
    expect(hubEventWatcherSnapshot(hubA.root, hubBId)).toEqual(IDLE_SNAPSHOT);
  });

  it("closes active SSE streams and reclaims slots when a workspace directory is deleted on disk while still indexed", async () => {
    const hub = await createReturn(5_000_000);
    const others = await Promise.all(Array.from({ length: 4 }, () => createReturn()));
    const fifth = await createReturn();
    expect(hubEventWatcherSnapshot(hub.root, hub.id)).toEqual(IDLE_SNAPSHOT);
    const streams = [];
    const replacementStreams: Array<{ reader: ReadableStreamDefaultReader<Uint8Array> }> = [];
    try {
      for (let i = 0; i < 4; i++) {
        const res = await call(hub.root, "GET", `${hub.path}/events`);
        expect(res.status).toBe(200);
        const events = readEvents(res);
        expect(await events.next()).toMatchObject({ workspaceId: hub.id, revision: 1 });
        streams.push(events);
      }
      const checkoffRes = await call(hub.root, "PATCH", hub.path, { checkoffs: { provider: "paper", set: { row1: "a1" }, remove: [] } });
      expect(checkoffRes.status).toBe(200);
      for (const events of streams) expect(await events.next()).toEqual({ type: "checkoffs_changed", workspaceId: hub.id });

      rmSync(join(hub.root, hub.id), { recursive: true, force: true });

      for (const events of streams) expect(await events.next()).toBeNull();
      expect(hubEventWatcherSnapshot(hub.root, hub.id)).toEqual(IDLE_SNAPSHOT);
      const listing = await (await call(hub.root, "GET", "/api/hub/workspaces")).json();
      expect(listing).toMatchObject({ households: [{ returns: [{ workspaceId: hub.id, state: "missing" }] }] });
      expect((await call(hub.root, "GET", `${hub.path}/events`)).status).toBe(404);

      for (const other of others) {
        for (let i = 0; i < 4; i++) {
          const res = await call(other.root, "GET", `${other.path}/events`);
          expect(res.status).toBe(200);
          const events = readEvents(res);
          expect(await events.next()).toMatchObject({ workspaceId: other.id, revision: 1 });
          replacementStreams.push(events);
        }
      }
      expect((await call(fifth.root, "GET", `${fifth.path}/events`)).status).toBe(429);
    } finally {
      for (const events of streams) await events.reader.cancel();
      for (const { reader } of replacementStreams) await reader.cancel();
    }
    expect(hubEventWatcherSnapshot(hub.root, hub.id)).toEqual(IDLE_SNAPSHOT);
    for (const other of others) expect(hubEventWatcherSnapshot(other.root, other.id)).toEqual(IDLE_SNAPSHOT);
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

it("resolves conflicts on filed returns via keepMine while keeping subsequent automatic saves guarded", async () => {
  const draftWith = (wagesCents: number): TaxReturnInputDraft => ({
    taxYear: 2025,
    filingStatus: "single",
    state: "NC",
    w2s: [{ id: "w1", owner: "primary", employer: EMPLOYER, box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
  });
  await fc.assert(
    fc.asyncProperty(
      fc.uniqueArray(fc.integer({ min: 100_000, max: 9_999_999 }), { minLength: 4, maxLength: 4 }),
      async ([initial, localEdit, remoteEdit, laterEdit]) => {
        if (initial === undefined || localEdit === undefined || remoteEdit === undefined || laterEdit === undefined) return;
        const hub = await createReturn(initial);
        expect((await call(hub.root, "PATCH", hub.path, { expectedRevision: 1, status: "filed" })).status).toBe(200);
        let local = draftWith(initial);
        let status: HubSyncStatus = "saved";
        const api: HubSyncApi = {
          async read() {
            const response = await call(hub.root, "GET", hub.path);
            if (response.status === 404) return { kind: "missing" };
            const parsed = ReadSchema.safeParse(await response.json());
            const input = parsed.success ? TaxReturnInputSchema.safeParse(parsed.data.input) : null;
            if (!parsed.success || !input?.success) return { kind: "failed" };
            return { kind: "read", head: parsed.data.head, input: input.data };
          },
          async save(_id, expectedHead, value, explicit = false) {
            const response = await call(hub.root, "PATCH", hub.path, { input: { automatic: !explicit, expectedHead, value } });
            if (response.status === 404) return { kind: "missing" };
            if (response.status === 412) return { kind: "filed" };
            if (response.status === 409) return { kind: "conflict" };
            const parsed = PatchedSchema.safeParse(await response.json());
            return parsed.success ? { kind: "saved", head: parsed.data.head, adjusted: parsed.data.adjusted === true } : { kind: "failed" };
          },
        };
        const sync = createHubSync({
          api,
          readLocal: () => local,
          commitPending: () => undefined,
          hasUncommitted: () => false,
          canSave: () => true,
          applyRemote: (input) => {
            local = input;
          },
          onStatus: (next) => {
            status = next;
          },
          debounceMs: 60_000,
          retryMs: 60_000,
        });
        try {
          sync.attach({ workspaceId: hub.id, taxYear: 2025, head: 1 }, local);
          local = draftWith(localEdit);
          expect(await sync.flush()).toBe(false);
          expect(status).toBe("filed");
          expect(sync.hasUnsaved()).toBe(true);
          expect(sync.leavingLosesEdits()).toBe(true);
          expect((await hub.read()).head).toBe(1);

          await mcpSetWages(hub.root, hub.id, remoteEdit);
          sync.noteRemote(2);
          await sync.flush();
          expect(status).toBe("conflict");
          expect(sync.hasUnsaved()).toBe(true);
          expect(sync.leavingLosesEdits()).toBe(true);
          expect((await hub.read()).input).toMatchObject({ w2s: [{ box1WagesCents: remoteEdit }] });

          await sync.keepMine();
          expect(status).toBe("saved");
          expect(sync.hasUnsaved()).toBe(false);
          expect(sync.leavingLosesEdits()).toBe(false);
          const resolved = await hub.read();
          expect(resolved.head).toBe(3);
          expect(resolved.input).toMatchObject({ w2s: [{ box1WagesCents: localEdit }] });

          local = draftWith(laterEdit);
          expect(await sync.flush()).toBe(false);
          expect(status).toBe("filed");
          expect(sync.hasUnsaved()).toBe(true);
          expect(sync.leavingLosesEdits()).toBe(true);
          const guarded = await hub.read();
          expect(guarded.head).toBe(3);
          expect(guarded.input).toMatchObject({ w2s: [{ box1WagesCents: localEdit }] });
        } finally {
          sync.detach();
        }
      },
    ),
    { numRuns: 8 },
  );
});
