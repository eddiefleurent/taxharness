const HIGHLIGHT_CLASS = "review-target-highlight";
let activeHighlightElement: HTMLElement | null = null;
let activeHighlightTimer: ReturnType<typeof setTimeout> | null = null;

function clearTargetHighlight(): void {
  if (activeHighlightTimer !== null) {
    clearTimeout(activeHighlightTimer);
    activeHighlightTimer = null;
  }
  if (activeHighlightElement) {
    activeHighlightElement.classList.remove(HIGHLIGHT_CLASS);
    activeHighlightElement = null;
  }
}

export function findAnchorElement(anchorId: string): HTMLElement | null {
  const direct = document.getElementById(anchorId);
  if (direct) return direct;
  const fieldMatch = /^review-field-([a-zA-Z0-9]+)-(\d+)-/.exec(anchorId);
  if (fieldMatch) {
    const card = document.getElementById(`review-record-${fieldMatch[1]}-${fieldMatch[2]}`);
    if (card) return card;
    const group = document.getElementById(`review-group-${fieldMatch[1]}`);
    if (group) return group;
  }
  const recordMatch = /^review-record-([a-zA-Z0-9]+)-\d+$/.exec(anchorId);
  if (recordMatch) {
    return document.getElementById(`review-group-${recordMatch[1]}`);
  }
  if (anchorId.startsWith("review-section-advanced-forms-")) {
    return document.getElementById("review-section-advanced-forms");
  }
  if (anchorId.startsWith("review-section-household-education-")) {
    return document.getElementById("review-section-household-education");
  }
  if (anchorId.startsWith("review-section-obbb-")) {
    return document.getElementById("review-section-obbb");
  }
  return null;
}

export function openSectionAndFocus(target: string | HTMLElement): boolean {
  const matched = typeof target === "string" ? findAnchorElement(target) : target;
  if (!matched) return false;
  const focusTargetId = matched.dataset.focusTarget;
  const element = (focusTargetId ? document.getElementById(focusTargetId) : null) ?? matched;
  let current: HTMLElement | null = element;
  while (current) {
    if (current.tagName === "DETAILS") {
      if (typeof HTMLDetailsElement !== "undefined" && current instanceof HTMLDetailsElement) {
        current.open = true;
      } else {
        current.setAttribute("open", "");
      }
    }
    current = current.parentElement;
  }
  element.scrollIntoView?.({ behavior: "smooth", block: "center" });
  element.focus?.({ preventScroll: true });
  clearTargetHighlight();
  const highlightTarget = focusTargetId ? (element.closest("section") ?? element) : element;
  highlightTarget.classList.add(HIGHLIGHT_CLASS);
  activeHighlightElement = highlightTarget;
  activeHighlightTimer = setTimeout(() => {
    if (activeHighlightElement === highlightTarget) clearTargetHighlight();
  }, 2400);
  return true;
}
