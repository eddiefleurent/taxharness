import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { act, createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RUNNER_PROVIDERS } from "../../src/ui/review/filing-runner.js";
import { Workspace } from "../../src/ui/workbench/Workspace.js";
import { createHouseholdWithReturn, readHubReturnInput } from "../../src/workspace/hub.js";
import { RUNNER_PROVIDER_IDS } from "../../src/workspace/store.js";
import { actUntil } from "../helpers/act-settle.js";
import { hubEventSource, serveHub } from "../helpers/hub-workbench-harness.js";
import { mountStrict } from "../helpers/properties-ui-lifecycle-helpers.js";

const NOW = "2026-01-01T00:00:00.000Z";
const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.unstubAllGlobals();
});

const WAGES = 'input[aria-label="Mark W-2 #1 (primary) Box 1 Wages as entered"]';
const DEVICE_KEY = "taxharness:filing-runner:v1:2025:freetaxusa";

function hubFixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-runner-hub-")));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const create = (label: string) =>
    createHouseholdWithReturn(root, {
      householdLabel: label,
      taxYear: 2025,
      label,
      input: {
        taxYear: 2025,
        filingStatus: "single",
        state: "NC",
        roundingMode: "cents",
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 }],
      },
      now: NOW,
    }).entry.workspaceId;
  return { root, create };
}

