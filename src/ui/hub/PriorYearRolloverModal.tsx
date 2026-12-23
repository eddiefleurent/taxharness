import { useEffect, useId, useState } from "react";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { FiledPacketDraft } from "../../tax/index.js";
import { FiledPdfExtraction } from "../amend/FiledPdfExtraction.js";
import { Dialog } from "../components/Dialog.js";
import { formatCents } from "../shared/format-cents.js";
import { markLedgerReviewed, previewPriorYearRollover, type RolloverPreview } from "./prior-year-rollover.js";
import "../amend/filed-evidence.css";

interface PriorYearRolloverModalProps {
  file: File | null;
  targetTaxYear: number;
  taxInput: TaxReturnInputDraft | null;
  onApply: (nextInput: TaxReturnInputDraft, draft: FiledPacketDraft) => void;
  onAddAsDocument: (file: File) => void;
  onClose: () => void;
}

function RolloverReview({
  preview,
  reviewed,
  onReviewed,
}: {
  preview: Extract<RolloverPreview, { ok: true }>;
  reviewed: boolean;
  onReviewed: (value: boolean) => void;
}) {
  const badge = reviewed ? "Reviewed by you" : `From your filed ${preview.sourceYear} return, not reviewed yet`;
  return (
    <section aria-label="Carryovers to review" data-testid="prior-year-rollover-review">
      {preview.rows.length === 0 ? (
        <p>No carryover balances were found on the lines you confirmed. Blank lines are not treated as zero.</p>
      ) : (
        <table className="filed-evidence-table">
          <caption>Balances carried into your return</caption>
          <thead>
            <tr>
              <th scope="col">Carryover</th>
              <th scope="col">Year it started</th>
              <th scope="col">Amount</th>
              <th scope="col">Source</th>
            </tr>
          </thead>
          <tbody>
            {preview.rows.map((row) => (
              <tr key={row.key}>
                <th scope="row">{row.label}</th>
                <td>{row.originYear ?? "Not stated"}</td>
                <td>{formatCents(row.amountCents)}</td>
                <td>
                  {row.citations.map((citation) => (
                    <span key={citation} className="filed-evidence-citation">
                      {citation}
                    </span>
                  ))}
                  <span className={`filed-evidence-badge ${reviewed ? "filed-evidence-clear" : "filed-evidence-degraded"}`}>{badge}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {preview.safeHarbor && (
        <p>
          Estimated tax safe harbor: pay {preview.safeHarbor.percentOfPriorYearTax}% of last year's tax, or{" "}
          {formatCents(preview.safeHarbor.requiredAnnualPaymentCents)} for the year, to avoid an underpayment penalty.
        </p>
      )}
      {preview.warnings.length > 0 && (
        <ul aria-label="Things to check">
          {preview.warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      )}
      {!preview.keptExistingLedger && preview.rows.length > 0 && (
        <label className="filed-evidence-confirm">
          <input
            type="checkbox"
            checked={reviewed}
            data-testid="prior-year-rollover-reviewed"
            onChange={(event) => onReviewed(event.currentTarget.checked)}
          />
          <span>I checked these balances against my filed {preview.sourceYear} return.</span>
        </label>
      )}
    </section>
  );
}

export function PriorYearRolloverModal({ file, targetTaxYear, taxInput, onApply, onAddAsDocument, onClose }: PriorYearRolloverModalProps) {
  const titleId = useId();
  const descriptionId = useId();
  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  const [draft, setDraft] = useState<FiledPacketDraft | null>(null);
  const [reviewed, setReviewed] = useState(false);
  const [readError, setReadError] = useState("");

  useEffect(() => {
    setBytes(null);
    setDraft(null);
    setReviewed(false);
    setReadError("");
    if (!file) return;
    let live = true;
    file
      .arrayBuffer()
      .then((buffer) => {
        if (live) setBytes(new Uint8Array(buffer));
      })
      .catch(() => {
        if (live) setReadError("This PDF could not be read. Try another copy of the filed return.");
      });
    return () => {
      live = false;
    };
  }, [file]);

  const preview = draft ? previewPriorYearRollover(draft, targetTaxYear, taxInput) : null;
  const canApply = preview?.ok === true && (reviewed || preview.keptExistingLedger || preview.rows.length === 0);

  return (
    <Dialog open={file !== null} onClose={onClose} labelledBy={titleId} describedBy={descriptionId}>
      <h2 id={titleId}>
        Start {targetTaxYear} from your filed {targetTaxYear - 1} return
      </h2>
      <p id={descriptionId}>
        TaxHarness reads the printed lines, you confirm them, and then you review each carryover before it goes on your return.
      </p>
      {readError && <p role="alert">{readError}</p>}
      {bytes && !draft && (
        <FiledPdfExtraction
          pdf={bytes}
          onConfirmedDraft={(next) => {
            setReviewed(false);
            setDraft(next);
          }}
        />
      )}
      {preview && !preview.ok && <p role="alert">{preview.error}</p>}
      {preview?.ok && <RolloverReview preview={preview} reviewed={reviewed} onReviewed={setReviewed} />}
      <div className="cross-check-actions">
        {preview?.ok && draft && (
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={!canApply}
            data-testid="prior-year-rollover-apply"
            onClick={() => onApply(markLedgerReviewed(preview.nextInput, preview.keptExistingLedger), draft)}
          >
            Add to my {targetTaxYear} return
          </button>
        )}
        {draft && (
          <button
            type="button"
            className="btn btn-sm btn-secondary"
            onClick={() => {
              setDraft(null);
              setReviewed(false);
            }}
          >
            Re-read the PDF
          </button>
        )}
        {file && (
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => onAddAsDocument(file)}>
            Add it as a document instead
          </button>
        )}
        <button type="button" className="btn btn-sm btn-ghost" onClick={onClose}>
          Cancel
        </button>
      </div>
    </Dialog>
  );
}
