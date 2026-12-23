import { type ComponentType, useEffect, useRef, useState } from "react";
import { ErrorBoundary } from "./ErrorBoundary.js";
import type { LazyBoundaryProps } from "./LazyBoundary.js";

export function WorkspaceLazyBoundary<P extends object>({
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
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ Component: ComponentType<P> | null; failed: boolean }>(() => ({
    Component: loader.cached ?? null,
    failed: false,
  }));

  useEffect(() => {
    const activeLoader = loaderRef.current;
    if (attempt >= 0 && activeLoader.cached) {
      const cached = activeLoader.cached;
      setState((prev) => (prev.Component === cached && !prev.failed ? prev : { Component: cached, failed: false }));
      return;
    }
    let cancelled = false;
    void activeLoader()
      .then((mod) => {
        activeLoader.cached = mod.default;
        if (!cancelled) setState({ Component: mod.default, failed: false });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const error = err instanceof Error ? err : new Error(String(err));
        onErrorRef.current?.(error, { componentStack: "" });
        setState({ Component: null, failed: true });
      });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const retry = () => {
    delete loaderRef.current.cached;
    setState({ Component: null, failed: false });
    setAttempt((current) => current + 1);
  };

  if (state.failed) return <>{errorFallback({ retry })}</>;
  const LoadedComponent = state.Component ?? loader.cached;
  if (!LoadedComponent) return <>{pendingFallback}</>;
  return (
    <ErrorBoundary resetKeys={resetKeys} onError={onError} onReset={retry} fallback={({ reset }) => errorFallback({ retry: reset })}>
      <LoadedComponent key={componentKey === undefined ? attempt : `${attempt}-${componentKey}`} {...componentProps} />
    </ErrorBoundary>
  );
}
