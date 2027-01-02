import { assertDomAudit, parseRecord } from "./e2e-a11y-dom-audit.js";
import type { BrowserSession } from "./e2e-browser.js";
import { openWorkbenchWithSample } from "./e2e-sample-flow.js";

export { assertDomAudit };

const VIEWPORTS = [
  ["1280", "900"],
  ["375", "812"],
  ["320", "568"],
] as const;

const WORKSPACE_TABS = ["1. Documents", "2. Review", "3. Results & Checks", "4. File", "5. Plan"] as const;

function assertWorkspaceTabsAriaAndKeyboard(session: BrowserSession): void {
  const initial = parseRecord(
    session.eval(`(() => {
      const list = document.querySelector('.tabs[role="tablist"]');
      if (!list) return { ok: false, reason: "missing tablist" };
      const tabs = [...list.querySelectorAll(':scope > button[role="tab"]')];
      const panels = [...document.querySelectorAll('[role="tabpanel"]')];
      const selected = tabs.filter((t) => t.getAttribute("aria-selected") === "true");
      const linked = tabs.every((t) => {
        const panelId = t.getAttribute("aria-controls");
        const panel = panelId ? document.getElementById(panelId) : null;
        return panel?.getAttribute("role") === "tabpanel" && panel.getAttribute("aria-labelledby") === t.id;
      });
      return { ok: tabs.length === 5 && selected.length === 1 && panels.length === 5 && linked, tabCount: tabs.length, linked };
    })()`),
    "workspace tablist check",
  );
  if (initial.ok !== true) throw new Error(`FAIL: workspace tablist ARIA check failed: ${JSON.stringify(initial)}`);

  session.eval(`document.querySelector('.tabs[role="tablist"] > button[role="tab"][aria-selected="true"]')?.focus()`);
  const sequence: Array<[key: string, expectedId: string]> = [
    ["Home", "workspace-tab-documents"],
    ["ArrowRight", "workspace-tab-review"],
    ["End", "workspace-tab-plan"],
    ["ArrowLeft", "workspace-tab-file"],
  ];
  for (const [key, expectedId] of sequence) {
    session.eval(
      `document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: ${JSON.stringify(key)}, bubbles: true, cancelable: true }))`,
    );
    session.waitFn(`document.activeElement?.id === ${JSON.stringify(expectedId)}`);
    const selected = session.eval(`document.getElementById(${JSON.stringify(expectedId)})?.getAttribute("aria-selected")`);
    if (selected !== "true") {
      throw new Error(`FAIL: workspace tab ${expectedId} did not become aria-selected="true" on ${key}`);
    }
  }
}

