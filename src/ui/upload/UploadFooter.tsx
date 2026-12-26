import { ShieldIcon } from "../components/icons.js";
import { Button } from "../components/primitives.js";

interface UploadFooterProps {
  fileCount: number;
  loading: boolean;
  localOnly: boolean;
  onProcess: () => void;
}

function processActionLabel(fileCount: number, loading: boolean, localOnly: boolean): string {
  if (loading) return localOnly ? "Parsing locally..." : "Processing...";
  const unit = fileCount === 1 ? "file" : "files";
  if (localOnly) return `Parse ${fileCount} ${unit} locally`;
  return `Process ${fileCount} ${unit}`;
}

export function UploadFooter({ fileCount, loading, localOnly, onProcess }: UploadFooterProps) {
  return (
    <>
      {fileCount === 0 && !localOnly && (
        <p className="upload-privacy-reassurance" data-testid="upload-privacy-reassurance">
          <ShieldIcon size={14} />
          <span>Structured files are processed locally. </span>
        </p>
      )}

      {localOnly && (
        <p className="upload-local-only-note" data-testid="local-only-parse-note" role="status">
          <ShieldIcon size={14} />
          <span>Runs locally in your browser — no sign-in, no server upload, and no AI model calls needed for these files.</span>
        </p>
      )}

      {fileCount > 0 && (
        <div className="upload-footer-actions" data-testid="upload-footer-actions">
          <Button variant="primary" disabled={loading} onClick={onProcess}>
            {loading && <span className="spinner" aria-hidden="true" />}
            {processActionLabel(fileCount, loading, localOnly)}
          </Button>
        </div>
      )}
    </>
  );
}
