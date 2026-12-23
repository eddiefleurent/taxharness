import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { loadDraft, saveDraft } from "../../src/ui/draft/draft-store.js";
import { readHubReturnInput } from "../../src/workspace/hub.js";
import { byTestId, createHubWorkbench, HUB_RETURN, pressButton, typeWages, wagesInput, waitFor } from "../helpers/hub-workbench-harness.js";

const withWages = (taxYear: 2024 | 2025, cents: number): TaxReturnInputDraft => ({
  ...HUB_RETURN,
  taxYear,
  w2s: (HUB_RETURN.w2s ?? []).map((w2) => ({ ...w2, box1WagesCents: cents })),
});
const keepOnDevice = (taxInput: TaxReturnInputDraft, taxYear: 2024 | 2025) =>
  saveDraft({
    taxInput,
    options: { taxYear, filingStatus: "single", state: "none", roundingMode: "wholeDollar" },
    confirmations: {},
    importWarnings: [],
  });
const deviceWages = (taxYear: 2024 | 2025) => loadDraft(undefined, undefined, { taxYear })?.taxInput?.w2s?.[0]?.box1WagesCents;
const status = () => byTestId("hub-sync-status")?.dataset.status ?? null;

async function workbenchWithReturn() {
  const hub = createHubWorkbench();
  const id = hub.create("Alpha");
  await hub.mount();
  await hub.leavePage();
  return { hub, id };
}

async function waitForWages(dollars: number): Promise<void> {
  await pressButton("2. Review");
  await waitFor(() => Number(wagesInput()?.value.replaceAll(",", "")) === dollars);
}

function hubWages(root: string, id: string): unknown {
  const read = readHubReturnInput(root, id);
  const w2s = read.ok ? read.value.input.w2s : undefined;
  return Array.isArray(w2s) ? w2s[0]?.box1WagesCents : undefined;
}

describe("opening a Hub return while a draft is kept on this device", () => {
  it("leaves the kept draft alone, including its last unsaved edit, and saves edits to the Hub", async () => {
    const { hub, id } = await workbenchWithReturn();
    keepOnDevice(withWages(2025, 12_000_00), 2025);
    await hub.mount({ draftSaveDelayMs: 60_000 });
    await waitForWages(12_000);
    await typeWages("13000");
    await hub.open(id);
    expect(deviceWages(2025)).toBe(13_000_00);
    await waitForWages(60_000);
    await typeWages("61000");
    await waitFor(() => hubWages(hub.root, id) === 61_000_00);
    await hub.leavePage();
    expect(deviceWages(2025)).toBe(13_000_00);

    await hub.mount();
    await waitForWages(61_000);
    await pressButton("Returns Hub");
    await pressButton("Save as a new return instead");
    await waitFor(() => status() === null);
    await hub.leavePage();
    await hub.mount();
    await waitForWages(13_000);
  }, 30_000);

  it("leaves a draft kept for the Hub return's year alone when another year is open", async () => {
    const { hub, id } = await workbenchWithReturn();
    keepOnDevice(withWages(2025, 25_000_00), 2025);
    await new Promise((resolve) => setTimeout(resolve, 5));
    keepOnDevice(withWages(2024, 24_000_00), 2024);
    await hub.mount({ draftSaveDelayMs: 0 });
    await waitForWages(24_000);
    await hub.open(id);
    await waitForWages(60_000);
    await typeWages("61000");
    await waitFor(() => hubWages(hub.root, id) === 61_000_00);
    await hub.leavePage();
    expect([deviceWages(2024), deviceWages(2025)]).toEqual([24_000_00, 25_000_00]);
  }, 30_000);

  it("still offers to keep a return on this device after leaving the Hub when nothing was kept before", async () => {
    const hub = createHubWorkbench();
    const id = hub.create("Alpha");
    await hub.mount();
    await hub.open(id);
    await waitForWages(60_000);
    expect(byTestId("draft-opt-in")).toBeNull();
    await pressButton("Returns Hub");
    await pressButton("Save as a new return instead");
    await waitFor(() => byTestId("draft-opt-in") !== null);
    expect(deviceWages(2025)).toBeUndefined();
  }, 15_000);

  it("does not offer to replace a saved draft that was never resumed", async () => {
    const { hub, id } = await workbenchWithReturn();
    keepOnDevice(withWages(2025, 25_000_00), 2025);
    await hub.mount({ canAutoRestore: false });
    await hub.open(id);
    await waitForWages(60_000);
    await pressButton("Returns Hub");
    await pressButton("Save as a new return instead");
    await waitFor(() => status() === null);
    expect(byTestId("draft-opt-in")).toBeNull();
    await hub.leavePage();
    expect(deviceWages(2025)).toBe(25_000_00);
  }, 15_000);
});
