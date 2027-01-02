import { useRef } from "react";
import { SparkIcon } from "../components/icons.js";
import { Button } from "../components/primitives.js";

export function TopbarMenu({
  hasReturn,
  persisted,
  onLoadSample,
  onStartBlank,
  onClearSaved,
  onClearRequest,
}: {
  hasReturn: boolean;
  persisted: boolean;
  onLoadSample: () => void;
  onStartBlank?: () => void;
  onClearSaved?: () => void;
  onClearRequest: () => void;
}) {
  const menuRef = useRef<HTMLDetailsElement>(null);
  const closeMenu = () => {
    if (menuRef.current) menuRef.current.open = false;
  };
  const closeAndFocusSummary = () => {
    if (!menuRef.current?.open) return;
    menuRef.current.open = false;
    menuRef.current.querySelector("summary")?.focus();
  };
  const act = (fn: () => void) => () => {
    closeMenu();
    fn();
  };

  return (
    <details
      ref={menuRef}
      className="topbar-menu"
      data-testid="topbar-menu"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          closeAndFocusSummary();
        }
      }}
    >
      <summary aria-label="More actions">⋯</summary>
      <div className="topbar-menu-popover">
        <Button variant="secondary" size="sm" onClick={act(onLoadSample)}>
          <SparkIcon />
          Load Sample Return
        </Button>
        {!hasReturn && onStartBlank && (
          <Button variant="secondary" size="sm" onClick={act(onStartBlank)}>
            Start blank return
          </Button>
        )}
        {persisted && onClearSaved && (
          <Button variant="ghost" size="sm" data-testid="clear-saved-return" onClick={act(onClearSaved)}>
            Clear saved return
          </Button>
        )}
        {hasReturn && (
          <Button variant="ghost" size="sm" onClick={act(onClearRequest)}>
            Clear return
          </Button>
        )}
      </div>
    </details>
  );
}
