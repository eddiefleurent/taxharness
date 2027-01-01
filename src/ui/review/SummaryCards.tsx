import { useEffect, useRef } from "react";
import { formatUsd } from "../../tax/core/money.js";
import { form1040DeductionLines, form1040Line38PenaltyCents, form1040LineLabels, form1040NetBalanceCents } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { summarizeMultiStateReturns } from "../../tax/states/client.js";
import { Badge, useLiveAnnouncer } from "../components/primitives.js";
import { stateCaveats } from "../shared/state-caveats.js";

type SummaryInspectHandler = (form: string, line: string, trigger: HTMLElement, editor?: string) => boolean;

function InspectLink({ onClick, ariaLabel }: { onClick: (trigger: HTMLElement) => void; ariaLabel: string }) {
  return (
    <button type="button" className="summary-inspect-btn" aria-label={ariaLabel} onClick={(event) => onClick(event.currentTarget)}>
      Inspect
    </button>
  );
}

function effectiveRate(taxCents: number, agiCents: number): string {
  if (agiCents <= 0) return "—";
  return `${((taxCents / agiCents) * 100).toFixed(1)}% of AGI`;
}

export function balanceDeltaLabel(currentCents: number, previousCents: number): { text: string; tone: "good" | "danger" } | null {
  const delta = currentCents - previousCents;
  if (Math.abs(delta) < 100) return null;
  const magnitude = formatUsd(Math.abs(delta));
  const direction =
    currentCents < 0 && previousCents <= 0
      ? delta > 0
        ? "less owed"
        : "more owed"
      : currentCents >= 0 && previousCents >= 0
        ? delta > 0
          ? "more refunded"
          : "less refunded"
        : delta > 0
          ? "better balance"
          : "worse balance";
  return { text: `${magnitude} ${direction} vs. last edit`, tone: delta > 0 ? "good" : "danger" };
}

function Balance({
  label,
  cents,
  line,
  testId,
  previousCents,
  deltaTestId,
  onInspect,
}: {
  label: string;
  cents: number;
  line: string;
  testId?: string;
  previousCents?: number;
  deltaTestId?: string;
  onInspect?: ((trigger: HTMLElement) => void) | undefined;
}) {
  const delta = previousCents === undefined ? null : balanceDeltaLabel(cents, previousCents);
  const refund = cents >= 0;
  return (
    <div className={`card summary-card ${refund ? "is-refund" : "is-owed"}`} data-testid={testId}>
      <div className="summary-card-head">
        <div className="label">
          {label} {refund ? "Refund" : "Owed"}
        </div>
        {delta && (
          <Badge tone={delta.tone === "good" ? "success" : "danger"} className="summary-delta" data-testid={deltaTestId}>
            {delta.text}
          </Badge>
        )}
      </div>
      <div className={`value ${refund ? "good" : "danger"}`}>{formatUsd(Math.abs(cents))}</div>
      <div className="meta summary-card-meta-row">
        <span>{line}</span>
        {onInspect && <InspectLink onClick={onInspect} ariaLabel={`Inspect ${label} ${refund ? "Refund" : "Owed"} (${line})`} />}
      </div>
    </div>
  );
}

function StateCard({
  state,
  previousCents,
  onInspect,
}: {
  state: TaxCalculationResult["state"];
  previousCents?: number;
  onInspect?: SummaryInspectHandler | undefined;
}) {
  if (state.status === "calculated") {
    const stateForm = state.formName ?? `${state.code} return`;
    const stateLine = state.refundCents >= state.amountOwedCents ? "refund" : "owed";
    return (
      <Balance
        label={state.formName ?? state.name}
        cents={state.refundCents - state.amountOwedCents}
        previousCents={previousCents}
        deltaTestId="state-delta"
        line={`${state.code} tax ${formatUsd(state.totalTaxCents)}`}
        onInspect={onInspect ? (trigger) => onInspect(stateForm, stateLine, trigger) : undefined}
      />
    );
  }
  if (state.status === "no_income_tax") {
    const hasWarnings = state.warnings.length > 0;
    return (
      <div className="card summary-card" data-testid="state-card">
        <div className="label">{state.name} — No General State Income Tax</div>
        <div className="value">{hasWarnings ? "Review" : formatUsd(0)}</div>
        <div className="meta">{hasWarnings ? "See the filing warning above" : "No state return to file"}</div>
      </div>
    );
  }
  return (
    <div className="card summary-card" data-testid="state-card">
      <div className="label">{state.name} — State Engine Coming Soon (Federal 1040 Ready)</div>
      <div className="value">—</div>
      <div className="meta">State return not calculated yet</div>
    </div>
  );
}

