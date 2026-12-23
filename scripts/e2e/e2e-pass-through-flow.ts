import { saveDraft } from "../../src/ui/draft/draft-store.js";
import { assertDomAudit } from "./e2e-a11y.js";
import type { BrowserSession } from "./e2e-browser.js";
import { requireIncludes } from "./e2e-browser.js";

const CARD = '[data-testid="pass-through-card"]';
const DRAWER = '[data-testid="glassbox-inspection-drawer"]';

function writePassThroughDraft(session: BrowserSession): void {
  const options = { taxYear: 2025, filingStatus: "single", state: "NC", roundingMode: "cents" } as const;
  saveDraft(
    {
      options,
      taxInput: {
        ...options,
        w2s: [
          {
            id: "pt-w2",
            owner: "primary",
            employer: "Example Employer",
            box1WagesCents: 9_000_000,
            box2FedWithheldCents: 1_000_000,
            state: "NC",
            box17StateWithheldCents: 300_000,
          },
        ],
        scheduleK1s: [{ id: "pt-k1", entityName: "Maple Ridge Partners", form: "1065", ordinaryBusinessCents: -1_250_000 }],
        priorYearAmtCreditCents: 150_000,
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

export function runPassThroughFlow(session: BrowserSession, baseUrl: string): void {
  console.log("==> 11. Schedule K-1 loss limits and Form 8801 card with Glassbox drill-down");
  session.eval("localStorage.clear()");
  try {
    writePassThroughDraft(session);
    session.goto(new URL("/", baseUrl).href);
    session.waitFn(`!!document.querySelector('[aria-label="Return summary"]')`);
    session.clickButton("3. Results & Checks");
    session.waitFn(`!!document.querySelector(${JSON.stringify(CARD)})`);
    const card = session.eval(`document.querySelector(${JSON.stringify(CARD)})?.textContent ?? ""`);
    requireIncludes(card, "Maple Ridge Partners", "K-1 waterfall entity row");
    requireIncludes(card, "12,500.00", "K-1 loss reported and suspended");
    requireIncludes(card, "Form 8801 minimum tax credit", "Form 8801 summary");
    requireIncludes(card, "1,500.00", "Form 8801 prior credit");
    const button = `${CARD} button[aria-label^="Inspect Schedule K-1 (Maple Ridge Partners), Passive suspended"]`;
    session.click(button);
    session.waitFn(`!!document.querySelector(${JSON.stringify(DRAWER)})`);
    const drawer = session.eval(`document.querySelector(${JSON.stringify(DRAWER)})?.textContent ?? ""`);
    requireIncludes(drawer, "Schedule K-1 (Maple Ridge Partners)", "Glassbox drawer form");
    const steps = session.eval(`document.querySelectorAll(${JSON.stringify(`${DRAWER} .glassbox-step-row`)}).length`);
    if (Number(steps) < 1) throw new Error("FAIL: K-1 Glassbox drawer shows no calculation steps");
    session.clickButton("Close inspection drawer");
    session.waitFn(`!document.querySelector(${JSON.stringify(DRAWER)})`);
    const focused = session.eval(`document.activeElement?.closest(${JSON.stringify(CARD)}) ? "card" : "elsewhere"`);
    if (focused !== "card") throw new Error("FAIL: focus did not return to the K-1 card after closing the drawer");
    for (const [width, height] of [
      ["1280", "900"],
      ["320", "568"],
    ] as const) {
      session.run(["set", "viewport", width, height]);
      assertDomAudit(session, `pass-through card at ${width}px`);
    }
  } finally {
    session.run(["set", "viewport", "1280", "900"]);
    session.goto(new URL("/health", baseUrl).href);
    session.eval("localStorage.clear()");
  }
  console.log("    K-1 waterfall and Form 8801 card rendered, drilled into Glassbox and passed the DOM audit.");
}
