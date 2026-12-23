import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { assertDomAudit } from "./e2e-a11y.js";
import { assertAxeWcag21Aa } from "./e2e-axe.js";
import type { BrowserSession } from "./e2e-browser.js";
import { commitField, openReviewEditor, readCents, waitForCentsChange } from "./e2e-editor-drafts.js";

const TECH = '[data-testid="tech-investor-editor"]';
const ADVANCED = '[data-testid="advanced-forms-editor"]';
const REQUIRED = '[data-testid="tech-result-required"]';
const FTC = '[data-testid="advanced-impact-ftc"]';
const CONVERSION = '[data-testid="tech-result-8606-primary"]';

const TECH_RETURN: TaxReturnInputDraft = {
  taxYear: 2025,
  filingStatus: "single",
  state: "none",
  roundingMode: "wholeDollar",
  federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
  w2s: [{ id: "tech-w2", owner: "primary", employer: "Tech Co", box1WagesCents: 12_000_000, box2FedWithheldCents: 800_000 }],
};

function openGroup(session: BrowserSession, testId: string): void {
  session.eval(`document.querySelector('[data-testid="${testId}"] > summary')?.focus(); "focused"`);
  session.run(["press", "Enter"]);
  session.waitFn(`document.querySelector('[data-testid="${testId}"]')?.open === true`);
}

function editPriorYearTax(session: BrowserSession): void {
  openGroup(session, "tech-group-estimated");
  commitField(session, "#tech-prior-year-tax", "9000");
  session.waitFn(`document.querySelector(${JSON.stringify(REQUIRED)})?.getAttribute("data-cents") === "900000"`);
  session.waitText("Safe harbor not met");
  session.eval(`document.querySelector('[data-testid="tech-irs-penalty"]')?.focus(); "focused"`);
  session.run(["press", "Space"]);
  session.waitText("The IRS will figure the penalty and send a bill.");
  commitField(session, "#tech-prior-year-tax", "6000");
  session.waitFn(`document.querySelector(${JSON.stringify(REQUIRED)})?.getAttribute("data-cents") === "600000"`);
  session.waitText("Safe harbor met");
}

function editForeignTax(session: BrowserSession): void {
  openGroup(session, "advanced-group-foreign");
  const before = readCents(session, FTC);
  commitField(session, "#advanced-ftc-foreignGeneralIncomeCents", "10000");
  commitField(session, "#advanced-ftc-foreignGeneralTaxPaidCents", "500");
  const after = waitForCentsChange(session, FTC, before);
  if (after - before !== 50_000) throw new Error(`FAIL: $500 of foreign tax raised the credit by ${after - before} cents`);
}

function editIraBasis(session: BrowserSession): void {
  openGroup(session, "tech-group-basis");
  commitField(session, "#tech-8606-primary-nondeductibleBasisCents", "7000");
  commitField(session, "#tech-8606-primary-rothConversionCents", "7000");
  session.waitFn(`document.querySelector(${JSON.stringify(CONVERSION)})?.getAttribute("data-cents") === "0"`);
  commitField(session, "#tech-8606-primary-yearEndTraditionalIraValueCents", "21000");
  session.waitFn(`document.querySelector(${JSON.stringify(CONVERSION)})?.getAttribute("data-cents") === "525000"`);
}

export function runAdvancedTechFlow(session: BrowserSession, baseUrl: string): void {
  console.log("==> 11g. Advanced forms and tech editors: Form 2210 prior-year tax, Form 1116 and Form 8606 with live results and axe-core");
  try {
    openReviewEditor(session, baseUrl, TECH_RETURN, TECH);
    editPriorYearTax(session);
    editForeignTax(session);
    editIraBasis(session);
    for (const [width, height] of [
      ["1280", "900"],
      ["390", "844"],
    ] as const) {
      session.run(["set", "viewport", width, height]);
      assertDomAudit(session, `advanced and tech editors at ${width}px`);
      assertAxeWcag21Aa(session, [ADVANCED, TECH], `advanced and tech editors at ${width}px`);
    }
    const errors = session.errors();
    if (errors) throw new Error(`FAIL: advanced and tech editor page errors:\n${errors}`);
  } finally {
    session.run(["set", "viewport", "1280", "900"]);
    session.goto(new URL("/health", baseUrl).href);
    session.eval("localStorage.clear()");
  }
  console.log(
    "    Advanced and tech editors recalculated Form 2210, the foreign tax credit and Form 8606 live and passed DOM and axe-core audits.",
  );
}
