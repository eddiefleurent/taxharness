import { type ComponentProps, type CSSProperties, type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import type { LazyModuleLoader } from "../components/LazyBoundary.js";
import { hasOpenModal, MODAL_DIALOG_SELECTOR } from "../components/modal-isolation.js";
import { WorkspaceLazyBoundary } from "../components/WorkspaceLazyBoundary.js";
import type { BrowserPdf } from "../shared/PdfSourceLink.js";
import { type MobileSheetSize, PdfViewerProvider, usePdfViewer } from "../shared/pdf-viewer-context.js";
import type DocumentWorkbench from "./DocumentWorkbench.js";
import type { ReviewQueueItem } from "./review-queue.js";
import "./document-workbench.css";

const loadWorkbench: LazyModuleLoader<ComponentProps<typeof DocumentWorkbench>> = () => import("./DocumentWorkbench.js");

interface GuidedReviewWorkspaceProps {
  visible: boolean;
  item?: ReviewQueueItem | undefined;
  pdfs?: ReadonlyMap<number, BrowserPdf> | undefined;
  rail: ReactNode;
  children?: ReactNode;
  onStep: (direction: -1 | 1) => boolean;
  onAccept: (key: string, context: string) => void;
  onConfirmWarning?: (code: string) => void;
  onEdit: (anchor: string) => void;
  workbenchLoader?: LazyModuleLoader<ComponentProps<typeof DocumentWorkbench>> | undefined;
}

function GuidedReviewWorkspaceInner({
  visible,
  item,
  pdfs,
  rail,
  children,
  onStep,
  onAccept,
  onConfirmWarning,
  onEdit,
  workbenchLoader = loadWorkbench,
}: GuidedReviewWorkspaceProps) {
  const viewer = usePdfViewer();
  const sourcePaneId = useId();
  const [width, setWidth] = useState(48);
  const [sheetSize, setSheetSize] = useState<MobileSheetSize>("half");
  const queueRef = useRef<HTMLDivElement>(null);
  const previousItemIdRef = useRef<string | undefined>(item?.id);
  const hasPdfs = (pdfs?.size ?? 0) > 0;
  const viewerOpen = Boolean(viewer?.open && (hasPdfs || (visible && !!item)));
  const pane = useRef<HTMLElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!viewerOpen) return;
    if (viewer?.focusedSource?.seq === undefined && pane.current?.contains(document.activeElement)) return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && !pane.current?.contains(active)) opener.current = active;
    pane.current?.focus();
  }, [viewerOpen, viewer?.focusedSource?.seq]);
  const queueShortcutsActive = viewerOpen && visible && !!item;
  const clearFocusedSource = viewer?.clearFocusedSource;

  useEffect(() => {
    if (previousItemIdRef.current !== item?.id) {
      previousItemIdRef.current = item?.id;
      clearFocusedSource?.();
    }
  }, [item?.id, clearFocusedSource]);

  const acceptance =
    item?.confirmable && item.findingKey && item.findingContext ? { key: item.findingKey, context: item.findingContext } : undefined;
  const warningConfirmCode = item?.confirmable && item.confirmWarningCode && onConfirmWarning ? item.confirmWarningCode : undefined;
  const warningConfirmLabel = item?.confirmLabel ?? "Confirm as accurate";

  function accept(key: string, context: string) {
    queueRef.current?.focus();
    onAccept(key, context);
  }

  function confirmWarning(code: string) {
    queueRef.current?.focus();
    onConfirmWarning?.(code);
  }

  function handleCloseViewer() {
    viewer?.closeViewer();
    opener.current?.focus();
    setSheetSize("half");
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.repeat
    )
      return;
    const target = event.target;
    if (!(target instanceof HTMLElement) || !event.currentTarget.contains(target)) return;
    if (
      hasOpenModal() ||
      target.closest(
        `${MODAL_DIALOG_SELECTOR}, dialog, [role='dialog'], [role='alertdialog'], [role='combobox'], [aria-autocomplete], input[list], input[type='search'], select`,
      )
    )
      return;
    if (!viewerOpen) {
      if (
        visible &&
        warningConfirmCode &&
        queueRef.current?.contains(target) &&
        !target.isContentEditable &&
        !target.closest("input, textarea, [contenteditable], [role='textbox']") &&
        event.key.toLowerCase() === "a"
      ) {
        confirmWarning(warningConfirmCode);
        event.preventDefault();
      }
      return;
    }
    if (event.key === "Escape" && (pane.current?.contains(target) || !queueShortcutsActive)) {
      handleCloseViewer();
      event.preventDefault();
      return;
    }
    if (!queueShortcutsActive || sheetSize === "full") return;
    if (event.key === "Escape") {
      queueRef.current?.focus();
      event.preventDefault();
      return;
    }
    if (target.isContentEditable || target.closest("input, textarea, [contenteditable], [role='textbox']")) return;
    switch (event.key.toLowerCase()) {
      case "j":
      case "k":
        if (!onStep(event.key.toLowerCase() === "j" ? 1 : -1)) return;
        queueRef.current?.focus();
        break;
      case "a":
        if (acceptance) {
          accept(acceptance.key, acceptance.context);
        } else if (warningConfirmCode) {
          confirmWarning(warningConfirmCode);
        } else {
          return;
        }
        break;
      case "e":
        if (!item?.anchor) return;
        onEdit(item.anchor);
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  const workbenchStyle: CSSProperties & Record<"--workbench-source-width", string> = { "--workbench-source-width": `${width}%` };
  const sectionClass = viewerOpen
    ? `document-workbench is-sheet-${sheetSize}`
    : visible
      ? "review-workspace-split"
      : "review-workspace-single";

  return (
    <section
      className={sectionClass}
      style={viewerOpen ? workbenchStyle : undefined}
      onKeyDown={onKeyDown}
      aria-label={viewerOpen ? "Document workbench" : "Review workspace"}
    >
      {!visible && hasPdfs && (
        <div className="document-workbench-toolbar">
          <button
            type="button"
            className="document-workbench-source-toggle"
            data-testid="source-pdfs-toggle"
            aria-expanded={viewerOpen}
            aria-controls={viewerOpen ? sourcePaneId : undefined}
            onClick={viewerOpen ? handleCloseViewer : viewer?.openViewer}
          >
            Source PDFs
          </button>
        </div>
      )}
      {visible && (
        <div className="document-workbench-queue" ref={queueRef} tabIndex={-1}>
          <button
            type="button"
            className="document-workbench-source-toggle"
            aria-expanded={viewerOpen}
            aria-controls={viewerOpen ? sourcePaneId : undefined}
            onClick={viewerOpen ? handleCloseViewer : viewer?.openViewer}
          >
            {viewerOpen ? "Close document workbench" : "Open document workbench"}
          </button>
          {rail}
        </div>
      )}
      {viewerOpen && (
        <section
          id={sourcePaneId}
          ref={pane}
          tabIndex={-1}
          onBlur={(event) => {
            if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setSheetSize("half");
          }}
          className="document-workbench-source"
          aria-label="Source document"
          data-sheet-size={sheetSize}
          data-testid="document-workbench-source"
        >
          <div className="document-workbench-grabber" aria-hidden="true">
            <span className="document-workbench-grabber-pill" />
          </div>
          <div className="document-workbench-desktop-meta">
            <h3>Source document</h3>
            {visible && item && (
              <p className="document-workbench-shortcuts">
                J / K: next or previous · A: mark checked when available · E: edit · Esc: queue
              </p>
            )}
            <label className="document-workbench-resize">
              Source pane width
              <input type="range" min={30} max={65} value={width} onChange={(event) => setWidth(Number(event.currentTarget.value))} />
            </label>
          </div>
          <WorkspaceLazyBoundary
            loader={workbenchLoader}
            componentProps={{
              itemId: item?.id,
              sources: item?.sources ?? [],
              focusedSource: viewer?.focusedSource ?? null,
              pdfs,
              sheetSize,
              onToggleSheetSize: () => setSheetSize((current) => (current === "half" ? "full" : "half")),
              onClose: handleCloseViewer,
            }}
            pendingFallback={<p role="status">Opening source preview…</p>}
            errorFallback={({ retry }) => (
              <button type="button" onClick={retry}>
                Retry source preview
              </button>
            )}
          />
        </section>
      )}
      <div className="review-workspace-main">
        {viewerOpen && visible && item && (
          <section className="document-workbench-current" aria-label="Selected review item">
            <h3>Selected review item</h3>
            <p role="status">
              {item.severityLabel}: {item.message}
            </p>
            {item.anchor && (
              <button type="button" onClick={() => item.anchor && onEdit(item.anchor)}>
                Edit linked field
              </button>
            )}
            {acceptance && (
              <button type="button" onClick={() => accept(acceptance.key, acceptance.context)}>
                Mark selected item checked
              </button>
            )}
            {warningConfirmCode && (
              <button
                type="button"
                data-testid={`workbench-confirm-${warningConfirmCode}`}
                onClick={() => confirmWarning(warningConfirmCode)}
              >
                {warningConfirmLabel}
              </button>
            )}
          </section>
        )}
        {children}
      </div>
    </section>
  );
}

export function GuidedReviewWorkspace(props: GuidedReviewWorkspaceProps) {
  return (
    <PdfViewerProvider>
      <GuidedReviewWorkspaceInner {...props} />
    </PdfViewerProvider>
  );
}
