import { useContext, useId, useState } from "react";
import { hasOfficialAcroFormTemplates } from "../../export/acroform-years.js";
import { parseReturnJson } from "../../security/json-guard.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import { type AmendmentReport, amendmentInputs, calculateAmendment, statesMissingPaymentHistory } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { GlassboxInspectionDrawer } from "../components/GlassboxInspectionDrawer.js";
import { ShieldIcon } from "../components/icons.js";
import { Badge, Button } from "../components/primitives.js";
import { type Form1040XExportRequest, requestForm1040XPdfExport, triggerBlobDownload } from "../shared/api.js";
import { useRequestGuard } from "../shared/async-guard.js";
import { calculateReturnAsync } from "../shared/cold-load.js";
import { ExportScope } from "../shared/export-scope.js";
import { useGlassboxInspection } from "../shared/use-glassbox-inspection.js";
import { AmendBaseline } from "./AmendBaseline.js";
import { AmendReport, form1040Candidates } from "./AmendReport.js";
import { AmendStatePayments, evaluateStatePaymentDraft, parseDollarAmountToCents, type StatePaymentDrafts } from "./AmendStatePayments.js";
import { FiledOwner, FiledPicker } from "./FiledPicker.js";
import type { FiledArchive } from "./filed-archive.js";
import { type AmendmentDraft, centsToDollarText, useAmendmentHandoff } from "./second-opinion-amend-bridge.js";
import "./amend-panel.css";

function parseDollarsToCents(raw: string) {
  const cents = parseDollarAmountToCents(raw);
  if (cents === null) throw new Error("Invalid amount");
  return cents;
}

type InspectLineFn = (form: string, line: string, trigger: HTMLElement) => boolean;

function inspectCandidates(inspect: InspectLineFn, lines: readonly string[], trigger: HTMLElement): boolean {
  for (const line of lines) {
    if (inspect("Form 1040", line, trigger)) return true;
  }
  return false;
}

interface AmendPanelProps {
  input: TaxReturnInput;
  result: TaxCalculationResult;
  onInspectFormLine?: InspectLineFn | undefined;
  onJump?: ((anchor: string) => void) | undefined;
  initialAmendmentDraft?: AmendmentDraft | undefined;
}

export function AmendPanel({ input, result, onInspectFormLine, onJump, initialAmendmentDraft }: AmendPanelProps) {
  const owner = useContext(FiledOwner);
  const handed = useAmendmentHandoff();
  const draft = initialAmendmentDraft ?? (handed?.taxYear === input.taxYear ? handed : undefined);
  return (
    <Comparison
      key={JSON.stringify([owner, input.taxYear, draft?.id ?? 0])}
      draft={draft}
      owner={owner}
      input={input}
      result={result}
      onInspectFormLine={onInspectFormLine}
      onJump={onJump}
    />
  );
}

interface CalculatedAmendmentView {
  result: TaxCalculationResult;
  report: AmendmentReport;
  exportRequest: Form1040XExportRequest;
  baseline: TaxReturnInput;
  priorResult: TaxCalculationResult | null;
}

