import { act, createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { DEVICE_OWNER, draftKeyForOwner } from "../../src/ui/draft/draft-keys.js";
import { DRAFT_SAVE_DEBOUNCE_MS } from "../../src/ui/draft/use-debounced-draft-save.js";
import { Workspace } from "../../src/ui/workbench/Workspace.js";
import { createControlledFetch, findButton, flushMicrotasks, mountStrict } from "../helpers/properties-ui-lifecycle-helpers.js";
import { makeWorkspaceSampleReady } from "../helpers/ui-ready-harness.js";

async function makeSampleReady(win: Parameters<typeof makeWorkspaceSampleReady>[0], container: HTMLElement): Promise<void> {
  await makeWorkspaceSampleReady(win, container);
  for (let attempt = 0; attempt < 200 && !container.querySelector('[data-testid="review-section-dependents"]'); attempt += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  }
  const confirm = [...container.querySelectorAll("button")].find((btn) => btn.textContent?.trim() === "Confirm no federal dependents");
  if (confirm) await act(async () => confirm.click());
  expect(container.querySelector('[data-testid="review-section-dependents"]')?.textContent).toContain("No federal dependents confirmed.");
}

describe("React StrictMode lifecycle: Workspace", () => {
  it("loads sample, clears atomically, and aborts mid-flight PDF export on clear and unmount under StrictMode", async () => {
    const net = createControlledFetch();
    const dom = await mountStrict(createElement(Workspace, { startWithSample: false, focusUpload: false, onHome: () => undefined }));

    expect(net.calls).toHaveLength(0);

    expect(dom.container.textContent).not.toContain("Clear return");
    vi.useFakeTimers();
    try {
      await act(async () => {
        findButton(dom.container, "Load Sample Return").click();
      });
      await flushMicrotasks();
      expect(dom.container.textContent).toContain("Clear return");
      expect(dom.container.textContent).toContain("4. File");
      expect(dom.container.querySelector('[data-testid="draft-opt-in"]')).toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(DRAFT_SAVE_DEBOUNCE_MS + 20);
      });
      expect(dom.win.localStorage.getItem(draftKeyForOwner(DEVICE_OWNER))).toBeNull();
    } finally {
      vi.useRealTimers();
    }

    await makeSampleReady(dom.win, dom.container);
    await act(async () => (dom.container.querySelector('[data-testid="export-filing-pdf"]') as HTMLButtonElement).click());
    const exportCall = net.calls.find((c) => c.url === "/api/export/pdf");
    expect(exportCall?.url).toBe("/api/export/pdf");
    expect(exportCall!.signal?.aborted).toBe(false);

    await act(async () => findButton(dom.container, "Clear return").click());
    await act(async () => findButton(dom.container.querySelector<HTMLElement>('[role="alertdialog"]')!, "Clear return").click());
    expect(exportCall!.signal?.aborted).toBe(true);
    expect(dom.container.textContent).not.toContain("Clear return");
    expect(dom.win.localStorage.getItem(draftKeyForOwner(DEVICE_OWNER))).toBeNull();

    await act(async () => exportCall!.resolve(new Response("stale", { status: 500 })));
    expect(dom.container.textContent).not.toContain("PDF export failed");

    await act(async () => findButton(dom.container, "Load Sample Return").click());
    await flushMicrotasks();
    await makeSampleReady(dom.win, dom.container);
    await act(async () => (dom.container.querySelector('[data-testid="export-filing-pdf"]') as HTMLButtonElement).click());
    const exportBeforeUnmount = net.calls.filter((c) => c.url === "/api/export/pdf").at(-1)!;
    expect(exportBeforeUnmount.signal?.aborted).toBe(false);

    await dom.unmount();
    expect(exportBeforeUnmount.signal?.aborted).toBe(true);
    await act(async () => {
      exportBeforeUnmount.resolve(new Response("stale", { status: 500 }));
    });
  });
});
