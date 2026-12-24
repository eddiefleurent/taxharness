import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { assertDomAudit } from "./e2e-a11y.js";
import type { BrowserSession } from "./e2e-browser.js";
import { jsStringLiteral, requireIncludes } from "./e2e-browser.js";
import { openWorkbenchWithSample } from "./e2e-sample-flow.js";

const evidence = (page: number, printedLabel: string) => ({ page, printedLabel, legibility: "clear", sourceKind: "byok_pdf" });

const FLAT_2025_DRAFT = {
  taxYear: 2025,
  confirmed: false,
  lines: [
    { form: "Form 1040", line: "11", amountCents: 29_100_000, evidence: evidence(1, "Adjusted gross income") },
    { form: "Form 1040", line: "34", amountCents: 25_000, evidence: evidence(2, "Amount overpaid") },
    { form: "Form 1040", line: "37", amountCents: 0, evidence: evidence(2, "Amount you owe") },
  ],
  warnings: [],
};

export async function writeFlatFiledReturnPdf(dir: string): Promise<string> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const text of ["Form 1040 U.S. Individual Income Tax Return 2025", "Form 1040 (2025) Page 2"]) {
    doc.addPage([612, 792]).drawText(text, { x: 40, y: 740, size: 12, font });
  }
  const path = join(dir, "Smith_Fed.pdf");
  writeFileSync(path, await doc.save());
  return path;
}

function stubExtraction(session: BrowserSession, draft: unknown): void {
  session.eval(`(() => {
    const original = window.fetch.bind(window);
    window.__taxharnessExtractCalls = 0;
    window.fetch = (input, init) => {
      if (String(input instanceof Request ? input.url : input).includes("/api/filed-packet/extract")) {
        window.__taxharnessExtractCalls += 1;
        return Promise.resolve(new Response(${jsStringLiteral(JSON.stringify({ draft }))}, { status: 200, headers: { "content-type": "application/json" } }));
      }
      return original(input, init);
    };
    return "stubbed";
  })()`);
}

function openSummary(session: BrowserSession, text: string): void {
  session.waitFn(`[...document.querySelectorAll("summary")].some((s) => s.textContent.includes(${jsStringLiteral(text)}))`);
  session.eval(`(() => {
    const summary = [...document.querySelectorAll("summary")].find((s) => s.textContent.includes(${jsStringLiteral(text)}));
    if (summary && !summary.parentElement.open) summary.click();
    return "opened";
  })()`);
}

export function runSecondOpinionFlatPdfFlow(session: BrowserSession, url: string, pdfPath: string): void {
  console.log("==> 10. Second Opinion from a flattened filed PDF through the Form 1040-X handoff");
  openWorkbenchWithSample(session, url);
  stubExtraction(session, FLAT_2025_DRAFT);
  session.clickButton("3. Results & Checks");
  openSummary(session, "Preview Form 1040, schedules and state returns");
  openSummary(session, "Second Opinion");
  session.waitFn("!!document.querySelector('[data-testid=\"opinion-pdf-input\"]')");
  session.upload('[data-testid="opinion-pdf-input"]', [pdfPath]);
  session.waitText("looks flattened, printed or scanned");
  if (session.eval("String(window.__taxharnessExtractCalls)") !== "0") throw new Error("FAIL: a flattened PDF was sent before consent");
  session.click('[data-testid="opinion-panel"] [data-testid="filed-pdf-consent"]');
  session.clickButton("Extract with my OpenRouter key");
  session.waitFn("document.querySelectorAll('[data-testid=\"filed-evidence-row\"]').length === 3");
  const table = session.eval("document.querySelector('[data-testid=\"filed-evidence\"]')?.innerText ?? ''");
  requireIncludes(table, "Adjusted gross income", "printed label evidence");
  requireIncludes(table, "Clear", "legibility evidence");
  if (session.eval("document.querySelector('[data-testid=\"opinion-prepare-1040x\"]') === null") !== "true") {
    throw new Error("FAIL: Form 1040-X handoff offered before the extracted lines were confirmed");
  }
  session.click('[data-testid="filed-evidence"] .filed-evidence-confirm input[type="checkbox"]');
  session.clickButton("Confirm extracted lines");
  session.waitFn("!!document.querySelector('[data-testid=\"opinion-results\"]')");
  session.waitFn("!!document.querySelector('[data-testid=\"opinion-prepare-1040x\"]')");
  session.click('[data-testid="opinion-prepare-1040x"]');
  session.waitText("The Form 1040-X section is filled in from this comparison.");
  session.clickButton("4. File");
  session.waitFn("!!document.querySelector('[data-testid=\"amend-baseline\"]')");
  const baseline = session.eval("document.querySelector('[data-testid=\"amend-baseline\"]')?.innerText ?? ''");
  requireIncludes(baseline, "Form 1040 line 11: filed $291,000.00", "1040-X baseline difference");
  if (session.eval("String(window.__taxharnessExtractCalls)") !== "1") throw new Error("FAIL: expected exactly one extraction request");
  console.log("    Flattened PDF: consent, evidence confirmation and the 1040-X handoff all worked.");
}

