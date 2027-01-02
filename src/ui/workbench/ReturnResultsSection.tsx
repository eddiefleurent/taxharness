import { type ReactNode, useCallback, useEffect, useId, useMemo, useState } from "react";
import type { FilingLine } from "../../export/transfer-sheet.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import { analyzeReturnGaps } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { GlassboxWorkspaceShell } from "../components/GlassboxInspectionDrawer.js";
import type { LazyModuleLoader } from "../components/LazyBoundary.js";
import { type TabItem, Tabs } from "../components/primitives.js";
import { WorkspaceLazyBoundary } from "../components/WorkspaceLazyBoundary.js";
import { ExternalSummaryScope } from "../review/external-summary-scope.js";
import { GuidedReviewWorkspace } from "../review/GuidedReviewWorkspace.js";
import { InternationalCard } from "../review/InternationalCard.js";
import { NextActionBar } from "../review/NextActionBar.js";
import type { NextAction } from "../review/next-action.js";
import { PassThroughCard } from "../review/PassThroughCard.js";
import { QuickCheckPanel } from "../review/QuickCheckPanel.js";
import { ReviewQueueRail } from "../review/ReviewQueueRail.js";
import { confirmW2Owner, correctSpouseOwnersToPrimary, toggleReviewedWarning } from "../review/review-edits.js";
import { buildReviewQueue, type ReviewQueueItem } from "../review/review-queue.js";
import { SummaryCards } from "../review/SummaryCards.js";
import type { TaxWaterfallChartProps } from "../review/TaxWaterfallChart.js";
import { useGlassboxInspection } from "../shared/use-glassbox-inspection.js";
import { priorSummaryToDiffContext } from "../upload/prior-return-ui.js";
import { useNarrowViewport } from "./use-narrow-viewport.js";
import {
  type ReturnDocumentValue,
  useReturnDocument,
  useWorkbenchUi,
  type WorkbenchUiValue,
  type WorkspaceTab,
} from "./workspace-context.js";
import {
  LazyAmendPanel,
  LazyAuditDetails,
  LazyFormPreview,
  LazyQuickEditInspector,
  LazyReceiptsDrawer,
  LazyScenarioPlannerPanel,
  LazyTransferSheetTable,
  loadWaterfall,
  prefetchFileTab,
  prefetchReviewTab,
  useIdleTabPrefetch,
} from "./workspace-lazy.js";

export interface ReturnResultsSectionProps {
  documentsPanel?: ReactNode;
  crossCheckPanel?: ReactNode;
  filingTrackerPanel?: ReactNode;
  transferLines?: readonly FilingLine[] | undefined;
  waterfallLoader?: LazyModuleLoader<TaxWaterfallChartProps>;
}

export function ReturnResultsSection(props: ReturnResultsSectionProps) {
  const returnDoc = useReturnDocument();
  const ui = useWorkbenchUi();
  if (returnDoc.taxInput === null) return null;
  return <ReturnResultsBody {...props} returnDoc={returnDoc} ui={ui} taxInput={returnDoc.taxInput} />;
}

interface ReturnResultsBodyProps extends ReturnResultsSectionProps {
  returnDoc: ReturnDocumentValue;
  ui: WorkbenchUiValue;
  taxInput: TaxReturnInputDraft;
}

