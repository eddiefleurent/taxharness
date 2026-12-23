import { ShieldIcon } from "../components/icons.js";
import { Button } from "../components/primitives.js";

const PRODUCT_CLAIMS = {
  retention: {
    uploadEmptyPrivacyNote: "Structured files are processed locally.",
    uploadPrivacySummary: "AI extraction sends unredacted documents to OpenRouter.",
    uploadPrivacyNotice: "Your local server uses OPENROUTER_API_KEY. Provider charges may apply.",
  },
};

interface UploadConsentFooterProps {
  fileCount: number;
  loading: boolean;
  localOnly: boolean;
  needsConsent: boolean;
  privacyConsent: boolean;
  onPrivacyConsentChange: (accepted: boolean) => void;
  onProcess: () => void;
}

function processActionLabel(fileCount: number, loading: boolean, localOnly: boolean): string {
  if (loading) return localOnly ? "Parsing locally..." : "Processing...";
  const unit = fileCount === 1 ? "file" : "files";
  if (localOnly) return `Parse ${fileCount} ${unit} locally`;
  return `Process ${fileCount} ${unit}`;
}

export function UploadConsentFooter({
  fileCount,
  loading,
  localOnly,
  needsConsent,
  privacyConsent,
  onPrivacyConsentChange,
  onProcess,
}: UploadConsentFooterProps) {
  return (
    <>
      {fileCount === 0 && !localOnly && (
        <p className="upload-privacy-reassurance" data-testid="upload-privacy-reassurance">
          <ShieldIcon size={14} />
          <span>{PRODUCT_CLAIMS.retention.uploadEmptyPrivacyNote} </span>
        </p>
      )}

      {localOnly && (
        <p className="upload-local-only-note" data-testid="local-only-parse-note" role="status">
          <ShieldIcon size={14} />
          <span>Runs locally in your browser — no sign-in, no server upload, and no AI model calls needed for these files.</span>
        </p>
      )}

      {needsConsent && (
        <div className="upload-privacy" data-testid="upload-privacy-notice">
          <div className="upload-privacy-copy">
            <ShieldIcon size={14} />
            <div className="upload-privacy-body">
              <p>{PRODUCT_CLAIMS.retention.uploadPrivacySummary} </p>
              <details className="upload-privacy-details" data-testid="upload-privacy-details">
                <summary>Technical &amp; retention details</summary>
                <p className="upload-privacy-technical">{PRODUCT_CLAIMS.retention.uploadPrivacyNotice}</p>
              </details>
            </div>
          </div>
          <label className="upload-consent" htmlFor="upload-privacy-consent">
            <input
              id="upload-privacy-consent"
              data-testid="upload-privacy-consent"
              type="checkbox"
              checked={privacyConsent}
              disabled={loading}
              onChange={(event) => onPrivacyConsentChange(event.target.checked)}
            />
            <span>I understand how uploaded tax documents are processed and consent to upload.</span>
          </label>
          {!privacyConsent && (
            <p className="upload-consent-hint" role="status">
              Confirm the privacy notice above to process your files.
            </p>
          )}
        </div>
      )}

      {fileCount > 0 && (
        <div className="upload-footer-actions" data-testid="upload-footer-actions">
          <Button variant="primary" disabled={loading || (needsConsent && !privacyConsent)} onClick={onProcess}>
            {loading && <span className="spinner" aria-hidden="true" />}
            {processActionLabel(fileCount, loading, localOnly)}
          </Button>
        </div>
      )}
    </>
  );
}
