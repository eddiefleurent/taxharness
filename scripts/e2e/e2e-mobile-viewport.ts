import { z } from "zod";
import { assertAxeWcag21Aa } from "./e2e-axe.js";
import type { BrowserSession } from "./e2e-browser.js";
import { openWorkbenchWithSample } from "./e2e-sample-flow.js";

const MOBILE_VIEWPORTS = [
  ["390", "844"],
  ["375", "812"],
  ["320", "568"],
] as const;

const MobileLayoutSchema = z.object({
  tabsY: z.number().nullable(),
  smallInputs: z.array(z.string()),
  scrollWidth: z.number(),
  clientWidth: z.number(),
  pillVisible: z.boolean(),
  blockedButtonVisible: z.boolean(),
});

const MOBILE_LAYOUT_EXPR = `(() => {
  const shown = (el) => {
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none" && !el.closest("details:not([open]) > :not(summary)");
  };
  const tabs = document.querySelector('.tabs[role="tablist"]');
  const fields = [...document.querySelectorAll("input, select, textarea")].filter(
    (el) => !["hidden", "checkbox", "radio", "range", "file"].includes(el.type) && shown(el),
  );
  const smallInputs = fields
    .filter((el) => parseFloat(getComputedStyle(el).fontSize) < 16)
    .map((el) => (el.getAttribute("aria-label") || el.id || el.tagName) + " " + getComputedStyle(el).fontSize);
  const pill = document.querySelector('[data-testid="export-blocked-pill"] > summary');
  const blocked = document.querySelector('[data-testid="export-filing-pdf"]');
  return JSON.stringify({
    tabsY: tabs ? tabs.getBoundingClientRect().top + window.scrollY : null,
    smallInputs: smallInputs.slice(0, 8),
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
    pillVisible: pill ? shown(pill) : false,
    blockedButtonVisible: blocked ? shown(blocked) : false,
  });
})()`;

function measure(session: BrowserSession) {
  return MobileLayoutSchema.parse(JSON.parse(session.eval(MOBILE_LAYOUT_EXPR)));
}

export function runMobileViewportFlow(session: BrowserSession, baseUrl: string): void {
  console.log("==> 13b. Narrow workbench: tabs above the fold, 16px form fields, compact PDF status and no horizontal overflow");
  try {
    for (const [width, height] of MOBILE_VIEWPORTS) {
      session.run(["set", "viewport", width, height]);
      openWorkbenchWithSample(session, baseUrl);
      session.eval("window.scrollTo(0, 0); 'top'");
      for (const tab of ["2. Review", "3. Results & Checks"]) {
        session.clickButton(tab);
        session.eval("window.scrollTo(0, 0); 'top'");
        const layout = measure(session);
        const label = `${tab} at ${width}x${height}`;
        if (layout.scrollWidth > layout.clientWidth) {
          throw new Error(`FAIL: ${label} overflows horizontally (${layout.scrollWidth} > ${layout.clientWidth})`);
        }
        if (layout.smallInputs.length > 0) throw new Error(`FAIL: ${label} has form fields under 16px: ${layout.smallInputs.join(", ")}`);
        if (layout.tabsY === null || (width === "390" && layout.tabsY >= 500)) {
          throw new Error(`FAIL: ${label} workflow tabs start at ${layout.tabsY ?? "nowhere"}px, below the first screen`);
        }
        if (layout.blockedButtonVisible || !layout.pillVisible) {
          throw new Error(`FAIL: ${label} shows the full-width blocked PDF button instead of the compact status pill`);
        }
      }
    }
    session.click('[data-testid="export-blocked-pill"] > summary');
    session.waitFn(`document.querySelector('[data-testid="export-blocked-pill"]')?.open === true`);
    assertAxeWcag21Aa(session, ['[aria-label="Return setup and export"]', ".workspace-status-strip"], "narrow return bar and status strip");
    session.run(["set", "viewport", "1280", "900"]);
    const desktop = measure(session);
    if (!desktop.blockedButtonVisible || desktop.pillVisible) {
      throw new Error("FAIL: desktop lost the blocked filing PDF button or shows the mobile status pill");
    }
  } finally {
    session.run(["set", "viewport", "1280", "900"]);
  }
  console.log("    Narrow workbench kept tabs above the fold, 16px fields, the compact PDF status pill and zero horizontal overflow.");
}
