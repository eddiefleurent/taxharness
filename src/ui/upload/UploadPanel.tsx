import { type DragEvent, useEffect, useRef, useState } from "react";
import type { FileIntakeTelemetry } from "../../pipeline/types.js";
import { ShieldIcon, UploadIcon } from "../components/icons.js";
import { Alert, Button, Field } from "../components/primitives.js";
import { DocumentIntakeBoard } from "./DocumentIntakeBoard.js";
import { buildIntakeBoardRows, type ImportedDocSummary } from "./imported-docs.js";
import { PhotoPicker } from "./PhotoPicker.js";
import { UploadConsentFooter } from "./UploadConsentFooter.js";
import { UploadFileQueue } from "./UploadFileQueue.js";
import type { QueuedFileStatus } from "./upload-recovery.js";
import { type CarryforwardUploadStatus, type IngestMode, isDeterministicOnlyBatch } from "./upload-types.js";

export { type IngestMode, isDeterministicOnlyBatch };

const ACCEPT = ".pdf,.csv,.txf,.xls,.xlsx,.zip,.json,.txt,.md";
const FORMATS = ["PDF", "CSV", "TXF", "XLS", "XLSX", "ZIP", "JSON"];

type NameField = "primary" | "spouse";

const NAME_FIELDS: { field: NameField; id: string; label: string; hint: string; placeholder: string }[] = [
  {
    field: "primary",
    id: "primary-names",
    label: "Primary taxpayer names",
    hint: "Used to attribute W-2s to the right owner.",
    placeholder: "Jane Doe",
  },
  {
    field: "spouse",
    id: "spouse-names",
    label: "Spouse names",
    hint: "Only needed when a W-2 belongs to your spouse.",
    placeholder: "John Doe",
  },
];

const INGEST_MODES: { mode: IngestMode; label: string; hint: string }[] = [
  {
    mode: "append",
    label: "Add to current return",
    hint: "Keeps your edits, deductions, and state choices. Records already on the return are skipped.",
  },
  { mode: "fresh", label: "Start fresh", hint: "Replaces the current return with only these documents." },
];

export interface UploadPanelProps {
  photoEpoch?: number;
  files: File[];
  loading: boolean;
  names: Record<NameField, string>;
  focusUpload: boolean;
  compact: boolean;
  privacyConsent: boolean;
  localOnly?: boolean;
  carryforwardStatus?: CarryforwardUploadStatus | null;
  hasReturn?: boolean;
  isSample?: boolean;
  active?: boolean;
  ingestMode?: IngestMode;
  importedDocs?: readonly ImportedDocSummary[];
  intakeRows?: readonly FileIntakeTelemetry[];
  onInspectDoc?: (row: FileIntakeTelemetry) => void;
  onRetryDoc?: (row: FileIntakeTelemetry) => void;
  onIngestModeChange?: (mode: IngestMode) => void;
  onPrivacyConsentChange: (accepted: boolean) => void;
  onNamesChange: (field: NameField, value: string) => void;
  onAddFiles: (files: File[]) => void;
  onRemoveFile: (index: number) => void;
  onProcess: () => void;
  fileStatuses?: ReadonlyMap<File, QueuedFileStatus>;
  onRetryFile?: (index: number) => void;
  onRetryFailed?: () => void;
  onImportReady?: () => void;
  onManualEntry?: () => void;
}

