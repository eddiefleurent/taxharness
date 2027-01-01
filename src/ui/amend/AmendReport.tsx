import { hasOfficialAcroFormTemplates } from "../../export/acroform-years.js";
import { stateAmendmentFormName } from "../../export/state-filing-portals.js";
import { formatUsd as formatCents } from "../../tax/core/money.js";
import { type AmendmentReport, form1040LineLabels, hasSchedule1ADeductions } from "../../tax/index.js";
import { DownloadIcon } from "../components/icons.js";
import { Button } from "../components/primitives.js";

const LINE_LABELS = new Map(
  Object.entries({
    "1": "Adjusted gross income",
    "2": "Deduction",
    "3": "After deduction",
    "4a": "Business deduction",
    "4b": "Schedule 1-A",
    "5": "Taxable income",
    "6": "Tax",
    "7": "Credits",
    "8": "After credits",
    "10": "Other taxes",
    "11": "Total tax",
    "12": "Withholding and excess SS",
    "13": "Estimated payments",
    "14": "Earned income credit",
    "15": "Refundable credits",
  }),
);

export function form1040Candidates(amendLine: string, taxYear: number): readonly string[] {
  const lines = form1040LineLabels(taxYear);
  const map: Record<string, readonly string[]> = {
    "1": taxYear >= 2025 ? ["11a", "11"] : ["11"],
    "2": taxYear >= 2025 ? ["12e", "12"] : ["12"],
    "3": ["15", "12e", "12"],
    "4a": [lines.qbi, "13"],
    "4b": [lines.scheduleOneA],
    "5": ["15"],
    "6": ["16"],
    "7": ["20", "19"],
    "8": [lines.totalTax, "16"],
    "10": ["23"],
    "11": [lines.totalTax],
    "12": ["25d"],
    "13": ["26"],
    "14": ["27a", lines.otherPayments, "33"],
    "15": [lines.otherPayments, "33"],
  };
  return map[amendLine] ?? [];
}

