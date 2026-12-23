import { join } from "node:path";
import { saveDraft } from "../../src/ui/draft/draft-store.js";
import type { BrowserSession } from "./e2e-browser.js";
import { requireIncludes } from "./e2e-browser.js";

const QUICK_EDIT_WAGES = '[data-testid="quick-edit-w2-0"] label:nth-of-type(2) input';
const SUMMARY_VALUE = `document.querySelector('[aria-label="Return summary"] .value')?.textContent.trim()`;

export function loadSample(session: BrowserSession, expectConfirm: boolean): void {
  session.clickButton("Load Sample Return");
  if (!expectConfirm) return;
  session.waitFn('!!document.querySelector("[data-testid=\\"sample-replace-confirm\\"]")');
  session.click('[data-testid="confirm-load-sample"]');
}

export function openWorkbenchWithSample(session: BrowserSession, baseUrl: string): void {
  session.eval("localStorage.clear()");
  session.goto(new URL("/", baseUrl).href);
  session.waitFn("!!document.querySelector('.topbar .badge')");
  loadSample(session, false);
  session.waitText("168,500.00");
}

function inspectGlassbox(session: BrowserSession, selector: string, label: string): void {
  session.click(selector);
  session.waitFn('!!document.querySelector("[data-testid=\\"glassbox-inspection-drawer\\"]")');
  const steps = session.eval('document.querySelectorAll("[data-testid=\\"glassbox-inspection-drawer\\"] .glassbox-step-row").length');
  if (Number(steps) < 1) throw new Error(`FAIL: ${label} glassbox drawer shows no calculation steps`);
  session.clickButton("Close inspection drawer");
  session.waitFn('!document.querySelector("[data-testid=\\"glassbox-inspection-drawer\\"]")');
}

export function runWorkbenchFlow(session: BrowserSession, dir: string): void {
  const title = session.title();
  console.log(`    Title: ${title}`);
  requireIncludes(title, "Review & Export Workbench", "page title");
  session.waitFn('!!document.querySelector("main#main-content") && !document.querySelector(".hero")');
  if (session.eval("location.pathname") !== "/") throw new Error("FAIL: workbench must open directly at /");

  console.log("==> 2. Loading the 2025 sample return from the workbench header");
  loadSample(session, false);
  session.clickButton("4. File");
  session.waitText("168,500.00");
  session.waitText("Ohio income tax");
  const body2025 = session.bodyText();
  requireIncludes(body2025, "$168,500.00", "2025 Federal AGI");
  requireIncludes(body2025, "Ohio personal exemption", "2025 Ohio personal exemption row");
  console.log("    2025 AGI ($168,500.00) + Ohio income tax verified.");

  console.log("==> 3. Inspecting Glassbox provenance from the summary and the transfer sheet");
  inspectGlassbox(session, 'button.summary-inspect-btn[aria-label^="Inspect Federal AGI"]', "Federal AGI card");
  session.waitFn('!!document.querySelector("button.sheet-inspect-btn")');
  inspectGlassbox(session, "button.sheet-inspect-btn", "transfer sheet row");
  console.log("    Glassbox drawers opened with calculation steps.");

  console.log("==> 4. Quick-editing W-2 wages in the review inspector");
  session.clickButton("2. Review");
  session.waitFn(`!!document.querySelector(${JSON.stringify(QUICK_EDIT_WAGES)})`);
  session.fill(QUICK_EDIT_WAGES, "102000.00");
  session.waitText("178,500.00");
  requireIncludes(session.run(["get", "text", '[data-testid="json-inspector-text"]']), "10200000", "JSON inspector reflects edit");
  console.log("    Quick edit recalculated AGI and the JSON inspector shows integer cents.");

  console.log("==> 4b. Edited sample asks before replace and cancel preserves the edit");
  session.clickButton("Load Sample Return");
  session.waitFn('!!document.querySelector("[data-testid=\\"sample-replace-confirm\\"]")');
  session.clickButton("Keep my draft");
  session.waitFn('document.querySelector("[data-testid=\\"sample-replace-confirm\\"]") === null');
  requireIncludes(session.bodyText(), "178,500.00", "edited sample preserved after cancel");
  session.screenshot(process.env.E2E_SCREENSHOT_PATH ?? join(dir, "taxharness-e2e-2025.png"));

  console.log("==> 5. Opening the Document Processing Log");
  session.clickButton("3. Results & Checks");
  session.waitFn(
    '(() => { const d = document.querySelector("[data-testid=document-processing-log]"); if (d && !d.open) d.querySelector("summary")?.click(); return !!d?.open && d.innerText.includes("No AI pages processed"); })()',
  );
  session.clickButton("4. File");
  session.waitText("Form 1040");

  console.log("==> 6. Switching Tax Year to 2026 and recalculating");
  const summary2025 = session.eval('document.querySelector(".grid").innerText');
  session.select('select[aria-label="Tax year"]', "2026");
  loadSample(session, true);
  session.clickButton("4. File");
  session.waitFn(`document.querySelector(".grid").innerText !== ${JSON.stringify(summary2025)}`);
  session.waitText("Ohio income tax");
  console.log("    2026 Ohio recalculation verified.");

  console.log("==> 7. Switching filing status and state");
  const before = session.eval('document.querySelector(".grid").innerText');
  session.select('select[aria-label="Filing status"]', "single");
  const after = session.eval('document.querySelector(".grid").innerText');
  if (before === after) throw new Error("FAIL: filing status did not recalculate");
  session.select('select[aria-label="State"]', "none");
  session.waitFn('!document.querySelector(".grid").innerText.includes("OH ")');
  const federal = session.eval('document.querySelector(".grid").innerText + document.querySelector(".table-wrap").innerText');
  if (federal.includes("OH IT 1040") || federal.includes("OH Refund") || federal.includes("OH Owed")) {
    throw new Error("FAIL: OH results shown for federal-only return");
  }

  console.log("==> 8. Verifying the filing PDF export endpoint via browser fetch");
  const pdfHeader = session.eval(`(async () => {
    const res = await fetch("/api/export/pdf", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-TaxHarness-Request": "1" },
      body: JSON.stringify({
        taxYear: 2025,
        filingStatus: "mfj",
        roundingMode: "wholeDollar",
        state: "NC",
        federalDependentCredits: { dependents: [] },
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 15000000, box2FedWithheldCents: 2400000, state: "NC", box17StateWithheldCents: 600000 }]
      })
    });
    if (!res.ok) return "ERR_" + res.status;
    const buf = new Uint8Array(await res.arrayBuffer());
    return String.fromCharCode(...buf.slice(0, 5)) + ":" + buf.byteLength;
  })()`);
  console.log(`    PDF export response: ${pdfHeader}`);
  requireIncludes(pdfHeader, "%PDF-", "filing PDF export");
}

