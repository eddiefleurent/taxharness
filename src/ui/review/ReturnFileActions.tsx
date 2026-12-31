import { type ReactNode, useEffect, useReducer, useRef, useState } from "react";
import type { FilingProgress } from "../../pipeline/filing-progress.js";
import type { PageAuditRecord } from "../../pipeline/types.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { Answers, FilingReadiness, Inventory, PriorYearReturnSummary } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { buildCarryforwardExport } from "../../workspace/carryforward.js";
import { sanitizeImportSources } from "../../workspace/import-sources.js";
import type { ReturnOptions } from "../../workspace/return-options.js";
import { type ReturnSnapshot, serializeSnapshot, snapshotFilename } from "../../workspace/return-snapshot.js";
import { DownloadIcon, UploadIcon } from "../components/icons.js";
import { Alert, Button } from "../components/primitives.js";
import type { ReturnImportSources, ReturnImportWarnings } from "../draft/return-state.js";
import { readSnapshotFile } from "../draft/snapshot-file.js";
import { isTemplateOutageOnlyReadiness, requestPdfExport, triggerBlobDownload } from "../shared/api.js";
import { isAbortError, useRequestGuard } from "../shared/async-guard.js";
import { HUB_EXPORT_ERRORS, type HubExportScope } from "../shared/export-scope.js";
import { recordPacket } from "../shared/packet-digests.js";
import { INVALID_REVIEW_FIELD_SELECTOR } from "../shared/review-targets.js";
import { INITIAL_EXPORT_PHASE, reduceExportPhase } from "../shared/state-machines.js";

export const INVALID_AMOUNTS_ERROR = "Correct invalid amounts before exporting.";

interface ReturnFileStatus {
  kind: "success" | "error" | "info";
  message: string;
}

interface ReturnFileActionsProps {
  hasReturn: boolean;
  canExportCarryforward: boolean;
  nextTaxYear: number | null;
  status: ReturnFileStatus | null;
  onSaveSnapshot: () => void;
  onLoadSnapshot: (file: File) => void;
  onDownloadCarryforward: () => void;
  workpaperControl?: ReactNode;
}

interface ReturnFilesInput {
  options: ReturnOptions | null;
  taxInput: TaxReturnInputDraft | null;
  result: TaxCalculationResult | null;
  confirmations: Readonly<Record<string, string>>;
  importWarnings: ReturnImportWarnings;
  deferredCategories?: string[];
  checkedTransferLines?: string[];
  expectedIncomeTypes?: string[];
  filingProgress?: FilingProgress;
  inventory?: Inventory;
  answers?: Answers;
  importSources?: ReturnImportSources;
  audit?: readonly PageAuditRecord[];
  priorSummary?: PriorYearReturnSummary | null;
  onRestore: (snapshot: ReturnSnapshot) => void;
}