export function UploadPanel({
  photoEpoch,
  files,
  loading,
  names,
  focusUpload,
  compact,
  privacyConsent,
  localOnly: localOnlyProp,
  carryforwardStatus,
  hasReturn = false,
  isSample = false,
  active = true,
  ingestMode = "append",
  importedDocs,
  intakeRows,
  onInspectDoc,
  onRetryDoc,
  onIngestModeChange,
  onPrivacyConsentChange,
  onNamesChange,
  onAddFiles,
  onRemoveFile,
  onProcess,
  fileStatuses,
  onRetryFile,
  onRetryFailed,
  onImportReady,
  onManualEntry,
}: UploadPanelProps) {
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const hasNames = Object.values(names).some((value) => value.trim() !== "");
  const [rosterOpen, setRosterOpen] = useState(hasNames);
  const localOnly = localOnlyProp ?? isDeterministicOnlyBatch(files);
  const needsConsent = files.length > 0 && !localOnly;
  const boardRows = buildIntakeBoardRows({ intakeRows, importedDocs, files, fileStatuses });

  useEffect(() => {
    if (hasNames) setRosterOpen(true);
  }, [hasNames]);

  useEffect(() => {
    if (focusUpload) document.getElementById("browse-files")?.focus();
  }, [focusUpload]);

  function handleDrop(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    setDragging(false);
    const dropped = Array.from(event.dataTransfer.files);
    if (dropped.length > 0) onAddFiles(dropped);
  }

  return (
    <section
      className={`dropzone${dragging ? " active" : ""}${compact && files.length === 0 ? " compact" : ""}`}
      aria-labelledby="upload-heading"
      aria-busy={loading}
      onDragOver={(event) => {
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(event) => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragging(false);
      }}
      onDrop={handleDrop}
    >
      <div className="dropzone-main">
        <span className="dropzone-icon" aria-hidden="true">
          <UploadIcon size={20} />
        </span>
        <div className="dropzone-copy">
          <h2 id="upload-heading" className="dropzone-title">
            {compact ? "Import your own documents" : "Drop your tax documents here"}
          </h2>
          <p>
            This year&apos;s tax docs — plus last year&apos;s 1040 text or carryforward JSON if you have it. W-2s, 1099 PDFs, TXF, Excel,
            crypto CSVs, a saved .taxharness.json snapshot, or a ZIP. Structured imports, carryforward JSON, and snapshots never call a
            model.
          </p>
          {isSample && (
            <p className="upload-sample-note" data-testid="sample-replace-note" role="note">
              Uploading your files will replace the sample return automatically.
            </p>
          )}
          <ul className="format-list" aria-label="Accepted formats">
            {FORMATS.map((format) => (
              <li key={format}>{format}</li>
            ))}
          </ul>
        </div>
        <div className="dropzone-actions">
          <input
            ref={fileInput}
            type="file"
            className="visually-hidden"
            aria-hidden="true"
            tabIndex={-1}
            multiple
            accept={ACCEPT}
            onChange={(event) => {
              const picked = Array.from(event.target.files ?? []);
              if (picked.length > 0) onAddFiles(picked);
              event.target.value = "";
            }}
          />
          <Button id="browse-files" variant="secondary" onClick={() => fileInput.current?.click()}>
            Choose files
          </Button>
          {active && (
            <PhotoPicker key={photoEpoch} epoch={photoEpoch} disabled={loading} onAdd={onAddFiles} onManualEntry={onManualEntry} />
          )}
        </div>
      </div>

      <UploadFileQueue
        files={files}
        loading={loading}
        localOnly={localOnly}
        canRetry={!needsConsent || privacyConsent}
        fileStatuses={fileStatuses}
        onRemoveFile={onRemoveFile}
        onRetryFile={onRetryFile}
        onRetryFailed={onRetryFailed}
        onImportReady={onImportReady}
        onManualEntry={onManualEntry}
      />

      <UploadConsentFooter
        fileCount={files.length}
        loading={loading}
        localOnly={localOnly}
        needsConsent={needsConsent}
        privacyConsent={privacyConsent}
        onPrivacyConsentChange={onPrivacyConsentChange}
        onProcess={onProcess}
      />

      {hasReturn && !isSample && onIngestModeChange && (
        <fieldset className="ingest-mode" data-testid="ingest-mode" disabled={loading}>
          <legend>New documents</legend>
          {INGEST_MODES.map(({ mode, label, hint }) => (
            <label key={mode} className="ingest-mode-option" htmlFor={`ingest-mode-${mode}`}>
              <input
                id={`ingest-mode-${mode}`}
                type="radio"
                name="ingest-mode"
                value={mode}
                checked={ingestMode === mode}
                onChange={() => onIngestModeChange(mode)}
              />
              <span>
                <strong>{label}</strong> {hint}
              </span>
            </label>
          ))}
        </fieldset>
      )}

      {carryforwardStatus && (
        <div data-testid="carryforward-import-status">
          <Alert tone={carryforwardStatus.kind === "success" ? "success" : "danger"}>
            <p>{carryforwardStatus.message}</p>
            {carryforwardStatus.warnings && carryforwardStatus.warnings.length > 0 && (
              <ul className="alert-list">
                {[...new Set(carryforwardStatus.warnings)].map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            )}
          </Alert>
        </div>
      )}

      <DocumentIntakeBoard
        rows={boardRows}
        files={files}
        loading={loading}
        canRetry={!needsConsent || privacyConsent}
        hasReturn={hasReturn}
        onInspectDoc={onInspectDoc}
        onRetryFile={onRetryFile}
        onRetryDoc={onRetryDoc}
        onOpenReview={hasReturn ? onManualEntry : undefined}
      />

      <details className="roster-details" open={rosterOpen} onToggle={(event) => setRosterOpen(event.currentTarget.open)}>
        <summary>Advanced: W-2 owner names</summary>
        <div className="roster">
          <p className="roster-head">
            <ShieldIcon size={14} />
            Redaction roster
            <span>PDF pages are sent to OpenRouter without redaction when AI extraction runs.</span>
          </p>
          <div className="name-fields">
            {NAME_FIELDS.map(({ field, id, label, hint, placeholder }) => (
              <Field key={id} id={id} label={label} optional hint={hint}>
                <input
                  id={id}
                  type="text"
                  autoComplete="off"
                  placeholder={placeholder}
                  aria-describedby={`${id}-hint`}
                  value={names[field]}
                  onChange={(event) => onNamesChange(field, event.target.value)}
                />
              </Field>
            ))}
          </div>
        </div>
      </details>
    </section>
  );
}
