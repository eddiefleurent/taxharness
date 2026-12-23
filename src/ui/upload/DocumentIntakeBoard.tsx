import { useState } from "react";
import type { FileIntakeTelemetry } from "../../pipeline/types.js";
import { Badge, Button } from "../components/primitives.js";
import "./document-intake-board.css";
import { intakeStatusBadge } from "./imported-docs.js";

interface DocumentIntakeBoardProps {
  rows: readonly (FileIntakeTelemetry & { queuedIndex?: number })[];
  files?: readonly File[];
  loading?: boolean;
  canRetry?: boolean;
  hasReturn?: boolean;
  onInspectDoc?: (row: FileIntakeTelemetry) => void;
  onRetryFile?: (index: number) => void;
  onRetryDoc?: (row: FileIntakeTelemetry) => void;
  onOpenReview?: () => void;
}

function formatCostUsd(costUsd: number): string {
  if (costUsd === 0) return "$0.00";
  if (costUsd < 0.01) return `$${costUsd.toFixed(4)}`;
  return `$${costUsd.toFixed(2)}`;
}

function formatRowMeta(row: FileIntakeTelemetry): string {
  const parts: string[] = [row.pageCount > 0 ? `${row.pageCount} page(s)` : "structured"];
  if (row.forms.length > 0) parts[0] = `${parts[0]} — ${row.forms.join(", ")}`;
  if (row.recordCount > 0) parts.push(`${row.recordCount} ${row.recordCount === 1 ? "record" : "records"}`);
  if (row.duplicateSuppressedCount > 0) {
    parts.push(`${row.duplicateSuppressedCount} ${row.duplicateSuppressedCount === 1 ? "duplicate" : "duplicates"} skipped`);
  }
  if (row.unreadPages.length > 0) parts.push(`Unread pages: ${row.unreadPages.join(", ")}`);
  if (row.model) parts.push(row.model);
  if (row.estimatedCostUsd !== undefined && row.estimatedCostUsd > 0) parts.push(formatCostUsd(row.estimatedCostUsd));
  return parts.join(" · ");
}

export function DocumentIntakeBoard({
  rows,
  files,
  loading = false,
  canRetry = true,
  hasReturn = false,
  onInspectDoc,
  onRetryFile,
  onRetryDoc,
  onOpenReview,
}: DocumentIntakeBoardProps) {
  const [expandedKey, setExpandedKey] = useState<string | null>(null);

  if (rows.length === 0) return null;

  return (
    <details className="imported-docs-details intake-board" data-testid="imported-docs-list">
      <summary>{`Imported documents (${rows.length})`}</summary>
      <ul className="imported-docs-items intake-board-list" aria-label="Document intake board" data-testid="document-intake-board">
        {rows.map((row, index) => {
          const badge = intakeStatusBadge(row);
          const rowKey = `${row.filename}-${row.pageCount}-${row.extractedPages}-${index}`;
          const isExpanded = expandedKey === rowKey;
          const matchedFileIndex = row.queuedIndex !== undefined && files?.[row.queuedIndex]?.name === row.filename ? row.queuedIndex : -1;
          const canTriggerRetry = row.sourceKind === "error" && (Boolean(onRetryDoc) || (matchedFileIndex >= 0 && Boolean(onRetryFile)));
          const retryDisabled = loading || !canRetry || row.retryable === false;

          return (
            <li key={rowKey} className="imported-docs-item intake-row" data-testid="intake-board-row" data-source-kind={row.sourceKind}>
              <div className="intake-row-top">
                <div className="intake-row-heading">
                  <span className="imported-docs-name">{row.filename}</span>
                  <Badge tone={badge.tone} data-testid="intake-status-badge">
                    {badge.label}
                  </Badge>
                </div>
                <div className="intake-row-actions">
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-expanded={isExpanded}
                    aria-label={`Inspect ${row.filename}`}
                    data-testid="intake-inspect-btn"
                    onClick={() => {
                      setExpandedKey(isExpanded ? null : rowKey);
                      onInspectDoc?.(row);
                    }}
                  >
                    Inspect
                  </Button>
                  {canTriggerRetry && (
                    <Button
                      size="sm"
                      variant="outline"
                      aria-label={`Retry ${row.filename}`}
                      data-testid="intake-retry-btn"
                      disabled={retryDisabled}
                      onClick={() => {
                        if (onRetryDoc) onRetryDoc(row);
                        else if (matchedFileIndex >= 0 && onRetryFile) onRetryFile(matchedFileIndex);
                      }}
                    >
                      Retry
                    </Button>
                  )}
                </div>
              </div>

              <span className="imported-docs-meta">{formatRowMeta(row)}</span>

              {row.errorMessage && (
                <p className="intake-row-error" role="status" data-testid="intake-row-error">
                  {row.errorMessage}
                  {row.retryable === false ? " (Fix file before re-uploading.)" : ""}
                </p>
              )}

              {isExpanded && (
                <div className="intake-row-detail" data-testid="intake-row-detail">
                  <dl className="intake-row-detail-grid">
                    <div>
                      <dt>Source</dt>
                      <dd>{row.sourceKind}</dd>
                    </div>
                    <div>
                      <dt>Records extracted</dt>
                      <dd>{row.recordCount}</dd>
                    </div>
                    <div>
                      <dt>Duplicates skipped</dt>
                      <dd>{row.duplicateSuppressedCount}</dd>
                    </div>
                    {row.unreadPages.length > 0 && (
                      <div>
                        <dt>Unread pages</dt>
                        <dd>{row.unreadPages.join(", ")}</dd>
                      </div>
                    )}
                    {row.model && (
                      <div>
                        <dt>AI model</dt>
                        <dd>{row.model}</dd>
                      </div>
                    )}
                    {row.estimatedCostUsd !== undefined && (
                      <div>
                        <dt>Estimated cost</dt>
                        <dd>{formatCostUsd(row.estimatedCostUsd)}</dd>
                      </div>
                    )}
                    {row.forms.length > 0 && (
                      <div>
                        <dt>Detected forms</dt>
                        <dd>{row.forms.join(", ")}</dd>
                      </div>
                    )}
                  </dl>
                  {hasReturn && onOpenReview && (
                    <div>
                      <Button size="sm" variant="secondary" data-testid="intake-open-review-btn" onClick={onOpenReview}>
                        Open in Review
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </details>
  );
}
