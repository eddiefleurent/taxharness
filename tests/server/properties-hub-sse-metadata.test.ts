import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { createApp } from "../../src/server/app.js";
import { hubEventWatcherSnapshot } from "../../src/server/hub-events.js";
import { deleteHubIndexCache, readMetadataSafe } from "../../src/server/hub-events-metadata.js";
import * as hubModule from "../../src/workspace/hub.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const app = createApp();
const LOOPBACK = { host: "127.0.0.1:8787", "x-taxharness-request": "1", "content-type": "application/json" };
const EMPLOYER = "Private Employer Corp";
const HOUSEHOLD_LABEL = "Private Household Name";
const INITIAL_LABEL = "Initial Return Secret Label";
const IDLE_SNAPSHOT = { active: false, subscribers: 0, hasWatcher: false, activeTimers: 0 };

const CreatedSchema = z.object({ entry: z.object({ workspaceId: z.string(), revision: z.number().int() }) });
const WorkspaceEventSchema = z.strictObject({
  type: z.literal("workspace_changed"),
  workspaceId: z.string(),
  revision: z.number().int(),
  updatedAt: z.iso.datetime(),
  hubRevision: z.number().int().optional(),
  status: z.enum(["draft", "ready", "filed", "amended"]).optional(),
  archived: z.boolean().optional(),
});
const MetadataEventSchema = z.strictObject({
  type: z.literal("metadata_changed"),
  workspaceId: z.string(),
  revision: z.number().int(),
  status: z.enum(["draft", "ready", "filed", "amended"]),
  archived: z.boolean(),
  updatedAt: z.iso.datetime(),
});
const AnyEventSchema = z.union([WorkspaceEventSchema, MetadataEventSchema]);

