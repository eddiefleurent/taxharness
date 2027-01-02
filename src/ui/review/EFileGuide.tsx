import { memo, useContext, useEffect, useMemo, useReducer, useState } from "react";
import { buildFilingPlan, describeTxfCoverage, type FilingPlan } from "../../export/filing-plan/filing-plan.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import { type FilingReadiness, form1040LineLabels, form1040NetBalanceCents } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { DownloadIcon } from "../components/icons.js";
import { Button, Tabs } from "../components/primitives.js";
import { apiFetch, formatExportErrorWithReadiness, isTemplateOutageOnlyReadiness, triggerBlobDownload } from "../shared/api.js";
import { isAbortError, useRequestGuard } from "../shared/async-guard.js";
import { ExportScope, scopedExportPath } from "../shared/export-scope.js";
import { formSteps, guideStates, stateStep, txfManualSteps } from "../shared/return-guide.js";
import { INITIAL_TXF_PHASE, reduceTxfPhase } from "../shared/state-machines.js";
import { buildPaths, CashAppSteps, Figure, FreeTaxUsaSteps, formatFormList, type GuidePath, TXF_EXPORT_ERRORS } from "./EFileGuideSteps.js";
import { ExternalSummaryCard } from "./ExternalSummaryCard.js";
import { FilingOptions } from "./FilingOptions.js";
import { FilingPlanCards } from "./FilingPlanCards.js";
import type { RunnerProviderId } from "./filing-runner.js";
import { VouchersCard } from "./VouchersCard.js";

interface GuideInput {
  input: TaxReturnInputDraft;
  result: TaxCalculationResult;
  plan?: FilingPlan;
  provider?: RunnerProviderId;
  onProviderChange?: (provider: RunnerProviderId) => void;
  readiness?: FilingReadiness | null;
  onServerReadiness?: (readiness: FilingReadiness, submittedInput?: TaxReturnInputDraft, epoch?: number) => void;
  serverReadinessEpoch?: number;
}

