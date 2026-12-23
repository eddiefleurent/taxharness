import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { loadDraft, saveDraft } from "../../src/ui/draft/draft-store.js";
import { deleteHubReturn, readHubReturnInput, saveHubReturnInput } from "../../src/workspace/hub.js";
import {
  byTestId,
  createHubWorkbench,
  HUB_RETURN,
  press,
  pressButton,
  pressInDialog,
  serveHub,
  typeWages,
  wagesInput,
  waitFor,
} from "../helpers/hub-workbench-harness.js";

const REMEMBERED = "taxharness:hub-active-return:v1";
const WAGES_TICK = 'input[aria-label="Mark W-2 #1 (primary) Box 1 Wages as entered"]';
const OPTIONS = { taxYear: 2025, filingStatus: "single", state: "none", roundingMode: "wholeDollar" } as const;
const NOW = "2026-02-02T00:00:00.000Z";

const withWages = (cents: number): TaxReturnInputDraft => ({
  ...HUB_RETURN,
  w2s: (HUB_RETURN.w2s ?? []).map((w2) => ({ ...w2, box1WagesCents: cents })),
});
const status = () => byTestId("hub-sync-status")?.dataset.status ?? null;
const shownWages = () => Number(wagesInput()?.value.replaceAll(",", ""));
const tick = () => document.querySelector<HTMLInputElement>(WAGES_TICK);

type Hub = ReturnType<typeof createHubWorkbench>;

function stored(hub: Hub, id: string) {
  const read = readHubReturnInput(hub.root, id);
  if (!read.ok) throw new Error(read.error);
  const { w2s } = read.value.input;
  return { head: read.value.head, wages: Array.isArray(w2s) ? w2s[0]?.box1WagesCents : undefined };
}

async function waitForWages(dollars: number): Promise<void> {
  await pressButton("2. Review");
  await waitFor(() => shownWages() === dollars);
}

async function openRunner(): Promise<void> {
  await pressButton("4. File");
  await press(() => byTestId("sheet-view-runner"));
  await press(() => byTestId("runner-provider-freetaxusa"));
  await waitFor(() => tick() !== null);
}

async function openWithDeviceDraft(hub: Hub, id: string): Promise<void> {
  await hub.mount();
  await hub.open(id);
  await pressButton("2. Review");
  await waitFor(() => status() === "saved");
  saveDraft({ taxInput: HUB_RETURN, options: OPTIONS, confirmations: {}, importWarnings: [], answers: { jobs: "2" } });
  await hub.leavePage();
  await hub.mount();
  await waitFor(() => status() === "saved");
}