export function AmendReport({
  report,
  exportingTarget,
  exportError,
  onDownloadPdf,
  canInspectPrior,
  onInspectPrior,
  onInspectCorrected,
}: {
  report: AmendmentReport;
  exportingTarget: string | null;
  exportError: string | null;
  onDownloadPdf: (stateCode?: string) => void;
  canInspectPrior: boolean;
  onInspectPrior: (amendLine: string, trigger: HTMLElement) => boolean;
  onInspectCorrected: (amendLine: string, trigger: HTMLElement) => boolean;
}) {
  const hasCurrentYearSchedules = hasOfficialAcroFormTemplates(report.taxYear);
  const hasChangedStatePackets = report.states.some((s) => s.changed && s.settlement !== null);
  const isExporting = exportingTarget !== null;
  const isExportingFederal = exportingTarget === "federal";
  const lineLabel = (line: string) => {
    if (line === "4b" && !hasSchedule1ADeductions(report.taxYear)) return `Schedule 1-A (N/A for ${report.taxYear})`;
    return LINE_LABELS.get(line);
  };
  return (
    <section className="amend-report" aria-label="Amendment draft">
      <div className="amend-report-body">
        <div className="amend-report-header">
          <h3>Federal draft · {report.taxYear}</h3>
          <div className="amend-summary-figures">
            <span className="amend-figure">
              Additional amount due: <strong>{formatCents(report.settlement["20"] ?? 0)}</strong>
            </span>
            <span className="amend-figure amend-figure-refund">
              Additional refund: <strong>{formatCents(report.settlement["22"] ?? 0)}</strong>
            </span>
          </div>
        </div>
        <div className="amend-table-wrap">
          <table className="amend-table">
            <thead>
              <tr>
                <th scope="col">Line</th>
                <th scope="col">A · Prior</th>
                <th scope="col">B · Change</th>
                <th scope="col">C · Corrected</th>
              </tr>
            </thead>
            <tbody>
              {report.rows.map((r) => (
                <tr key={r.line} data-amend-line={r.line}>
                  <th scope="row">
                    {r.line} {lineLabel(r.line)}
                  </th>
                  <td>
                    {canInspectPrior ? (
                      <button
                        type="button"
                        className="link-button"
                        aria-label={`Inspect prior Form 1040-X line ${r.line}`}
                        onClick={(event) => {
                          onInspectPrior(r.line, event.currentTarget);
                        }}
                      >
                        {formatCents(r.originalCents)}
                      </button>
                    ) : (
                      formatCents(r.originalCents)
                    )}
                  </td>
                  <td>{formatCents(r.changeCents)}</td>
                  <td>
                    <button
                      type="button"
                      className="link-button"
                      aria-label={`Inspect corrected Form 1040-X line ${r.line}`}
                      onClick={(event) => {
                        onInspectCorrected(r.line, event.currentTarget);
                      }}
                    >
                      {formatCents(r.correctedCents)}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="amend-part-ii">Part II · {report.explanation}</p>
        {report.states.map((s) => {
          const targetForm = stateAmendmentFormName(s.code, s.residency);
          const canDownloadState = s.changed && s.settlement !== null;
          return (
            <div className="amend-state-block" key={s.code}>
              <div className="amend-state-header">
                <h4>
                  {s.code} · {targetForm} {s.changed ? "(Changed)" : "(No state change)"}
                </h4>
                {canDownloadState && (
                  <Button
                    variant="secondary"
                    disabled={isExporting}
                    data-testid={`download-state-amendment-${s.code.toLowerCase()}`}
                    onClick={() => onDownloadPdf(s.code)}
                  >
                    <DownloadIcon size={15} />
                    <span>
                      {exportingTarget === s.code ? `Generating ${s.code} amendment packet…` : `Download ${s.code} amendment packet`}
                    </span>
                  </Button>
                )}
              </div>
              {s.settlement === null ? (
                <p className="amend-state-note">Manual comparison required</p>
              ) : (
                <>
                  <p className="amend-state-note">
                    Additional amount due: {formatCents(s.settlement.additionalOwedCents)} · Additional refund:{" "}
                    {formatCents(s.settlement.additionalRefundCents)} · Change in net refund: {formatCents(s.netChangeCents ?? 0)}
                  </p>
                  {s.changed && s.rows.length > 0 && (
                    <div className="amend-table-wrap">
                      <table className="amend-table">
                        <thead>
                          <tr>
                            <th scope="col">Line</th>
                            <th scope="col">A · Prior</th>
                            <th scope="col">B · Change</th>
                            <th scope="col">C · Corrected</th>
                          </tr>
                        </thead>
                        <tbody>
                          {s.rows.map((row) => (
                            <tr key={`${s.code}-${row.line}-${row.label}`}>
                              <th scope="row">
                                {row.line} {row.label}
                              </th>
                              <td>{formatCents(row.originalCents)}</td>
                              <td>{formatCents(row.changeCents)}</td>
                              <td>{formatCents(row.correctedCents)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              )}
            </div>
          );
        })}
        {report.states.length > 0 && (
          <p className="amend-state-note">
            {hasChangedStatePackets
              ? "Download each changed state amendment packet above, review the attached checklist and state instructions, and file each state amendment separately from your federal Form 1040-X."
              : "State amendments are filed separately using each state's amended return form and instructions."}
          </p>
        )}
        {report.warnings.map((w) => (
          <p className="amend-warning-item" key={w}>
            {w}
          </p>
        ))}
      </div>
      <div className="amend-footer">
        <div className="amend-footer-actions">
          <div className="amend-footer-row">
            <Button variant="primary" disabled={isExporting} data-testid="download-1040x-pdf" onClick={() => onDownloadPdf()}>
              <DownloadIcon size={16} />
              <span>
                {hasCurrentYearSchedules
                  ? isExportingFederal
                    ? "Generating Form 1040-X amendment packet…"
                    : "Download Form 1040-X amendment packet"
                  : isExportingFederal
                    ? "Generating Form 1040-X draft packet…"
                    : "Download Form 1040-X draft packet"}
              </span>
            </Button>
            <p className="amend-footer-guidance">
              {hasCurrentYearSchedules
                ? "Packet stays local to your session and includes Form 1040-X, corrected Form 1040, changed schedules in IRS attachment order, and a pre-filing checklist (remove checklist before mailing). Complete personal details, sign, and mail to the IRS. Download changed state packets above to file separately. TaxHarness does not submit returns."
                : `Draft packet stays local to your session using the continuous-use Form 1040-X template and pre-filing checklist (remove checklist before mailing). Attach your separately prepared ${report.taxYear} corrected Form 1040 and changed schedules, complete personal details, sign, and mail to the IRS. TaxHarness does not submit returns.`}
            </p>
          </div>
          {exportError && (
            <p className="amend-alert" role="alert" data-testid="amend-export-error">
              {exportError}
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
