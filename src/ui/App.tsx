import { useEffect } from "react";
import { WorkspaceFallback } from "./components/ErrorBoundary.js";
import { type AppLazyLoaders, LazyBoundary } from "./components/LazyBoundary.js";
import { LiveAnnouncerProvider } from "./components/primitives.js";

const loadWorkspaceBoundary = () => import("./LazyBoundaries.js").then((m) => ({ default: m.WorkspaceBoundary }));

export const WORKBENCH_TITLE = "Review & Export Workbench | TaxHarness";

export interface AppProps {
  lazyLoaders?: AppLazyLoaders;
}

function focusWorkbench() {
  document.getElementById("main-content")?.focus();
}

export function App({ lazyLoaders }: AppProps) {
  useEffect(() => {
    document.title = WORKBENCH_TITLE;
    document.body.dataset.view = "workspace";
  }, []);

  return (
    <LiveAnnouncerProvider>
      <div data-testid="workspace-mount">
        <LazyBoundary
          loader={lazyLoaders?.workspaceBoundary ?? loadWorkspaceBoundary}
          componentProps={{ loader: lazyLoaders?.workspace, canAutoRestore: true, onHome: focusWorkbench }}
          pendingFallback={<main id="main-content" tabIndex={-1} className="shell" aria-busy="true" />}
          errorFallback={({ retry }) => <WorkspaceFallback retry={retry} active />}
        />
      </div>
    </LiveAnnouncerProvider>
  );
}
