import { Window } from "happy-dom";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { DEVICE_OWNER, draftKeyForOwner } from "../../src/ui/draft/draft-keys.js";
import { saveDraft } from "../../src/ui/draft/draft-store.js";
import { actUntil } from "../helpers/act-settle.js";
import {
  activeTab,
  all,
  buttonByText,
  checkedLabels,
  click,
  type DomSession,
  draftStored,
  entryBoxes,
  federalBalance,
  has,
  hasButton,
  INGEST_INPUT,
  mountWorkspace,
  must,
  pressEscape,
  progress,
  q,
  sessions,
  settleUntil,
  stubNetwork,
  tabButton,
  tile,
} from "../helpers/ui-workspace-ux-e2e-helpers.js";

const ESTIMATED_PAYMENTS_JSON = '"fedEstimatedPaymentsCents": 125000';

const jsonText = (dom: DomSession) => q<HTMLTextAreaElement>(dom, '[data-testid="json-inspector-text"]').value;

async function applyJson(dom: DomSession, edit: (draft: Record<string, unknown>) => Record<string, unknown>) {
  const textarea = q<HTMLTextAreaElement>(dom, '[data-testid="json-inspector-text"]');
  const next = JSON.stringify(edit(JSON.parse(textarea.value)), null, 2);
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.win.HTMLTextAreaElement.prototype, "value")?.set?.call(textarea, next);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click(q(dom, '[data-testid="json-inspector-apply"]'));
}

