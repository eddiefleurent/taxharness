import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { assertDomAudit } from "./e2e-a11y.js";
import { assertAxeWcag21Aa } from "./e2e-axe.js";
import type { BrowserSession } from "./e2e-browser.js";
import { commitField, openReviewEditor, readCents } from "./e2e-editor-drafts.js";

const EDITOR = '[data-testid="slips-editor"]';
const AGI = '[data-testid="slips-impact-agi"]';
const INTEREST = '[data-testid="slip-form1099Ints-result"]';
const DIVIDENDS = '[data-testid="slip-form1099Divs-result"]';

const SLIPS_RETURN: TaxReturnInputDraft = {
  taxYear: 2025,
  filingStatus: "single",
  state: "none",
  roundingMode: "wholeDollar",
  federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
  w2s: [{ id: "slips-w2", owner: "primary", employer: "Example Employer", box1WagesCents: 6_000_000, box2FedWithheldCents: 600_000 }],
};

function pressButton(session: BrowserSession, testId: string): void {
  session.eval(`document.querySelector('[data-testid="${testId}"]')?.focus(); "focused"`);
  session.run(["press", "Enter"]);
}

function openGroup(session: BrowserSession, testId: string): void {
  session.eval(`document.querySelector('[data-testid="${testId}"] > summary')?.focus(); "focused"`);
  session.run(["press", "Enter"]);
  session.waitFn(`document.querySelector('[data-testid="${testId}"]')?.open === true`);
}

function waitCents(session: BrowserSession, selector: string, cents: number): void {
  session.waitFn(`document.querySelector(${JSON.stringify(selector)})?.getAttribute("data-cents") === "${cents}"`);
}

function addInterest(session: BrowserSession, agi: number): void {
  openGroup(session, "slips-form1099Ints");
  pressButton(session, "slip-form1099Ints-add");
  session.waitFn(`!!document.querySelector("#review-field-form1099Ints-0-box1InterestCents")`);
  commitField(session, "#review-field-form1099Ints-0-payer", "Credit Union");
  commitField(session, "#review-field-form1099Ints-0-box1InterestCents", "1250");
  waitCents(session, INTEREST, 125_000);
  waitCents(session, AGI, agi + 125_000);
}

function addDividends(session: BrowserSession, agi: number): void {
  openGroup(session, "slips-form1099Divs");
  pressButton(session, "slip-form1099Divs-add");
  session.waitFn(`!!document.querySelector("#review-field-form1099Divs-0-box1aOrdinaryDividendsCents")`);
  commitField(session, "#review-field-form1099Divs-0-box1aOrdinaryDividendsCents", "2000");
  commitField(session, "#review-field-form1099Divs-0-box1bQualifiedDividendsCents", "1500");
  waitCents(session, DIVIDENDS, 200_000);
  waitCents(session, AGI, agi + 325_000);
  commitField(session, "#review-field-form1099Divs-0-box1aOrdinaryDividendsCents", "2500");
  waitCents(session, AGI, agi + 375_000);
}

function deleteSlips(session: BrowserSession, agi: number): void {
  pressButton(session, "slip-form1099Ints-0-remove");
  session.waitFn(`!document.querySelector('[data-testid="slip-form1099Ints-0"]')`);
  waitCents(session, AGI, agi + 250_000);
  pressButton(session, "slip-form1099Divs-0-remove");
  waitCents(session, AGI, agi);
}

export function runSlipsFlow(session: BrowserSession, baseUrl: string): void {
  console.log("==> 11h. Info-return slip editor: add, edit and delete 1099-INT and 1099-DIV slips with live AGI, keyboard and axe-core");
  try {
    openReviewEditor(session, baseUrl, SLIPS_RETURN, EDITOR);
    const agi = readCents(session, AGI);
    addInterest(session, agi);
    addDividends(session, agi);
    for (const [width, height] of [
      ["1280", "900"],
      ["390", "844"],
    ] as const) {
      session.run(["set", "viewport", width, height]);
      assertDomAudit(session, `slip editor at ${width}px`);
      assertAxeWcag21Aa(session, [EDITOR], `slip editor at ${width}px`);
    }
    session.run(["set", "viewport", "1280", "900"]);
    deleteSlips(session, agi);
    const errors = session.errors();
    if (errors) throw new Error(`FAIL: slip editor page errors:\n${errors}`);
  } finally {
    session.run(["set", "viewport", "1280", "900"]);
    session.goto(new URL("/health", baseUrl).href);
    session.eval("localStorage.clear()");
  }
  console.log("    Slip editor added, edited and deleted 1099-INT and 1099-DIV slips with live AGI and passed DOM and axe-core audits.");
}
