import { createContext, type ReactNode, type RefObject, useCallback, useContext, useEffect, useRef, useState } from "react";

interface FieldHelpScopeValue {
  openId: string | null;
  setOpenId: (id: string | null) => void;
}

const FieldHelpScope = createContext<FieldHelpScopeValue | null>(null);

export function FieldHelpProvider({ active = true, children }: { active?: boolean; children: ReactNode }) {
  const [openId, setOpenId] = useState<string | null>(null);
  useEffect(() => {
    if (!active) setOpenId(null);
  }, [active]);
  return <FieldHelpScope.Provider value={{ openId, setOpenId }}>{children}</FieldHelpScope.Provider>;
}

export function useFieldHelp(helpId: string, hasHelp: boolean) {
  const scope = useContext(FieldHelpScope);
  const [localOpen, setLocalOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLSpanElement>(null);
  const open = hasHelp && (scope ? scope.openId === helpId : localOpen);

  const close = useCallback(() => {
    if (scope) {
      if (scope.openId === helpId) scope.setOpenId(null);
    } else {
      setLocalOpen(false);
    }
  }, [scope, helpId]);

  const toggle = useCallback(() => {
    if (!hasHelp) return;
    if (scope) {
      scope.setOpenId(scope.openId === helpId ? null : helpId);
    } else {
      setLocalOpen((current) => !current);
    }
  }, [scope, helpId, hasHelp]);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      close();
      triggerRef.current?.focus();
    }
    function onPointerDown(event: Event) {
      if (!(event.target instanceof Node)) return;
      if (triggerRef.current?.contains(event.target) || popoverRef.current?.contains(event.target)) return;
      close();
    }
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("mousedown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("mousedown", onPointerDown);
    };
  }, [open, close]);

  return { open, toggle, triggerRef, popoverRef };
}

export function FieldHelpTrigger({
  label,
  helpId,
  open,
  triggerRef,
  onToggle,
}: {
  label: string;
  helpId: string;
  open: boolean;
  triggerRef: RefObject<HTMLButtonElement | null>;
  onToggle: () => void;
}) {
  return (
    <button
      ref={triggerRef}
      type="button"
      className={`field-help-trigger${open ? " is-open" : ""}`}
      aria-label={`Help for ${label}`}
      aria-expanded={open}
      aria-controls={open ? helpId : undefined}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onToggle();
      }}
    >
      ?
    </button>
  );
}

export function FieldHelpPopover({
  helpId,
  help,
  popoverRef,
}: {
  helpId: string;
  help: string;
  popoverRef: RefObject<HTMLSpanElement | null>;
}) {
  return (
    <span ref={popoverRef} id={helpId} className="field-help-popover" role="note">
      {help}
    </span>
  );
}
