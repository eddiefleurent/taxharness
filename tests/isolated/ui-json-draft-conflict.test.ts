import { Window } from "happy-dom";
import { act, createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { calculateReturn } from "../../src/tax/engine.js";
import { DEVICE_OWNER, draftKeyForOwner } from "../../src/ui/draft/draft-keys.js";
import { saveDraft } from "../../src/ui/draft/draft-store.js";
import { DRAFT_SAVE_DEBOUNCE_MS } from "../../src/ui/draft/use-debounced-draft-save.js";
import { BRIDGE_FRAGMENT_KEY } from "../../src/ui/workbench/bridge-link-storage.js";
import { Workspace } from "../../src/ui/workbench/Workspace.js";
import {
  buttonByText,
  click,
  type DomSession,
  draftStored,
  has,
  mountDom,
  q,
  settleUntil,
  stubNetwork,
  tabButton,
} from "../helpers/ui-workspace-ux-e2e-helpers.js";

function setTextarea(dom: DomSession, value: string) {
  const textarea = q<HTMLTextAreaElement>(dom, '[data-testid="json-inspector-text"]');
  Object.getOwnPropertyDescriptor(dom.win.HTMLTextAreaElement.prototype, "value")?.set?.call(textarea, value);
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
}

function inputByLabel(scope: HTMLElement, labelText: string): HTMLInputElement {
  const label = [...scope.querySelectorAll("label")].find((el) => el.textContent?.includes(labelText));
  const id = label?.getAttribute("for");
  const input = id
    ? [...scope.querySelectorAll<HTMLInputElement>("input")].find((el) => el.id === id)
    : label?.querySelector<HTMLInputElement>("input");
  if (!input) throw new Error(`Input for label "${labelText}" not found`);
  return input;
}

function setMoneyInput(dom: DomSession, input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(dom.win.HTMLInputElement.prototype, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("blur", { bubbles: true }));
}

function dispatchBeforeUnload(win: Window) {
  const event = new win.Event("beforeunload", { cancelable: true });
  win.dispatchEvent(event);
  return event;
}

const SEED_INPUT = {
  taxYear: 2025 as const,
  filingStatus: "mfj" as const,
  state: "NC" as const,
  roundingMode: "wholeDollar" as const,
  w2s: [
    {
      id: "w2-primary",
      owner: "primary" as const,
      employer: "Primary Employer",
      box1WagesCents: 16_000_000,
      box2FedWithheldCents: 2_800_000,
    },
  ],
};

async function mountSeededReviewTab(): Promise<DomSession> {
  stubNetwork();
  const win = new Window({ url: "http://localhost:5173/" });
  saveDraft(
    {
      taxInput: SEED_INPUT,
      options: { taxYear: 2025, filingStatus: "mfj", state: "NC", roundingMode: "wholeDollar" },
      confirmations: {},
      importWarnings: [],
    },
    win.localStorage,
    { ownerId: DEVICE_OWNER, isSample: false },
  );
  const dom = await mountDom(
    createElement(Workspace, { startWithSample: false, focusUpload: false, canAutoRestore: true, onHome: () => undefined }),
    win,
  );
  await settleUntil(() => has(dom, '[role="tablist"]'));
  await click(tabButton(dom, "2. Review"));
  await settleUntil(() => has(dom, '[data-testid="json-inspector-text"]'));
  return dom;
}

async function editFirstW2Box1(dom: DomSession, dollars: string) {
  const w2Row = q(dom, '[data-testid="quick-edit-w2-0"]');
  const box1Input = inputByLabel(w2Row, "Box 1 wages");
  await act(async () => setMoneyInput(dom, box1Input, dollars));
  await settleUntil(() => has(dom, '[data-testid="json-inspector-conflict"]'));
}

describe("JsonInspector base-revision conflict banner and lifted draft state", () => {
  it("detects concurrent W-2 updates, blocks silent apply, and supports Reload latest JSON", async () => {
    const dom = await mountSeededReviewTab();

    const initialText = q<HTMLTextAreaElement>(dom, '[data-testid="json-inspector-text"]').value;
    const editedFilingStatus = initialText.replace('"filingStatus": "mfj"', '"filingStatus": "hoh"');
    await act(async () => setTextarea(dom, editedFilingStatus));

    expect(has(dom, '[data-testid="json-inspector-conflict"]')).toBe(false);
    expect(has(dom, '[data-testid="json-inspector-apply"]')).toBe(true);
    expect(q(dom, '[data-testid="review-tab-unsaved"]').textContent).toContain("unsaved JSON");
    expect(draftStored(dom)).not.toContain('"filingStatus":"hoh"');

    await editFirstW2Box1(dom, "250000");

    const banner = q(dom, '[data-testid="json-inspector-conflict"]');
    expect(banner.getAttribute("role")).toBe("alert");
    expect(banner.textContent).toContain("Return changed while you were editing JSON");
    expect(banner.textContent).toContain("w2s");
    expect(has(dom, '[data-testid="json-inspector-apply"]')).toBe(false);
    expect(has(dom, '[data-testid="json-inspector-reload"]')).toBe(true);
    expect(has(dom, '[data-testid="json-inspector-overwrite"]')).toBe(true);
    expect(q(dom, '[data-testid="review-tab-unsaved"]').textContent).toContain("JSON conflict");

    await click(q(dom, '[data-testid="json-inspector-reload"]'));

    expect(has(dom, '[data-testid="json-inspector-conflict"]')).toBe(false);
    expect(has(dom, '[data-testid="review-tab-unsaved"]')).toBe(false);
    const reloaded = q<HTMLTextAreaElement>(dom, '[data-testid="json-inspector-text"]').value;
    expect(reloaded).toContain('"box1WagesCents": 25000000');
    expect(reloaded).toContain('"filingStatus": "mfj"');
  });

  it("validates schema on Overwrite with my JSON before applying and clears conflict banner on success", async () => {
    const dom = await mountSeededReviewTab();

    const initialText = q<HTMLTextAreaElement>(dom, '[data-testid="json-inspector-text"]').value;
    await act(async () => setTextarea(dom, "{ invalid json"));

    await editFirstW2Box1(dom, "250000");

    await click(q(dom, '[data-testid="json-inspector-overwrite"]'));
    expect(has(dom, '[data-testid="json-inspector-errors"]')).toBe(true);
    expect(has(dom, '[data-testid="json-inspector-conflict"]')).toBe(true);

    const validOverride = initialText.replace('"filingStatus": "mfj"', '"filingStatus": "hoh"');
    await act(async () => setTextarea(dom, validOverride));
    await click(q(dom, '[data-testid="json-inspector-overwrite"]'));

    expect(has(dom, '[data-testid="json-inspector-errors"]')).toBe(false);
    expect(has(dom, '[data-testid="json-inspector-conflict"]')).toBe(false);
    expect(has(dom, '[data-testid="review-tab-unsaved"]')).toBe(false);
    const applied = q<HTMLTextAreaElement>(dom, '[data-testid="json-inspector-text"]').value;
    expect(applied).toContain('"filingStatus": "hoh"');
    expect(applied).toContain('"box1WagesCents": 16000000');
  });

  it("preserves edited JSON text, validation errors, and conflict banner across tab switches while keeping inactive panels unmounted", async () => {
    const dom = await mountSeededReviewTab();

    await act(async () => setTextarea(dom, '{"taxYear": 2025, "filingStatus": "invalid"}'));
    await click(q(dom, '[data-testid="json-inspector-apply"]'));
    expect(has(dom, '[data-testid="json-inspector-errors"]')).toBe(true);

    await editFirstW2Box1(dom, "250000");

    await click(tabButton(dom, "3. Results & Checks"));
    expect(has(dom, '[data-testid="json-inspector-text"]')).toBe(false);
    expect(q(dom, '[data-testid="review-tab-unsaved"]').textContent).toContain("JSON conflict");

    await click(tabButton(dom, "2. Review"));
    await settleUntil(() => has(dom, '[data-testid="json-inspector-text"]'));

    expect(q<HTMLTextAreaElement>(dom, '[data-testid="json-inspector-text"]').value).toBe('{"taxYear": 2025, "filingStatus": "invalid"}');
    expect(has(dom, '[data-testid="json-inspector-errors"]')).toBe(true);
    expect(has(dom, '[data-testid="json-inspector-conflict"]')).toBe(true);
    expect(q(dom, '[data-testid="json-inspector-conflict"]').textContent).toContain("w2s");
  });

  it("triggers beforeunload warning when JsonInspector is dirty on opted-in returns", async () => {
    vi.useFakeTimers();
    const dom = await mountSeededReviewTab();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DRAFT_SAVE_DEBOUNCE_MS + 100);
    });
    expect(dispatchBeforeUnload(dom.win).defaultPrevented).toBe(false);

    const initialText = q<HTMLTextAreaElement>(dom, '[data-testid="json-inspector-text"]').value;
    await act(async () => setTextarea(dom, initialText.replace('"filingStatus": "mfj"', '"filingStatus": "hoh"')));
    expect(dispatchBeforeUnload(dom.win).defaultPrevented).toBe(true);

    await click(q(dom, '[data-testid="json-inspector-discard"]'));
    expect(dispatchBeforeUnload(dom.win).defaultPrevented).toBe(false);
  });

  it("does not trigger beforeunload warning on sample returns when JsonInspector is dirty", async () => {
    stubNetwork();
    const sampleDom = await mountDom(
      createElement(Workspace, { startWithSample: true, focusUpload: false, canAutoRestore: false, onHome: () => undefined }),
    );
    await settleUntil(() => has(sampleDom, '[role="tablist"]'));
    await click(tabButton(sampleDom, "2. Review"));
    await settleUntil(() => has(sampleDom, '[data-testid="json-inspector-text"]'));
    const sampleText = q<HTMLTextAreaElement>(sampleDom, '[data-testid="json-inspector-text"]').value;
    await act(async () => setTextarea(sampleDom, sampleText.replace('"filingStatus": "mfj"', '"filingStatus": "single"')));
    expect(dispatchBeforeUnload(sampleDom.win).defaultPrevented).toBe(false);
  });

  it("warns on beforeunload when JsonInspector is dirty on a live-linked bridge return and resets draft on clear", async () => {
    const token = "A".repeat(43);
    const payload = Buffer.from(JSON.stringify({ url: "http://127.0.0.1:4321", token, workspace: "ws-1" }), "utf8").toString("base64url");
    const bridgeWin = new Window({ url: `http://127.0.0.1:5173/#${BRIDGE_FRAGMENT_KEY}=${payload}` });
    let readCount = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes("/api/calculate")) {
          const parsed = JSON.parse(String(init?.body ?? "{}"));
          return new Response(JSON.stringify(calculateReturn(parsed)), { status: 200, headers: { "content-type": "application/json" } });
        }
        if (url.includes("/v1/workspace")) {
          readCount += 1;
          const body = readCount === 1 ? { changed: true, revision: 1, input: SEED_INPUT } : { changed: false, revision: 1 };
          return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
      }),
    );

    const dom = await mountDom(
      createElement(Workspace, { startWithSample: false, focusUpload: false, canAutoRestore: false, onHome: () => undefined }),
      bridgeWin,
    );
    await settleUntil(() => has(dom, '[role="tablist"]'));
    await click(tabButton(dom, "2. Review"));
    await settleUntil(() => has(dom, '[data-testid="json-inspector-text"]'));

    const initialText = q<HTMLTextAreaElement>(dom, '[data-testid="json-inspector-text"]').value;
    await act(async () => setTextarea(dom, initialText.replace('"filingStatus": "mfj"', '"filingStatus": "hoh"')));
    expect(dispatchBeforeUnload(dom.win).defaultPrevented).toBe(true);

    await click(buttonByText(dom, "Clear return"));
    const dialog = q(dom, '[role="alertdialog"]');
    await click(buttonByText(dom, "Clear return", dialog));
    await settleUntil(() => !has(dom, '[role="tablist"]'));
    expect(dom.win.localStorage.getItem(draftKeyForOwner(DEVICE_OWNER, 2025))).toBeNull();
  });
});
