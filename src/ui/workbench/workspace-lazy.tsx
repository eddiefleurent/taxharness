import { type ComponentProps, useEffect, useMemo, useState } from "react";
import type { PageAuditRecord } from "../../pipeline/types.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { LineProvenance } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import type { AmendPanel } from "../amend/AmendPanel.js";
import type { LazyModuleLoader } from "../components/LazyBoundary.js";
import { Badge } from "../components/primitives.js";
import { WorkspaceLazyBoundary } from "../components/WorkspaceLazyBoundary.js";
import type { ScenarioPlannerPanelProps } from "../plan/ScenarioPlannerPanel.js";
import type { AuditTable } from "../review/AuditTable.js";
import type { CalculationReceiptsBody } from "../review/CalculationReceiptsDrawer.js";
import type { CrossCheckPanelProps } from "../review/CrossCheckPanel.js";
import type { FilingTracker } from "../review/FilingTracker.js";
import type { InteractiveFormPreviewProps } from "../review/InteractiveFormPreview.js";
import type { QuickEditInspectorProps } from "../review/QuickEditInspector.js";
import type { TransferSheetTableProps } from "../review/TransferSheetTable.js";
import type { PdfSourceLink } from "../shared/PdfSourceLink.js";
import { parseTaxReturnInput } from "../shared/return-parse-cache.js";
import { extractBrowserPdfText } from "../upload/pdf-layout.js";

const loadFormPreview = () => import("../review/InteractiveFormPreview.js");
export const loadWaterfall = () => import("../review/TaxWaterfallChart.js");
const loadQuickEditInspector: LazyModuleLoader<QuickEditInspectorProps> = () =>
  import("../review/QuickEditInspector.js").then((m) => ({ default: m.QuickEditInspector }));
const loadTransferSheetTable: LazyModuleLoader<TransferSheetTableProps> = () =>
  import("../review/TransferSheetTable.js").then((m) => ({ default: m.TransferSheetTable }));
const loadCalculationReceiptsBody: LazyModuleLoader<ComponentProps<typeof CalculationReceiptsBody>> = () =>
  import("../review/CalculationReceiptsDrawer.js").then((m) => ({ default: m.CalculationReceiptsBody }));
const loadAuditTable: LazyModuleLoader<ComponentProps<typeof AuditTable>> = () =>
  import("../review/AuditTable.js").then((m) => ({ default: m.AuditTable }));
const loadCrossCheckPanel: LazyModuleLoader<CrossCheckPanelProps> = () =>
  import("../review/CrossCheckPanel.js").then((m) => ({ default: m.CrossCheckPanel }));
const loadFilingTracker: LazyModuleLoader<ComponentProps<typeof FilingTracker>> = () =>
  import("../review/FilingTracker.js").then((m) => ({ default: m.FilingTracker }));
const loadAmendPanel: LazyModuleLoader<ComponentProps<typeof AmendPanel>> = () =>
  import("../amend/AmendPanel.js").then((m) => ({ default: m.AmendPanel }));
const loadScenarioPlannerPanel: LazyModuleLoader<ScenarioPlannerPanelProps> = () =>
  import("../plan/ScenarioPlannerPanel.js").then((m) => ({ default: m.ScenarioPlannerPanel }));

export function extractBrowserPdfTextLazy(file: File, signal?: AbortSignal): Promise<string> {
  return extractBrowserPdfText(file, signal);
}

function prefetchLazyModule<P>(loader: LazyModuleLoader<P>): void {
  if (loader.cached) return;
  void loader()
    .then((mod) => {
      loader.cached = mod.default;
    })
    .catch(() => undefined);
}

export function prefetchReviewTab(): void {
  prefetchLazyModule(loadQuickEditInspector);
}

export function prefetchFileTab(): void {
  prefetchLazyModule(loadTransferSheetTable);
  prefetchLazyModule(loadFilingTracker);
  prefetchLazyModule(loadAmendPanel);
}

export function useIdleTabPrefetch(enabled: boolean): void {
  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (cancelled) return;
      prefetchReviewTab();
      prefetchFileTab();
    }, 1500);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [enabled]);
}

function lazyPendingFallback(message: string) {
  return (
    <div className="card" role="status" aria-live="polite">
      <p>{message}</p>
    </div>
  );
}

function lazyRetryFallback(message: string, retryLabel: string) {
  return ({ retry }: { retry: () => void }) => (
    <div className="card" role="alert">
      <p>{message}</p>
      <button type="button" onClick={retry}>
        {retryLabel}
      </button>
    </div>
  );
}

