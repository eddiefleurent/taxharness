import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Window } from "happy-dom";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../../src/server/app.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { HubDrawer } from "../../src/ui/hub/HubDrawer.js";
import { actUntil } from "../helpers/act-settle.js";
import { setInputValue } from "../helpers/properties-ui-lifecycle-helpers.js";

const GLOBALS = [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "HTMLInputElement",
  "HTMLSelectElement",
  "HTMLButtonElement",
  "HTMLFormElement",
  "SVGElement",
  "Element",
  "Node",
  "Text",
  "Event",
  "KeyboardEvent",
  "MouseEvent",
  "FocusEvent",
] as const;
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.unstubAllGlobals();
});

const input2025 = (priorShortTermLossCarryforwardCents: number): TaxReturnInputDraft => ({
  taxYear: 2025,
  filingStatus: "single",
  state: "NC",
  w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 }],
  priorShortTermLossCarryforwardCents,
});

async function mount(options: { hub: boolean; taxInput: TaxReturnInputDraft | null; url?: string }) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-ui-hub-")));
  const app = createApp();
  const win = new Window({ url: options.url ?? "http://127.0.0.1:8787/" });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const key of GLOBALS) vi.stubGlobal(key, key === "window" ? win : Reflect.get(win, key));
  const requests: string[] = [];
  vi.stubGlobal("fetch", async (path: string, init: RequestInit = {}) => {
    requests.push(`${init.method ?? "GET"} ${path}`);
    if (!options.hub) return new Response(JSON.stringify({ error: "hub_unavailable" }), { status: 503 });
    const headers = new Headers(init.headers);
    headers.set("host", "127.0.0.1:8787");
    return app.fetch(new Request(`http://127.0.0.1:8787${path}`, { ...init, headers }), { TAXHARNESS_HUB_ROOT: join(base, "ws") });
  });
  const { createRoot } = await import("react-dom/client");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  const opened: TaxReturnInputDraft[] = [];
  const render = (taxInput: TaxReturnInputDraft | null) =>
    act(async () => root.render(createElement(HubDrawer, { taxInput, onOpenReturn: (next) => opened.push(next) })));
  await render(options.taxInput);
  cleanups.push(async () => {
    await act(async () => root.unmount());
    await win.happyDOM.close();
    rmSync(base, { recursive: true, force: true });
  });
  const button = (label: string) => {
    const all = [...document.querySelectorAll("button")];
    return all.find((b) => b.textContent?.trim() === label) ?? all.find((b) => b.textContent?.trim().startsWith(label)) ?? null;
  };
  const click = async (label: string) => {
    const target = await actUntil(() => button(label));
    await act(async () => target.click());
  };
  const text = () => document.body.textContent ?? "";
  return { win, container, opened, requests, render, button, click, text };
}

