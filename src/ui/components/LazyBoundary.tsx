import { type ComponentType, type ErrorInfo, lazy, type ReactNode, Suspense, useRef, useState } from "react";
import type { WorkspaceProps } from "../shared/workspace-types.js";
import { ErrorBoundary } from "./ErrorBoundary.js";

export interface LazyModuleLoader<P> {
  (): Promise<{ default: ComponentType<P> }>;
  cached?: ComponentType<P>;
}

export interface WorkspaceBoundaryProps extends WorkspaceProps {
  loader?: LazyModuleLoader<WorkspaceProps>;
}

export interface AppLazyLoaders {
  workspace?: LazyModuleLoader<WorkspaceProps>;
  workspaceBoundary?: LazyModuleLoader<WorkspaceBoundaryProps>;
}

export interface LazyBoundaryProps<P extends object> {
  loader: LazyModuleLoader<P>;
  componentProps: P;
  pendingFallback: ReactNode;
  errorFallback: (args: { retry: () => void }) => ReactNode;
  componentKey?: string | number | undefined;
  resetKeys?: readonly unknown[];
  onError?: (error: Error, info: ErrorInfo) => void;
}

export function LazyBoundary<P extends object>({
  loader,
  componentProps,
  pendingFallback,
  errorFallback,
  componentKey,
  resetKeys,
  onError,
}: LazyBoundaryProps<P>) {
  const loaderRef = useRef(loader);
  loaderRef.current = loader;
  const [attempt, setAttempt] = useState(0);
  const [LazyComponent, setLazyComponent] = useState(() => lazy(() => loaderRef.current()));

  return (
    <ErrorBoundary
      resetKeys={resetKeys}
      onError={onError}
      onReset={() => {
        setAttempt((current) => current + 1);
        setLazyComponent(() => lazy(() => loaderRef.current()));
      }}
      fallback={({ reset }) => errorFallback({ retry: reset })}
    >
      <Suspense fallback={pendingFallback}>
        <LazyComponent key={componentKey === undefined ? attempt : `${attempt}-${componentKey}`} {...componentProps} />
      </Suspense>
    </ErrorBoundary>
  );
}