const inputWith = (wagesCents: number) => ({
  taxYear: 2025,
  filingStatus: "single",
  state: "NC",
  w2s: [{ id: "w1", owner: "primary", employer: EMPLOYER, box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
});

async function call(root: string, method: string, path: string, body?: unknown, init: RequestInit = {}): Promise<Response> {
  const request = { method, headers: LOOPBACK, ...(body === undefined ? {} : { body: JSON.stringify(body) }), ...init };
  return app.request(path, request, { TAXHARNESS_HUB_ROOT: root });
}

async function createHubFixture() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-hub-sse-meta-")));
  roots.push(base);
  const root = join(base, "workspaces");
  const primary = CreatedSchema.parse(
    await (
      await call(root, "POST", "/api/hub/workspaces", {
        householdLabel: HOUSEHOLD_LABEL,
        taxYear: 2025,
        label: INITIAL_LABEL,
        input: inputWith(5_000_000),
      })
    ).json(),
  ).entry;
  const sibling = CreatedSchema.parse(
    await (
      await call(root, "POST", "/api/hub/workspaces", {
        householdLabel: "Sibling Household",
        taxYear: 2025,
        label: "Sibling Return",
        input: inputWith(4_000_000),
      })
    ).json(),
  ).entry;
  return {
    root,
    id: primary.workspaceId,
    path: `/api/hub/workspaces/${primary.workspaceId}`,
    siblingId: sibling.workspaceId,
    siblingPath: `/api/hub/workspaces/${sibling.workspaceId}`,
  };
}

function createEventReader(response: Response) {
  if (!response.body) throw new Error("Missing SSE response body");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let raw = "";
  let consumed = 0;

  const next = async (): Promise<z.infer<typeof AnyEventSchema> | null> => {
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

type Step =
  | { kind: "status"; status: "draft" | "ready" | "filed" | "amended" }
  | { kind: "label"; suffix: number }
  | { kind: "archive"; archived: boolean }
  | { kind: "input"; wagesCents: number }
  | { kind: "mcp"; wagesCents: number }
  | { kind: "sibling"; status: "draft" | "ready" | "filed" | "amended" };

const stepArb: fc.Arbitrary<Step> = fc.oneof(
  fc.record({
    kind: fc.constant("status" as const),
    status: fc.constantFrom("draft" as const, "ready" as const, "filed" as const, "amended" as const),
  }),
  fc.record({ kind: fc.constant("label" as const), suffix: fc.integer({ min: 1, max: 9999 }) }),
  fc.record({ kind: fc.constant("archive" as const), archived: fc.boolean() }),
  fc.record({ kind: fc.constant("input" as const), wagesCents: fc.integer({ min: 100_000, max: 9_000_000 }) }),
  fc.record({ kind: fc.constant("mcp" as const), wagesCents: fc.integer({ min: 100_000, max: 9_000_000 }) }),
  fc.record({
    kind: fc.constant("sibling" as const),
    status: fc.constantFrom("draft" as const, "ready" as const, "filed" as const, "amended" as const),
  }),
);

describe("Hub SSE metadata change stream", () => {
  it("emits metadata_changed for status, label, and archive updates without leaking secrets or emitting spurious events on input-only or sibling writes", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(stepArb, { minLength: 3, maxLength: 10 }), async (steps) => {
        const hub = await createHubFixture();
        const secrets: string[] = [EMPLOYER, HOUSEHOLD_LABEL, INITIAL_LABEL, hub.root];
        const response = await call(hub.root, "GET", `${hub.path}/events`);
        expect(response.status).toBe(200);
        const events = createEventReader(response);
        try {
          expect(await events.next()).toMatchObject({ type: "workspace_changed", workspaceId: hub.id, revision: 1 });
          let head = 1;
          let entryRevision = 1;
          let siblingRevision = 1;
          let status: "draft" | "ready" | "filed" | "amended" = "draft";
          let archived = false;

          for (const [idx, step] of steps.entries()) {
            if (step.kind === "status") {
              const res = await call(hub.root, "PATCH", hub.path, { expectedRevision: entryRevision, status: step.status });
              expect(res.status).toBe(200);
              entryRevision += 1;
              status = step.status;
              expect(await events.next()).toMatchObject({
                type: "metadata_changed",
                workspaceId: hub.id,
                revision: entryRevision,
                status,
                archived,
              });
            } else if (step.kind === "label") {
              const nextLabel = `Secret Label ${idx}-${step.suffix}`;
              secrets.push(nextLabel);
              const res = await call(hub.root, "PATCH", hub.path, { expectedRevision: entryRevision, label: nextLabel });
              expect(res.status).toBe(200);
              entryRevision += 1;
              expect(await events.next()).toMatchObject({
                type: "metadata_changed",
                workspaceId: hub.id,
                revision: entryRevision,
                status,
                archived,
              });
            } else if (step.kind === "archive") {
              const res = await call(hub.root, "PATCH", hub.path, { expectedRevision: entryRevision, archived: step.archived });
              expect(res.status).toBe(200);
              entryRevision += 1;
              archived = step.archived;
              expect(await events.next()).toMatchObject({
                type: "metadata_changed",
                workspaceId: hub.id,
                revision: entryRevision,
                status,
                archived,
              });
            } else if (step.kind === "input") {
              const wages = (idx + 2) * 1_000_000 + step.wagesCents;
              secrets.push(String(wages));
              const res = await call(hub.root, "PATCH", hub.path, { input: { expectedHead: head, value: inputWith(wages) } });
              expect(res.status).toBe(200);
              head += 1;
              expect(await events.next()).toMatchObject({ type: "workspace_changed", workspaceId: hub.id, revision: head });
            } else if (step.kind === "mcp") {
              const wages = (idx + 2) * 1_000_000 + step.wagesCents;
              secrets.push(String(wages));
              const operations = [{ op: "update", collection: "w2s", id: "w1", changes: { box1WagesCents: wages } }];
              const patched = await dispatchWorkspaceTool(
                "taxharness_workspace_patch",
                { workspace: hub.id, operations },
                { root: hub.root },
              );
              expect(patched.isError).toBeUndefined();
              head += 1;
              expect(await events.next()).toMatchObject({ type: "workspace_changed", workspaceId: hub.id, revision: head });
            } else {
              const res = await call(hub.root, "PATCH", hub.siblingPath, { expectedRevision: siblingRevision, status: step.status });
              expect(res.status).toBe(200);
              siblingRevision += 1;
            }
          }

          const sentinelRes = await call(hub.root, "PATCH", hub.path, { expectedRevision: entryRevision, label: "Final Sentinel Label" });
          expect(sentinelRes.status).toBe(200);
          secrets.push("Final Sentinel Label");
          entryRevision += 1;
          expect(await events.next()).toMatchObject({
            type: "metadata_changed",
            workspaceId: hub.id,
            revision: entryRevision,
            status,
            archived,
          });
          for (const secret of secrets) expect(events.raw()).not.toContain(secret);
        } finally {
          await events.reader.cancel();
        }
        expect(hubEventWatcherSnapshot(hub.root, hub.id)).toEqual(IDLE_SNAPSHOT);
      }),
      { numRuns: 10 },
    );
  });

  it("fans out metadata_changed to all subscribers and releases all watchers and timers on cancel, abort, or delete", async () => {
    const hub = await createHubFixture();
    expect(hubEventWatcherSnapshot(hub.root, hub.id)).toEqual(IDLE_SNAPSHOT);
    let entryRevision = 1;

    for (const teardown of ["cancel", "abort"] as const) {
      const controllers = Array.from({ length: 3 }, () => new AbortController());
      const streams = [];
      for (const { signal } of controllers) {
        const res = await call(hub.root, "GET", `${hub.path}/events`, undefined, { signal });
        expect(res.status).toBe(200);
        const reader = createEventReader(res);
        expect(await reader.next()).toMatchObject({ type: "workspace_changed", workspaceId: hub.id, revision: 1 });
        streams.push(reader);
      }
      expect(hubEventWatcherSnapshot(hub.root, hub.id)).toEqual({ active: true, subscribers: 3, hasWatcher: true, activeTimers: 2 });

      const nextStatus = teardown === "cancel" ? "ready" : "filed";
      expect((await call(hub.root, "PATCH", hub.path, { expectedRevision: entryRevision, status: nextStatus })).status).toBe(200);
      entryRevision += 1;
      for (const stream of streams) {
        expect(await stream.next()).toMatchObject({
          type: "metadata_changed",
          workspaceId: hub.id,
          revision: entryRevision,
          status: nextStatus,
          archived: false,
        });
      }

      if (teardown === "cancel") {
        for (const stream of streams) await stream.reader.cancel();
      } else {
        for (const controller of controllers) controller.abort();
        for (const stream of streams) expect(await stream.next()).toBeNull();
      }
      expect(hubEventWatcherSnapshot(hub.root, hub.id)).toEqual(IDLE_SNAPSHOT);
    }

    const res = await call(hub.root, "GET", `${hub.path}/events`);
    expect(res.status).toBe(200);
    const stream = createEventReader(res);
    expect(await stream.next()).toMatchObject({ type: "workspace_changed", workspaceId: hub.id, revision: 1 });
    expect((await call(hub.root, "DELETE", `${hub.path}?revision=${entryRevision}`)).status).toBe(200);
    expect(await stream.next()).toBeNull();
    expect(hubEventWatcherSnapshot(hub.root, hub.id)).toEqual(IDLE_SNAPSHOT);
  });

  it("includes privacy-safe hub metadata in the initial connected frame after a rename", async () => {
    const hub = await createHubFixture();
    const renamed = "Renamed While Hidden Secret";
    expect((await call(hub.root, "PATCH", hub.path, { expectedRevision: 1, label: renamed, status: "ready" })).status).toBe(200);
    const res = await call(hub.root, "GET", `${hub.path}/events`);
    expect(res.status).toBe(200);
    const stream = createEventReader(res);
    try {
      const initial = await stream.next();
      expect(initial).toMatchObject({
        type: "workspace_changed",
        workspaceId: hub.id,
        revision: 1,
        hubRevision: 2,
        status: "ready",
        archived: false,
      });
      expect(stream.raw()).not.toContain(renamed);
    } finally {
      await stream.reader.cancel();
    }
    expect(hubEventWatcherSnapshot(hub.root, hub.id)).toEqual(IDLE_SNAPSHOT);
  });

  it("skips re-reading hub-index.json when its stat signature is unchanged and shares parsed entries across returns", async () => {
    const hub = await createHubFixture();
    deleteHubIndexCache(hub.root);
    const readSpy = vi.spyOn(hubModule, "readHubIndex");
    try {
      const first = readMetadataSafe(hub.root, hub.id);
      const second = readMetadataSafe(hub.root, hub.id);
      const sibling = readMetadataSafe(hub.root, hub.siblingId);
      expect(readSpy).toHaveBeenCalledTimes(1);
      expect(first).not.toBeNull();
      expect(first).not.toBe("busy");
      expect(second).toEqual(first);
      expect(sibling).not.toBeNull();
      expect(sibling).not.toBe("busy");

      expect((await call(hub.root, "PATCH", hub.path, { expectedRevision: 1, label: "Updated Name" })).status).toBe(200);
      const updated = readMetadataSafe(hub.root, hub.id);
      expect(readSpy).toHaveBeenCalledTimes(2);
      expect(updated).not.toBeNull();
      expect(updated).not.toBe("busy");
      if (updated && updated !== "busy") expect(updated.event.revision).toBe(2);

      deleteHubIndexCache(hub.root);
      readMetadataSafe(hub.root, hub.id);
      expect(readSpy).toHaveBeenCalledTimes(3);
    } finally {
      readSpy.mockRestore();
      deleteHubIndexCache(hub.root);
    }
  });
});
