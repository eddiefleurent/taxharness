import { z } from "zod";
import { assertAxeWcag21Aa } from "./e2e-axe.js";
import type { BrowserSession } from "./e2e-browser.js";
import { openWorkbenchWithSample } from "./e2e-sample-flow.js";

const MOBILE_VIEWPORTS = [
  ["412", "915"],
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
  actionBarVisible: z.boolean(),
  actionBarInBounds: z.boolean(),
  returnBarVisible: z.boolean(),
  returnBarInBounds: z.boolean(),
});

const MOBILE_LAYOUT_EXPR = `(() => {
  const shown = (el) => {
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none" && !el.closest("details:not([open]) > :not(summary)");
  };
  const inBounds = (el) => {
    const rect = el.getBoundingClientRect();
    return rect.left >= -1 && rect.right <= document.documentElement.clientWidth + 1;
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
  const actionBar = document.querySelector('[data-testid="next-action-bar"]');
  const returnBar = document.querySelector('[aria-label="Return setup and export"]');
  return JSON.stringify({
    tabsY: tabs ? tabs.getBoundingClientRect().top + window.scrollY : null,
    smallInputs: smallInputs.slice(0, 8),
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
    pillVisible: pill ? shown(pill) : false,
    blockedButtonVisible: blocked ? shown(blocked) : false,
    actionBarVisible: actionBar ? shown(actionBar) : false,
    actionBarInBounds: actionBar ? inBounds(actionBar) : false,
    returnBarVisible: returnBar ? shown(returnBar) : false,
    returnBarInBounds: returnBar ? inBounds(returnBar) : false,
  });
})()`;

const RectSchema = z.object({
  left: z.number(),
  right: z.number(),
  top: z.number(),
  bottom: z.number(),
  width: z.number(),
  height: z.number(),
});

const DrawerLayoutSchema = z.object({
  docScrollWidth: z.number(),
  docClientWidth: z.number(),
  viewportWidth: z.number(),
  viewportHeight: z.number(),
  dialogScrollWidth: z.number(),
  dialogClientWidth: z.number(),
  dialogRect: RectSchema,
  closeRect: RectSchema.nullable(),
});

const DRAWER_LAYOUT_EXPR = `(() => {
  const dialog = document.querySelector('.dialog');
  if (!dialog) return "";
  const closeButton = [...dialog.querySelectorAll('.hub-drawer-header button')].find(
    (btn) => (btn.textContent || "").trim() === "Close",
  );
  const toRect = (el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
  };
  return JSON.stringify({
    docScrollWidth: document.documentElement.scrollWidth,
    docClientWidth: document.documentElement.clientWidth,
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
    dialogScrollWidth: dialog.scrollWidth,
    dialogClientWidth: dialog.clientWidth,
    dialogRect: toRect(dialog),
    closeRect: closeButton ? toRect(closeButton) : null,
  });
})()`;

function measure(session: BrowserSession) {
  return MobileLayoutSchema.parse(JSON.parse(session.eval(MOBILE_LAYOUT_EXPR)));
}

function assertDrawerFitsViewport(session: BrowserSession, trigger: string, drawer: string, label: string, tabBeforeOpen?: string): void {
  if (tabBeforeOpen) {
    session.clickButton(tabBeforeOpen);
    session.eval("window.scrollTo(0, 0); 'top'");
  }
  session.click(trigger);
  session.waitFn(`!!document.querySelector(${JSON.stringify(drawer)})`);
  const raw = session.eval(DRAWER_LAYOUT_EXPR);
  if (!raw) throw new Error(`FAIL: ${label} did not mount a .dialog container`);
  const layout = DrawerLayoutSchema.parse(JSON.parse(raw));
  if (layout.docScrollWidth > layout.docClientWidth) {
    throw new Error(`FAIL: ${label} causes document horizontal overflow (${layout.docScrollWidth} > ${layout.docClientWidth})`);
  }
  if (layout.dialogScrollWidth > layout.dialogClientWidth) {
    throw new Error(`FAIL: ${label} overflows .dialog horizontally (${layout.dialogScrollWidth} > ${layout.dialogClientWidth})`);
  }
  if (!layout.closeRect || layout.closeRect.width <= 0 || layout.closeRect.height <= 0) {
    throw new Error(`FAIL: ${label} Close button is missing or has zero size`);
  }
  const { closeRect, dialogRect, viewportWidth, viewportHeight } = layout;
  const insideDialog =
    closeRect.left >= dialogRect.left - 1 &&
    closeRect.right <= dialogRect.right + 1 &&
    closeRect.top >= dialogRect.top - 1 &&
    closeRect.bottom <= dialogRect.bottom + 1;
  if (!insideDialog) {
    throw new Error(`FAIL: ${label} Close button escapes .dialog bounds (${JSON.stringify(closeRect)} vs ${JSON.stringify(dialogRect)})`);
  }
  const insideViewport =
    closeRect.left >= -1 && closeRect.right <= viewportWidth + 1 && closeRect.top >= -1 && closeRect.bottom <= viewportHeight + 1;
  if (!insideViewport) {
    throw new Error(
      `FAIL: ${label} Close button is clipped outside viewport ${viewportWidth}x${viewportHeight} (${JSON.stringify(closeRect)})`,
    );
  }
  session.click(`${drawer} .hub-drawer-header button`);
  session.waitFn(`!document.querySelector(${JSON.stringify(drawer)})`);
}

