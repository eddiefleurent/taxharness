import { useEffect, useRef } from "react";
import { hasOpenModal } from "../components/modal-isolation.js";

function shouldDeferToNativeUndo(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === "TEXTAREA") return true;
  if (tag !== "INPUT") return false;
  if (target.dataset.reviewInput !== "true") return true;
  return target.dataset.pendingCommit === "true" || target.getAttribute("aria-invalid") === "true";
}

export function useHistoryShortcuts({
  enabled,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
}: {
  enabled: boolean;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
}) {
  const stateRef = useRef({ enabled, canUndo, canRedo, onUndo, onRedo });
  stateRef.current = { enabled, canUndo, canRedo, onUndo, onRedo };

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const current = stateRef.current;
      if (!current.enabled || event.defaultPrevented || event.altKey) return;
      if (!event.metaKey && !event.ctrlKey) return;
      if (hasOpenModal()) return;
      const key = event.key.toLowerCase();
      const isUndo = !event.shiftKey && key === "z";
      const isRedo = (event.shiftKey && key === "z") || (event.ctrlKey && !event.metaKey && !event.shiftKey && key === "y");
      if (!isUndo && !isRedo) return;
      if (shouldDeferToNativeUndo(event.target)) return;
      if (isUndo) {
        if (!current.canUndo) return;
        event.preventDefault();
        current.onUndo();
        return;
      }
      if (!current.canRedo) return;
      event.preventDefault();
      current.onRedo();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}