describe("reopening the active Hub return after a page reload", () => {
  it("rebinds auto-save, live sync and runner checkoffs without a device draft", async () => {
    const hub = createHubWorkbench();
    const id = hub.create("Alpha");
    hub.create("Beta");
    await hub.mount();
    await hub.open(id);
    await openRunner();
    await press(tick);
    await waitFor(() => hub.requests.includes(`PATCH /api/hub/workspaces/${id}`));
    expect(hub.win.sessionStorage.getItem(REMEMBERED)).not.toMatch(/Alpha|Synthetic|6000000/);

    await hub.leavePage();
    expect(hub.streams.size).toBe(0);
    await hub.mount();
    await waitFor(() => status() === "saved");
    expect(byTestId("hub-drawer-open")?.textContent).toContain("Alpha");
    await openRunner();
    await waitFor(() => tick()?.checked === true);

    await typeWages("61000");
    await waitFor(() => stored(hub, id).head === 2);
    expect(stored(hub, id).wages).toBe(61_000_00);
    await waitFor(() => status() === "saved");
    saveHubReturnInput(hub.root, id, 2, { ...withWages(77_000_00) }, NOW);
    await waitForWages(77_000);
    expect(status()).toBe("remote");
    expect(hub.streams.size).toBe(1);
  }, 30_000);

  it("forgets the return after Clear return, a sample, or saving as a new return", async () => {
    const leaveWays: ((hub: Hub) => Promise<void>)[] = [
      async () => {
        await pressButton("Clear return");
        await pressInDialog("Clear return");
      },
      async () => {
        await pressButton("Load Sample Return");
        await press(() => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Load sample") ?? null);
      },
      async () => {
        await pressButton("Returns Hub");
        await pressButton("Save as a new return instead");
      },
    ];
    for (const leaveReturn of leaveWays) {
      const hub = createHubWorkbench();
      const id = hub.create("Alpha");
      await hub.mount();
      await hub.open(id);
      await waitFor(() => hub.win.sessionStorage.getItem(REMEMBERED) !== null);
      await leaveReturn(hub);
      await waitFor(() => status() === null);
      expect(hub.win.sessionStorage.getItem(REMEMBERED)).toBeNull();
      await hub.leavePage();
      const before = hub.requests.length;
      await hub.mount();
      expect(hub.requests.slice(before)).toEqual([]);
      expect(status()).toBeNull();
      await hub.leavePage();
    }
  }, 30_000);

  it("forgets a return that was deleted while the page was closed", async () => {
    const hub = createHubWorkbench();
    const id = hub.create("Alpha");
    await hub.mount();
    await hub.open(id);
    await hub.leavePage();
    deleteHubReturn(hub.root, id, 1);
    await hub.mount();
    await waitFor(() => hub.win.sessionStorage.getItem(REMEMBERED) === null);
    expect(status()).toBeNull();
  }, 15_000);

  it("keeps device answers, and loads a revision saved while the page was closed", async () => {
    const hub = createHubWorkbench();
    const id = hub.create("Alpha");
    await openWithDeviceDraft(hub, id);
    await hub.leavePage();
    saveHubReturnInput(hub.root, id, 1, { ...withWages(88_000_00) }, NOW);
    await hub.mount();
    await waitForWages(88_000);
    expect(byTestId("hub-conflict")).toBeNull();
    expect(stored(hub, id)).toEqual({ head: 2, wages: 88_000_00 });
    await hub.leavePage();
    expect(loadDraft()?.answers).toEqual({ jobs: "2" });
  }, 15_000);

  it("reopens over an unrelated device draft without replacing that draft", async () => {
    const hub = createHubWorkbench();
    const id = hub.create("Alpha");
    await hub.mount();
    await hub.open(id);
    await hub.leavePage();
    saveDraft({ taxInput: withWages(12_000_00), options: OPTIONS, confirmations: {}, importWarnings: [] });
    await hub.mount();
    await waitForWages(60_000);
    await typeWages("61000");
    await waitFor(() => stored(hub, id).wages === 61_000_00);
    await hub.leavePage();
    expect(loadDraft()?.taxInput).toEqual(withWages(12_000_00));
  }, 15_000);

  it("saves edits the server missed, or asks when the return also changed there", async () => {
    for (const changedElsewhere of [false, true]) {
      const hub = createHubWorkbench();
      const id = hub.create("Alpha");
      await openWithDeviceDraft(hub, id);
      hub.server.offline = true;
      await typeWages("65000");
      await waitFor(() => status() === "retrying");
      await hub.leavePage();
      if (changedElsewhere) saveHubReturnInput(hub.root, id, 1, { ...withWages(99_000_00) }, NOW);
      hub.server.offline = false;
      await hub.mount();
      await waitForWages(65_000);
      if (changedElsewhere) {
        await waitFor(() => byTestId("hub-conflict") !== null);
        expect(stored(hub, id)).toEqual({ head: 2, wages: 99_000_00 });
        await pressButton("Keep mine");
      }
      await waitFor(() => status() === "saved" && stored(hub, id).wages === 65_000_00);
      await hub.leavePage();
      hub.win.localStorage.clear();
    }
  }, 30_000);

  it("retries while the server starts, then says so and lets go", async () => {
    const hub = createHubWorkbench();
    const id = hub.create("Alpha");
    await hub.mount();
    await hub.open(id);
    await hub.leavePage();
    hub.server.offline = true;
    await hub.mount();
    await waitFor(() => hub.requests.filter((request) => request === `GET /api/hub/workspaces/${id}`).length >= 3);
    hub.server.offline = false;
    await waitFor(() => status() === "saved");

    await hub.leavePage();
    hub.server.offline = true;
    await hub.mount();
    await waitFor(() => document.body.textContent?.includes("could not reopen your last Returns Hub return") === true);
    expect(hub.win.sessionStorage.getItem(REMEMBERED)).toBeNull();
    expect((await serveHub(hub.root, `/api/hub/workspaces/${id}`)).status).toBe(200);
  }, 30_000);
});
