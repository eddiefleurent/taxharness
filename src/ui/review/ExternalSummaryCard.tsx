import { useContext, useId, useMemo, useState } from "react";
import type { FilingPlan } from "../../export/filing-plan/filing-plan.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { Badge, Button, DataTable, useLiveAnnouncer } from "../components/primitives.js";
import { legacySessionStorage } from "../draft/draft-keys.js";
import {
  compareCheckpoint,
  directionId,
  EXACT_SUMMARY_TOLERANCE_CENTS,
  formatDifference,
  formatTotal,
  ROUNDING_SUMMARY_TOLERANCE_CENTS,
  type SummaryCheckpoint,
  type SummaryComparison,
  summaryCheckpoints,
} from "./external-summary.js";
import { ExternalSummaryScope } from "./external-summary-scope.js";
import { EXTERNAL_SUMMARY_TITLE_ID } from "./FilingRunner.js";
import { providerLabel, type RunnerProviderId } from "./filing-runner.js";
import { externalSummaryKey, readSavedRecord, writeSavedRecord } from "./filing-runner-store.js";

const FIELD_ERRORS: Partial<Record<SummaryComparison["status"], string>> = {
  invalid: "Enter a valid amount with at most two decimal places.",
  "needs-direction": "Choose refund or amount owed.",
};

interface ExternalSummaryProps {
  plan: FilingPlan;
  provider: RunnerProviderId;
  federal: TaxCalculationResult["federal"];
}

export function ExternalSummaryCard(props: ExternalSummaryProps) {
  const { hubWorkspaceId } = useContext(ExternalSummaryScope);
  const slot = externalSummaryKey(props.plan.taxYear, props.provider, hubWorkspaceId);
  return <ExternalSummary key={slot} slot={slot} {...props} />;
}

function ExternalSummary({ slot, plan, provider, federal }: ExternalSummaryProps & { slot: string }) {
  const [values, setValues] = useState(() => readSavedRecord(legacySessionStorage(), slot));
  const [allowDollarTolerance, setAllowDollarTolerance] = useState(false);
  const { onSwitchToWholeDollars } = useContext(ExternalSummaryScope);
  const announce = useLiveAnnouncer();
  const toleranceCents = allowDollarTolerance ? ROUNDING_SUMMARY_TOLERANCE_CENTS : EXACT_SUMMARY_TOLERANCE_CENTS;
  const checkpoints = useMemo(() => summaryCheckpoints(plan), [plan]);
  const compared = checkpoints.map((checkpoint) => ({ checkpoint, comparison: compareCheckpoint(checkpoint, values, toleranceCents) }));
  const source = provider === "paper" ? "Printed return" : providerLabel(provider);
  const uncalculated = plan.expectedTotals.states.filter((state) => state.status === "coming_soon").map((state) => state.code);
  const differing = compared.filter(({ comparison }) => comparison.status === "differs");
  const matchedCount = compared.filter(
    ({ comparison }) => comparison.status === "match" || comparison.status === "within-tolerance",
  ).length;
  const exactCount = compared.filter(({ comparison }) => comparison.status === "match").length;
  const allMatch = matchedCount === compared.length;
  const allExact = exactCount === compared.length;

  function save(next: Readonly<Record<string, string>>) {
    setValues(next);
    writeSavedRecord(legacySessionStorage(), slot, next);
  }

  function switchToWholeDollars() {
    document.getElementById(EXTERNAL_SUMMARY_TITLE_ID)?.focus();
    onSwitchToWholeDollars?.();
    announce("This return now rounds to whole dollars.");
  }

  return (
    <section className="external-summary" aria-labelledby={EXTERNAL_SUMMARY_TITLE_ID} data-testid="external-summary">
      <div className="efile-head">
        <h3 id={EXTERNAL_SUMMARY_TITLE_ID} tabIndex={-1}>
          Compare {source} totals before you submit
        </h3>
        <Badge tone={differing.length > 0 ? "danger" : allMatch ? "success" : "neutral"} data-testid="external-summary-status">
          {differing.length > 0
            ? `${differing.length} of ${compared.length} differ`
            : allMatch
              ? allExact
                ? "All totals match"
                : "All totals match within $1"
              : `${matchedCount} of ${compared.length} matched`}
        </Badge>
      </div>
      <p className="efile-note">
        {allowDollarTolerance
          ? "Type the totals from the summary page. Each one is compared within $1.00 rounding tolerance, and nothing leaves this browser."
          : "Type the totals from the summary page. Each one is compared to the exact cent, and nothing leaves this browser."}
      </p>
      <div>
        <label className="sheet-hide-zero">
          <input
            type="checkbox"
            checked={allowDollarTolerance}
            data-testid="external-summary-tolerance-toggle"
            onChange={(event) => setAllowDollarTolerance(event.target.checked)}
          />
          Allow $1.00 rounding differences
        </label>
      </div>
      {federal.roundingMode !== "wholeDollar" && (
        <div className="external-summary-cents" data-testid="external-summary-cents-note">
          <p className="filing-runner-warning">
            This return is calculated in cents. Tax software usually rounds to whole dollars, so switch the calculation mode to whole
            dollars before you compare.
          </p>
          {onSwitchToWholeDollars && (
            <Button variant="secondary" size="sm" data-testid="external-summary-whole-dollars" onClick={switchToWholeDollars}>
              Switch to whole dollars
            </Button>
          )}
        </div>
      )}
      <div className="external-summary-fields">
        {compared.map(({ checkpoint, comparison }) => (
          <SummaryField
            key={checkpoint.id}
            checkpoint={checkpoint}
            values={values}
            error={FIELD_ERRORS[comparison.status]}
            onChange={(id, value) => save({ ...values, [id]: value })}
          />
        ))}
      </div>
      {matchedCount + differing.length > 0 && (
        <DataTable
          caption={`TaxHarness compared with ${source}`}
          wrapRegionLabel={`TaxHarness compared with ${source}`}
          testId="external-summary-table"
          columns={[
            { key: "total", label: "Total" },
            { key: "taxharness", label: "TaxHarness", className: "num" },
            { key: "external", label: source, className: "num" },
            { key: "difference", label: "Difference", className: "num" },
            { key: "result", label: "Result" },
          ]}
        >
          {compared.map(({ checkpoint, comparison }) => (
            <SummaryRow key={checkpoint.id} checkpoint={checkpoint} comparison={comparison} />
          ))}
        </DataTable>
      )}
      <p role="status" className="efile-note" data-testid="external-summary-verdict">
        {verdict(differing[0]?.checkpoint, allMatch, allExact, plan.readyToFile)}
      </p>
      {uncalculated.length > 0 && (
        <p className="efile-note">TaxHarness does not calculate {uncalculated.join(", ")} yet, so there is no state total to compare.</p>
      )}
      {Object.keys(values).length > 0 && (
        <div>
          <Button size="sm" variant="ghost" onClick={() => save({})}>
            Clear totals
          </Button>
        </div>
      )}
    </section>
  );
}