export function LazyReceiptsDrawer({
  input,
  result,
  onInspectDrawer,
}: {
  input: TaxReturnInputDraft;
  result: TaxCalculationResult;
  onInspectDrawer?: ((line: LineProvenance, trigger: HTMLElement) => boolean) | undefined;
}) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="receipts-drawer"
      data-testid="receipts-drawer"
      open={open}
      onToggle={(event) => {
        const next = event.currentTarget.open;
        if (next !== open) setOpen(next);
      }}
    >
      <summary>
        <span className="review-section-title">Show calculation math &amp; IRS citations</span>
        <Badge>{result.federal.taxYear} math</Badge>
      </summary>
      {open && (
        <WorkspaceLazyBoundary
          loader={loadCalculationReceiptsBody}
          componentProps={{ input, result, onInspectDrawer }}
          pendingFallback={<p role="status">Loading calculation math…</p>}
          errorFallback={lazyRetryFallback("Could not load calculation receipts.", "Retry calculation math")}
        />
      )}
    </details>
  );
}

export function LazyAuditDetails({
  audit,
  totalCostUsd,
  pdfs,
}: {
  audit: readonly PageAuditRecord[];
  totalCostUsd: number | null;
  pdfs?: ComponentProps<typeof PdfSourceLink>["pdfs"];
}) {
  const [open, setOpen] = useState(false);
  return (
    <details className="audit-log-details" data-testid="document-processing-log" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Document Processing Log ({audit.length} pages)</summary>
      {open && (
        <WorkspaceLazyBoundary
          loader={loadAuditTable}
          componentProps={{ audit, totalCostUsd, pdfs }}
          pendingFallback={<p role="status">Loading document processing log…</p>}
          errorFallback={lazyRetryFallback("Could not load the document processing log.", "Retry document log")}
        />
      )}
    </details>
  );
}

export function LazyQuickEditInspector({ componentKey, ...props }: QuickEditInspectorProps & { componentKey: number }) {
  return (
    <WorkspaceLazyBoundary
      loader={loadQuickEditInspector}
      componentKey={componentKey}
      componentProps={props}
      pendingFallback={lazyPendingFallback("Loading quick-edit inspector…")}
      errorFallback={lazyRetryFallback("Could not load the quick-edit inspector.", "Retry quick-edit inspector")}
    />
  );
}

export function LazyTransferSheetTable(props: TransferSheetTableProps) {
  return (
    <WorkspaceLazyBoundary
      loader={loadTransferSheetTable}
      componentProps={props}
      pendingFallback={lazyPendingFallback("Loading transfer sheet and filing guide…")}
      errorFallback={lazyRetryFallback("Could not load the transfer sheet.", "Retry transfer sheet")}
    />
  );
}

export function LazyCrossCheckPanel(props: CrossCheckPanelProps) {
  return (
    <WorkspaceLazyBoundary
      loader={loadCrossCheckPanel}
      componentProps={props}
      pendingFallback={null}
      errorFallback={lazyRetryFallback("Could not load Form 1040 cross-check.", "Retry cross-check")}
    />
  );
}

export function LazyFilingTracker(props: ComponentProps<typeof FilingTracker>) {
  return (
    <WorkspaceLazyBoundary
      loader={loadFilingTracker}
      componentProps={props}
      pendingFallback={null}
      errorFallback={lazyRetryFallback("Could not load filing tracker.", "Retry filing tracker")}
    />
  );
}

export function LazyAmendPanel({
  input,
  result,
  onInspectFormLine,
  onJump,
}: {
  input: TaxReturnInputDraft;
  result: TaxCalculationResult;
  onInspectFormLine?: ((form: string, line: string, trigger: HTMLElement) => boolean) | undefined;
  onJump?: ((anchor: string) => void) | undefined;
}) {
  const parsed = useMemo(() => parseTaxReturnInput(input), [input]);
  if (!parsed.success) return null;
  return (
    <WorkspaceLazyBoundary
      loader={loadAmendPanel}
      componentProps={{ input: parsed.data, result, onInspectFormLine, onJump }}
      pendingFallback={lazyPendingFallback("Loading Form 1040-X amendment panel…")}
      errorFallback={lazyRetryFallback("Could not load Form 1040-X amendment panel.", "Retry Form 1040-X")}
    />
  );
}

export function LazyFormPreview(props: InteractiveFormPreviewProps) {
  return (
    <WorkspaceLazyBoundary
      loader={loadFormPreview}
      componentProps={props}
      pendingFallback={<p role="status">Loading calculated forms…</p>}
      errorFallback={({ retry }) => (
        <button type="button" onClick={retry}>
          Could not load the form preview. Retry
        </button>
      )}
    />
  );
}

export function LazyScenarioPlannerPanel(props: ScenarioPlannerPanelProps) {
  return (
    <WorkspaceLazyBoundary
      loader={loadScenarioPlannerPanel}
      componentProps={props}
      pendingFallback={lazyPendingFallback("Loading scenario planner…")}
      errorFallback={lazyRetryFallback("Could not load the scenario planner.", "Retry scenario planner")}
    />
  );
}
