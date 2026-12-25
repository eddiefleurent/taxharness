import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { createApp } from "../../src/server/app.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import type { HubSyncApi } from "../../src/ui/hub/hub-client.js";
import { createHubSync, type HubSyncStatus } from "../../src/ui/hub/hub-sync.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const app = createApp();
const LOOPBACK = { host: "127.0.0.1:8787", "x-taxharness-request": "1", "content-type": "application/json" };
const CreatedSchema = z.object({ entry: z.object({ workspaceId: z.string() }) });
const ReadSchema = z.object({ head: z.number(), input: z.record(z.string(), z.unknown()) });
const SavedSchema = z.object({ head: z.number(), adjusted: z.boolean().optional() });

const draftWith = (wagesCents: number): TaxReturnInputDraft => ({
  taxYear: 2025,
  filingStatus: "single",
  state: "NC",
  w2s: [{ id: "w1", owner: "primary", employer: "Jordan Example Works", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
});
const wagesOf = (input: unknown) => TaxReturnInputSchema.parse(input).w2s?.[0]?.box1WagesCents;

async function filedReturn(wagesCents: number) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-hub-retry-")));
  roots.push(base);
  const env = { TAXHARNESS_HUB_ROOT: join(base, "workspaces") };
  const call = async (method: string, path: string, body?: unknown) =>
    app.request(path, { method, headers: LOOPBACK, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, env);
  const body = { householdLabel: "Household", taxYear: 2025, label: "Return", input: draftWith(wagesCents) };
  const { entry } = CreatedSchema.parse(await (await call("POST", "/api/hub/workspaces", body)).json());
  const path = `/api/hub/workspaces/${entry.workspaceId}`;
  expect((await call("PATCH", path, { expectedRevision: 1, status: "filed" })).status).toBe(200);
  return {
    id: entry.workspaceId,
    read: async () => ReadSchema.parse(await (await call("GET", path)).json()),
    save: (expectedHead: number, value: unknown, automatic: boolean) => call("PATCH", path, { input: { automatic, expectedHead, value } }),
  };
}

async function until(reached: () => boolean): Promise<void> {
  for (let round = 0; round < 400 && !reached(); round++) await new Promise((resolve) => setTimeout(resolve, 5));
  expect(reached()).toBe(true);
}

describe("Hub sync: explicit saves that fail transiently", () => {
  it("retries the chosen snapshot as explicit until a later edit or reload supersedes it", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          wages: fc.uniqueArray(fc.integer({ min: 100_000, max: 9_999_999 }), { minLength: 4, maxLength: 4 }),
          entry: fc.constantFrom("keepMine", "flush"),
          followUp: fc.constantFrom("recover", "edit", "revert", "reload"),
          failures: fc.integer({ min: 1, max: 4 }),
        }),
        async ({ wages: [initial = 0, chosen = 0, remote = 0, later = 0], entry, followUp, failures }) => {
          const hub = await filedReturn(initial);
          let local = draftWith(initial);
          let status: HubSyncStatus = "saved";
          let down = false;
          const refused: Array<number | undefined> = [];
          const api: HubSyncApi = {
            async read() {
              const { head, input } = await hub.read();
              return { kind: "read", head, input: TaxReturnInputSchema.parse(input) };
            },
            async save(_id, expectedHead, value, explicit = false) {
              if (down) {
                refused.push(wagesOf(value));
                return { kind: "failed" };
              }
              const response = await hub.save(expectedHead, value, !explicit);
              if (response.status === 412) return { kind: "filed" };
              if (response.status === 409) return { kind: "conflict" };
              const saved = SavedSchema.parse(await response.json());
              return { kind: "saved", head: saved.head, adjusted: saved.adjusted === true };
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
            debounceMs: 1,
            retryMs: 1,
          });
          try {
            sync.attach({ workspaceId: hub.id, taxYear: 2025, head: 1 }, local);
            local = draftWith(chosen);
            let stored = initial;
            let head = 1;
            if (entry === "keepMine") {
              expect((await hub.save(1, draftWith(remote), false)).status).toBe(200);
              stored = remote;
              head = 2;
              sync.noteRemote(2);
              await sync.flush();
              expect(status).toBe("conflict");
            }
            down = true;
            if (entry === "keepMine") await sync.keepMine();
            else expect(await sync.flush(true)).toBe(false);
            await until(() => refused.length >= failures);
            expect(status).toBe("retrying");

            if (followUp === "reload") {
              await sync.reloadLatest(() => undefined);
              expect(wagesOf(local)).toBe(stored);
              local = draftWith(later);
              sync.noteLocal();
            } else if (followUp !== "recover") {
              local = draftWith(later);
              sync.noteLocal();
              await until(() => refused.includes(later));
              if (followUp === "revert") {
                local = draftWith(chosen);
                sync.noteLocal();
              }
            }
            down = false;
            await until(() => status === "saved" || status === "filed");

            expect(status).toBe(followUp === "recover" ? "saved" : "filed");
            expect(sync.hasUnsaved()).toBe(followUp !== "recover");
            const after = await hub.read();
            expect(wagesOf(after.input)).toBe(followUp === "recover" ? chosen : stored);
            expect(after.head).toBe(followUp === "recover" ? head + 1 : head);

            if (followUp === "recover") {
              local = draftWith(later);
              expect(await sync.flush()).toBe(false);
              expect(status).toBe("filed");
              expect(wagesOf((await hub.read()).input)).toBe(chosen);
            }
          } finally {
            sync.detach();
          }
        },
      ),
      { numRuns: 24 },
    );
  });

  it("never lets a spent or superseded Save click authorise a later autosave over a newer filed return", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          wages: fc.uniqueArray(fc.integer({ min: 100_000, max: 9_999_999 }), { minLength: 3, maxLength: 3 }),
          click: fc.constantFrom("unchanged", "failedThenReverted"),
        }),
        async ({ wages: [initial = 0, chosen = 0, remote = 0], click }) => {
          const hub = await filedReturn(initial);
          let local = draftWith(initial);
          let status: HubSyncStatus = "saved";
          let down = false;
          const api: HubSyncApi = {
            async read() {
              const { head, input } = await hub.read();
              return { kind: "read", head, input: TaxReturnInputSchema.parse(input) };
            },
            async save(_id, expectedHead, value, explicit = false) {
              if (down) return { kind: "failed" };
              const response = await hub.save(expectedHead, value, !explicit);
              if (response.status === 412) return { kind: "filed" };
              if (response.status === 409) return { kind: "conflict" };
              return { kind: "saved", ...SavedSchema.parse(await response.json()), adjusted: false };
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
            debounceMs: 1,
            retryMs: 1,
          });
          try {
            sync.attach({ workspaceId: hub.id, taxYear: 2025, head: 1 }, local);
            if (click === "unchanged") {
              expect(await sync.flush(true)).toBe(true);
            } else {
              down = true;
              local = draftWith(chosen);
              expect(await sync.flush(true)).toBe(false);
              local = draftWith(initial);
            }
            expect((await hub.save(1, draftWith(remote), false)).status).toBe(200);
            sync.noteRemote(2);
            await until(() => wagesOf(local) === remote);
            down = false;

            local = draftWith(click === "unchanged" ? initial : chosen);
            sync.noteLocal();
            await until(() => status === "saved" || status === "filed");

            expect(status).toBe("filed");
            expect(sync.hasUnsaved()).toBe(true);
            const after = await hub.read();
            expect(wagesOf(after.input)).toBe(remote);
            expect(after.head).toBe(2);
          } finally {
            sync.detach();
          }
        },
      ),
      { numRuns: 12 },
    );
  });
});
