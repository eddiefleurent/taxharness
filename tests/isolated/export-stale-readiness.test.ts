import { Window } from "happy-dom";
import { act, createElement, type ReactElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import type { FilingReadiness } from "../../src/tax/filing-readiness.js";
import { EFileGuide } from "../../src/ui/review/EFileGuide.js";
import { Workspace } from "../../src/ui/workbench/Workspace.js";
import { confirmNoFederalDependents, editReturnViaJsonInspector } from "../helpers/json-inspector-edit.js";

function readyInput(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: "NC",
    federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Employer 1",
        box1WagesCents: 90_000_00,
        box2FedWithheldCents: 15_000_00,
        state: "NC",
        box16StateWagesCents: 90_000_00,
        box17StateWithheldCents: 4_000_00,
      },
    ],
    capitalLots: [
      {
        id: "lot-1",
        broker: "Broker",
        description: "TEST LOT",
        source: "1099-b",
        term: "short",
        covered: false,
        proceedsCents: 2_000_00,
        costBasisCents: 1_500_00,
      },
    ],
    ...overrides,
  };
}

interface MountedDom {
  win: Window;
  container: HTMLElement;
  root: Root;
}

const openMounts: MountedDom[] = [];

async function mount(element: ReactElement): Promise<MountedDom> {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const win = new Window({ url: "http://localhost/" });
  for (const key of [
    "window",
    "document",
    "navigator",
    "location",
    "history",
    "localStorage",
    "HTMLElement",
    "HTMLInputElement",
    "HTMLSelectElement",
    "HTMLButtonElement",
    "Event",
    "CustomEvent",
    "KeyboardEvent",
    "MouseEvent",
    "Node",
    "Element",
    "getComputedStyle",
  ] as const) {
    vi.stubGlobal(key, key === "window" ? win : (win as unknown as Record<string, unknown>)[key]);
  }
  const container = win.document.createElement("div") as unknown as HTMLElement;
  win.document.body.appendChild(container as never);
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(container as never);
  await act(async () => {
    root.render(element);
  });
  const handle = { win, container, root };
  openMounts.push(handle);
  return handle;
}