export function useReturnFiles({
  options,
  taxInput,
  result,
  confirmations,
  importWarnings,
  deferredCategories,
  checkedTransferLines,
  expectedIncomeTypes,
  filingProgress,
  inventory,
  answers,
  importSources,
  audit,
  priorSummary,
  onRestore,
}: ReturnFilesInput) {
  const [status, setStatus] = useState<ReturnFileStatus | null>(null);
  const snapshotGuard = useRequestGuard();

  async function saveSnapshot() {
    if (!taxInput || !options) return;
    const persistedSources = sanitizeImportSources(importSources);
    const serialized = await serializeSnapshot({
      options,
      taxInput,
      confirmations: { ...confirmations },
      importWarnings,
      ...(deferredCategories ? { deferredCategories } : {}),
      ...(checkedTransferLines ? { checkedTransferLines } : {}),
      ...(expectedIncomeTypes ? { expectedIncomeTypes } : {}),
      ...(filingProgress ? { filingProgress } : {}),
      ...(inventory ? { inventory } : {}),
      ...(answers ? { answers } : {}),
      ...(persistedSources ? { importSources: persistedSources } : {}),
      ...(audit && audit.length > 0 ? { audit } : {}),
      ...(priorSummary ? { priorSummary } : {}),
    });
    if (snapshotGuard.isDisposed()) return;
    if (!serialized.ok) return setStatus({ kind: "error", message: serialized.error });
    const filename = snapshotFilename(options);
    triggerBlobDownload(new Blob([serialized.value], { type: "application/json" }), filename);
    setStatus({
      kind: "success",
      message: `Saved ${filename} to your device. Load it later to pick up where you left off. Source PDFs are not included.`,
    });
  }

  async function loadSnapshot(file: File) {
    const { gen } = snapshotGuard.start();
    try {
      const loaded = await readSnapshotFile(file);
      if (!snapshotGuard.isCurrent(gen)) return;
      if (!loaded.ok) return setStatus({ kind: "error", message: loaded.error });
      onRestore(loaded.value);
      setStatus({ kind: "success", message: `Loaded snapshot saved ${new Date(loaded.value.savedAt).toLocaleString()}.` });
    } finally {
      snapshotGuard.finish(gen);
    }
  }

  function downloadCarryforward() {
    if (!result) return;
    try {
      const { json, filename } = buildCarryforwardExport(result);
      triggerBlobDownload(new Blob([json], { type: "application/json" }), filename);
      const amtNote =
        result.federal.amtCents > 0
          ? " This year's AMT may add Form 8801 credit that is not in this file; review Form 8801 next year."
          : "";
      setStatus({
        kind: "success",
        message: `Saved ${filename}. Drop it into next year's return to carry these balances forward.${amtNote}`,
      });
    } catch (err) {
      setStatus({ kind: "error", message: err instanceof Error ? err.message : "Could not build the carryforward file." });
    }
  }

  const props: ReturnFileActionsProps = {
    hasReturn: taxInput !== null,
    canExportCarryforward: result !== null,
    nextTaxYear: result ? result.federal.taxYear + 1 : null,
    status,
    onSaveSnapshot: () => void saveSnapshot(),
    onLoadSnapshot: (file) => void loadSnapshot(file),
    onDownloadCarryforward: downloadCarryforward,
  };
  return {
    props,
    loadSnapshot: (file: File) => void loadSnapshot(file),
    cancelSnapshotLoad: () => snapshotGuard.cancel(),
    clearStatus: () => setStatus(null),
  };
}

