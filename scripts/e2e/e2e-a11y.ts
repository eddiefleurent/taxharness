import type { BrowserSession } from "./e2e-browser.js";
import { openWorkbenchWithSample } from "./e2e-sample-flow.js";

interface DomAuditResult {
  smallCount: number;
  small: unknown[];
  dups: string[];
  labelMismatches: unknown[];
  headingSkips: string[];
  brokenAriaRefs: unknown[];
}

const VIEWPORTS = [
  ["1280", "900"],
  ["375", "812"],
  ["320", "568"],
] as const;

const WORKSPACE_TABS = ["1. Documents", "2. Review", "3. Results & Checks", "4. File", "5. Plan"] as const;
const DOM_AUDIT_EXPR = `(() => {
  const norm = (value) => (value || "").replace(/\\s+/g, " ").trim().toLowerCase();
  const isHidden = (el) => {
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden") return true;
    if (el.closest("[inert]")) return true;
    if (el.closest("details:not([open])") && el.tagName !== "SUMMARY") return true;
    return false;
  };
  const visibleLabelText = (el) => {
    const clone = el.cloneNode(true);
    for (const hidden of clone.querySelectorAll('.visually-hidden, .sr-only, [aria-hidden="true"]')) hidden.remove();
    return norm(clone.textContent || "");
  };
  const isInlineProseLink = (el) => {
    if (el.tagName !== "A") return false;
    const p = el.closest("p, li, dd, blockquote");
    if (!p) return false;
    if (el.closest("nav, footer, .footer-links, .workspace-footer-links, .topbar")) return false;
    const text = (p.textContent || "").trim();
    const linkText = (el.textContent || "").trim();
    return text.length > linkText.length + 4;
  };
  const interactive = [
    ...document.querySelectorAll(
      "a[href], button, input, select, textarea, summary, [role=button], [role=link], [role=tab], [role=checkbox], [role=radio]",
    ),
  ];
  const small = [];
  const labelMismatches = [];
  for (const el of interactive) {
    if (el.tagName === "INPUT" && el.type === "hidden") continue;
    const cs = getComputedStyle(el);
    if (isHidden(el)) continue;
    if (el.classList.contains("visually-hidden") || el.classList.contains("sr-only")) continue;
    if (
      cs.position === "absolute" &&
      (cs.clip === "rect(0px, 0px, 0px, 0px)" ||
        cs.clipPath === "inset(50%)" ||
        (parseFloat(cs.width) <= 1 && parseFloat(cs.height) <= 1))
    ) {
      continue;
    }
    if (el.tagName === "INPUT" && el.type === "file" && cs.opacity === "0") continue;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) continue;
    if (!el.closest("[inert]") && el.matches("a[href], button, summary, [role=button], [role=link], [role=tab]")) {
      const labelledBy = el.getAttribute("aria-labelledby");
      const ariaLabel = el.getAttribute("aria-label");
      const accName = labelledBy
        ? norm(
            labelledBy
              .split(/\\s+/)
              .map((id) => document.getElementById(id)?.textContent || "")
              .join(" "),
          )
        : ariaLabel
          ? norm(ariaLabel)
          : "";
      if (accName) {
        const visible = visibleLabelText(el);
        if (visible && /[a-z0-9]/i.test(visible) && !accName.includes(visible)) {
          labelMismatches.push({ tag: el.tagName, visible: visible.slice(0, 50), accName: accName.slice(0, 60) });
        }
      }
    }
    if (isInlineProseLink(el)) continue;
    let targetRect = rect;
    if (el.tagName === "INPUT" && (el.type === "checkbox" || el.type === "radio")) {
      const label = el.closest("label");
      if (label) {
        const lr = label.getBoundingClientRect();
        if (lr.width >= 23.5 && lr.height >= 23.5) continue;
        targetRect = lr;
      }
    }
    if (targetRect.width < 23.5 || targetRect.height < 23.5) {
      const cls = typeof el.className === "string" ? el.className.trim() : "";
      const pCls = typeof el.parentElement?.className === "string" ? el.parentElement.className.trim() : "";
      small.push({
        tag: el.tagName,
        type: el.getAttribute("type") || "",
        cls,
        pCls,
        text: (el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 40),
        w: Math.round(targetRect.width * 10) / 10,
        h: Math.round(targetRect.height * 10) / 10,
      });
    }
  }
  const headingSkips = [];
  let prevHeading = 0;
  for (const h of document.querySelectorAll('h1, h2, h3, h4, h5, h6, [role="heading"]')) {
    if (isHidden(h) || h.closest('[inert], [aria-hidden="true"]')) continue;
    const match = /^H([1-6])$/.exec(h.tagName);
    const level = match ? Number(match[1]) : Number(h.getAttribute("aria-level") || 2);
    if (prevHeading > 0 && level > prevHeading + 1) {
      headingSkips.push("h" + prevHeading + "->h" + level + ":" + (h.textContent || "").trim().slice(0, 40));
    }
    prevHeading = level;
  }
  const brokenAriaRefs = [];
  const idRefAttrs = ["aria-controls", "aria-labelledby", "aria-describedby", "aria-owns", "aria-activedescendant"];
  for (const attr of idRefAttrs) {
    for (const el of document.querySelectorAll("[" + attr + "]")) {
      if (isHidden(el)) continue;
      for (const refId of (el.getAttribute(attr) || "").trim().split(/\\s+/).filter(Boolean)) {
        if (!document.getElementById(refId)) {
          brokenAriaRefs.push({ attr, id: refId, tag: el.tagName });
        }
      }
    }
  }
  const ids = [...document.querySelectorAll("[id]")].map((node) => node.id).filter(Boolean);
  const seen = new Set();
  const dups = [...new Set(ids.filter((id) => (seen.has(id) ? true : (seen.add(id), false))))];
  return JSON.stringify({ smallCount: small.length, small, dups, labelMismatches, headingSkips, brokenAriaRefs });
})()`;