afterEach(async () => {
  while (openMounts.length > 0) {
    const handle = openMounts.pop()!;
    await act(async () => handle.root.unmount());
    await handle.win.happyDOM.close();
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Stale export readiness responses", () => {
  it("ignores a stale TXF 422 that arrives after the return was edited on the transfer-sheet tab", async () => {
    const serverReason = "Confirm the owner of each W-2 in Review & Fix.";
    let resolveFetch: ((response: Response) => void) | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(
        () =>
          new Promise<Response>((resolve) => {
            resolveFetch = resolve;
          }),
      ),
    );
    const onServerReadiness = vi.fn();
    const clean = readyInput();
    const ready = (): FilingReadiness => ({ status: "ready", reasons: [], manualSteps: [] });
    const dom = await mount(
      createElement(EFileGuide, { input: clean, result: calculateReturn(clean), readiness: ready(), onServerReadiness }),
    );
    const desktopTab = [...dom.container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((tab) =>
      tab.textContent?.includes("TurboTax Desktop"),
    )!;
    await act(async () => desktopTab.click());
    const txfBtn = () => dom.container.querySelector<HTMLButtonElement>('[data-testid="txf-download"]')!;
    await act(async () => txfBtn().click());

    const edited = readyInput({ w2s: [{ ...clean.w2s![0]!, box1WagesCents: 80_000_00 }] });
    await act(async () => {
      dom.root.render(createElement(EFileGuide, { input: edited, result: calculateReturn(edited), readiness: ready(), onServerReadiness }));
    });
    await act(async () => {
      resolveFetch!(
        new Response(
          JSON.stringify({
            error: "export_blocked_not_ready",
            status: "draft",
            reasons: [{ code: "W2_OWNER_UNCONFIRMED", message: serverReason }],
            manualSteps: [],
          }),
          { status: 422, headers: { "Content-Type": "application/json", "X-TaxHarness-Readiness": "draft" } },
        ),
      );
    });
    expect(onServerReadiness).not.toHaveBeenCalled();
    expect(txfBtn().disabled).toBe(false);
    expect(dom.container.querySelector('[data-testid="txf-message"]')?.textContent ?? "").not.toContain(serverReason);
  });

  it("ignores a stale PDF 422 that arrives after editing and recalculating in Workspace", async () => {
    const serverReason = "Confirm the owner of each W-2 in Review & Fix.";
    let resolveFetch: ((response: Response) => void) | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>((input) => {
        const url = input instanceof URL ? input.href : typeof input === "string" ? input : input.url;
        if (url.includes("/api/export/pdf")) {
          return new Promise<Response>((resolve) => {
            resolveFetch = resolve;
          });
        }
        return Promise.resolve(new Response(JSON.stringify({}), { status: 200, headers: { "Content-Type": "application/json" } }));
      }),
    );
    const dom = await mount(createElement(Workspace, { startWithSample: true, focusUpload: false, onHome: () => undefined }));
    const pdfBtn = () => dom.container.querySelector<HTMLButtonElement>('[data-testid="export-filing-pdf"]')!;
    const f8949Btn = () => dom.container.querySelector<HTMLButtonElement>('[data-testid="export-form-8949"]')!;
    const setMode = async (value: string) => {
      const modeSelect = dom.container.querySelector('select[aria-label="Calculation mode"]') as unknown as HTMLSelectElement;
      await act(async () => {
        modeSelect.value = value;
        modeSelect.dispatchEvent(new dom.win.Event("change", { bubbles: true }) as unknown as Event);
      });
    };
    await setMode("wholeDollar");
    const reviewTab = [...dom.container.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "2. Review");
    if (!reviewTab) throw new Error("2. Review tab not found");
    await act(async () => reviewTab.click());
    await editReturnViaJsonInspector(dom.container, confirmNoFederalDependents);
    expect(pdfBtn().disabled).toBe(false);

    await act(async () => pdfBtn().click());
    await setMode("cents");
    await setMode("wholeDollar");
    expect(pdfBtn().disabled).toBe(false);
    expect(f8949Btn().disabled).toBe(false);

    await act(async () => {
      resolveFetch!(
        new Response(
          JSON.stringify({
            error: "export_blocked_not_ready",
            status: "draft",
            reasons: [{ code: "W2_OWNER_UNCONFIRMED", message: serverReason }],
            manualSteps: [],
          }),
          { status: 422, headers: { "Content-Type": "application/json", "X-TaxHarness-Readiness": "draft" } },
        ),
      );
    });
    expect(pdfBtn().disabled).toBe(false);
    expect(f8949Btn().disabled).toBe(false);
    expect(dom.container.textContent).not.toContain(serverReason);
  });

  it("shows a template-missing TXF failure without locking exports and allows a retry", async () => {
    const templateReason = "Schedule B template unavailable. Retry the export once the official template is available.";
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => {
        calls += 1;
        if (calls === 1) {
          return new Response(
            JSON.stringify({
              error: "export_blocked_not_ready",
              status: "draft",
              reasons: [{ code: "SCHEDULE_B_TEMPLATE_MISSING", message: templateReason }],
              manualSteps: [],
            }),
            { status: 422, headers: { "Content-Type": "application/json", "X-TaxHarness-Readiness": "draft" } },
          );
        }
        return new Response("TXF", { status: 200, headers: { "Content-Type": "text/plain" } });
      }),
    );
    const onServerReadiness = vi.fn();
    const clean = readyInput();
    const dom = await mount(
      createElement(EFileGuide, {
        input: clean,
        result: calculateReturn(clean),
        readiness: { status: "ready", reasons: [], manualSteps: [] },
        onServerReadiness,
      }),
    );
    const desktopTab = [...dom.container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((tab) =>
      tab.textContent?.includes("TurboTax Desktop"),
    )!;
    await act(async () => desktopTab.click());
    const txfBtn = () => dom.container.querySelector<HTMLButtonElement>('[data-testid="txf-download"]')!;
    await act(async () => txfBtn().click());
    expect(dom.container.querySelector('[data-testid="txf-message"]')?.textContent).toContain(templateReason);
    expect(txfBtn().disabled).toBe(false);
    expect(onServerReadiness).not.toHaveBeenCalled();

    await act(async () => txfBtn().click());
    expect(calls).toBe(2);
    expect(dom.container.querySelector('[data-testid="txf-message"]')?.textContent).toContain("Downloaded");
    expect(txfBtn().disabled).toBe(false);
    expect(onServerReadiness).not.toHaveBeenCalled();
  });
});
