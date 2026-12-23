import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { registerPreloadErrorRecovery } from "./chunk-recovery.js";
import { ErrorBoundary, RootErrorFallback } from "./components/ErrorBoundary.js";
import { startStartupPreload } from "./startup-preload.js";
import "./styles/base.css";
import "./styles/recovery.css";

registerPreloadErrorRecovery();
startStartupPreload();

const rootElement = document.getElementById("root");
if (rootElement === null) throw new Error("root element is missing");
createRoot(rootElement).render(
  <StrictMode>
    <ErrorBoundary fallback={<RootErrorFallback />}>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