const patchReturn = (root: string, id: string, body: unknown) =>
  serveHub(root, `/api/hub/workspaces/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", "X-TaxHarness-Request": "1" },
    body: JSON.stringify(body),
  });

async function storedCheckoffs(root: string, id: string): Promise<Record<string, Record<string, string>>> {
  const read: { checkoffs: Record<string, Record<string, string>> } = await (await serveHub(root, `/api/hub/workspaces/${id}`)).json();
  return read.checkoffs;
}

async function mountWorkbench(root: string) {
  vi.stubGlobal("fetch", async (path: string, init: RequestInit = {}) => serveHub(root, path, init));
  vi.stubGlobal("EventSource", hubEventSource(root, new Set<object>()));
  const props = { startWithSample: false, focusUpload: false, onHome: () => undefined };
  const dom = await mountStrict(createElement(Workspace, props), "http://127.0.0.1:8787/");
  cleanups.push(() => dom.cleanup());
  return dom;
}

const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const buttonLabelled = (label: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent?.trim().startsWith(label)) ?? null;
const press = async (find: () => HTMLElement | null) => {
  const target = await actUntil(find, 5000);
  await act(async () => target.click());
};
const wagesBox = () => document.querySelector<HTMLInputElement>(WAGES);
const waitChecked = (value: boolean) => actUntil(() => (wagesBox()?.checked === value ? true : null), 5000);

async function openFromDrawer(id: string): Promise<void> {
  await press(() => buttonLabelled("Returns Hub"));
  const row = await actUntil(() => byTestId(`hub-return-${id}`), 5000);
  await press(() => [...row.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Open") ?? null);
  await actUntil(() => (document.querySelector('[role="dialog"]') ? null : true), 5000);
}

async function openRunner(): Promise<void> {
  await press(() => buttonLabelled("4. File"));
  await press(() => byTestId("sheet-view-runner"));
  await press(() => byTestId("runner-provider-freetaxusa"));
  await actUntil(() => wagesBox(), 5000);
}

describe("Hub filing runner checkoffs", () => {
  it("accepts the same providers the runner offers", () => {
    expect([...RUNNER_PROVIDER_IDS]).toEqual(RUNNER_PROVIDERS.map(({ id }) => id));
  });

  it("applies per-row changes without bumping the return, matching a plain map model", async () => {
    const { root, create } = hubFixture();
    const id = create("Alpha");
    const model = new Map<string, Map<string, string>>();
    const hash = fc.constantFrom("a", "b", "c1", "zz9");
    const delta = fc.record({
      provider: fc.constantFrom(...RUNNER_PROVIDER_IDS),
      set: fc.dictionary(hash, hash, { maxKeys: 3 }),
      remove: fc.array(hash, { maxLength: 2 }),
    });
    await fc.assert(
      fc.asyncProperty(delta, async (change) => {
        expect((await patchReturn(root, id, { checkoffs: change })).status).toBe(200);
        const rows = model.get(change.provider) ?? new Map<string, string>();
        for (const key of change.remove) rows.delete(key);
        for (const [key, value] of Object.entries(change.set)) rows.set(key, value);
        model.set(change.provider, rows);
        const expected = Object.fromEntries([...model].map(([provider, map]) => [provider, Object.fromEntries(map)]));
        expect(await storedCheckoffs(root, id)).toEqual(expected);
      }),
      { numRuns: 40 },
    );
    const read = readHubReturnInput(root, id);
    expect(read.ok && [read.value.head, read.value.entry.revision]).toEqual([1, 1]);
  });

  it("refuses labels, amounts and unknown providers", async () => {
    const { root, create } = hubFixture();
    const id = create("Alpha");
    const bad = [
      { provider: "cashapp", set: { "Box 1 Wages": "a" }, remove: [] },
      { provider: "cashapp", set: { a: "$60,000.00" }, remove: [] },
      { provider: "turbo", set: { a: "b" }, remove: [] },
    ];
    for (const checkoffs of bad) expect((await patchReturn(root, id, { checkoffs })).ok).toBe(false);
    expect(await storedCheckoffs(root, id)).toEqual({});
  });

  it("keeps ticks with each Hub return, across remounts and changes made elsewhere", async () => {
    const { root, create } = hubFixture();
    const id = create("Alpha");
    const other = create("Beta");
    const first = await mountWorkbench(root);
    await openFromDrawer(id);
    await openRunner();
    await press(wagesBox);
    await waitChecked(true);
    const saved = await actUntil(async () => {
      const found = (await storedCheckoffs(root, id)).freetaxusa;
      return found && Object.keys(found).length === 1 ? found : null;
    }, 5000);
    expect(first.win.localStorage.getItem(DEVICE_KEY)).toBeNull();
    expect(readFileSync(join(root, id, "runner-checkoffs.json"), "utf8")).not.toMatch(/Wages|60,000|6000000/);

    await openFromDrawer(other);
    await openRunner();
    await waitChecked(false);
    await openFromDrawer(id);
    await openRunner();
    await waitChecked(true);

    await patchReturn(root, id, { checkoffs: { provider: "freetaxusa", set: {}, remove: Object.keys(saved ?? {}) } });
    await waitChecked(false);
    await patchReturn(root, id, { checkoffs: { provider: "freetaxusa", set: saved ?? {}, remove: [] } });
    await waitChecked(true);
  }, 30_000);

  it("moves device ticks into a newly saved return, and Clear return leaves no device ticks or totals", async () => {
    const { root, create } = hubFixture();
    const id = create("Alpha");
    const dom = await mountWorkbench(root);
    await openFromDrawer(id);
    await press(() => buttonLabelled("Returns Hub"));
    await press(() => buttonLabelled("Save as a new return instead"));
    await press(() => buttonLabelled("Close"));
    await openRunner();
    await press(wagesBox);
    await waitChecked(true);
    expect(dom.win.localStorage.getItem(DEVICE_KEY)).not.toBeNull();

    await press(() => buttonLabelled("Returns Hub"));
    await press(() => byTestId("hub-save-current"));
    await actUntil(() => (dom.win.localStorage.getItem(DEVICE_KEY) === null ? true : null), 5000);
    await press(() => buttonLabelled("Close"));
    await waitChecked(true);
    const households: { households: { returns: { workspaceId: string }[] }[] } = await (await serveHub(root, "/api/hub/workspaces")).json();
    const created = households.households.flatMap((entry) => entry.returns).find((entry) => entry.workspaceId !== id);
    if (!created) throw new Error("new return missing");
    expect(Object.keys((await storedCheckoffs(root, created.workspaceId)).freetaxusa ?? {})).toHaveLength(1);
    expect(await storedCheckoffs(root, id)).toEqual({});

    dom.win.localStorage.setItem(DEVICE_KEY, '{"a":"b"}');
    dom.win.sessionStorage.setItem(`${DEVICE_KEY}:summary`, '{"federal:agi":"60000"}');
    dom.win.localStorage.setItem(DEVICE_KEY.replace("2025", "2024"), '{"a":"b"}');
    await press(() => buttonLabelled("Clear return"));
    await press(() => [...document.querySelectorAll("button")].filter((b) => b.textContent?.trim() === "Clear return")[1] ?? null);
    await actUntil(() => (dom.win.localStorage.getItem(DEVICE_KEY) === null ? true : null), 5000);
    expect(dom.win.sessionStorage.getItem(`${DEVICE_KEY}:summary`)).toBeNull();
    expect(dom.win.localStorage.getItem(DEVICE_KEY.replace("2025", "2024"))).not.toBeNull();
    expect(Object.keys((await storedCheckoffs(root, created.workspaceId)).freetaxusa ?? {})).toHaveLength(1);
  }, 30_000);
});