function ReturnResultsBody(props: ReturnResultsBodyProps) {
  const { taxInput, returnDoc, ui, waterfallLoader = loadWaterfall } = props;
  const { result, readiness, openFindings, audit, importWarnings, records, pdfs, priorSummary } = returnDoc;
  const { onChange, onOptionsChange, onConfirmFinding, onAudit } = returnDoc;
  const { active = true, tab, onTabChange, queuedFileCount, canProcessNow, onProcessNow, onOpenDocuments, onJump } = ui;
  const clueCount = useMemo(
    () => analyzeReturnGaps(taxInput, result, priorSummaryToDiffContext(priorSummary)).clues.length,
    [taxInput, result, priorSummary],
  );
  const queue = useMemo(
    () => buildReviewQueue({ input: taxInput, result, readiness, openFindings, audit, importWarnings, records }),
    [taxInput, result, readiness, openFindings, audit, importWarnings, records],
  );
  const [previewOpen, setPreviewOpen] = useState(false);
  const [loadedLineCount, setLoadedLineCount] = useState<{ result: TaxCalculationResult | null; count: number } | null>(null);
  const handleLineCountChange = useCallback(
    (count: number) => setLoadedLineCount((prev) => (prev?.result === result && prev.count === count ? prev : { result, count })),
    [result],
  );
  useIdleTabPrefetch(active && result !== null);
  const fileLineCount =
    props.transferLines !== undefined ? props.transferLines.length : loadedLineCount?.result === result ? loadedLineCount.count : null;
  const jumpToReview = (anchor: string) => {
    if (tab !== "review") onTabChange("review");
    onJump(anchor);
  };
  const glassbox = useGlassboxInspection({ taxInput, result, onJump: jumpToReview });
  const narrow = useNarrowViewport();
  const reviewQueueRailId = useId();
  const [railOpen, setRailOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const clampedIndex = queue.items.length > 0 ? Math.min(activeIndex, queue.items.length - 1) : 0;

  useEffect(() => {
    if (!active || tab === "documents") return;
    function onDragEnter(event: DragEvent) {
      const types = event.dataTransfer?.types;
      if (types && Array.from(types).includes("Files")) onTabChange("documents");
    }
    window.addEventListener("dragenter", onDragEnter);
    return () => window.removeEventListener("dragenter", onDragEnter);
  }, [active, tab, onTabChange]);

  function focusQueueIndex(index: number) {
    const item = queue.items[index];
    if (!item) return;
    setActiveIndex(index);
    setRailOpen(true);
    if (tab !== "review") onTabChange("review");
    if (item.anchor) onJump(item.anchor);
  }

  function handleSelectBarItem(item: ReviewQueueItem) {
    const index = queue.items.findIndex((candidate) => candidate.id === item.id);
    focusQueueIndex(Math.max(index, 0));
  }

  function handleToggleGuidedReview() {
    if (tab === "review" && railOpen) {
      setRailOpen(false);
      return;
    }
    if (queue.items.length > 0) {
      focusQueueIndex(clampedIndex);
      return;
    }
    setRailOpen(true);
    if (tab !== "review") onTabChange("review");
  }

  function handleNextAction(action: NextAction) {
    if (action.kind === "blocking") {
      const firstBlocking = queue.items.find((item) => item.category === "blocking");
      const firstReason = readiness?.reasons[0];
      const reasonMatch = firstReason ? queue.items.find((item) => item.code === firstReason.code) : undefined;
      const target = firstBlocking ?? reasonMatch ?? queue.items[0];
      if (target) handleSelectBarItem(target);
      else onTabChange("review");
      return;
    }
    if (action.kind === "import") {
      if (canProcessNow && onProcessNow) onProcessNow();
      else if (onOpenDocuments) onOpenDocuments();
      else onTabChange("documents");
      return;
    }
    if (action.kind === "review") {
      if (queue.items[0]) handleSelectBarItem(queue.items[0]);
      else onTabChange("results");
      return;
    }
    onTabChange("file");
  }

  function handleConfirmW2Owner(w2Index: number, owner: "primary" | "spouse") {
    const id = taxInput.w2s?.[w2Index]?.id;
    onChange(confirmW2Owner(taxInput, w2Index, owner));
    if (id) onAudit({ confirmedW2Ids: [id] });
  }

  function handleCorrectSpouseOwners() {
    onChange(correctSpouseOwnersToPrimary(taxInput));
  }

  const switchToWholeDollars = () => onOptionsChange({ roundingMode: "wholeDollar" });
  const handleConfirmWarning = (code: string) => onChange(toggleReviewedWarning(taxInput, code, true));
  const handleUnconfirmWarning = (code: string) => onChange(toggleReviewedWarning(taxInput, code, false));
  const showRail = tab === "review" && railOpen && (queue.items.length > 0 || queue.confirmedWarnings.length > 0);
  const tabItems: readonly TabItem<WorkspaceTab>[] = [
    {
      id: "documents",
      label: <>1. Documents{queuedFileCount ? <span className="tab-count"> ({queuedFileCount} queued)</span> : null}</>,
      panel: <div className="documents-step">{props.documentsPanel}</div>,
    },
    {
      id: "review",
      label: (
        <>
          2. Review
          {returnDoc.jsonDraft?.dirty ? (
            <span
              className={returnDoc.jsonDraft.hasConflict ? "tab-count tab-unsaved tab-unsaved-conflict" : "tab-count tab-unsaved"}
              data-testid="review-tab-unsaved"
            >
              {returnDoc.jsonDraft.hasConflict ? " (JSON conflict)" : " (unsaved JSON)"}
            </span>
          ) : null}
        </>
      ),
      onPrefetch: prefetchReviewTab,
      panel: (
        <GuidedReviewWorkspace
          visible={showRail}
          item={active ? queue.items[clampedIndex] : undefined}
          pdfs={pdfs}
          onStep={(direction) => {
            if (queue.items.length < 2) return false;
            setActiveIndex((clampedIndex + direction + queue.items.length) % queue.items.length);
            return true;
          }}
          onAccept={onConfirmFinding}
          onConfirmWarning={handleConfirmWarning}
          onEdit={onJump}
          rail={
            <ReviewQueueRail
              id={reviewQueueRailId}
              items={queue.items}
              confirmedWarnings={queue.confirmedWarnings}
              activeIndex={clampedIndex}
              pdfs={pdfs}
              onSelect={focusQueueIndex}
              onPrevious={() => focusQueueIndex((clampedIndex - 1 + queue.items.length) % queue.items.length)}
              onNext={() => focusQueueIndex((clampedIndex + 1) % queue.items.length)}
              onConfirmFinding={onConfirmFinding}
              onConfirmWarning={handleConfirmWarning}
              onUnconfirmWarning={handleUnconfirmWarning}
              onConfirmW2Owner={handleConfirmW2Owner}
              onCorrectSpouseOwners={handleCorrectSpouseOwners}
              onSwitchToWholeDollars={switchToWholeDollars}
            />
          }
        >
          <LazyQuickEditInspector
            componentKey={returnDoc.reviewVersion}
            input={taxInput}
            result={result}
            onChange={onChange}
            jsonDraft={returnDoc.jsonDraft}
          />
        </GuidedReviewWorkspace>
      ),
    },
    {
      id: "results",
      label: <>3. Results & Checks{clueCount > 0 ? <span className="tab-count"> ({clueCount} clues)</span> : null}</>,
      panel: (
        <div className="results-step">
          <QuickCheckPanel
            input={taxInput}
            result={result}
            priorSummary={priorSummary}
            deferredCategories={ui.deferredCategories}
            expectedIncomeTypes={ui.expectedIncomeTypes}
            onToggleDeferredCategory={ui.onToggleDeferredCategory}
            queuedFileCount={queuedFileCount}
            canProcessNow={canProcessNow}
            onProcessNow={onProcessNow}
            onChange={onChange}
            onOptionsChange={onOptionsChange}
            onJumpToReview={onJump}
            onContinueToSheet={() => onTabChange("file")}
            onAddMissingFiles={ui.onAddMissingFiles}
          />
          {props.crossCheckPanel}
          {result && (
            <details className="card" onToggle={(event) => setPreviewOpen(event.currentTarget.open)}>
              <summary>Preview Form 1040, schedules and state returns</summary>
              {previewOpen && (
                <LazyFormPreview
                  input={taxInput}
                  result={result}
                  previousResult={returnDoc.previousResult}
                  previousInput={returnDoc.previousInput}
                  lines={props.transferLines}
                  onInspect={glassbox.inspectRow}
                  inspectedTrace={glassbox.activeTrace}
                />
              )}
            </details>
          )}
          {result && (
            <WorkspaceLazyBoundary
              loader={waterfallLoader}
              componentProps={{
                federal: result.federal,
                onInspect: (line, trigger, editor) => glassbox.inspectFormLine("Form 1040", line, trigger, editor),
              }}
              pendingFallback={null}
              errorFallback={({ retry }) => (
                <div className="card" role="status">
                  <p>Could not load the tax waterfall. Your calculation details are still available below.</p>
                  <button type="button" onClick={retry}>
                    Retry waterfall
                  </button>
                </div>
              )}
            />
          )}
          {result && <PassThroughCard federal={result.federal} onInspect={glassbox.inspectFormLine} />}
          {result && <InternationalCard federal={result.federal} onInspect={glassbox.inspectFormLine} />}
          {result && <LazyReceiptsDrawer input={taxInput} result={result} onInspectDrawer={glassbox.inspectTrace} />}
          <LazyAuditDetails audit={audit} totalCostUsd={returnDoc.totalCostUsd} pdfs={pdfs} />
        </div>
      ),
    },
    {
      id: "file",
      onPrefetch: prefetchFileTab,
      label: <>4. File{fileLineCount !== null ? <span className="tab-count"> ({fileLineCount} lines)</span> : null}</>,
      panel: (
        <div className="file-step">
          <ExternalSummaryScope.Provider value={{ hubWorkspaceId: ui.hubWorkspaceId, onSwitchToWholeDollars: switchToWholeDollars }}>
            <LazyTransferSheetTable
              lines={props.transferLines}
              input={taxInput}
              result={result}
              readiness={readiness}
              onServerReadiness={returnDoc.onServerReadiness}
              serverReadinessEpoch={returnDoc.serverReadinessEpoch}
              checkedLines={ui.checkedTransferLines}
              onToggleCheckedLine={ui.onToggleCheckedTransferLine}
              onClearCheckedLines={ui.onClearCheckedTransferLines}
              onInspect={glassbox.inspectRow}
              canInspectRow={glassbox.canInspectRow}
              onLineCountChange={handleLineCountChange}
            />
          </ExternalSummaryScope.Provider>
          {props.filingTrackerPanel}
          {result && <LazyAmendPanel input={taxInput} result={result} onInspectFormLine={glassbox.inspectFormLine} onJump={jumpToReview} />}
        </div>
      ),
    },
    {
      id: "plan",
      label: "5. Plan",
      panel: (
        <div className="plan-step">
          <LazyScenarioPlannerPanel input={taxInput} />
        </div>
      ),
    },
  ];
  const statusStrip = (
    <>
      {result && (
        <SummaryCards
          result={result}
          previousResult={returnDoc.previousResult}
          qualifyingSurvivingSpouse={taxInput.qualifyingSurvivingSpouse}
          onInspect={glassbox.inspectFormLine}
        />
      )}

      <NextActionBar
        queueItems={queue.items}
        confirmedCount={queue.confirmedWarnings.length}
        readiness={readiness}
        queuedFileCount={queuedFileCount ?? 0}
        clueCount={clueCount}
        isReviewTab={tab === "review"}
        railOpen={railOpen}
        railId={reviewQueueRailId}
        onAction={handleNextAction}
        onToggleGuidedReview={handleToggleGuidedReview}
        onConfirmWarning={handleConfirmWarning}
        onSwitchToWholeDollars={switchToWholeDollars}
      />
    </>
  );
  return (
    <>
      {!narrow && statusStrip}

      <GlassboxWorkspaceShell glassbox={glassbox}>
        <Tabs
          idPrefix="workspace"
          label="Return views"
          items={tabItems}
          activeId={tab}
          onSelect={onTabChange}
          panelClassName="tab-panel"
          between={narrow ? <div className="workspace-status-strip">{statusStrip}</div> : undefined}
          unmountInactive
        />
      </GlassboxWorkspaceShell>
    </>
  );
}