export const EFileGuide = memo(function EFileGuide({
  input,
  result,
  plan: providedPlan,
  provider = "freetaxusa",
  onProviderChange,
  readiness,
  onServerReadiness,
  serverReadinessEpoch,
}: GuideInput) {
  const [picked, setPicked] = useState<{ path: GuidePath; provider: RunnerProviderId } | null>(null);
  const path = picked?.provider === provider ? picked.path : provider === "cashapp" ? "cashapp" : "freetaxusa";
  const plan = useMemo(() => providedPlan ?? buildFilingPlan(input, result), [providedPlan, input, result]);
  const paths = useMemo(() => buildPaths(plan), [plan]);
  const [txfPhase, dispatchTxf] = useReducer(reduceTxfPhase, INITIAL_TXF_PHASE);
  const txfGuard = useRequestGuard();
  const f = result.federal;
  const capitalGainLine = form1040LineLabels(f.taxYear).capitalGain;
  const federalBalanceCents = form1040NetBalanceCents(f);
  const extra = useMemo(() => formSteps(input, result), [input, result]);
  const txfCoverage = useMemo(() => describeTxfCoverage(input, result), [input, result]);
  const txfManual = useMemo(() => txfManualSteps(input, result, txfCoverage), [input, result, txfCoverage]);
  const txfFormList = useMemo(() => formatFormList(txfCoverage.formLabels), [txfCoverage.formLabels]);
  const stateRows = useMemo(() => guideStates(input, result), [input, result]);
  const states = useMemo(() => stateRows.map((row) => stateStep(row, stateRows.length > 1)), [stateRows]);
  const stateCodes = useMemo(() => stateRows.map((row) => row.code).join(", "), [stateRows]);

  useEffect(() => {
    void input;
    txfGuard.cancel();
    dispatchTxf({ type: "reset" });
  }, [input, txfGuard]);

  function selectPath(next: GuidePath) {
    const nextProvider = next === "desktop" || !onProviderChange ? provider : next;
    setPicked({ path: next, provider: nextProvider });
    if (nextProvider !== provider) onProviderChange?.(nextProvider);
  }

  const exportScope = useContext(ExportScope);
  const busy = txfPhase.kind === "exporting";
  const blocked = readiness?.status === "draft";
  const primaryBlocker = blocked ? (readiness.reasons[0]?.message ?? "Resolve blocking items in 2. Review before exporting.") : null;
  const message =
    txfPhase.kind === "done"
      ? { text: txfPhase.message, error: false }
      : txfPhase.kind === "error"
        ? { text: txfPhase.message, error: true }
        : null;

  async function downloadTxf() {
    if (blocked || txfGuard.inFlight()) return;
    const { gen, signal } = txfGuard.start();
    dispatchTxf({ type: "start", gen });
    try {
      const response = await apiFetch(await scopedExportPath("/api/export/txf", exportScope), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
        signal,
      });
      if (!txfGuard.isCurrent(gen)) return;
      if (!response.ok) {
        const outcome = await formatExportErrorWithReadiness(
          response,
          TXF_EXPORT_ERRORS,
          `TXF export failed (HTTP ${response.status}).`,
          true,
        );
        if (!txfGuard.isCurrent(gen)) return;
        if (outcome.readiness && !isTemplateOutageOnlyReadiness(outcome.readiness))
          onServerReadiness?.(outcome.readiness, input, serverReadinessEpoch);
        throw new Error(outcome.error);
      }
      const blob = await response.blob();
      if (!txfGuard.isCurrent(gen)) return;
      triggerBlobDownload(blob, `taxharness-${input.taxYear}.txf`);
      dispatchTxf({ type: "succeeded", gen, message: `Downloaded taxharness-${input.taxYear}.txf` });
    } catch (error) {
      if (isAbortError(error) || !txfGuard.isCurrent(gen)) {
        dispatchTxf({ type: "aborted", gen });
        return;
      }
      dispatchTxf({ type: "failed", gen, message: error instanceof Error ? error.message : "TXF export failed." });
    } finally {
      txfGuard.finish(gen);
    }
  }

  return (
    <section className="efile-guide" aria-labelledby="efile-guide-title">
      <div className="efile-head">
        <div>
          <p className="section-kicker">Independent filing guide</p>
          <h2 id="efile-guide-title">Compare your numbers before filing</h2>
        </div>
        <span className="badge badge-success">TaxHarness does not submit returns</span>
      </div>

      <FilingOptions />
      <Tabs
        idPrefix="efile"
        label="Filing path"
        activeId={path}
        onSelect={selectPath}
        listClassName="efile-tabs"
        panelClassName="efile-panel"
        between={
          <section className="efile-figures" aria-label="TaxHarness totals">
            <Figure label="W-2 wages" cents={f.wagesCents} />
            <Figure label="Taxable interest" cents={f.taxableInterestCents} />
            <Figure label="Tax-exempt interest" cents={f.taxExemptInterestCents} />
            <Figure label="Ordinary dividends" cents={f.ordinaryDividendsCents} />
            <Figure label="Qualified dividends" cents={f.qualifiedDividendsCents} />
            <Figure label="Capital gain distributions" cents={f.scheduleD.capitalGainDistributionsCents} />
            <Figure label="Short-term net" cents={f.scheduleD.netShortTermGainLossCents} />
            <Figure label="Long-term net" cents={f.scheduleD.netLongTermGainLossCents} />
            <Figure label={`Form 1040 line ${capitalGainLine}`} cents={f.scheduleD.allowableCapitalGainLossCents} />
            <Figure label="Federal withholding" cents={f.totalWithheldCents} />
            <Figure label="AGI" cents={f.agiCents} />
            <Figure label="Taxable income" cents={f.taxableIncomeCents} />
            <Figure label="Federal total tax" cents={f.totalTaxCents} />
            <Figure
              label={federalBalanceCents < 0 ? "Federal amount owed" : federalBalanceCents > 0 ? "Federal refund" : "Federal balance"}
              cents={Math.abs(federalBalanceCents)}
            />
          </section>
        }
        items={paths.map((item) => ({
          id: item.id,
          label: (
            <>
              {item.label} <span className="tab-count">({item.price})</span>
            </>
          ),
          panel:
            item.id === "freetaxusa" ? (
              <FreeTaxUsaSteps result={result} extra={extra} states={states} active={path === "freetaxusa"} />
            ) : item.id === "cashapp" ? (
              <CashAppSteps result={result} extra={extra} states={states} active={path === "cashapp"} />
            ) : (
              <div className="efile-desktop">
                <p data-testid="txf-coverage-intro">
                  {txfCoverage.hasRecords
                    ? `Check whether your software or preparer accepts TXF for this tax year. For this return, the file carries ${txfFormList}.`
                    : "Check whether your software or preparer accepts TXF for this tax year. This return currently has no TXF-exportable records."}
                </p>
                <ol className="efile-steps">
                  <li>
                    <strong>Download the .txf.</strong> Keep this file private. It contains financial information.
                  </li>
                  <li>
                    <strong>Import the file.</strong> Follow your software’s TXF instructions. Check for duplicates before importing again.
                  </li>
                  <li data-testid="txf-review-step">
                    <strong>Review the imported forms.</strong>{" "}
                    {txfCoverage.hasRecords
                      ? `Confirm ${txfFormList} totals against the transfer sheet above.`
                      : "No TXF records are included for this return; enter your figures from the transfer sheet above."}
                  </li>
                  {txfManual.length > 0 && (
                    <li data-step={path === "desktop" ? "manual-forms" : undefined} data-testid="txf-manual-step">
                      <strong>Enter what TXF does not carry.</strong> Add these by hand: {txfManual.map((step) => step.title).join("; ")}.
                      {txfManual.map((step) => (
                        <div key={step.key} data-testid={`txf-manual-detail-${step.key}`}>
                          <strong>{step.title}.</strong> {step.body}
                        </div>
                      ))}
                    </li>
                  )}
                  {stateRows.length > 0 ? (
                    <li>
                      <strong>State filing.</strong> Import or copy the {stateCodes} lines from the transfer sheet:{" "}
                      {stateRows.map((row) => row.label).join("; ")}.
                    </li>
                  ) : (
                    <li>
                      <strong>State filing.</strong> No state return is selected. Choose a state above if you owe one.
                    </li>
                  )}
                </ol>
                <div className="efile-download">
                  <Button
                    variant="primary"
                    data-testid="txf-download"
                    disabled={busy || blocked}
                    title={primaryBlocker ?? undefined}
                    onClick={() => void downloadTxf()}
                  >
                    <DownloadIcon />
                    {busy ? "Preparing…" : blocked ? `Export ${input.taxYear} .txf blocked` : `Download ${input.taxYear} .txf`}
                  </Button>
                  {blocked && primaryBlocker ? (
                    <span className="efile-note" data-testid="txf-blocked-reason" role="status">
                      {primaryBlocker}
                    </span>
                  ) : (
                    <span className="efile-note">Check TXF support in your edition before importing.</span>
                  )}
                </div>
                {message && (
                  <p
                    className={`efile-message${message.error ? " is-error" : ""}`}
                    data-testid="txf-message"
                    role={message.error ? "alert" : "status"}
                  >
                    {message.text}
                  </p>
                )}
              </div>
            ),
        }))}
      />

      <ExternalSummaryCard plan={plan} provider={provider} federal={f} />

      <FilingPlanCards input={input} result={result} plan={plan} />

      <VouchersCard
        input={input}
        result={result}
        readiness={readiness}
        onServerReadiness={onServerReadiness}
        serverReadinessEpoch={serverReadinessEpoch}
      />

      <p className="efile-note">
        TaxHarness does not e-file. Check every number against your documents. If totals differ, resolve the difference before signing with
        your provider.
      </p>
    </section>
  );
});