function Comparison({
  owner,
  input,
  result,
  onInspectFormLine,
  onJump,
  draft,
}: {
  draft?: AmendmentDraft | undefined;
  owner: string;
  input: TaxReturnInput;
  result: TaxCalculationResult;
  onInspectFormLine?: InspectLineFn | undefined;
  onJump?: ((anchor: string) => void) | undefined;
}) {
  const headingId = useId();
  const [archive, setArchive] = useState<FiledArchive | null>(null);
  const [showLatest, setShowLatest] = useState(false);
  const guard = useRequestGuard();
  const exportScope = useContext(ExportScope);
  const exportGuard = useRequestGuard();
  const [view, setView] = useState<CalculatedAmendmentView | null>(null);
  const [confirmed, setConfirmed] = useState<TaxCalculationResult | null>(null);
  const [error, setError] = useState(false);
  const [exportingTarget, setExportingTarget] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [stateDrafts, setStateDrafts] = useState<StatePaymentDrafts>({});
  const [missingStates, setMissingStates] = useState<string[]>([]);

  const noopJump = onJump ?? (() => undefined);
  const priorGlassbox = useGlassboxInspection({ taxInput: view?.baseline ?? input, result: view?.priorResult ?? null, onJump: noopJump });
  const correctedGlassbox = useGlassboxInspection({ taxInput: input, result, onJump: noopJump });

  function reset() {
    setMissingStates([]);
    discardDraft();
  }

  function discardDraft() {
    guard.cancel();
    exportGuard.cancel();
    priorGlassbox.closeInspection();
    correctedGlassbox.closeInspection();
    setConfirmed(null);
    setView(null);
    setError(false);
    setExportingTarget(null);
    setExportError(null);
  }

  async function compare(form: HTMLFormElement) {
    if (confirmed !== result) return;
    const { gen } = guard.start();
    exportGuard.cancel();
    setView(null);
    setError(false);
    setMissingStates([]);
    setExportingTarget(null);
    setExportError(null);
    try {
      const d = new FormData(form);
      const adjusted = d.get("adjusted") === "yes";
      const latestRaw = String(d.get("latest") ?? "").trim();
      const stateCodes = (result.stateReturns?.length ? result.stateReturns : [result.state])
        .filter((s) => s.status === "calculated" && s.code !== "none")
        .map((s) => s.code);
      const statePayments: Record<string, { paidCents: number; overpaymentCents: number }> = {};
      const submittedDrafts: StatePaymentDrafts = {};
      let hasInvalidStatePayment = false;
      for (const code of stateCodes) {
        const paidRaw = String(d.get(`state_paid_${code}`) ?? "").trim();
        const overRaw = String(d.get(`state_overpayment_${code}`) ?? "").trim();
        submittedDrafts[code] = { paid: paidRaw, overpayment: overRaw };
        const evaluation = evaluateStatePaymentDraft(code, paidRaw, overRaw);
        if (evaluation.status === "invalid" || evaluation.status === "incomplete") {
          hasInvalidStatePayment = true;
        } else if (evaluation.status === "valid") {
          statePayments[code] = { paidCents: evaluation.paidCents, overpaymentCents: evaluation.overpaymentCents };
        }
      }
      if (hasInvalidStatePayment) {
        setStateDrafts((prev) => ({ ...prev, ...submittedDrafts }));
        setError(true);
        return;
      }
      const raw: Record<string, unknown> = {
        original: archive?.body.input ?? parseReturnJson(String(d.get("original") ?? "")),
        previouslyAdjusted: adjusted,
        ...(adjusted && { adjusted: parseReturnJson(latestRaw) }),
        paidCents: parseDollarsToCents(String(d.get("paid") ?? "")),
        overpaymentCents: parseDollarsToCents(String(d.get("overpayment") ?? "")),
        ...(Object.keys(statePayments).length > 0 && { statePayments }),
        reason: d.get("reason"),
        confirmed: true,
      };
      if (!adjusted && latestRaw) throw new Error("Check adjustment history.");
      const { baseline } = amendmentInputs(input, raw);
      const frozen = adjusted ? undefined : archive?.body.values;
      const prior = frozen ? result : await calculateReturnAsync(baseline);
      if (!guard.isCurrent(gen)) return;
      const report = calculateAmendment(input, raw, (i) => (i === input ? result : prior), frozen);
      const missing = statesMissingPaymentHistory(report, statePayments);
      if (missing.length > 0) {
        setStateDrafts((prev) => ({ ...prev, ...submittedDrafts }));
        setMissingStates(missing);
        setError(true);
        return;
      }
      const exportRequest: Form1040XExportRequest = { input, amendment: raw, ...(frozen ? { filedValues: frozen } : {}) };
      setView({ result, report, exportRequest, baseline, priorResult: frozen ? null : prior });
    } catch {
      if (guard.isCurrent(gen)) setError(true);
    } finally {
      guard.finish(gen);
    }
  }

  async function downloadPdf(stateCode?: string) {
    if (!view || view.result !== result) return;
    const { gen, signal } = exportGuard.start();
    setExportingTarget(stateCode ?? "federal");
    setExportError(null);
    try {
      const outcome = await requestForm1040XPdfExport(view.exportRequest, signal, stateCode, exportScope);
      if (!exportGuard.isCurrent(gen)) return;
      if (!outcome.ok) {
        setExportError(outcome.error);
        return;
      }
      triggerBlobDownload(outcome.blob, outcome.filename);
    } catch (err) {
      if (!exportGuard.isCurrent(gen)) return;
      if (err instanceof DOMException && err.name === "AbortError") return;
      setExportError(
        stateCode
          ? `Could not reach the local server to generate the ${stateCode} amendment packet. Try again.`
          : "Could not reach the local server to generate the Form 1040-X amendment packet. Try again.",
      );
    } finally {
      if (exportGuard.isCurrent(gen)) setExportingTarget(null);
      exportGuard.finish(gen);
    }
  }

  function handleInspectPrior(amendLine: string, trigger: HTMLElement): boolean {
    if (!view?.priorResult) return false;
    correctedGlassbox.closeInspection();
    return inspectCandidates(priorGlassbox.inspectFormLine, form1040Candidates(amendLine, view.report.taxYear), trigger);
  }

  function handleInspectCorrected(amendLine: string, trigger: HTMLElement): boolean {
    if (!view) return false;
    priorGlassbox.closeInspection();
    const candidates = form1040Candidates(amendLine, view.report.taxYear);
    if (onInspectFormLine && inspectCandidates(onInspectFormLine, candidates, trigger)) return true;
    return inspectCandidates(correctedGlassbox.inspectFormLine, candidates, trigger);
  }

  const activeGlassbox = priorGlassbox.activeTrace ? priorGlassbox : correctedGlassbox.activeTrace ? correctedGlassbox : null;
  const hasCurrentYearSchedules = hasOfficialAcroFormTemplates(input.taxYear);
  const activeStates = (result.stateReturns?.length ? result.stateReturns : [result.state]).filter(
    (s) => s.status === "calculated" && s.code !== "none",
  );

  return (
    <section className="card amend-panel" data-testid="amend-panel" aria-labelledby={headingId}>
      <header className="amend-header">
        <h2 id={headingId}>Amend a {input.taxYear} return · Form 1040-X</h2>
        <Badge tone="neutral" className="amend-session-badge">
          <ShieldIcon size={13} />
          <span>Local session</span>
        </Badge>
      </header>
      <div className="amend-setup">
        <p className="amend-intro">
          This workspace is the corrected return. Select a filed archive or paste verified TaxHarness input JSON for the same filer, year,
          status, and rounding mode. Calculation stays local.{" "}
          {!hasCurrentYearSchedules &&
            `Form 1040-X PDF export for ${input.taxYear} uses the continuous-use IRS template; attach separately prepared ${input.taxYear} schedules before mailing.`}
        </p>
        {draft && <AmendBaseline draft={draft} />}
        <FiledPicker
          owner={owner}
          input={input}
          selected={archive}
          choose={(data) => {
            reset();
            setArchive(data);
          }}
        />
        <form
          className="amend-form"
          onSubmit={(event) => {
            event.preventDefault();
            void compare(event.currentTarget);
          }}
        >
          {!archive && (
            <label className="amend-field">
              As originally filed (TaxHarness return JSON)
              <textarea name="original" required maxLength={1000000} defaultValue={draft?.originalInputJson ?? ""} onChange={reset} />
            </label>
          )}
          <div className="amend-inputs-grid">
            <label className="amend-field">
              Previously amended or IRS-adjusted?
              <select
                name="adjusted"
                required
                defaultValue=""
                onChange={(event) => {
                  setShowLatest(event.currentTarget.value === "yes");
                  reset();
                }}
              >
                <option value="">Choose</option>
                <option value="no">No</option>
                <option value="yes">Yes</option>
              </select>
            </label>
            <label className="amend-field">
              Line 16 · Tax actually paid ($)
              <input
                className="amend-money-input"
                name="paid"
                required
                inputMode="decimal"
                placeholder="0.00"
                defaultValue={draft?.paidCents === undefined ? "" : centsToDollarText(draft.paidCents)}
                onChange={reset}
              />
            </label>
            <label className="amend-field">
              Line 18 · Full prior overpayment ($)
              <input
                className="amend-money-input"
                name="overpayment"
                required
                inputMode="decimal"
                placeholder="0.00"
                defaultValue={draft?.overpaymentCents === undefined ? "" : centsToDollarText(draft.overpaymentCents)}
                onChange={reset}
              />
            </label>
            <label className="amend-field">
              Correction category
              <select name="reason" required defaultValue={draft?.reason ?? ""} onChange={reset}>
                <option value="">Choose</option>
                {["income", "deductions", "credits", "payments", "other"].map((reason) => (
                  <option key={reason} value={reason}>
                    {reason}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {showLatest && (
            <label className="amend-field">
              Latest adjusted return JSON (replaces the filed baseline and is recalculated)
              <textarea name="latest" required maxLength={1000000} onChange={reset} />
            </label>
          )}
          <AmendStatePayments
            stateCodes={activeStates.map((s) => s.code)}
            values={stateDrafts}
            requiredCodes={missingStates}
            onValueChange={(code, field, value) => {
              setStateDrafts((prev) => ({
                ...prev,
                [code]: {
                  paid: field === "paid" ? value : (prev[code]?.paid ?? ""),
                  overpayment: field === "overpayment" ? value : (prev[code]?.overpayment ?? ""),
                },
              }));
              discardDraft();
            }}
          />
          <label className="amend-confirm">
            <input
              type="checkbox"
              checked={confirmed === result}
              onChange={(e) => {
                reset();
                if (e.currentTarget.checked) setConfirmed(result);
              }}
            />
            <span>I verified these inputs, adjustment history, payments, and prior overpayment against the filed records.</span>
          </label>
          <div className="amend-submit-row">
            <Button type="submit" variant="secondary" disabled={confirmed !== result}>
              Calculate draft amendment
            </Button>
          </div>
        </form>
        {error && (
          <p className="amend-alert" role="alert">
            Check the original and adjusted inputs, settings, and amounts. Only matching {input.taxYear} returns are supported.
          </p>
        )}
      </div>
      {view?.result === result && (
        <AmendReport
          report={view.report}
          exportingTarget={exportingTarget}
          exportError={exportError}
          onDownloadPdf={(stateCode) => void downloadPdf(stateCode)}
          canInspectPrior={Boolean(view.priorResult)}
          onInspectPrior={handleInspectPrior}
          onInspectCorrected={handleInspectCorrected}
        />
      )}
      {activeGlassbox?.activeTrace && (
        <GlassboxInspectionDrawer
          trace={activeGlassbox.activeTrace}
          allTraces={activeGlassbox.allTraces}
          fallbackEditor={activeGlassbox.activeFallbackEditor}
          onClose={activeGlassbox.closeInspection}
          onSelectTrace={activeGlassbox.navigateToTrace}
          onEdit={activeGlassbox.editFromInspection}
        />
      )}
    </section>
  );
}
