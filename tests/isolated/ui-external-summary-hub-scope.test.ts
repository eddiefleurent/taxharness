import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  byTestId,
  createHubWorkbench,
  HUB_RETURN,
  press,
  pressButton,
  pressInDialog,
  typeInto,
  waitFor,
} from "../helpers/hub-workbench-harness.js";

const AGI = "external-input-federal:agi";
const typedAgi = () => byTestId<HTMLInputElement>(AGI)?.value;
const summaries = (storage: { length: number; key: (index: number) => string | null }) =>
  Array.from({ length: storage.length }, (_, index) => storage.key(index)).filter((key) => key?.endsWith(":summary"));

async function openTotals(expected: string): Promise<void> {
  await pressButton("4. File");
  await waitFor(() => typedAgi() === expected);
}

describe("external totals with the Returns Hub", () => {
  it("never shows one Hub return's typed totals on another, and gives each back its own", async () => {
    const hub = createHubWorkbench();
    const ids = [hub.create("Alpha"), hub.create("Beta"), hub.create("Gamma")];
    await hub.mount();
    const model = new Map<string, string>();
    const steps = fc.array(fc.record({ target: fc.constantFrom(...ids), text: fc.constantFrom("60000", "1", "59999.99") }), {
      minLength: 4,
      maxLength: 6,
    });
    await fc.assert(
      fc.asyncProperty(steps, async (visits) => {
        for (const { target, text } of visits) {
          await hub.open(target);
          await openTotals(model.get(target) ?? "");
          await typeInto(AGI, text);
          model.set(target, text);
        }
      }),
      { numRuns: 3 },
    );
  }, 60_000);

  it("keeps totals typed before saving, then drops them with Clear return and Delete", async () => {
    const hub = createHubWorkbench();
    const alpha = hub.create("Alpha");
    await hub.mount();
    await hub.open(alpha);
    await openTotals("");
    await typeInto(AGI, "111");
    await pressButton("Returns Hub");
    await pressButton("Save as a new return instead");
    await pressInDialog("Close");
    await openTotals("");
    await typeInto(AGI, "222");
    expect(summaries(hub.win.sessionStorage)).toHaveLength(2);

    await pressButton("Returns Hub");
    await press(() => byTestId("hub-save-current"));
    await waitFor(() => byTestId("hub-sync-status") !== null);
    await pressInDialog("Close");
    await openTotals("222");
    const stored = summaries(hub.win.sessionStorage);
    expect(stored).toHaveLength(2);
    expect(stored).not.toContain("taxharness:filing-runner:v1:2025:freetaxusa:summary");

    await pressButton("Clear return");
    await pressInDialog("Clear return");
    await waitFor(() => summaries(hub.win.sessionStorage).length === 1);
    expect(summaries(hub.win.sessionStorage)[0]).toContain(alpha);

    await pressButton("Returns Hub");
    const row = () => byTestId(`hub-return-${alpha}`);
    const rowButton = (label: string) => () =>
      [...(row()?.querySelectorAll("button") ?? [])].find((el) => el.textContent?.trim() === label && !el.disabled) ?? null;
    await press(rowButton("Archive"));
    await waitFor(() => row() === null);
    await press(() => document.querySelector<HTMLElement>(".hub-archived-toggle input"));
    await press(rowButton("Delete"));
    await press(rowButton("Delete permanently"));
    await waitFor(() => summaries(hub.win.sessionStorage).length === 0);
  }, 60_000);

  it("switches a cents return to whole dollars from the notice and keeps what was typed", async () => {
    const hub = createHubWorkbench();
    const [w2] = HUB_RETURN.w2s ?? [];
    if (!w2) throw new Error("W-2 missing");
    const id = hub.create("Cents", { ...HUB_RETURN, roundingMode: "cents", w2s: [{ ...w2, box1WagesCents: 60_000_49 }] });
    await hub.mount();
    await hub.open(id);
    await openTotals("");
    await typeInto(AGI, "60000");
    expect(byTestId("external-row-federal:agi")?.textContent).toContain("Differs");
    await press(() => byTestId("external-summary-whole-dollars"));
    await waitFor(() => byTestId("external-summary-cents-note") === null);
    expect(byTestId("external-row-federal:agi")?.textContent).toContain("Match");
    expect(typedAgi()).toBe("60000");
    expect(document.activeElement?.id).toBe("external-summary-title");
    await waitFor(() => hub.requests.some((request) => request === `PATCH /api/hub/workspaces/${id}`));
  }, 30_000);
});
