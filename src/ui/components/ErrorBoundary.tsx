import { Component, type ErrorInfo, type ReactNode, useEffect, useRef } from "react";
import { AlertIcon } from "./icons.js";
import { Button } from "./primitives.js";

interface ErrorBoundaryFallbackProps {
  reset: () => void;
}

interface ErrorBoundaryProps {
  children?: ReactNode;
  fallback?: ReactNode | ((props: ErrorBoundaryFallbackProps) => ReactNode);
  resetKeys?: readonly unknown[];
  onError?: (error: Error, info: ErrorInfo) => void;
  onReset?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

function resetKeysChanged(previous?: readonly unknown[], next?: readonly unknown[]): boolean {
  if (previous === next) return false;
  if (!previous || !next || previous.length !== next.length) return true;
  for (let index = 0; index < previous.length; index += 1) {
    if (!Object.is(previous[index], next[index])) return true;
  }
  return false;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    this.props.onError?.(error, info);
  }

  override componentDidUpdate(previousProps: ErrorBoundaryProps): void {
    if (this.state.hasError && resetKeysChanged(previousProps.resetKeys, this.props.resetKeys)) {
      this.reset();
    }
  }

  reset = (): void => {
    this.setState({ hasError: false });
    this.props.onReset?.();
  };

  override render(): ReactNode {
    if (!this.state.hasError) return this.props.children;
    const { fallback } = this.props;
    if (typeof fallback === "function") return fallback({ reset: this.reset });
    if (fallback !== undefined) return fallback;
    return (
      <RecoveryCard
        title="Something went wrong"
        description="This section could not be displayed. Try again or reload the page."
        actions={
          <Button variant="outline" onClick={this.reset}>
            Try again
          </Button>
        }
      />
    );
  }
}

interface RecoveryCardProps {
  title: string;
  description: string;
  actions: ReactNode;
  className?: string;
  titleId?: string;
  focusOnMount?: boolean;
  as?: "div" | "aside" | "section";
}

export function RootErrorFallback() {
  return (
    <main id="main-content" tabIndex={-1} className="shell recovery-shell">
      <RecoveryCard
        className="recovery-card-shell"
        focusOnMount
        title="Something went wrong"
        description="TaxHarness ran into an unexpected error. Your saved draft on this device is unaffected. Reload the page or return home to continue."
        actions={
          <>
            <Button variant="primary" onClick={() => window.location.reload()}>
              Reload page
            </Button>
            <Button variant="outline" onClick={() => window.location.assign("/")}>
              Back to home
            </Button>
          </>
        }
      />
    </main>
  );
}

function RecoveryCard({ title, description, actions, className = "", titleId, focusOnMount = false, as = "div" }: RecoveryCardProps) {
  const containerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (focusOnMount) containerRef.current?.focus();
  }, [focusOnMount]);

  const Tag = as;
  const classes = ["recovery-card", className].filter(Boolean).join(" ");

  return (
    <Tag
      ref={(node) => {
        containerRef.current = node;
      }}
      className={classes}
      role="alert"
      tabIndex={focusOnMount ? -1 : undefined}
    >
      <div className="recovery-head">
        <span className="recovery-icon" aria-hidden="true">
          <AlertIcon size={16} />
        </span>
        <h2 id={titleId} className="recovery-title">
          {title}
        </h2>
      </div>
      <p className="recovery-description">{description}</p>
      <div className="recovery-actions">{actions}</div>
    </Tag>
  );
}

export function WorkspaceFallback({ retry, active }: { retry: () => void; active: boolean }) {
  return (
    <main id={active ? "main-content" : undefined} tabIndex={-1} className="shell">
      <RecoveryCard
        className="recovery-card-shell"
        focusOnMount={active}
        title="Workspace unavailable"
        description="The tax workspace could not load. Check your connection and try again, or reload the page."
        actions={
          <>
            <Button variant="primary" onClick={retry}>
              Retry loading workspace
            </Button>
            <Button variant="outline" onClick={() => window.location.reload()}>
              Reload page
            </Button>
          </>
        }
      />
    </main>
  );
}
