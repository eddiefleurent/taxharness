import type { BrowserSession } from "./e2e-browser.js";

interface DomAuditResult {
  smallCount: number;
  small: unknown[];
  dups: string[];
  labelMismatches: unknown[];
  headingSkips: string[];
  brokenAriaRefs: unknown[];
}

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

export function parseRecord(raw: string, label: string): Record<string, unknown> {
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
