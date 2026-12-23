import { useEffect, useRef, useState } from "react";
import { WorkspaceFallback } from "./components/ErrorBoundary.js";
import { LazyBoundary, type LazyModuleLoader, type WorkspaceBoundaryProps } from "./components/LazyBoundary.js";
import type { WorkspaceProps } from "./shared/workspace-types.js";
import { preloadWorkspace } from "./startup-preload.js";

const loadWorkspace: LazyModuleLoader<WorkspaceProps> = () => preloadWorkspace().then((m) => ({ default: m.Workspace }));

function useActivationResetKeys(active: boolean): readonly unknown[] {
  const [epoch, setEpoch] = useState(0);
  const wasActiveRef = useRef(active);
  useEffect(() => {
    if (active && !wasActiveRef.current) setEpoch((current) => current + 1);
    wasActiveRef.current = active;
  }, [active]);
  return [epoch];
}

export function WorkspaceBoundary({ loader, ...workspaceProps }: WorkspaceBoundaryProps) {
  const active = workspaceProps.visible ?? true;
  const resetKeys = useActivationResetKeys(active);
  return (
    <LazyBoundary
      loader={loader ?? loadWorkspace}
      componentProps={workspaceProps}
      resetKeys={resetKeys}
      pendingFallback={<main id={active ? "main-content" : undefined} tabIndex={-1} className="shell" aria-busy="true" />}
      errorFallback={({ retry }) => <WorkspaceFallback retry={retry} active={active} />}
    />
  );
}