describe("Returns Hub drawer", () => {
  it("makes no request until opened, then explains the fallback when the hub API is unavailable", async () => {
    const view = await mount({ hub: false, taxInput: input2025(0) });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(view.requests).toEqual([]);
    await view.click("Returns Hub");
    await actUntil(() => (view.text().includes("needs the local TaxHarness server") ? true : null));
    expect(view.requests).toEqual(["GET /api/hub/workspaces"]);
    expect(view.button("Save to Hub")).toBeNull();
    expect(view.opened).toEqual([]);
  });

  it("does not render on a non-loopback origin", async () => {
    const view = await mount({ hub: true, taxInput: input2025(0), url: "https://taxharness.example/" });
    expect(view.container.innerHTML).toBe("");
    expect(view.requests).toEqual([]);
  });

  it("saves the current draft into a new household, reopens it, renames, archives and restores it", async () => {
    const view = await mount({ hub: true, taxInput: input2025(0) });
    await view.click("Returns Hub");
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(view.text()).toContain("No saved returns yet.");
    const name = await actUntil(() => document.querySelector<HTMLInputElement>('input[placeholder="2025 return"]'));
    await act(async () => setInputValue(view.win, name, "Joint 2025"));
    await view.click("Save to Hub");
    await actUntil(() => (view.text().includes("Saved Joint 2025 to the Returns Hub.") ? true : null));
    expect(view.text()).toContain("My household");
    expect(view.button("Save changes")).not.toBeNull();
    await view.click("Rename");
    const rename = await actUntil(() => document.querySelector<HTMLInputElement>(".hub-rename input"));
    await act(async () => setInputValue(view.win, rename, "Final 2025"));
    await view.click("Save name");
    await actUntil(() => (view.text().includes("2025 · Final 2025") ? true : null));
    await view.click("Archive");
    await actUntil(() =>
      view.text().includes("No saved returns yet.") ? null : view.text().includes("Archived Final 2025.") ? true : null,
    );
    expect(view.text()).not.toContain("2025 · Final 2025");
    const toggle = await actUntil(() => document.querySelector<HTMLInputElement>(".hub-archived-toggle input"));
    await act(async () => toggle.click());
    await actUntil(() => (view.text().includes("archived") && view.text().includes("2025 · Final 2025") ? true : null));
    await view.click("Restore");
    await actUntil(() => (view.text().includes("Restored Final 2025.") ? true : null));
    await view.click("Open");
    await actUntil(() => (view.opened.length === 1 ? true : null));
    expect(view.opened[0]).toMatchObject({ taxYear: 2025, w2s: [{ box1WagesCents: 6_000_000 }] });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("rolls a return forward with a carryover preview and opens next year's seeded return", async () => {
    const view = await mount({ hub: true, taxInput: input2025(1_000_000) });
    await view.click("Returns Hub");
    await view.click("Save to Hub");
    await view.click("Roll forward to 2026");
    const preview = await actUntil(() => document.querySelector('[data-testid="hub-roll-preview"]'));
    expect(preview.textContent).toContain("Carryovers into 2026");
    expect(preview.textContent).toContain("Capital loss carryover");
    expect(preview.textContent).toContain("$7,000");
    await view.click("Open the 2026 return");
    await actUntil(() => (view.opened.length === 1 ? true : null));
    expect(view.opened[0]).toMatchObject({ taxYear: 2026, priorShortTermLossCarryforwardCents: 700_000 });
  });

  it("changes status, renames the household and opens an amendment seeded from the filed return", async () => {
    const view = await mount({ hub: true, taxInput: input2025(0) });
    await view.click("Returns Hub");
    await view.click("Save to Hub");
    await actUntil(() => (view.text().includes("Saved 2025 return to the Returns Hub.") ? true : null));
    expect(view.button("Create amendment")).toBeNull();
    const status = await actUntil(() => document.querySelector<HTMLSelectElement>(".hub-status select"));
    expect([...status.options].map((option) => option.value)).toEqual(["draft", "ready", "filed", "amended"]);
    await act(async () => {
      Object.getOwnPropertyDescriptor(view.win.HTMLSelectElement.prototype, "value")?.set?.call(status, "filed");
      status.dispatchEvent(new view.win.Event("change", { bubbles: true }) as unknown as Event);
    });
    await actUntil(() => (view.text().includes("Updated 2025 return.") ? true : null));
    expect(document.querySelector(".hub-return-title")?.textContent).toContain("filed");
    expect(view.requests.filter((request) => request.startsWith("PATCH /api/hub/workspaces/"))).toHaveLength(1);

    await view.click("Rename household");
    const household = await actUntil(() => document.querySelector<HTMLInputElement>(".hub-household .hub-rename input"));
    expect(household.value).toBe("My household");
    expect(document.activeElement).toBe(household);
    await act(async () => setInputValue(view.win, household, "Smith family"));
    await view.click("Save household name");
    await actUntil(() => (view.text().includes("Renamed the household to Smith family.") ? true : null));
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Rename household Smith family");
    expect(document.querySelector(".hub-household h3")?.textContent).toBe("Smith family");

    await view.click("Create amendment");
    await actUntil(() => (view.opened.length === 1 ? true : null));
    expect(view.opened[0]).toMatchObject({ taxYear: 2025, w2s: [{ box1WagesCents: 6_000_000 }] });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await view.click("Returns Hub");
    await actUntil(() => (view.text().includes("2025 return (amended)") ? true : null));
    expect(view.button("Save changes to 2025 return (amended)")).toBeNull();
    expect(view.text()).toContain("Save changes to 2025 return (amended)");
    expect(view.text()).toContain("amendment");
  });

  it("deletes only archived returns, after a second confirmation, and keeps focus on the controls", async () => {
    const view = await mount({ hub: true, taxInput: input2025(0) });
    await view.click("Returns Hub");
    await view.click("Save to Hub");
    await actUntil(() => (view.text().includes("Saved 2025 return to the Returns Hub.") ? true : null));
    expect(view.button("Delete")).toBeNull();
    const toggle = await actUntil(() => document.querySelector<HTMLInputElement>(".hub-archived-toggle input"));
    await act(async () => toggle.click());
    await view.click("Archive");
    await actUntil(() => (view.text().includes("Archived 2025 return.") ? true : null));
    await view.click("Delete");
    expect(document.activeElement?.textContent).toBe("Delete permanently");
    await view.click("Keep it");
    expect(view.button("Delete permanently")).toBeNull();
    expect(document.activeElement?.textContent).toBe("Delete");
    expect(view.requests.some((request) => request.startsWith("DELETE"))).toBe(false);
    await view.click("Delete");
    await view.click("Delete permanently");
    await actUntil(() => (view.text().includes("Deleted 2025 return.") ? true : null));
    expect(view.requests.filter((request) => request.startsWith("DELETE"))).toHaveLength(1);
    expect(document.activeElement?.closest(".hub-archived-toggle")).not.toBeNull();
    expect(view.text()).not.toContain("2025 · 2025 return");
  });

  it("compares a rolled-forward return with its parent line by line and returns focus to Compare", async () => {
    const view = await mount({ hub: true, taxInput: input2025(0) });
    await view.click("Returns Hub");
    expect(view.button("Compare")).toBeNull();
    await view.click("Save to Hub");
    await view.click("Roll forward to 2026");
    await actUntil(() => document.querySelector('[data-testid="hub-roll-preview"]'));
    const rows = [...document.querySelectorAll<HTMLElement>(".hub-return")];
    expect(rows.map((row) => row.querySelector(".hub-return-title span")?.textContent)).toEqual(["2026 · 2026", "2025 · 2025 return"]);
    const compare = await actUntil(() => rows[0]?.querySelector<HTMLButtonElement>("[data-hub-compare]") ?? null);
    await act(async () => compare.click());
    const panel = await actUntil(() =>
      document.querySelector('[data-testid="hub-diff"] tbody') ? document.querySelector('[data-testid="hub-diff"]') : null,
    );
    expect(document.activeElement?.textContent).toBe("Compare 2026 · 2026");
    expect(panel.querySelector("select")?.value).toBe(rows[1]?.getAttribute("data-testid")?.replace("hub-return-", ""));
    expect(panel.querySelector("caption")?.textContent).toBe("Before: 2025 · 2025 return. After: 2026 · 2026.");
    const wages = [...panel.querySelectorAll("tbody tr")].find((tr) => tr.querySelector("th")?.textContent === "Wages");
    expect([...(wages?.querySelectorAll("td") ?? [])].map((td) => td.textContent)).toEqual(["$60,000.00", "$0.00", "-$60,000.00"]);
    expect(wages?.className).toBe("hub-diff-changed");
    const unchanged = [...panel.querySelectorAll("tbody tr")].filter((tr) => tr.className !== "hub-diff-changed");
    for (const tr of unchanged) expect(tr.querySelector("td:last-child")?.textContent).toBe("No change");
    expect(panel.textContent).toMatch(/\d+ of 19 lines changed\./);
    await view.click("Close comparison");
    expect(document.querySelector('[data-testid="hub-diff"]')).toBeNull();
    expect(document.activeElement).toBe(rows[0]?.querySelector("[data-hub-compare]"));
    expect(view.requests.filter((request) => request.includes("/diff?against="))).toHaveLength(1);
  });

  it("closes with Escape and returns focus to the trigger", async () => {
    const view = await mount({ hub: true, taxInput: null });
    await view.click("Returns Hub");
    expect(document.activeElement?.closest('[role="dialog"]')).not.toBeNull();
    await act(async () =>
      document.dispatchEvent(new view.win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }) as unknown as Event),
    );
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement?.textContent).toContain("Returns Hub");
  });
});
