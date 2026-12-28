import { type ReactNode, type RefObject, useEffect, useRef } from "react";
import "./dialog.css";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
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
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const releaseInert = panel.current ? holdBackgroundInert(panel.current) : null;
    const target =
      initialFocusRef?.current ??
      panel.current?.querySelector<HTMLElement>(INITIAL_FIELD) ??
      panel.current?.querySelector<HTMLElement>(FOCUSABLE) ??
      panel.current;
    target?.focus();
    return () => {
      document.body.style.overflow = overflow;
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
      const focusable = Array.from(panel.current.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (focusable.length === 0) {
        event.preventDefault();
        panel.current.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (first === undefined || last === undefined) return;
      const outside = !panel.current.contains(document.activeElement);
      if (event.shiftKey && (document.activeElement === first || document.activeElement === panel.current || outside)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || outside)) {
        event.preventDefault();
        first.focus();
      }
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