function compatiblePreviousStateBalance(
  result: TaxCalculationResult,
  previousResult: TaxCalculationResult | null | undefined,
): number | undefined {
  if (!previousResult || previousResult.federal.taxYear !== result.federal.taxYear) return undefined;
  const currentReturns = result.stateReturns;
  const previousReturns = previousResult.stateReturns;
  const currentMulti = Boolean(currentReturns?.length);
  const previousMulti = Boolean(previousReturns?.length);
  if (currentMulti !== previousMulti) return undefined;
  if (currentReturns?.length && previousReturns?.length) {
    if (currentReturns.length !== previousReturns.length) return undefined;
    const currentCodes = currentReturns.map((row) => row.code).sort();
    const previousCodes = previousReturns.map((row) => row.code).sort();
    if (currentCodes.some((code, index) => code !== previousCodes[index])) return undefined;
    return summarizeMultiStateReturns(previousReturns).netBalanceCents;
  }
  if (
    result.state.status === "calculated" &&
    previousResult.state.status === "calculated" &&
    result.state.code === previousResult.state.code
  ) {
    return previousResult.state.refundCents - previousResult.state.amountOwedCents;
  }
  return undefined;
}

function balanceSummaryText(label: string, cents: number): string {
  return `${label} ${cents >= 0 ? "refund" : "owed"} ${formatUsd(Math.abs(cents))}`;
}

const DEDUCTION_CARDS = {
  nonItemizerCharitable: ["summary-charity-card", "Charitable Deduction (Non-itemizers)", "Cash gifts with the standard deduction"],
  scheduleOneA: ["summary-obbb-card", "Schedule 1-A Deductions", "Tips, overtime, senior, auto loan"],
  qbi: ["summary-qbi-card", "QBI Deduction (Form 8995)", "Qualified business income"],
} as const;