function writeSavedDraft(session: BrowserSession): void {
  const options = { taxYear: 2025, filingStatus: "single", state: "NC", roundingMode: "cents" } as const;
  saveDraft(
    {
      options,
      taxInput: {
        ...options,
        w2s: [
          {
            id: "restore-w2",
            owner: "primary",
            employer: "Example Employer",
            box1WagesCents: 6_400_000,
            box2FedWithheldCents: 700_000,
            state: "NC",
            box17StateWithheldCents: 220_000,
          },
        ],
      },
      confirmations: {},
      importWarnings: [],
    },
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

function typePendingWages(session: BrowserSession, value: string, then: string): string {
  return session.eval(`(() => {
    const input = document.querySelector(${JSON.stringify(QUICK_EDIT_WAGES)});
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    if (!input || !setter) return "MISSING";
    input.focus();
    setter.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event("input", { bubbles: true }));
    const pending = input.getAttribute("data-pending-commit");
    ${then}
    return "OK:" + String(pending);
  })()`);
}

export function runSavedDraftRestoreFlow(session: BrowserSession, baseUrl: string): void {
  console.log("==> 10. Auto-restoring a saved NC return when the workbench opens");
  writeSavedDraft(session);
  session.run(["console", "--clear"]);
  session.goto(new URL("/", baseUrl).href);
  session.waitFn(`${SUMMARY_VALUE} === "$64,000.00"`);
  session.clickButton("4. File");
  session.waitFn(`!!document.querySelector('[aria-label="Transfer sheet"] table')`);
  requireIncludes(session.run(["get", "text", '[aria-label="Return summary"]']), "NC D-400", "restored NC summary card");
  const sheet = session.run(["get", "text", '[aria-label="Transfer sheet"] table']);
  requireIncludes(sheet, "Form 1040", "restored federal transfer lines");
  requireIncludes(sheet, "NC D-400", "restored NC transfer lines");

  console.log("==> 10b. Debounced quick edit flushes across a tab switch and a reload within 400ms");
  session.clickButton("2. Review");
  session.waitFn(`!!document.querySelector(${JSON.stringify(QUICK_EDIT_WAGES)})`);
  const tabSwitch = typePendingWages(
    session,
    "72000.00",
    `[...document.querySelectorAll(".tabs button")].find((btn) => (btn.textContent || "").includes("4. File"))?.click();`,
  );
  if (tabSwitch !== "OK:true") throw new Error(`FAIL: expected pending debounced commit before tab switch, got ${tabSwitch}`);
  session.waitFn(`${SUMMARY_VALUE} === "$72,000.00"`);

  session.clickButton("2. Review");
  session.waitFn(`!!document.querySelector(${JSON.stringify(QUICK_EDIT_WAGES)})`);
  const reload = typePendingWages(session, "78500.00", "setTimeout(() => window.location.reload(), 0);");
  if (reload !== "OK:true") throw new Error(`FAIL: expected pending debounced commit before reload, got ${reload}`);
  session.waitFn(`${SUMMARY_VALUE} === "$78,500.00"`);
  console.log("    Debounced edit flushed across tab switch and reload; saved draft auto-restored.");

  session.run(["wait", "--load", "networkidle"]);
  const errors = session.consoleErrors();
  if (errors.length > 0) throw new Error(`FAIL: saved-draft restoration console errors:\n${errors.join("\n")}`);
}
