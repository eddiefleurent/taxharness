import { saveDraft } from "../../src/ui/draft/draft-store.js";
import { assertDomAudit } from "./e2e-a11y.js";
import { assertAxeWcag21Aa } from "./e2e-axe.js";
import type { BrowserSession } from "./e2e-browser.js";
import { requireIncludes } from "./e2e-browser.js";

const CARD = '[data-testid="international-card"]';
const K1_CARD = '[data-testid="pass-through-card"]';
const DRAWER = '[data-testid="glassbox-inspection-drawer"]';

function writeInternationalDraft(session: BrowserSession): void {
  const options = { taxYear: 2025, filingStatus: "single", state: "NC", roundingMode: "cents" } as const;
  saveDraft(
    {
      options,
      taxInput: {
        ...options,
        w2s: [{ id: "intl-w2", owner: "primary", employer: "Example Employer", box1WagesCents: 15_000_000, box2FedWithheldCents: 500_000 }],
        scheduleK1s: [
          {
            id: "intl-k1",
            entityName: "Harbor Partners",
            form: "1065",
            ordinaryBusinessCents: 4_000_000,
            selfEmploymentEarningsCents: 4_000_000,
            materialParticipation: true,
            qbiIncomeCents: 4_000_000,
          },
        ],
        foreignGeneralIncomeCents: 15_000_000,
        foreignGeneralTaxPaidCents: 900_000,
        foreignEarnedIncome: [
          {
            qualifyingTest: "bona_fide_residence",
            qualifyingDays: 365,
            foreignEarnedWagesCents: 15_000_000,
            housingExpensesCents: 3_000_000,
          },
        ],
        foreignAssets: { assets: [{ id: "intl-acct", countryCode: "NL", maxValueCents: 2_500_000, yearEndValueCents: 2_000_000 }] },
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

function inspectAndClose(session: BrowserSession, card: string, buttonPrefix: string, form: string): void {
  session.click(`${card} button[aria-label^=${JSON.stringify(buttonPrefix)}]`);
  session.waitFn(`!!document.querySelector(${JSON.stringify(DRAWER)})`);
  const drawer = session.eval(`document.querySelector(${JSON.stringify(DRAWER)})?.textContent ?? ""`);
  requireIncludes(drawer, form, "Glassbox drawer form");
  const steps = session.eval(`document.querySelectorAll(${JSON.stringify(`${DRAWER} .glassbox-step-row`)}).length`);
  if (Number(steps) < 1) throw new Error(`FAIL: ${form} Glassbox drawer shows no calculation steps`);
  session.clickButton("Close inspection drawer");
  session.waitFn(`!document.querySelector(${JSON.stringify(DRAWER)})`);
  const focused = session.eval(`document.activeElement?.closest(${JSON.stringify(card)}) ? "card" : "elsewhere"`);
  if (focused !== "card") throw new Error(`FAIL: focus did not return to the card after closing the ${form} drawer`);
}

export function runInternationalFlow(session: BrowserSession, baseUrl: string): void {
  console.log("==> 11b. K-1 downstream and international cards with Glassbox drill-down and axe-core WCAG 2.1 AA");
  session.eval("localStorage.clear()");
  try {
    writeInternationalDraft(session);
    session.goto(new URL("/", baseUrl).href);
    session.waitFn(`!!document.querySelector('[aria-label="Return summary"]')`);
    session.clickButton("3. Results & Checks");
    session.waitFn(`!!document.querySelector(${JSON.stringify(CARD)}) && !!document.querySelector(${JSON.stringify(K1_CARD)})`);
    const card = session.eval(`document.querySelector(${JSON.stringify(CARD)})?.textContent ?? ""`);
    requireIncludes(card, "Foreign earned income (Form 2555)", "Form 2555 summary");
    requireIncludes(card, "130,000.00", "2025 foreign earned income exclusion limit");
    requireIncludes(card, "Excluded income that sets the tax rate", "Form 2555 stacking line");
    requireIncludes(card, "Form 8938 required", "Form 8938 status");
    requireIncludes(card, "FinCEN Form 114 (FBAR) required", "FBAR status");
    requireIncludes(card, "NL", "Schedule B line 7b country");
    const k1 = session.eval(`document.querySelector(${JSON.stringify(K1_CARD)})?.textContent ?? ""`);
    requireIncludes(k1, "Harbor Partners", "K-1 entity row");
    requireIncludes(k1, "40,000.00", "K-1 self-employment and QBI amounts");
    inspectAndClose(session, CARD, "Inspect Form 2555 (taxpayer), Foreign earned income exclusion", "Form 2555 (taxpayer)");
    inspectAndClose(session, K1_CARD, "Inspect Schedule K-1 (Harbor Partners), Self-employment", "Schedule K-1 (Harbor Partners)");
    for (const [width, height] of [
      ["1280", "900"],
      ["320", "568"],
    ] as const) {
      session.run(["set", "viewport", width, height]);
      assertDomAudit(session, `international card at ${width}px`);
      assertAxeWcag21Aa(session, [CARD, K1_CARD], `international and K-1 cards at ${width}px`);
    }
    const errors = session.errors();
    if (errors) throw new Error(`FAIL: international card page errors:\n${errors}`);
  } finally {
    session.run(["set", "viewport", "1280", "900"]);
    session.goto(new URL("/health", baseUrl).href);
    session.eval("localStorage.clear()");
  }
  console.log("    K-1 downstream and international cards rendered, drilled into Glassbox and passed the DOM and axe-core audits.");
}