function assertConfirmDialogEscapeFocus(session: BrowserSession): void {
  session.click('summary[aria-label="More actions"]');
  session.waitFn('document.querySelector("[data-testid=topbar-menu]")?.open === true');
  session.clickButton("Clear return");
  session.waitFn('!!document.querySelector("[role=alertdialog]")');
  session.eval(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))`);
  session.waitFn('!document.querySelector("[role=alertdialog]")');
  const restored = parseRecord(
    session.eval(`(() => {
      const active = document.activeElement;
      const isSummary = active?.matches('summary[aria-label="More actions"]') ?? false;
      const isMain = active?.matches('main[tabindex="-1"]') ?? false;
      return { tag: active?.tagName ?? "NONE", isSummary, isMain };
    })()`),
    "ConfirmDialog focus check",
  );
  if ((restored.isSummary !== true && restored.isMain !== true) || restored.tag === "BODY") {
    throw new Error(`FAIL: ConfirmDialog Escape focus restoration landed on ${JSON.stringify(restored)}`);
  }
}

function assertGlassboxDrawerA11y(session: BrowserSession, isMobile: boolean, viewportLabel: string): void {
  const triggerSel = "button.sheet-inspect-btn";
  session.clickButton("4. File");
  session.waitFn(`!!document.querySelector(${JSON.stringify(triggerSel)})`);
  session.eval(`document.querySelector(${JSON.stringify(triggerSel)})?.scrollIntoView({ block: "center", behavior: "instant" })`);
  session.click(triggerSel);
  session.waitFn("!!document.querySelector('[data-testid=\"glassbox-inspection-drawer\"]')");
  const openState = parseRecord(
    session.eval(`(() => {
      const drawer = document.querySelector('[data-testid="glassbox-inspection-drawer"]');
      const active = document.activeElement;
      const focusInside = Boolean(drawer && active && drawer.contains(active));
      const mainInert = Boolean(document.querySelector(".workspace-glassbox-main")?.hasAttribute("inert"));
      return JSON.stringify({
        focusInside,
        tag: drawer?.tagName ?? "",
        role: drawer?.getAttribute("role"),
        ariaModal: drawer?.getAttribute("aria-modal"),
        mainInert,
      });
    })()`),
    `Glassbox drawer open (${viewportLabel})`,
  );
  if (openState.focusInside !== true) {
    throw new Error(`FAIL: Glassbox drawer did not move focus inside on open (${viewportLabel}): ${JSON.stringify(openState)}`);
  }
  if (isMobile) {
    if (openState.role !== "dialog" || openState.ariaModal !== "true" || openState.mainInert !== true) {
      throw new Error(`FAIL: Mobile Glassbox drawer missing modal semantics (${viewportLabel}): ${JSON.stringify(openState)}`);
    }
    const trap = parseRecord(
      session.eval(`(() => {
        const drawer = document.querySelector('[data-testid="glassbox-inspection-drawer"]');
        const sel = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
        const items = drawer ? [...drawer.querySelectorAll(sel)] : [];
        if (items.length < 2) return JSON.stringify({ ok: false, count: items.length });
        const first = items[0];
        const last = items[items.length - 1];
        last.focus();
        last.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
        const wrappedForward = document.activeElement === first;
        first.focus();
        first.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true }));
        const wrappedBackward = document.activeElement === last;
        return JSON.stringify({ ok: wrappedForward && wrappedBackward, wrappedForward, wrappedBackward, count: items.length });
      })()`),
      `Glassbox drawer Tab trap (${viewportLabel})`,
    );
    if (trap.ok !== true) {
      throw new Error(`FAIL: Mobile Glassbox drawer Tab trap failed (${viewportLabel}): ${JSON.stringify(trap)}`);
    }
  } else if (openState.tag !== "ASIDE" || openState.role !== null || openState.ariaModal !== null || openState.mainInert !== false) {
    throw new Error(`FAIL: Desktop Glassbox drawer should remain non-modal aside (${viewportLabel}): ${JSON.stringify(openState)}`);
  }
  assertDomAudit(session, `glassbox drawer open (${viewportLabel})`);

  session.eval(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))`);
  session.waitFn("!document.querySelector('[data-testid=\"glassbox-inspection-drawer\"]')");
  const closedState = parseRecord(
    session.eval(`(() => {
      const active = document.activeElement;
      const isTrigger = active?.matches(${JSON.stringify(triggerSel)}) ?? false;
      const isMain = active?.matches('main[tabindex="-1"]') ?? false;
      const mainInert = Boolean(document.querySelector(".workspace-glassbox-main")?.hasAttribute("inert"));
      return JSON.stringify({ tag: active?.tagName ?? "NONE", isTrigger, isMain, mainInert });
    })()`),
    `Glassbox drawer Escape focus (${viewportLabel})`,
  );
  if ((closedState.isTrigger !== true && closedState.isMain !== true) || closedState.tag === "BODY" || closedState.mainInert !== false) {
    throw new Error(`FAIL: Glassbox drawer Escape restoration failed (${viewportLabel}): ${JSON.stringify(closedState)}`);
  }
}

export function runA11yFlow(session: BrowserSession, baseUrl: string): void {
  console.log("==> 13. Verifying WCAG 2.2 target sizes, unique IDs, ARIA tabs, drawer focus/modal trap, labels, headings, and IDREFs");
  for (const [width, height] of VIEWPORTS) {
    session.run(["set", "viewport", width, height]);
    openWorkbenchWithSample(session, baseUrl);
    if (width === "1280") {
      assertWorkspaceTabsAriaAndKeyboard(session);
      assertConfirmDialogEscapeFocus(session);
    }
    if (width === "1280" || width === "375") {
      assertGlassboxDrawerA11y(session, width === "375", `${width}x${height}`);
    }

    for (const tab of WORKSPACE_TABS) {
      session.clickButton(tab);
      assertDomAudit(session, `workspace ${tab} (${width}x${height})`);
      if (tab === "3. Results & Checks") {
        session.eval(
          `[...document.querySelectorAll("summary")].find((s) => (s.textContent || "").trim() === "Preview Form 1040, schedules and state returns")?.click()`,
        );
        session.waitFn("!!document.querySelector('[data-testid=\"interactive-form-preview\"]')");
        assertDomAudit(session, `workspace ${tab} form preview (${width}x${height})`);
      }
      if (tab === "4. File") {
        session.waitFn("!!document.querySelector('[data-testid=\"sheet-view-wizard\"]')");
        session.click('[data-testid="sheet-view-wizard"]');
        session.waitFn('document.querySelector(\'[data-testid="sheet-view-wizard"]\')?.getAttribute("aria-pressed") === "true"');
        session.waitFn('document.querySelectorAll(".copy-amount").length > 0');
        assertDomAudit(session, `workspace ${tab} wizard (${width}x${height})`);
      }
    }
  }
  session.run(["set", "viewport", "1280", "900"]);
}
