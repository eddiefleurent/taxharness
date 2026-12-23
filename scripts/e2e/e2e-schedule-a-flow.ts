import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { assertDomAudit } from "./e2e-a11y.js";
import { assertAxeWcag21Aa } from "./e2e-axe.js";
import type { BrowserSession } from "./e2e-browser.js";
import { activeElementId, commitField, openReviewEditor, readCents } from "./e2e-editor-drafts.js";

const EDITOR = '[data-testid="deductions-editor"]';
const COMPARISON = '[data-testid="deduction-comparison"]';

const DEDUCTIONS_RETURN: TaxReturnInputDraft = {
  taxYear: 2025,
  filingStatus: "single",
  state: "none",
  roundingMode: "wholeDollar",
  federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
  w2s: [{ id: "sa-w2", owner: "primary", employer: "Example Employer", box1WagesCents: 9_000_000, box2FedWithheldCents: 1_000_000 }],
};

function waitForDeduction(session: BrowserSession, used: "standard" | "itemized"): void {
  session.waitFn(`document.querySelector(${JSON.stringify(COMPARISON)})?.getAttribute("data-used") === ${JSON.stringify(used)}`);
}

function waitForCents(session: BrowserSession, selector: string, cents: number): void {
  session.waitFn(`document.querySelector(${JSON.stringify(selector)})?.getAttribute("data-cents") === ${JSON.stringify(String(cents))}`);
}

function assertScheduleAFlip(session: BrowserSession): void {
  waitForDeduction(session, "standard");
  const standard = readCents(session, '[data-testid="deduction-standard-cents"]');
  if (standard !== 1_575_000) throw new Error(`FAIL: 2025 single standard deduction shows ${standard} cents`);
  commitField(session, "#deductions-mortgageInterestCents", "14000");
  const next = activeElementId(session);
  if (next !== "deductions-mortgageInsurancePremiumsCents")
    throw new Error(`FAIL: Tab from mortgage interest reached ${next || "nothing"}`);
  commitField(session, "#deductions-stateAndLocalTaxesCents", "6000");
  waitForDeduction(session, "itemized");
  waitForCents(session, '[data-testid="deduction-itemized-cents"]', 2_000_000);
  session.waitText("Itemizing: Schedule A deducts $20,000.00");
}

function assertSchedule1A(session: BrowserSession): void {
  commitField(session, "#deductions-qualifiedTipsCents", "5000");
  waitForCents(session, '[data-testid="deductions-1a-tips"]', 500_000);
  session.eval(`document.querySelector('[data-testid="deductions-primaryAge65OrOlder"]')?.focus(); "focused"`);
  session.run(["press", "Space"]);
  waitForCents(session, '[data-testid="deductions-1a-senior"]', 510_000);
  waitForCents(session, '[data-testid="deductions-1a-total"]', 1_010_000);
}

export function runScheduleAFlow(session: BrowserSession, baseUrl: string): void {
  console.log("==> 11d. Schedule A and Schedule 1-A editor: live standard-vs-itemized flip, OBBBA breaks and axe-core");
  try {
    openReviewEditor(session, baseUrl, DEDUCTIONS_RETURN, EDITOR);
    assertScheduleAFlip(session);
    assertSchedule1A(session);
    commitField(session, "#deductions-mortgageInterestCents", "0");
    waitForDeduction(session, "standard");
    commitField(session, "#deductions-medicalExpensesCents", "-10");
    session.waitFn(`document.querySelector("#deductions-medicalExpensesCents")?.getAttribute("aria-invalid") === "true"`);
    commitField(session, "#deductions-medicalExpensesCents", "0");
    for (const [width, height] of [
      ["1280", "900"],
      ["390", "844"],
    ] as const) {
      session.run(["set", "viewport", width, height]);
      assertDomAudit(session, `deductions editor at ${width}px`);
      assertAxeWcag21Aa(session, [EDITOR], `deductions editor at ${width}px`);
    }
    const errors = session.errors();
    if (errors) throw new Error(`FAIL: deductions editor page errors:\n${errors}`);
  } finally {
    session.run(["set", "viewport", "1280", "900"]);
    session.goto(new URL("/health", baseUrl).href);
    session.eval("localStorage.clear()");
  }
  console.log("    Deductions editor flipped between standard and itemized live and passed keyboard, DOM and axe-core audits.");
}
