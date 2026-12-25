import type { ReactNode } from "react";
import { FILING_STATUS_LABELS } from "../../tax/core/filing-status-labels.js";
import { FILING_STATUSES, STATE_CODES, TAX_YEARS, type TaxYear } from "../../tax/core/schemas.js";
import type { ReturnOptions } from "../../workspace/return-options.js";
import { DownloadIcon, InfoIcon } from "../components/icons.js";
import { Button } from "../components/primitives.js";
import { ACROFORM_YEARS_LABEL, type ExportMode, stateOptions } from "../draft/return-options.js";
import { FILING_STATUS_ANCHOR, ROUNDING_MODE_ANCHOR } from "../shared/review-anchor-registry.js";
import { stateCaveats } from "../shared/state-caveats.js";

export type { ExportMode, ReturnOptions };

export interface ReturnBarProps extends ReturnOptions {
  loading: boolean;
  hasReturn: boolean;
  hasResult?: boolean;
  calculating?: boolean;
  exportMode: ExportMode;
  busy: "packet" | "8949" | "transfer-sheet" | null;
  draft?: boolean;
  showTransferSheetFallback?: boolean;
  savedYears?: readonly number[];
  hubControl?: ReactNode;
  onOptionsChange: (next: Partial<ReturnOptions>) => void;
  onExport: () => void;
  onExport8949: () => void;
  onExportTransferSheet?: () => void;
}

const EXPORT_NOTES: Record<ExportMode, ((year: TaxYear) => string) | null> = {
  ready: null,
  summary: (year) =>
    `Official IRS AcroForms cover ${ACROFORM_YEARS_LABEL}. A ${year} export is a transfer sheet, and Form 8949 needs ${ACROFORM_YEARS_LABEL}.`,
  unsupported: (year) =>
    `Filled IRS PDFs are available for ${ACROFORM_YEARS_LABEL} returns only. Your ${year} transfer sheet is still available.`,
};

