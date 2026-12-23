import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { assertDomAudit } from "./e2e-a11y.js";
import { assertAxeWcag21Aa } from "./e2e-axe.js";
import type { BrowserSession } from "./e2e-browser.js";
import { activeElementId, commitField, openReviewEditor, readCents, waitForCentsChange } from "./e2e-editor-drafts.js";

const EDITOR = '[data-testid="multistate-editor"]';
const NC_OSTC = '[data-testid="multistate-ostc-NC-cents"]';
const OSTC_INCOME = "#multistate-NC-ostc-VA-income";

const MULTISTATE_RETURN: TaxReturnInputDraft = {
  taxYear: 2025,
  filingStatus: "single",
  state: "NC",
  roundingMode: "wholeDollar",
  federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
  w2s: [
    {
      id: "ms-w2",
      owner: "primary",
      employer: "Example Employer",
      state: "NC",
      box1WagesCents: 9_000_000,
      box2FedWithheldCents: 1_000_000,
      box16StateWagesCents: 9_000_000,
      box17StateWithheldCents: 300_000,
    },
  ],
  partYearStates: [
    { state: "NC", residency: "full_year" },
    { state: "VA", residency: "nonresident", stateSourceIncomeCents: 2_000_000 },
  ],
};

function assertKeyboardOrder(session: BrowserSession): void {
  session.eval(`document.querySelector('[data-testid="multistate-NC-state"]')?.focus(); "focused"`);
  session.run(["press", "Tab"]);
  const afterState = session.eval(`document.activeElement?.getAttribute("data-testid") ?? ""`);
  if (afterState !== "multistate-NC-residency") throw new Error(`FAIL: Tab from the NC state select reached ${afterState || "nothing"}`);
  session.run(["press", "Tab"]);
  const ostc = activeElementId(session);
  if (ostc !== "multistate-NC-ostc-VA-income")
    throw new Error(`FAIL: Tab from NC residency reached ${ostc || "nothing"}, not the credit field`);
}

function addAndRemoveStateByKeyboard(session: BrowserSession): void {
  session.select('[data-testid="multistate-add-state"]', "SC");
  session.select('[data-testid="multistate-add-residency"]', "part_year");
  session.eval(`document.querySelector('[data-testid="multistate-add-button"]')?.focus(); "focused"`);
  session.run(["press", "Enter"]);
  session.waitFn(`!!document.querySelector('[data-testid="multistate-pending-SC"]')`);
  commitField(session, "#multistate-SC-startDate", "2025-02-30");
  session.waitFn(`document.querySelector("#multistate-SC-startDate")?.getAttribute("aria-invalid") === "true"`);
  commitField(session, "#multistate-SC-startDate", "2025-09-01");
  commitField(session, "#multistate-SC-endDate", "2025-12-31");
  commitField(session, "#multistate-SC-ratio", "1.5");
  session.waitFn(`document.querySelector("#multistate-SC-ratio")?.getAttribute("aria-invalid") === "true"`);
  commitField(session, "#multistate-SC-ratio", "0.33");
  session.waitFn(
    `!!document.querySelector('[data-testid="multistate-summary-SC"]') && !document.querySelector('[data-testid="multistate-pending-SC"]')`,
  );
  session.select('[data-testid="multistate-SC-state"]', "VA");
  session.waitText("VA is already on this return");
  session.eval(`document.querySelector('[data-testid="multistate-remove-SC"]')?.focus(); "focused"`);
  session.run(["press", "Enter"]);
  session.waitFn(
    `!document.querySelector('[data-testid="multistate-entry-SC"]') && !document.querySelector('[data-testid="multistate-summary-SC"]')`,
  );
}

export function runMultiStateFlow(session: BrowserSession, baseUrl: string): void {
  console.log("==> 11c. Multi-state editor: residency entries, live OSTC recalculation, keyboard order and axe-core");
  try {
    openReviewEditor(session, baseUrl, MULTISTATE_RETURN, EDITOR);
    session.waitFn(`!!document.querySelector(${JSON.stringify(NC_OSTC)})`);
    commitField(session, OSTC_INCOME, "5000");
    const small = readCents(session, NC_OSTC) === 0 ? waitForCentsChange(session, NC_OSTC, 0) : readCents(session, NC_OSTC);
    commitField(session, OSTC_INCOME, "20000");
    const large = waitForCentsChange(session, NC_OSTC, small);
    if (!(large > small && small > 0))
      throw new Error(`FAIL: NC other-state credit did not grow with double-taxed income (${small} -> ${large})`);
    commitField(session, OSTC_INCOME, "-5");
    session.waitFn(`document.querySelector(${JSON.stringify(OSTC_INCOME)})?.getAttribute("aria-invalid") === "true"`);
    commitField(session, OSTC_INCOME, "20000");
    assertKeyboardOrder(session);
    addAndRemoveStateByKeyboard(session);
    for (const [width, height] of [
      ["1280", "900"],
      ["390", "844"],
    ] as const) {
      session.run(["set", "viewport", width, height]);
      assertDomAudit(session, `multi-state editor at ${width}px`);
      assertAxeWcag21Aa(session, [EDITOR], `multi-state editor at ${width}px`);
    }
    const errors = session.errors();
    if (errors) throw new Error(`FAIL: multi-state editor page errors:\n${errors}`);
  } finally {
    session.run(["set", "viewport", "1280", "900"]);
    session.goto(new URL("/health", baseUrl).href);
    session.eval("localStorage.clear()");
  }
  console.log("    Multi-state editor recalculated the NC other-state credit live and passed keyboard, DOM and axe-core audits.");
}
