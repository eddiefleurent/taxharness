import { type ReactNode, type RefObject, useEffect, useRef } from "react";
import { getVisibleFocusableElements, lockBodyScroll, trapModalTabKey } from "./modal-isolation.js";
import "./dialog.css";

const INITIAL_FIELD = "input:not([disabled]):not([type=hidden]), textarea:not([disabled]):not([readonly]), select:not([disabled])";

interface InertHold {
  count: number;
  preexisting: boolean;
}

const inertHolds = new Map<Element, InertHold>();

function holdBackgroundInert(panel: HTMLElement): () => void {
  const held: Element[] = [];
  let node: Element | null = panel;
  while (node && node !== document.body && node.parentElement) {
    for (const sibling of Array.from(node.parentElement.children)) {
      if (sibling === node) continue;
      const hold = inertHolds.get(sibling);
      if (hold) {
        hold.count += 1;
      } else {
        inertHolds.set(sibling, { count: 1, preexisting: sibling.hasAttribute("inert") });
        sibling.setAttribute("inert", "");
      }
      held.push(sibling);
    }
    node = node.parentElement;
  }
  return () => {
    for (const element of held) {
      const hold = inertHolds.get(element);
      if (!hold) continue;
      hold.count -= 1;
      if (hold.count > 0) continue;
      inertHolds.delete(element);
      if (!hold.preexisting) element.removeAttribute("inert");
    }
  };
}

function restoreFocus(previous: HTMLElement | SVGElement | null): void {
  if (previous && previous !== document.body && previous.isConnected) {
    previous.focus();
    if (document.activeElement === previous) return;
    const summary = previous.closest("details")?.querySelector<HTMLElement>(":scope > summary");
    if (summary?.isConnected) {
      summary.focus();
      if (document.activeElement === summary) return;
    }
  }
  if (!document.activeElement || document.activeElement === document.body) {
    document.querySelector<HTMLElement>('main[tabindex="-1"]')?.focus();
  }
}

export function Dialog({
  open,
  onClose,
  labelledBy,
  describedBy,
  role = "dialog",
  initialFocusRef,
  dismissible = true,
  variant = "modal",
  overlayClassName,
  children,
}: {
  open: boolean;
  onClose: () => void;
  labelledBy: string;
  describedBy?: string;
  role?: "dialog" | "alertdialog";
  initialFocusRef?: RefObject<HTMLElement | null>;
  dismissible?: boolean;
  variant?: "modal" | "drawer";
  overlayClassName?: string;
  children?: ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    if (panel.current?.closest("[inert]")) return;
    const active = document.activeElement;
    const previous = active instanceof HTMLElement || active instanceof SVGElement ? active : null;
    const releaseScrollLock = lockBodyScroll();
    const releaseInert = panel.current ? holdBackgroundInert(panel.current) : null;
    const visibleFocusable = panel.current ? getVisibleFocusableElements(panel.current) : [];
    const target =
      initialFocusRef?.current ??
      visibleFocusable.find((element) => element.matches(INITIAL_FIELD)) ??
      visibleFocusable[0] ??
      panel.current;
    target?.focus();
    return () => {
      releaseScrollLock();
      releaseInert?.();
      restoreFocus(previous);
    };
  }, [open, initialFocusRef]);

  useEffect(() => {
    if (!open) return;
    if (panel.current?.closest("[inert]")) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        if (dismissible) onClose();
        return;
      }
      if (event.key !== "Tab" || !panel.current) return;
      trapModalTabKey(event, panel.current);
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, onClose, dismissible]);

  if (!open) return null;
  const overlayClass = `dialog-overlay${variant === "drawer" ? " dialog-overlay-drawer" : ""}${overlayClassName ? ` ${overlayClassName}` : ""}`;
  const panelClass = variant === "drawer" ? "dialog dialog-drawer" : "dialog";
  return (
    <div
      className={overlayClass}
      onMouseDown={(event) => {
        if (dismissible && event.target === event.currentTarget) onClose();
      }}
    >
      {role === "alertdialog" ? (
        <div
          className={panelClass}
          role="alertdialog"
          aria-modal="true"
          aria-labelledby={labelledBy}
          aria-describedby={describedBy}
          tabIndex={-1}
          ref={panel}
        >
          {children}
        </div>
      ) : (
        <div
          className={panelClass}
          role="dialog"
          aria-modal="true"
          aria-labelledby={labelledBy}
          aria-describedby={describedBy}
          tabIndex={-1}
          ref={panel}
        >
          {children}
        </div>
      )}
    </div>
  );
}