export function ReturnBar({
  taxYear,
  filingStatus,
  state,
  roundingMode,
  qualifyingSurvivingSpouse,
  loading,
  hasReturn,
  hasResult,
  calculating = false,
  exportMode,
  busy,
  draft,
  showTransferSheetFallback = false,
  savedYears = [],
  hubControl,
  onOptionsChange,
  onExport,
  onExport8949,
  onExportTransferSheet,
}: ReturnBarProps) {
  const note = EXPORT_NOTES[exportMode]?.(taxYear) ?? null;
  const yearSupported = exportMode === "ready";
  const resultReady = hasResult ?? hasReturn;
  const comingSoonOptions = stateOptions("coming_soon");
  const effectiveStatus = filingStatus === "mfj" && qualifyingSurvivingSpouse === true ? "qss" : filingStatus;
  const caveats = resultReady ? [] : stateCaveats(state, taxYear, effectiveStatus);
  const form8949Label = draft ? "Form 8949 PDF blocked until readiness checks pass" : "Download Form 8949 PDF";

  return (
    <section className={`return-bar${hasReturn ? " return-bar-compact" : ""}`} aria-label="Return setup and export">
      <div className="return-controls" role="group" aria-label="Return setup">
        <label className="control control-year">
          <span className="control-label">{hasReturn ? "Year" : "Tax year"}</span>
          <select
            aria-label="Tax year"
            value={taxYear}
            disabled={loading}
            onChange={(event) => {
              const year = TAX_YEARS.find((candidate) => candidate === Number(event.target.value));
              if (year !== undefined) onOptionsChange({ taxYear: year });
            }}
          >
            {TAX_YEARS.map((year) => (
              <option key={year} value={year}>
                {savedYears.includes(year) ? `${year} (Saved)` : year}
              </option>
            ))}
          </select>
        </label>
        <label className="control control-wide control-status">
          <span className="control-label">{hasReturn ? "Status" : "Filing status"}</span>
          <select
            id={FILING_STATUS_ANCHOR}
            aria-label="Filing status"
            value={filingStatus}
            disabled={loading}
            onChange={(event) => {
              const nextStatus = FILING_STATUSES.find((candidate) => candidate === event.target.value);
              if (nextStatus) {
                onOptionsChange({ filingStatus: nextStatus, ...(nextStatus !== "mfj" ? { qualifyingSurvivingSpouse: undefined } : {}) });
              }
            }}
          >
            {FILING_STATUSES.map((status) => (
              <option key={status} value={status}>
                {FILING_STATUS_LABELS[status]}
              </option>
            ))}
          </select>
        </label>
        {filingStatus === "mfj" && (
          <label className="control-qss" data-testid="return-bar-qss-checkbox">
            <input
              type="checkbox"
              checked={qualifyingSurvivingSpouse === true}
              disabled={loading}
              onChange={(event) => onOptionsChange({ qualifyingSurvivingSpouse: event.target.checked ? true : undefined })}
            />
            <span>Qualifying surviving spouse (IRC 2(a))</span>
          </label>
        )}
        <div className="control-state-wrap">
          <label className="control control-state">
            <span className="control-label">State</span>
            <select
              aria-label="State"
              value={state}
              disabled={loading}
              onChange={(event) => {
                const nextState = STATE_CODES.find((candidate) => candidate === event.target.value);
                if (nextState) onOptionsChange({ state: nextState });
              }}
            >
              <optgroup label="Calculated · estimates require review">{stateOptions("calculated")}</optgroup>
              <optgroup label="No State Income Tax">{stateOptions("no_income_tax")}</optgroup>
              {comingSoonOptions.length > 0 && <optgroup label="Federal Ready · State Coming Soon">{comingSoonOptions}</optgroup>}
              <option value="none">Federal only</option>
            </select>
          </label>
          {caveats.length > 0 && (
            <details className="state-caveat-trigger" data-testid="state-caveat-trigger">
              <summary aria-label="State estimate notes" title={caveats.join(" ")}>
                <InfoIcon size={14} />
              </summary>
              <div className="state-caveat-popover" role="note">
                {caveats.join(" ")}
              </div>
            </details>
          )}
        </div>
        {hubControl}
        <details className="control-advanced control-wide">
          <summary>{roundingMode === "wholeDollar" ? "Rounding: Whole $" : "Rounding: Cents"}</summary>
          <div className="control-advanced-panel">
            <label className="control">
              <span className="control-label">Calculation mode</span>
              <select
                id={ROUNDING_MODE_ANCHOR}
                aria-label="Calculation mode"
                value={roundingMode}
                disabled={loading}
                onChange={(event) => onOptionsChange({ roundingMode: event.target.value === "wholeDollar" ? "wholeDollar" : "cents" })}
              >
                <option value="cents">Cents estimate</option>
                <option value="wholeDollar">Whole dollars (IRS filing)</option>
              </select>
            </label>
          </div>
        </details>
      </div>

      <div className="export-actions" role="group" aria-label="Export">
        <Button
          variant="outline"
          size={hasReturn ? "sm" : "md"}
          data-testid="export-form-8949"
          aria-label={form8949Label}
          title={form8949Label}
          disabled={loading || !hasReturn || !resultReady || !yearSupported || Boolean(draft) || busy !== null}
          onClick={onExport8949}
        >
          <DownloadIcon size={14} />
          {busy === "8949" ? "Preparing…" : hasReturn ? "8949" : form8949Label}
        </Button>
        {draft && hasReturn && (
          <details className="export-blocked-pill" data-testid="export-blocked-pill">
            <summary>{yearSupported ? "Filing PDF blocked" : "Transfer Sheet PDF blocked"}</summary>
            <p className="export-blocked-detail">Resolve the readiness items in Review to unlock PDF export.</p>
          </details>
        )}
        <Button
          variant="primary"
          size={hasReturn ? "sm" : "md"}
          className={draft && hasReturn ? "export-filing-blocked" : undefined}
          data-testid="export-filing-pdf"
          title={draft ? "Resolve readiness blockers to unlock PDF export" : undefined}
          disabled={loading || !hasReturn || !resultReady || Boolean(draft) || busy !== null}
          onClick={onExport}
        >
          <DownloadIcon size={14} />
          {busy === (exportMode === "unsupported" ? "transfer-sheet" : "packet")
            ? "Preparing…"
            : calculating
              ? "Calculating…"
              : draft
                ? !yearSupported
                  ? "Transfer Sheet PDF blocked"
                  : "Filing PDF blocked"
                : !yearSupported
                  ? "Export Transfer Sheet PDF"
                  : "Export Filing PDF"}
        </Button>
        {showTransferSheetFallback && !draft && onExportTransferSheet && (
          <Button
            variant="ghost"
            size="sm"
            data-testid="export-transfer-sheet"
            disabled={loading || Boolean(draft) || busy !== null}
            onClick={onExportTransferSheet}
          >
            <DownloadIcon size={14} />
            {busy === "transfer-sheet" ? "Preparing…" : "Transfer Sheet PDF"}
          </Button>
        )}
      </div>

      {note && (
        <p className={`export-note export-note-${exportMode}`} role="status">
          {note}
        </p>
      )}
    </section>
  );
}
