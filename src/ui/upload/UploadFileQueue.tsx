import { FileIcon, XIcon } from "../components/icons.js";
import { Button } from "../components/primitives.js";
import type { QueuedFileStatus } from "./upload-recovery.js";

function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const fileKeys = new WeakMap<File, number>();
let nextFileKey = 0;
function fileKey(file: File): string {
  let key = fileKeys.get(file);
  if (key === undefined) {
    nextFileKey += 1;
    key = nextFileKey;
    fileKeys.set(file, key);
  }
  return `file-${key}`;
}

interface UploadFileQueueProps {
  files: readonly File[];
  loading: boolean;
  localOnly?: boolean;
  canRetry: boolean;
  fileStatuses?: ReadonlyMap<File, QueuedFileStatus>;
  onRemoveFile: (index: number) => void;
  onRetryFile?: (index: number) => void;
  onRetryFailed?: () => void;
  onImportReady?: () => void;
  onManualEntry?: () => void;
}

export function UploadFileQueue({
  files,
  loading,
  localOnly = false,
  canRetry,
  fileStatuses,
  onRemoveFile,
  onRetryFile,
  onRetryFailed,
  onImportReady,
  onManualEntry,
}: UploadFileQueueProps) {
  if (files.length === 0) return null;
  const failedCount = files.filter((file) => fileStatuses?.get(file)?.kind === "failed").length;
  const readyCount = files.length - failedCount;
  const hasRecoveryState = failedCount > 0;

  return (
    <>
      <ul className="file-list file-queue" aria-label="Files ready to process">
        {files.map((file, index) => {
          const status = fileStatuses?.get(file);
          const isFailed = status?.kind === "failed";
          const isReady = status?.kind === "ready";
          return (
            <li key={fileKey(file)} className={`file-row${isFailed ? " file-row-failed" : ""}`} data-file-status={status?.kind ?? "queued"}>
              <div className="file-row-main">
                <span className={`file-row-icon${isFailed ? " file-row-icon-failed" : ""}`} aria-hidden="true">
                  <FileIcon size={14} />
                </span>
                <span className="file-chip-name">{file.name}</span>
                <span className="file-chip-size">{sizeLabel(file.size)}</span>
                {localOnly && !isFailed && <span className="file-chip-mode">Local parse</span>}
                {isFailed && (
                  <span className="file-row-error" role="status">
                    {status.message}
                  </span>
                )}
              </div>
              <div className="file-row-actions">
                {isReady && <span className="file-row-status-ready">Ready to import</span>}
                {isFailed && onRetryFile && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="file-row-retry"
                    aria-label={`Retry ${file.name}`}
                    disabled={loading || !canRetry}
                    onClick={() => onRetryFile(index)}
                  >
                    Retry
                  </Button>
                )}
                {isFailed && onManualEntry && (
                  <Button
                    size="sm"
                    variant="secondary"
                    className="file-row-manual-entry"
                    aria-label={`Enter ${file.name} manually`}
                    disabled={loading}
                    onClick={onManualEntry}
                  >
                    Enter manually
                  </Button>
                )}
                {isFailed ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`Remove ${file.name}`}
                    disabled={loading}
                    onClick={() => onRemoveFile(index)}
                  >
                    Remove
                  </Button>
                ) : (
                  <button
                    type="button"
                    className="file-chip-remove"
                    aria-label={`Remove ${file.name}`}
                    disabled={loading}
                    onClick={() => onRemoveFile(index)}
                  >
                    <XIcon size={12} />
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {hasRecoveryState && (onRetryFailed || (readyCount > 0 && onImportReady)) && (
        <div className="file-queue-recovery" data-testid="file-queue-recovery">
          {onRetryFailed && (
            <Button size="sm" variant="secondary" data-testid="retry-failed-files" disabled={loading || !canRetry} onClick={onRetryFailed}>
              {`Retry failed (${failedCount})`}
            </Button>
          )}
          {readyCount > 0 && onImportReady && (
            <Button size="sm" variant="primary" data-testid="import-ready-files" disabled={loading} onClick={onImportReady}>
              {`Import ${readyCount} ready ${readyCount === 1 ? "file" : "files"}`}
            </Button>
          )}
        </div>
      )}
    </>
  );
}