export function SummaryCards({
  result,
  previousResult,
  qualifyingSurvivingSpouse,
  onInspect,
}: {
  result: TaxCalculationResult;
  previousResult?: TaxCalculationResult | null;
  qualifyingSurvivingSpouse?: boolean | undefined;
  onInspect?: SummaryInspectHandler | undefined;
}) {
  const announce = useLiveAnnouncer();
  const { federal, state, stateReturns } = result;
  const f1040Lines = form1040LineLabels(federal.taxYear);
  const multiState = stateReturns && stateReturns.length > 0 ? summarizeMultiStateReturns(stateReturns) : null;
  const showState = multiState !== null || state.status !== "federal_only";
  const caveatStates = stateReturns?.length ? stateReturns.map((row) => row.code) : [state.code];
  const effectiveStatus = result.filingStatus === "mfj" && qualifyingSurvivingSpouse === true ? "qss" : result.filingStatus;
  const caveats = [...new Set(caveatStates.flatMap((code) => stateCaveats(code, federal.taxYear, effectiveStatus)))];
  const federalBalanceCents = form1040NetBalanceCents(federal);
  const previousFederalCents =
    previousResult && previousResult.federal.taxYear === federal.taxYear ? form1040NetBalanceCents(previousResult.federal) : undefined;
  const previousStateCents = compatiblePreviousStateBalance(result, previousResult);
  const federalInspectLine = federalBalanceCents < 0 ? "37" : form1040Line38PenaltyCents(federal) > 0 ? "35a" : "34";
  const federalLine = `line ${federalInspectLine}`;
  const federalSummary = balanceSummaryText("Federal", federalBalanceCents);
  const stateSummary = multiState
    ? balanceSummaryText(`Multi-State (${multiState.stateCount})`, multiState.netBalanceCents)
    : state.status === "calculated"
      ? balanceSummaryText(state.formName ?? state.name, state.refundCents - state.amountOwedCents)
      : null;
  const totalsSummary = stateSummary ? `Updated totals: ${federalSummary}; ${stateSummary}.` : `Updated totals: ${federalSummary}.`;
  const lastAnnounced = useRef(totalsSummary);

  useEffect(() => {
    if (totalsSummary === lastAnnounced.current) return;
    const timer = setTimeout(() => {
      lastAnnounced.current = totalsSummary;
      announce(totalsSummary);
    }, 350);
    return () => clearTimeout(timer);
  }, [totalsSummary, announce]);

  const showAmt =
    federal.amtCents > 0 ||
    federal.priorYearAmtCreditUsedCents > 0 ||
    (federal.form6251 !== undefined && federal.form6251.isoBargainElementCents > 0);
  const f8606Cards = [
    ...(federal.form8606
      ? [
          {
            testId: "summary-form8606-card",
            label: federal.spouseForm8606 ? "Form 8606 Roth Conversion (Primary)" : "Form 8606 Roth Conversion",
            data: federal.form8606,
          },
        ]
      : []),
    ...(federal.spouseForm8606
      ? [{ testId: "summary-spouse-form8606-card", label: "Form 8606 Roth Conversion (Spouse)", data: federal.spouseForm8606 }]
      : []),
  ];
  const f2210 = federal.form2210;
  const showPenalty = federal.earlyDistributionPenaltyCents > 0;
  const showCareCredit = federal.childAndDependentCareCreditCents > 0;
  const deductionLines = form1040DeductionLines(federal).filter((row) => row.cents > 0);
  const hasExtras = showAmt || f8606Cards.length > 0 || f2210 !== undefined || showPenalty || showCareCredit || deductionLines.length > 0;

  return (
    <>
      <section className={`grid summary-strip ${showState ? "grid-4" : "grid-3"}`} aria-label="Return summary">
        <div className="card summary-card">
          <div className="label">Federal AGI</div>
          <div className="value">{formatUsd(federal.agiCents)}</div>
          <div className="meta summary-card-meta-row">
            <span>Form 1040 · line {f1040Lines.agi}</span>
            {onInspect && (
              <InspectLink
                ariaLabel={`Inspect Federal AGI (Form 1040 line ${f1040Lines.agi})`}
                onClick={(trigger) => onInspect("Form 1040", f1040Lines.agi, trigger)}
              />
            )}
          </div>
        </div>
        <div className="card summary-card">
          <div className="label">Federal Total Tax</div>
          <div className="value">{formatUsd(federal.totalTaxCents)}</div>
          <div className="meta summary-card-meta-row">
            <span>{effectiveRate(federal.totalTaxCents, federal.agiCents)}</span>
            {onInspect && (
              <InspectLink
                ariaLabel={`Inspect Federal Total Tax (Form 1040 line ${f1040Lines.totalTax})`}
                onClick={(trigger) => onInspect("Form 1040", f1040Lines.totalTax, trigger)}
              />
            )}
          </div>
        </div>
        <Balance
          label="Federal"
          cents={federalBalanceCents}
          previousCents={previousFederalCents}
          deltaTestId="federal-delta"
          line={`Form 1040 · ${federalLine}`}
          onInspect={onInspect ? (trigger) => onInspect("Form 1040", federalInspectLine, trigger) : undefined}
        />
        {multiState ? (
          <Balance
            label={`Multi-State (${multiState.stateCount})`}
            cents={multiState.netBalanceCents}
            previousCents={previousStateCents}
            deltaTestId="state-delta"
            testId="multistate-summary-card"
            line={
              multiState.totalOtherStateTaxCreditCents > 0
                ? `Tax ${formatUsd(multiState.totalTaxCents)} · OSTC ${formatUsd(multiState.totalOtherStateTaxCreditCents)}`
                : `Total state tax ${formatUsd(multiState.totalTaxCents)}`
            }
          />
        ) : (
          showState && <StateCard state={state} previousCents={previousStateCents} onInspect={onInspect} />
        )}
      </section>

      {caveats.length > 0 && (
        <details className="state-caveats-details" aria-label="State estimate caveats">
          <summary>State estimate caveats</summary>
          <ul>
            {caveats.map((caveat) => (
              <li key={caveat}>{caveat}</li>
            ))}
          </ul>
        </details>
      )}

      {hasExtras && (
        <section className="grid summary-extras" aria-label="Additional tax details" data-testid="summary-tech-investor">
          {showAmt && (
            <div className="card summary-card" data-testid="summary-amt-card">
              <div className="label">AMT (Form 6251 / 8801)</div>
              <div className={`value ${federal.amtCents > 0 ? "danger" : "good"}`}>
                {federal.amtCents > 0
                  ? formatUsd(federal.amtCents)
                  : federal.priorYearAmtCreditUsedCents > 0
                    ? `-${formatUsd(federal.priorYearAmtCreditUsedCents)}`
                    : formatUsd(0)}
              </div>
              <div className="meta">
                {federal.priorYearAmtCreditUsedCents > 0
                  ? `Credit used ${formatUsd(federal.priorYearAmtCreditUsedCents)} · Carryforward ${formatUsd(federal.amtCreditCarryforwardOutCents)}`
                  : `AMTI ${formatUsd(federal.form6251?.amtiCents ?? 0)}`}
              </div>
            </div>
          )}
          {f8606Cards.map(({ testId, label, data }) => (
            <div key={testId} className="card summary-card" data-testid={testId}>
              <div className="label">{label}</div>
              <div className="value">{formatUsd(data.taxableConversionCents)}</div>
              <div className="meta">
                Taxable · {(data.proRataNontaxableRatio * 100).toFixed(1)}% nontaxable · Basis left{" "}
                {formatUsd(data.remainingBasisCarryforwardCents)}
              </div>
            </div>
          ))}
          {f2210 && (
            <div className="card summary-card" data-testid="summary-form2210-card">
              <div className="label">Form 2210 Safe Harbor</div>
              <div className={`value ${f2210.safeHarborMet ? "good" : "danger"}`}>
                {f2210.safeHarborMet ? "Met" : `Short ${formatUsd(f2210.shortfallCents)}`}
              </div>
              <div className="meta">
                Paid {formatUsd(f2210.totalPaidCents)} / req {formatUsd(f2210.requiredAnnualPaymentCents)}
              </div>
            </div>
          )}
          {showPenalty && (
            <div className="card summary-card" data-testid="summary-penalty-card">
              <div className="label">Early Distribution Penalty</div>
              <div className="value danger">{formatUsd(federal.earlyDistributionPenaltyCents)}</div>
              <div className="meta">10% additional tax · Form 5329</div>
            </div>
          )}
          {showCareCredit && (
            <div className="card summary-card" data-testid="summary-form2441-card">
              <div className="label">Dependent Care Credit (Form 2441)</div>
              <div className="value good">{formatUsd(federal.childAndDependentCareCreditCents)}</div>
              <div className="meta">
                {federal.form2441
                  ? `${federal.form2441.applicableRatePercent}% of ${formatUsd(federal.form2441.eligibleExpensesCents)} · Schedule 3 line 2`
                  : "Schedule 3 line 2"}
              </div>
            </div>
          )}
          {deductionLines.map(({ kind, line, cents }) => {
            const [testId, defaultLabel, meta] = DEDUCTION_CARDS[kind];
            const label = kind === "qbi" && federal.qbiAboveThreshold ? "QBI Deduction (Form 8995-A)" : defaultLabel;
            return (
              <div key={kind} className="card summary-card" data-testid={testId}>
                <div className="label">{label}</div>
                <div className="value good">{formatUsd(cents)}</div>
                <div className="meta">
                  {meta} · Form 1040 line {line}
                </div>
              </div>
            );
          })}
        </section>
      )}
    </>
  );
}
