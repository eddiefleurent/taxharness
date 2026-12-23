import { type RefObject, useEffect } from "react";

export function useWorkspaceFocus(options: {
  visible: boolean;
  focusKey: number;
  focusPlan?: boolean;
  focusUpload: boolean;
  workspaceMainRef: RefObject<HTMLElement | null>;
}) {
  const { visible, focusKey, focusUpload, focusPlan, workspaceMainRef } = options;
  useEffect(() => {
    if (!visible || !focusKey || focusUpload) return;
    const plan = focusPlan && workspaceMainRef.current?.querySelector<HTMLDetailsElement>("#annual-interview");
    if (plan) plan.open = true;
    workspaceMainRef.current?.focus();
  }, [visible, focusKey, focusUpload, focusPlan, workspaceMainRef]);
}