interface DialogState {
  role: string | null;
  modal: string | null;
  title: string;
  description: string;
  focusInside: boolean;
  mainInert: boolean;
  regions: number;
  unnamedControls: number;
}

function dialogState(session: BrowserSession): DialogState {
  const raw = session.eval(`(() => {
    const dialog = document.querySelector('[role="dialog"][aria-modal="true"]');
    const text = (id) => (id ? document.getElementById(id)?.textContent?.trim() ?? "" : "");
    const controls = dialog ? [...dialog.querySelectorAll("button, input, select, textarea")] : [];
    const unnamed = controls.filter((el) => {
      if (el.getAttribute("aria-label") || el.getAttribute("aria-labelledby")) return false;
      if (el.tagName === "BUTTON") return !(el.textContent || "").trim();
      return !el.closest("label") && !(el.id && document.querySelector('label[for="' + el.id + '"]'));
    });
    return JSON.stringify({
      role: dialog?.getAttribute("role") ?? null,
      modal: dialog?.getAttribute("aria-modal") ?? null,
      title: text(dialog?.getAttribute("aria-labelledby")),
      description: text(dialog?.getAttribute("aria-describedby")),
      focusInside: !!dialog && dialog.contains(document.activeElement),
      mainInert: !!document.querySelector("main")?.closest("[inert]"),
      regions: dialog ? dialog.querySelectorAll("section[aria-label], section[aria-labelledby], table caption").length : 0,
      unnamedControls: unnamed.length,
    });
  })()`);
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null) throw new Error(`FAIL: rollover dialog state unreadable: ${raw}`);
  return Object.assign(
    { role: null, modal: null, title: "", description: "", focusInside: false, mainInert: false, regions: 0, unnamedControls: -1 },
    parsed,
  );
}

function assertTabTrap(session: BrowserSession, label: string): void {
  const result = session.eval(`(() => {
    const dialog = document.querySelector('[role="dialog"][aria-modal="true"]');
    const sel = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    const items = dialog ? [...dialog.querySelectorAll(sel)] : [];
    if (items.length < 2) return "too-few:" + items.length;
    const first = items[0];
    const last = items[items.length - 1];
    last.focus();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    const forward = document.activeElement === first;
    first.focus();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true }));
    const backward = document.activeElement === last;
    return forward && backward ? "ok" : "forward=" + forward + " backward=" + backward;
  })()`);
  if (result !== "ok") throw new Error(`FAIL: ${label} focus trap: ${result}`);
}

export function auditRolloverDialog(session: BrowserSession, stage: string, expectRegions: number): void {
  const state = dialogState(session);
  const label = `prior-year rollover dialog (${stage})`;
  if (state.role !== "dialog" || state.modal !== "true") throw new Error(`FAIL: ${label} lacks modal dialog semantics`);
  requireIncludes(state.title, "Start 2025 from your filed 2024 return", `${label} accessible name`);
  requireIncludes(state.description, "you review each carryover", `${label} accessible description`);
  if (!state.mainInert) throw new Error(`FAIL: ${label} leaves the page behind it reachable`);
  if (state.unnamedControls !== 0) throw new Error(`FAIL: ${label} has ${state.unnamedControls} control(s) without a label`);
  if (state.regions < expectRegions) throw new Error(`FAIL: ${label} has ${state.regions} labelled region(s), expected ${expectRegions}`);
  assertTabTrap(session, label);
  for (const [width, height] of [
    ["1280", "900"],
    ["320", "568"],
  ] as const) {
    session.run(["set", "viewport", width, height]);
    assertDomAudit(session, `${label} at ${width}px`);
  }
  session.run(["set", "viewport", "1280", "900"]);
}

export function auditRolloverDialogDismissal(session: BrowserSession, pdfPath: string): void {
  console.log("==> 9b. Keyboard dismissal of the prior-year rollover dialog");
  session.clickButton("1. Documents");
  session.upload(".dropzone input[type=file][multiple]", [pdfPath]);
  session.waitText("Start 2025 from your filed 2024 return");
  if (!dialogState(session).focusInside) throw new Error("FAIL: rollover dialog did not take focus on open");
  session.eval(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))`);
  session.waitFn('!document.querySelector(\'[role="dialog"][aria-modal="true"]\')');
  const focus = session.eval("(() => { const el = document.activeElement; return !el || el === document.body ? 'body' : 'element'; })()");
  if (focus !== "element") throw new Error("FAIL: focus was lost after closing the rollover dialog with Escape");
  if (session.eval("!!document.querySelector('main')?.closest('[inert]')") !== "false") {
    throw new Error("FAIL: the page stayed inert after the rollover dialog closed");
  }
  console.log("    Escape closed the dialog, restored focus and released the page.");
}
