import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { saveDraft } from "../../src/ui/draft/draft-store.js";
import type { BrowserSession } from "./e2e-browser.js";

export function writeEditorDraft(session: BrowserSession, taxInput: TaxReturnInputDraft): void {
  const options = {
    taxYear: taxInput.taxYear,
    filingStatus: taxInput.filingStatus ?? "single",
    state: taxInput.state ?? "none",
    roundingMode: taxInput.roundingMode ?? "wholeDollar",
  };
  saveDraft(
    { options, taxInput, confirmations: {}, importWarnings: [] },
    {
      getItem: () => null,
      setItem: (key, value) => {
        session.eval(`localStorage.setItem(${JSON.stringify(key)}, ${JSON.stringify(value)})`);
      },
      removeItem: (key) => {
        session.eval(`localStorage.removeItem(${JSON.stringify(key)})`);
      },
    },
    { ownerId: "device", isSample: false },
  );
}

export function openReviewEditor(session: BrowserSession, baseUrl: string, taxInput: TaxReturnInputDraft, editor: string): void {
  session.goto(new URL("/health", baseUrl).href);
  session.eval("localStorage.clear()");
  writeEditorDraft(session, taxInput);
  session.goto(new URL("/", baseUrl).href);
  session.waitFn(`!!document.querySelector('[aria-label="Return summary"]')`);
  session.clickButton("2. Review");
  session.waitFn(`!!document.querySelector(${JSON.stringify(editor)})`);
}

export function readCents(session: BrowserSession, selector: string): number {
  const raw = session.eval(`document.querySelector(${JSON.stringify(selector)})?.getAttribute("data-cents") ?? ""`);
  const cents = Number(raw);
  if (raw === "" || !Number.isSafeInteger(cents))
    throw new Error(`FAIL: ${selector} has no integer data-cents (got ${JSON.stringify(raw)})`);
  return cents;
}

export function waitForCentsChange(session: BrowserSession, selector: string, before: number): number {
  session.waitFn(`document.querySelector(${JSON.stringify(selector)})?.getAttribute("data-cents") !== ${JSON.stringify(String(before))}`);
  return readCents(session, selector);
}

export function commitField(session: BrowserSession, selector: string, value: string): void {
  session.fill(selector, value);
  session.run(["press", "Tab"]);
}

export function activeElementId(session: BrowserSession): string {
  return session.eval("document.activeElement?.id ?? ''");
}
