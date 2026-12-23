import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { assertDomAudit } from "./e2e-a11y.js";
import { assertAxeWcag21Aa } from "./e2e-axe.js";
import type { BrowserSession } from "./e2e-browser.js";
import { commitField, openReviewEditor, readCents, waitForCentsChange } from "./e2e-editor-drafts.js";

const EDITOR = '[data-testid="business-rentals-editor"]';
const SE_TAX = '[data-testid="business-summary-se-tax"]';
const QBI = '[data-testid="business-summary-qbi"]';
const SCHEDULE_E = '[data-testid="business-summary-schedule-e"]';

const BUSINESS_RETURN: TaxReturnInputDraft = {
  taxYear: 2025,
  filingStatus: "single",
  state: "none",
  roundingMode: "wholeDollar",
  federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
  w2s: [{ id: "biz-w2", owner: "primary", employer: "Example Employer", box1WagesCents: 2_000_000, box2FedWithheldCents: 200_000 }],
};

function pressButton(session: BrowserSession, testId: string): void {
  session.eval(`document.querySelector('[data-testid="${testId}"]')?.focus(); "focused"`);
  session.run(["press", "Enter"]);
}

function addBusiness(session: BrowserSession): void {
  pressButton(session, "business-add-schedule-c");
  session.waitFn(`!!document.querySelector("#schedule-c-0-grossReceiptsCents")`);
  if (readCents(session, SE_TAX) !== 0) throw new Error("FAIL: SE tax is not zero before any Schedule C income");
  commitField(session, "#schedule-c-0-grossReceiptsCents", "50000");
  const seTax = waitForCentsChange(session, SE_TAX, 0);
  const qbi = readCents(session, QBI) === 0 ? waitForCentsChange(session, QBI, 0) : readCents(session, QBI);
  if (!(seTax > 600_000 && seTax < 750_000)) throw new Error(`FAIL: SE tax on $50,000 of profit shows ${seTax} cents`);
  if (qbi <= 0) throw new Error("FAIL: QBI deduction did not update after adding Schedule C profit");
}

function addRental(session: BrowserSession): void {
  pressButton(session, "business-add-schedule-e");
  session.waitFn(`!!document.querySelector("#schedule-e-0-rentsReceivedCents")`);
  commitField(session, "#schedule-e-0-rentsReceivedCents", "12000");
  session.waitFn(`document.querySelector(${JSON.stringify(SCHEDULE_E)})?.getAttribute("data-cents") === "1200000"`);
  session.click('[data-testid="schedule-e-card-0"] details > summary');
  commitField(session, "#schedule-e-0-mortgageInterestCents", "3000");
  session.waitFn(`document.querySelector(${JSON.stringify(SCHEDULE_E)})?.getAttribute("data-cents") === "900000"`);
  commitField(session, "#schedule-e-0-fairRentalDays", "300");
  commitField(session, "#schedule-e-0-personalUseDays", "90");
  session.waitText("rental and personal-use days add up to more than a year");
  commitField(session, "#schedule-e-0-personalUseDays", "10");
  session.waitFn(`!document.querySelector('[data-testid="business-issues"]')`);
}

export function runBusinessFlow(session: BrowserSession, baseUrl: string): void {
  console.log("==> 11e. Business, rentals and QBI editor: add a Schedule C business and rental, live SE tax and QBI, axe-core");
  try {
    openReviewEditor(session, baseUrl, BUSINESS_RETURN, EDITOR);
    addBusiness(session);
    addRental(session);
    session.eval(`document.querySelector('[data-testid="business-qbi-sstb"]')?.focus(); "focused"`);
    session.run(["press", "Space"]);
    session.waitFn(`document.querySelector('[data-testid="business-qbi-sstb"]')?.checked === true`);
    for (const [width, height] of [
      ["1280", "900"],
      ["390", "844"],
    ] as const) {
      session.run(["set", "viewport", width, height]);
      assertDomAudit(session, `business editor at ${width}px`);
      assertAxeWcag21Aa(session, [EDITOR], `business editor at ${width}px`);
    }
    const errors = session.errors();
    if (errors) throw new Error(`FAIL: business editor page errors:\n${errors}`);
  } finally {
    session.run(["set", "viewport", "1280", "900"]);
    session.goto(new URL("/health", baseUrl).href);
    session.eval("localStorage.clear()");
  }
  console.log("    Business and rental editor recalculated SE tax, Schedule E and QBI live and passed DOM and axe-core audits.");
}