describe("Workspace UX e2e: blank return, live delta, undo and redo", () => {
  it("starts blank, shows the delta and saved badge after an edit, then undoes and redoes it", async () => {
    stubNetwork();
    const dom = await mountWorkspace();
    expect(hasButton(dom, "Undo")).toBe(false);
    expect(has(dom, '[data-testid="draft-saved-badge"]')).toBe(false);
    await click(buttonByText(dom, "Start blank return"));
    await click(buttonByText(dom, "Keep this return on this device"));

    expect(activeTab(dom)).toContain("2. Review");
    expect(hasButton(dom, "Start blank return")).toBe(false);
    expect(has(dom, '[data-testid="federal-delta"]')).toBe(false);
    expect(buttonByText(dom, "Undo").disabled).toBe(true);
    expect(buttonByText(dom, "Redo").disabled).toBe(true);
    await settleUntil(() => has(dom, '[data-testid="draft-saved-badge"]'));
    expect(q(dom, '[data-testid="draft-saved-badge"]').textContent).toBe("Saved on this device");
    const blankBalance = federalBalance(dom);
    expect(blankBalance).toContain("$0.00");

    await settleUntil(() => has(dom, '[data-testid="json-inspector-text"]'));
    expect(jsonText(dom)).not.toContain(ESTIMATED_PAYMENTS_JSON);
    await applyJson(dom, (draft) => ({ ...draft, fedEstimatedPaymentsCents: 125_000 }));
    expect(jsonText(dom)).toContain(ESTIMATED_PAYMENTS_JSON);
    await settleUntil(() => has(dom, '[data-testid="federal-delta"]'));
    expect(q(dom, '[data-testid="federal-delta"]').textContent).toBe("$1,250.00 more refunded vs. last edit");
    expect(federalBalance(dom)).toContain("$1,250.00");
    expect(q(dom, '[data-testid="draft-saved-badge"]').textContent).toBe("Saved on this device");
    await settleUntil(() => Boolean(draftStored(dom)?.includes("125000")));
    expect(draftStored(dom)).toContain("125000");
    expect(buttonByText(dom, "Undo").disabled).toBe(false);
    expect(buttonByText(dom, "Redo").disabled).toBe(true);

    await click(buttonByText(dom, "Undo"));
    expect(jsonText(dom)).not.toContain(ESTIMATED_PAYMENTS_JSON);
    const undoDelta = "$1,250.00 less refunded vs. last edit";
    expect(q(dom, '[data-testid="federal-delta"]').textContent).toBe(undoDelta);
    expect(federalBalance(dom).replace(undoDelta, "")).toBe(blankBalance);
    expect(buttonByText(dom, "Undo").disabled).toBe(true);
    expect(buttonByText(dom, "Redo").disabled).toBe(false);

    await click(buttonByText(dom, "Redo"));
    expect(jsonText(dom)).toContain(ESTIMATED_PAYMENTS_JSON);
    expect(federalBalance(dom)).toContain("$1,250.00");
    expect(buttonByText(dom, "Redo").disabled).toBe(true);
    expect(buttonByText(dom, "Undo").disabled).toBe(false);
  });
});
describe("Workspace UX e2e: two-click clear confirmation", () => {
  it("cancels, escapes, and finally confirms clearing the return and its draft", async () => {
    stubNetwork();
    const dom = await mountWorkspace();
    await click(buttonByText(dom, "Start blank return"));
    await click(buttonByText(dom, "Keep this return on this device"));
    await settleUntil(() => draftStored(dom) !== null);
    expect(draftStored(dom)).not.toBeNull();
    const loaded = () => has(dom, ".tabs") && hasButton(dom, "Clear return");

    const draftBeforeCancel = draftStored(dom);
    await click(buttonByText(dom, "Clear return"));
    expect(has(dom, ".tabs") && has(dom, '[role="alertdialog"]') && hasButton(dom, "Cancel")).toBe(true);

    await click(buttonByText(dom, "Cancel", q(dom, '[role="alertdialog"]')));
    expect(has(dom, '[role="alertdialog"]')).toBe(false);
    expect(hasButton(dom, "Clear return") && !hasButton(dom, "Cancel") && loaded()).toBe(true);
    expect(draftStored(dom)).toBe(draftBeforeCancel);

    await click(buttonByText(dom, "Clear return"));
    expect(has(dom, '[role="alertdialog"]')).toBe(true);
    await pressEscape(dom);
    expect(has(dom, '[role="alertdialog"]')).toBe(false);
    expect(hasButton(dom, "Clear return")).toBe(true);
    expect(has(dom, ".tabs")).toBe(true);
    expect(draftStored(dom)).toBe(draftBeforeCancel);

    await click(buttonByText(dom, "Clear return"));
    await click(buttonByText(dom, "Clear return", q(dom, '[role="alertdialog"]')));
    expect(has(dom, ".tabs")).toBe(false);
    expect(hasButton(dom, "Start blank return")).toBe(true);
    expect(hasButton(dom, "Undo")).toBe(false);
    expect(has(dom, '[data-testid="draft-saved-badge"]')).toBe(false);
    expect(draftStored(dom)).toBeNull();
  });
});
describe("Workspace UX e2e: reminders and transfer-sheet progress survive tab switches and remount", () => {
  it("restores the waiting badge and the Entered checkmarks from the saved draft", async () => {
    stubNetwork();
    const seedWin = new Window({ url: "http://localhost:5173/" });
    vi.stubGlobal("window", seedWin);
    vi.stubGlobal("localStorage", seedWin.localStorage);
    saveDraft({
      taxInput: INGEST_INPUT,
      options: { taxYear: 2025, filingStatus: "mfj", state: "NC", roundingMode: "cents" },
      confirmations: {},
      importWarnings: [],
    });
    const first = await mountWorkspace(seedWin, undefined, { resumeRequested: true });
    await click(tabButton(first, "3. Results & Checks"));
    expect(has(first, '[data-testid="radar-waiting-badge"]')).toBe(false);
    const missing = must(
      all(first, '[data-testid^="radar-tile-"]').find((t) => [...t.querySelectorAll("button")].some((b) => b.textContent === "Remind me")),
      "missing tile",
    );
    const missingId = must(missing.getAttribute("data-testid"), "tile id").replace("radar-tile-", "");
    await click(buttonByText(first, "Remind me", missing));
    expect(q(first, '[data-testid="radar-waiting-badge"]').textContent).toContain("Waiting on 1 doc category");
    expect(tile(first, missingId).textContent).toContain("Deferred");

    await click(tabButton(first, "4. File"));
    await actUntil(() => entryBoxes(first)[0] ?? null);
    const totalBefore = Number(/\/ (\d+) entered/.exec(progress(first))?.[1]);
    expect(progress(first)).toMatch(/^0 \/ \d+ entered$/);
    const boxes = entryBoxes(first);
    expect(boxes.length).toBe(totalBefore);
    const chosen = [boxes[0]!, boxes[1]!].map((box) => must(box.getAttribute("aria-label"), "label"));
    await click(boxes[0]!);
    await click(entryBoxes(first)[1]!);
    expect(progress(first)).toBe(`2 / ${totalBefore} entered`);

    await click(q(first, '[data-testid="hide-zero-lines"]'));
    const countable = Number(/\/ (\d+) entered/.exec(progress(first))?.[1]);
    expect(countable).toBeLessThanOrEqual(totalBefore);
    await click(q(first, '[data-testid="hide-zero-lines"]'));
    const pills = all(first, '[data-testid="sheet-form-filter"]');
    expect(pills.length).toBeGreaterThan(2);
    await click(pills[1]!);
    expect(pills[1]!.getAttribute("aria-pressed")).toBe("true");
    expect(entryBoxes(first).length).toBeLessThan(totalBefore);
    await click(pills[0]!);
    expect(checkedLabels(first)).toEqual(chosen);

    await click(tabButton(first, "3. Results & Checks"));
    expect(q(first, '[data-testid="radar-waiting-badge"]').textContent).toContain("Waiting on 1");
    await click(tabButton(first, "4. File"));
    await actUntil(() => entryBoxes(first)[0] ?? null);
    expect(checkedLabels(first)).toEqual(chosen);

    await act(async () => first.root.unmount());
    sessions.splice(sessions.indexOf(first), 1);
    first.container.remove();
    expect(first.win.localStorage.getItem(draftKeyForOwner(DEVICE_OWNER))).toContain("checkedTransferLines");
    const second = await mountWorkspace(first.win, undefined, { resumeRequested: true });
    await click(tabButton(second, "3. Results & Checks"));
    expect(q(second, '[data-testid="radar-waiting-badge"]').textContent).toContain("Waiting on 1 doc category");
    expect(tile(second, missingId).textContent).toContain("Deferred");
    await click(tabButton(second, "4. File"));
    await actUntil(() => entryBoxes(second)[0] ?? null);
    expect(checkedLabels(second)).toEqual(chosen);
    expect(progress(second)).toBe(`2 / ${totalBefore} entered`);
  });
});