function parseRecord(raw: string, label: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`FAIL: ${label} returned non-object payload: ${raw}`);
  }
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(parsed)) {
    out[key] = value;
  }
  return out;
}

function parseDomAuditResult(raw: string): DomAuditResult {
  const obj = parseRecord(raw, "DOM audit");
  const smallCount = typeof obj.smallCount === "number" ? obj.smallCount : -1;
  const small = Array.isArray(obj.small) ? obj.small : [];
  const dups = Array.isArray(obj.dups) ? obj.dups.filter((item): item is string => typeof item === "string") : [];
  const labelMismatches = Array.isArray(obj.labelMismatches) ? obj.labelMismatches : [];
  const headingSkips = Array.isArray(obj.headingSkips) ? obj.headingSkips.filter((item): item is string => typeof item === "string") : [];
  const brokenAriaRefs = Array.isArray(obj.brokenAriaRefs) ? obj.brokenAriaRefs : [];
  if (smallCount < 0) {
    throw new Error(`FAIL: DOM audit returned invalid payload: ${raw}`);
  }
  return { smallCount, small, dups, labelMismatches, headingSkips, brokenAriaRefs };
}

export function assertDomAudit(session: BrowserSession, label: string): void {
  const result = parseDomAuditResult(session.eval(DOM_AUDIT_EXPR));
  if (result.smallCount > 0) {
    throw new Error(`FAIL: ${label} has ${result.smallCount} target(s) under 24x24px: ${JSON.stringify(result.small.slice(0, 5))}`);
  }
  if (result.dups.length > 0) {
    throw new Error(`FAIL: ${label} has duplicate DOM ID(s): ${JSON.stringify(result.dups)}`);
  }
  if (result.labelMismatches.length > 0) {
    throw new Error(`FAIL: ${label} has label-in-name mismatch(es): ${JSON.stringify(result.labelMismatches.slice(0, 5))}`);
  }
  if (result.headingSkips.length > 0) {
    throw new Error(`FAIL: ${label} has heading hierarchy skip(s): ${JSON.stringify(result.headingSkips)}`);
  }
  if (result.brokenAriaRefs.length > 0) {
    throw new Error(`FAIL: ${label} has broken ARIA IDREF(s): ${JSON.stringify(result.brokenAriaRefs.slice(0, 5))}`);
  }
}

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