function assertDrawersAtViewport(session: BrowserSession, width: string, height: string): void {
  assertDrawerFitsViewport(session, '[data-testid="hub-drawer-open"]', '[data-testid="hub-drawer"]', `HubDrawer at ${width}x${height}`);
  assertDrawerFitsViewport(
    session,
    '[data-testid="workpaper-open"]',
    '[data-testid="workpaper-modal"]',
    `WorkpaperModal at ${width}x${height}`,
    "1. Documents",
  );
}

function assertNarrowKeyboardFocus(session: BrowserSession, width: string, height: string): void {
  session.eval(`document.querySelector('.tabs[role="tablist"] button.active')?.focus(); "focused"`);
  session.run(["press", "Tab"]);
  const focus = z.object({ tag: z.string(), insideViewport: z.boolean(), notBody: z.boolean() }).parse(
    JSON.parse(
      session.eval(`(() => {
          const el = document.activeElement;
          if (!el || el === document.body) {
            return JSON.stringify({ tag: "BODY", insideViewport: false, notBody: false });
          }
          const rect = el.getBoundingClientRect();
          const insideViewport =
            rect.width > 0 &&
            rect.height > 0 &&
            rect.left >= -1 &&
            rect.right <= document.documentElement.clientWidth + 1;
          return JSON.stringify({ tag: el.tagName, insideViewport, notBody: true });
        })()`),
    ),
  );
  if (!focus.notBody) {
    throw new Error(`FAIL: Tab from active tab at ${width}x${height} lost focus to document.body`);
  }
  if (!focus.insideViewport) {
    throw new Error(`FAIL: Tab from active tab at ${width}x${height} moved focus to off-viewport ${focus.tag}`);
  }
}

export function runMobileViewportFlow(session: BrowserSession, baseUrl: string): void {
  console.log(
    "==> 13b. Narrow workbench: tabs above the fold, 16px form fields, action bar visibility, keyboard focus and no horizontal overflow",
  );
  try {
    for (const [width, height] of MOBILE_VIEWPORTS) {
      session.run(["set", "viewport", width, height]);
      openWorkbenchWithSample(session, baseUrl);
      session.eval("window.scrollTo(0, 0); 'top'");
      for (const tab of ["2. Review", "3. Results & Checks", "4. File"]) {
        session.clickButton(tab);
        if (tab === "4. File") {
          session.waitFn(`!!document.querySelector('[data-testid="sheet-view-wizard"]')`);
        }
        session.eval("window.scrollTo(0, 0); 'top'");
        const layout = measure(session);
        const label = `${tab} at ${width}x${height}`;
        if (layout.scrollWidth > layout.clientWidth) {
          throw new Error(`FAIL: ${label} overflows horizontally (${layout.scrollWidth} > ${layout.clientWidth})`);
        }
        if (layout.smallInputs.length > 0) throw new Error(`FAIL: ${label} has form fields under 16px: ${layout.smallInputs.join(", ")}`);
        if (layout.tabsY === null || ((width === "390" || width === "412" || width === "375") && layout.tabsY >= 500)) {
          throw new Error(`FAIL: ${label} workflow tabs start at ${layout.tabsY ?? "nowhere"}px, below the first screen`);
        }
        if (layout.blockedButtonVisible || !layout.pillVisible) {
          throw new Error(`FAIL: ${label} shows the full-width blocked PDF button instead of the compact status pill`);
        }
        if (!layout.actionBarVisible || !layout.actionBarInBounds) {
          throw new Error(`FAIL: ${label} next-action bar is hidden or overflows viewport bounds`);
        }
        if (!layout.returnBarVisible || !layout.returnBarInBounds) {
          throw new Error(`FAIL: ${label} return action bar is hidden or overflows viewport bounds`);
        }
      }
      assertNarrowKeyboardFocus(session, width, height);
      assertDrawersAtViewport(session, width, height);
    }
    session.clickButton("3. Results & Checks");
    session.click('[data-testid="export-blocked-pill"] > summary');
    session.waitFn(`document.querySelector('[data-testid="export-blocked-pill"]')?.open === true`);
    assertAxeWcag21Aa(session, ['[aria-label="Return setup and export"]', ".workspace-status-strip"], "narrow return bar and status strip");
    session.run(["set", "viewport", "1280", "900"]);
    const desktop = measure(session);
    if (!desktop.blockedButtonVisible || desktop.pillVisible) {
      throw new Error("FAIL: desktop lost the blocked filing PDF button or shows the mobile status pill");
    }
    assertDrawersAtViewport(session, "1280", "900");
  } finally {
    session.run(["set", "viewport", "1280", "900"]);
  }
  console.log(
    "    Narrow workbench kept tabs above the fold, 16px fields, visible action bars, keyboard focus, compact PDF status pill, drawer bounds and zero horizontal overflow.",
  );
}