function verdict(firstDifference: SummaryCheckpoint | undefined, allMatch: boolean, allExact: boolean, readyToFile: boolean): string {
  if (firstDifference) return `Do not submit yet. Check ${firstDifference.label} first.`;
  if (!allMatch) return "";
  if (allExact) {
    return readyToFile
      ? "Every total matches to the cent."
      : "Every total matches to the cent, but TaxHarness still has blocking items in 2. Review.";
  }
  return readyToFile
    ? "Every total matches within $1."
    : "Every total matches within $1, but TaxHarness still has blocking items in 2. Review.";
}

function SummaryField({
  checkpoint,
  values,
  error,
  onChange,
}: {
  checkpoint: SummaryCheckpoint;
  values: Readonly<Record<string, string>>;
  error: string | undefined;
  onChange: (id: string, value: string) => void;
}) {
  const baseId = useId();
  const errorId = `${baseId}-error`;
  const choice = directionId(checkpoint.id);
  return (
    <div className="review-field">
      <label className="review-label" htmlFor={baseId}>
        {checkpoint.label}
      </label>
      <div className="external-summary-entry">
        {checkpoint.isBalance && (
          <select
            aria-label={`${checkpoint.label} direction`}
            data-testid={`external-direction-${checkpoint.id}`}
            value={values[choice] ?? ""}
            onChange={(event) => onChange(choice, event.target.value)}
          >
            <option value="">Choose…</option>
            <option value="refund">Refund</option>
            <option value="owed">Owed</option>
          </select>
        )}
        <span className="money-input">
          <span className="money-prefix" aria-hidden="true">
            $
          </span>
          <input
            id={baseId}
            type="text"
            inputMode="decimal"
            placeholder="0.00"
            data-testid={`external-input-${checkpoint.id}`}
            value={values[checkpoint.id] ?? ""}
            aria-invalid={error !== undefined}
            aria-describedby={error ? errorId : undefined}
            onChange={(event) => onChange(checkpoint.id, event.target.value)}
          />
        </span>
      </div>
      {error && (
        <span id={errorId} className="field-error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}

function SummaryRow({ checkpoint, comparison }: { checkpoint: SummaryCheckpoint; comparison: SummaryComparison }) {
  const compared =
    comparison.status === "match" || comparison.status === "within-tolerance" || comparison.status === "differs" ? comparison : null;
  const badgeLabel =
    compared === null
      ? comparison.status === "empty"
        ? "Not entered"
        : "Incomplete"
      : compared.status === "match"
        ? "Match"
        : compared.status === "within-tolerance"
          ? "Within $1"
          : "Differs";
  const badgeTone = compared === null ? "neutral" : compared.status === "differs" ? "danger" : "success";
  return (
    <tr data-testid={`external-row-${checkpoint.id}`} className={compared ? `is-${compared.status}` : undefined}>
      <th scope="row">{checkpoint.label}</th>
      <td className="num">{formatTotal(checkpoint.taxHarnessCents, checkpoint.isBalance)}</td>
      <td className="num">{compared ? formatTotal(compared.externalCents, checkpoint.isBalance) : "—"}</td>
      <td className="num external-summary-diff">{compared ? formatDifference(compared.diffCents) : "—"}</td>
      <td>
        <Badge tone={badgeTone}>{badgeLabel}</Badge>
      </td>
    </tr>
  );
}