export function usePdfExport({
  taxInput,
  result,
  onInvalidAmounts,
  onError,
  onServerReadiness,
  getServerReadinessEpoch,
  getExportScope,
}: {
  taxInput: TaxReturnInputDraft | null;
  result: TaxCalculationResult | null;
  onInvalidAmounts: () => void;
  onError: (message: string | null) => void;
  onServerReadiness?: (readiness: FilingReadiness, submittedInput?: TaxReturnInputDraft, epoch?: number) => void;
  getServerReadinessEpoch?: () => number;
  getExportScope?: () => HubExportScope | null;
}) {
  const [phase, dispatch] = useReducer(reduceExportPhase, INITIAL_EXPORT_PHASE);
  const [transferSheetFallback, setTransferSheetFallback] = useState(false);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const guard = useRequestGuard();
  const busy = phase.kind === "exporting" ? phase.target : null;

  useEffect(() => {
    void taxInput;
    guard.cancel();
    setTransferSheetFallback(false);
    setExportNotice(null);
    dispatch({ type: "cancel" });
  }, [taxInput, guard]);

  function cancel() {
    guard.cancel();
    dispatch({ type: "cancel" });
  }

  async function download(target: "packet" | "8949" | "transfer-sheet") {
    if (!taxInput || !result || guard.inFlight()) return;
    if (document.querySelector(INVALID_REVIEW_FIELD_SELECTOR)) {
      onInvalidAmounts();
      onError(INVALID_AMOUNTS_ERROR);
      return;
    }
    const { gen, signal } = guard.start();
    const epoch = getServerReadinessEpoch?.();
    onError(null);
    setTransferSheetFallback(false);
    setExportNotice(null);
    dispatch({ type: "start", target, gen });
    try {
      const exported = await requestPdfExport(taxInput, target === "8949", signal, {
        ...(target === "transfer-sheet" ? { mode: "transfer-sheet" } : {}),
        scope: getExportScope?.() ?? null,
      });
      if (!guard.isCurrent(gen)) return;
      if (!exported.ok) {
        const templateOnly = isTemplateOutageOnlyReadiness(exported.readiness);
        if (exported.readiness && !templateOnly) onServerReadiness?.(exported.readiness, taxInput, epoch);
        const hubBlocked = Object.hasOwn(HUB_EXPORT_ERRORS, exported.code ?? "");
        if (target !== "transfer-sheet" && !exported.readiness && !hubBlocked) {
          if (
            exported.status === 503 ||
            exported.status === 422 ||
            exported.status === 413 ||
            (exported.status === 400 && exported.code === "export_year_unsupported")
          ) {
            setTransferSheetFallback(true);
          }
        } else if (target !== "transfer-sheet" && templateOnly) {
          setTransferSheetFallback(true);
        }
        onError(exported.error);
        return;
      }
      triggerBlobDownload(exported.blob, exported.filename);
      recordPacket(result, target, exported.blob);
      if (exported.stateFallbacks && exported.stateFallbacks.length > 0) {
        setExportNotice(
          "Your filing packet PDF downloaded with a structured state filing worksheet because an official state PDF form was unavailable or could not be filled automatically. Review the worksheet notice and transfer figures onto your official state form or e-file portal.",
        );
      }
    } catch (err) {
      if (isAbortError(err) || !guard.isCurrent(gen)) return;
      onError(err instanceof Error ? err.message : "PDF export failed");
    } finally {
      guard.finish(gen);
      dispatch({ type: "finish", gen });
    }
  }

  function downloadPdf(form8949: boolean) {
    return download(form8949 ? "8949" : "packet");
  }

  function downloadTransferSheet() {
    return download("transfer-sheet");
  }

  return {
    busy,
    cancel,
    downloadPdf,
    downloadTransferSheet,
    transferSheetFallback,
    exportNotice,
    dismissExportNotice: () => setExportNotice(null),
  };
}

const STATUS_TONE = { success: "success", error: "danger", info: "info" } as const;

export function ReturnFileActions({
  hasReturn,
  canExportCarryforward,
  nextTaxYear,
  status,
  onSaveSnapshot,
  onLoadSnapshot,
  onDownloadCarryforward,
  workpaperControl,
}: ReturnFileActionsProps) {
  const fileInput = useRef<HTMLInputElement>(null);
  return (
    <section className="card return-file-actions" aria-labelledby="return-file-actions-title" data-testid="return-file-actions">
      <div className="return-file-actions-copy">
        <h2 id="return-file-actions-title">Save and transfer</h2>
        <p>Snapshots and carryforward files are built in this browser and saved to your device. Nothing is uploaded.</p>
      </div>
      <div className="return-file-actions-buttons">
        <input
          ref={fileInput}
          type="file"
          className="visually-hidden"
          aria-hidden="true"
          tabIndex={-1}
          accept=".json,application/json"
          data-testid="snapshot-file-input"
          onChange={(event) => {
            const picked = event.target.files?.[0];
            if (picked) onLoadSnapshot(picked);
            event.target.value = "";
          }}
        />
        {hasReturn && (
          <Button variant="secondary" size="sm" data-testid="snapshot-save" onClick={onSaveSnapshot}>
            <DownloadIcon />
            Save Return Snapshot (.taxharness.json)
          </Button>
        )}
        <Button variant="ghost" size="sm" data-testid="snapshot-load" onClick={() => fileInput.current?.click()}>
          <UploadIcon size={15} />
          Load Snapshot
        </Button>
        {canExportCarryforward && (
          <Button variant="secondary" size="sm" data-testid="carryforward-download" onClick={onDownloadCarryforward}>
            <DownloadIcon />
            {nextTaxYear ? `Download ${nextTaxYear} Carryforward (.json)` : "Download Next-Year Carryforward (.json)"}
          </Button>
        )}
        {workpaperControl}
      </div>
      {status && (
        <div data-testid="return-file-status">
          <Alert tone={STATUS_TONE[status.kind]}>{status.message}</Alert>
        </div>
      )}
    </section>
  );
}
