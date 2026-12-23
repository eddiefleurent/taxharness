import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { assertDomAudit } from "./e2e-a11y.js";
import { assertAxeWcag21Aa } from "./e2e-axe.js";
import type { BrowserSession } from "./e2e-browser.js";
import { commitField, openReviewEditor, readCents, waitForCentsChange } from "./e2e-editor-drafts.js";

const EDITOR = '[data-testid="tax-breaks-editor"]';
const AGI = '[data-testid="breaks-impact-agi"]';
const HSA_RESULT = '[data-testid="breaks-result-hsa"]';
const IRA_RESULT = '[data-testid="breaks-result-ira"]';
const LOAN_RESULT = '[data-testid="breaks-result-student-loan"]';

const BREAKS_RETURN: TaxReturnInputDraft = {
  taxYear: 2025,
  filingStatus: "single",
  state: "none",
  roundingMode: "wholeDollar",
  federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
  w2s: [{ id: "breaks-w2", owner: "primary", employer: "Example Employer", box1WagesCents: 5_000_000, box2FedWithheldCents: 500_000 }],
};

function openGroupWithKeyboard(session: BrowserSession, testId: string): void {
  session.eval(`document.querySelector('[data-testid="${testId}"] > summary')?.focus(); "focused"`);
  session.run(["press", "Enter"]);
  session.waitFn(`document.querySelector('[data-testid="${testId}"]')?.open === true`);
}

function editHsa(session: BrowserSession, agiBefore: number): number {
  openGroupWithKeyboard(session, "breaks-group-hsa");
  session.select('[data-testid="breaks-hsa-coverage"]', "self");
  session.waitFn(`!!document.querySelector("#breaks-hsa-primary-contributions")`);
  commitField(session, "#breaks-hsa-primary-contributions", "3000");
  session.waitFn(`document.querySelector(${JSON.stringify(HSA_RESULT)})?.getAttribute("data-cents") === "300000"`);
  const agi = waitForCentsChange(session, AGI, agiBefore);
  if (agiBefore - agi !== 300_000) throw new Error(`FAIL: a $3,000 HSA contribution moved AGI by ${agiBefore - agi} cents`);
  commitField(session, "#breaks-hsa-primary-contributions", "6000");
  session.waitFn(`document.querySelector(${JSON.stringify(HSA_RESULT)})?.getAttribute("data-cents") === "430000"`);
  return readCents(session, AGI);
}

function editAdjustments(session: BrowserSession, agiBefore: number): void {
  openGroupWithKeyboard(session, "breaks-group-adjustments");
  commitField(session, "#breaks-ira-primary-traditionalContributionCents", "5000");
  session.waitFn(`document.querySelector(${JSON.stringify(IRA_RESULT)})?.getAttribute("data-cents") === "500000"`);
  commitField(session, "#breaks-student-loan-interestPaidCents", "4000");
  session.waitFn(`document.querySelector(${JSON.stringify(LOAN_RESULT)})?.getAttribute("data-cents") === "250000"`);
  session.waitFn(`document.querySelector(${JSON.stringify(AGI)})?.getAttribute("data-cents") === "${agiBefore - 750_000}"`);
}

function checkKeyboardCheckbox(session: BrowserSession): void {
  session.eval(`document.querySelector('[data-testid="breaks-ira-primary-covered"]')?.focus(); "focused"`);
  session.run(["press", "Space"]);
  session.waitFn(`document.querySelector('[data-testid="breaks-ira-primary-covered"]')?.checked === true`);
}

export function runTaxBreaksFlow(session: BrowserSession, baseUrl: string): void {
  console.log("==> 11f. Tax breaks and credits editor: HSA, IRA and student loan interest with live AGI, keyboard and axe-core");
  try {
    openReviewEditor(session, baseUrl, BREAKS_RETURN, EDITOR);
    const agiBefore = readCents(session, AGI);
    const agiAfterHsa = editHsa(session, agiBefore);
    editAdjustments(session, agiAfterHsa);
    checkKeyboardCheckbox(session);
    for (const [width, height] of [
      ["1280", "900"],
      ["390", "844"],
    ] as const) {
      session.run(["set", "viewport", width, height]);
      assertDomAudit(session, `tax breaks editor at ${width}px`);
      assertAxeWcag21Aa(session, [EDITOR], `tax breaks editor at ${width}px`);
    }
    const errors = session.errors();
    if (errors) throw new Error(`FAIL: tax breaks editor page errors:\n${errors}`);
  } finally {
    session.run(["set", "viewport", "1280", "900"]);
    session.goto(new URL("/health", baseUrl).href);
    session.eval("localStorage.clear()");
  }
  console.log(
    "    Tax breaks editor recalculated the HSA, IRA and student loan deductions and AGI live and passed DOM and axe-core audits.",
  );
}
