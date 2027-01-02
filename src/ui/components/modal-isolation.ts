export const MODAL_DIALOG_SELECTOR = 'dialog[open], [role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]';

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary:not([tabindex="-1"]), [tabindex]:not([tabindex="-1"])';

interface ScrollLockState {
  count: number;
  previousOverflow: string;
}

const bodyScrollLocks = new WeakMap<HTMLElement, ScrollLockState>();

export function hasOpenModal(root: ParentNode = document): boolean {
  return root.querySelector(MODAL_DIALOG_SELECTOR) !== null;
}

export function lockBodyScroll(body: HTMLElement | null = document.body): () => void {
  if (!body) return () => undefined;
  const current = bodyScrollLocks.get(body);
  if (current) {
    current.count += 1;
  } else {
    bodyScrollLocks.set(body, { count: 1, previousOverflow: body.style.overflow });
    body.style.overflow = "hidden";
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const state = bodyScrollLocks.get(body);
    if (!state) return;
    state.count -= 1;
    if (state.count > 0) return;
    bodyScrollLocks.delete(body);
    body.style.overflow = state.previousOverflow;
  };
}

function isHiddenByVisibility(element: HTMLElement): boolean {
  const view = element.ownerDocument.defaultView;
  const computed = view?.getComputedStyle?.(element)?.visibility;
  if (computed === "hidden" || computed === "collapse") return true;
  if (computed === "visible") return false;
  let current: HTMLElement | null = element;
  while (current) {
    const inline = current.style.visibility;
    if (inline === "hidden" || inline === "collapse") return true;
    if (inline === "visible") return false;
    current = current.parentElement;
  }
  return false;
}

function isVisibleFocusable(element: HTMLElement): boolean {
  if (isHiddenByVisibility(element)) return false;
  const view = element.ownerDocument.defaultView;
  let current: HTMLElement | null = element;
  while (current) {
    if (current.hidden || current.hasAttribute("hidden") || current.hasAttribute("inert")) return false;
    if (current.style.display === "none") return false;
    if (view?.getComputedStyle?.(current)?.display === "none") return false;
    const parent: HTMLElement | null = current.parentElement;
    if (parent && parent.tagName === "DETAILS" && !parent.hasAttribute("open")) {
      const isDirectSummary = current.tagName === "SUMMARY" && parent.querySelector(":scope > summary") === current;
      if (!isDirectSummary) return false;
    }
    current = parent;
  }
  return true;
}

export function getVisibleFocusableElements(container: ParentNode): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(isVisibleFocusable);
}

export function trapModalTabKey(event: KeyboardEvent, container: HTMLElement): void {
  const focusable = getVisibleFocusableElements(container);
  if (focusable.length === 0) {
    event.preventDefault();
    container.focus();
    return;
  }
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (!first || !last) return;
  const active = document.activeElement;
  const outside = !container.contains(active);
  if (event.shiftKey && (active === first || active === container || outside)) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (active === last || outside)) {
    event.preventDefault();
    first.focus();
  }
}
