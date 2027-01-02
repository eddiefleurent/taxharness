import { type ReactNode, useEffect, useRef, useState } from "react";
import type { ScenarioPlanResult } from "../../tax/scenario-plan.js";
import { Badge, Button } from "../components/primitives.js";
import { formatCents, formatSignedCents } from "../shared/format-cents.js";

type ScenarioOutcome = ScenarioPlanResult["scenarios"][number];
const MAX_SCENARIO_AMOUNT_CENTS = 1_000_000_000;

export function formatBps(bps: number): string {
  return `${(bps / 100).toFixed(2)}%`;
}

function parseDollarInputToCents(raw: string, allowNegative: boolean): number {
  const cleaned = raw.replace(/[$,\s]/g, "");
  if (cleaned === "" || cleaned === "-" || cleaned === "+") return 0;
  const parsed = Number(cleaned);
  if (!Number.isFinite(parsed)) return 0;
  const cents = Math.round(parsed * 100);
  if (!allowNegative && cents < 0) return 0;
  return Math.max(-MAX_SCENARIO_AMOUNT_CENTS, Math.min(MAX_SCENARIO_AMOUNT_CENTS, cents));
}

function centsToInputValue(cents: number): string {
  if (cents === 0) return "0";
  return cents % 100 === 0 ? String(cents / 100) : (cents / 100).toFixed(2);
}

function deltaTone(deltaCents: number): "success" | "danger" | "neutral" {
  if (deltaCents < 0) return "success";
  if (deltaCents > 0) return "danger";
  return "neutral";
}

export function AmountControl({
  id,
  label,
  valueCents,
  presets,
  allowNegative = false,
  onChange,
}: {
  id: string;
  label: string;
  valueCents: number;
  presets: readonly number[];
  allowNegative?: boolean;
  onChange: (cents: number) => void;
}) {
  const [text, setText] = useState(() => centsToInputValue(valueCents));
  const lastCommittedRef = useRef(valueCents);

  useEffect(() => {
    if (valueCents !== lastCommittedRef.current) {
      lastCommittedRef.current = valueCents;
      setText(centsToInputValue(valueCents));
    }
  }, [valueCents]);

  return (
    <div className="planner-amount-control">
      <label className="planner-field-label" htmlFor={id}>
        {label}
      </label>
      <div className="planner-input-row">
        <span className="planner-currency-prefix" aria-hidden="true">
          $
        </span>
        <input
          id={id}
          type="number"
          inputMode="decimal"
          min={allowNegative ? -MAX_SCENARIO_AMOUNT_CENTS / 100 : 0}
          max={MAX_SCENARIO_AMOUNT_CENTS / 100}
          step="100"
          value={text}
          onChange={(event) => {
            const raw = event.target.value;
            setText(raw);
            const parsed = parseDollarInputToCents(raw, allowNegative);
            lastCommittedRef.current = parsed;
            onChange(parsed);
          }}
          onBlur={() => setText(centsToInputValue(valueCents))}
        />
      </div>
      <div className="planner-presets">
        {presets.map((presetCents) => {
          const absLabel = formatCents(Math.abs(presetCents)).replace(/\.00$/, "");
          return (
            <Button
              key={presetCents}
              size="sm"
              variant={valueCents === presetCents ? "primary" : "outline"}
              onClick={() => onChange(presetCents)}
            >
              {presetCents < 0 ? `-${absLabel}` : absLabel}
            </Button>
          );
        })}
      </div>
    </div>
  );
}

export function SelectControl<T extends string>({
  id,
  label,
  value,
  options,
  onChange,
}: {
  id: string;
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (next: T) => void;
}) {
  return (
    <label className="planner-select-field" htmlFor={id}>
      <span>{label}</span>
      <select
        id={id}
        value={value}
        onChange={(event) => {
          const match = options.find((option) => option.value === event.target.value);
          if (match) onChange(match.value);
        }}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function MfsHouseholdBreakdown({ mfs, showStates }: { mfs: NonNullable<ScenarioOutcome["mfsHouseholdComparison"]>; showStates: boolean }) {
  return (
    <div className="planner-mfs-breakdown" data-testid="mfs-household-breakdown">
      <div className="planner-mfs-grid">
        <span>Metric</span>
        <span>Primary</span>
        <span>Spouse</span>
        <span>Combined</span>
        <span>vs. Base</span>

        <span>Gross tax</span>
        <span className="planner-mono">{formatCents(mfs.primaryMfsTotalTaxCents)}</span>
        <span className="planner-mono">{formatCents(mfs.spouseMfsTotalTaxCents)}</span>
        <span className="planner-mono" data-testid="mfs-combined-gross">
          {formatCents(mfs.combinedMfsTotalTaxCents)}
        </span>
        <span className="planner-mono" data-testid="mfs-gross-delta">
          {formatSignedCents(mfs.combinedMfsTaxDeltaVsBaseCents)}
        </span>

        <span>Refundable credits</span>
        <span className="planner-mono">{formatCents(mfs.primaryMfsRefundableCreditsCents)}</span>
        <span className="planner-mono">{formatCents(mfs.spouseMfsRefundableCreditsCents)}</span>
        <span className="planner-mono" data-testid="mfs-combined-refundable">
          {formatCents(mfs.combinedMfsRefundableCreditsCents)}
        </span>
        <span className="planner-mono">—</span>

        <span>Net tax</span>
        <span className="planner-mono">{formatCents(mfs.primaryMfsNetTaxCents)}</span>
        <span className="planner-mono">{formatCents(mfs.spouseMfsNetTaxCents)}</span>
        <span className="planner-mono" data-testid="mfs-combined-net">
          {formatCents(mfs.combinedMfsNetTaxCents)}
        </span>
        <span className="planner-mono" data-testid="mfs-net-delta">
          {formatSignedCents(mfs.combinedMfsNetTaxDeltaVsBaseCents)}
        </span>
      </div>
      <div className="planner-mfs-sub">
        <span className="planner-mono">
          Federal: {formatCents(mfs.primaryMfsFederalTaxCents)} + {formatCents(mfs.spouseMfsFederalTaxCents)}
        </span>
        {showStates && (
          <span className="planner-mono">
            State: {formatCents(mfs.primaryMfsStateTaxCents)} + {formatCents(mfs.spouseMfsStateTaxCents)}
          </span>
        )}
        {mfs.dependentsAssignedTo && <span>Dependents assigned to: {mfs.dependentsAssignedTo}</span>}
      </div>
    </div>
  );
}

function OutcomeMetrics({
  outcome,
  showStates,
  selected,
  onInspectCliffs,
}: {
  outcome: ScenarioOutcome;
  showStates: boolean;
  selected: boolean;
  onInspectCliffs: () => void;
}) {
  const mfs = outcome.mfsHouseholdComparison;
  const headlineDeltaCents = mfs ? mfs.combinedMfsNetTaxDeltaVsBaseCents : outcome.netTaxDeltaCents;
  const headlineLabel = mfs ? "Combined MFS net delta" : "Net tax delta";
  return (
    <div className="planner-outcome" data-testid={`scenario-outcome-${outcome.id}`}>
      <div className="planner-outcome-headline">
        <span className="planner-metric-label">{headlineLabel}</span>
        <Badge tone={deltaTone(headlineDeltaCents)} className="planner-mono" data-testid={`scenario-net-delta-${outcome.id}`}>
          {formatSignedCents(headlineDeltaCents)}
        </Badge>
      </div>
      {mfs ? (
        <MfsHouseholdBreakdown mfs={mfs} showStates={showStates} />
      ) : (
        <dl className="planner-metrics-grid">
          <div>
            <dt>Federal delta</dt>
            <dd className="planner-mono" data-testid={`scenario-fed-delta-${outcome.id}`}>
              {formatSignedCents(outcome.federalTaxDeltaCents)}
            </dd>
          </div>
          {showStates && (
            <div>
              <dt>State delta</dt>
              <dd className="planner-mono" data-testid={`scenario-state-delta-${outcome.id}`}>
                {formatSignedCents(outcome.stateTaxDeltaCents)}
              </dd>
            </div>
          )}
          <div>
            <dt>Total tax delta</dt>
            <dd className="planner-mono" data-testid={`scenario-total-delta-${outcome.id}`}>
              {formatSignedCents(outcome.totalTaxDeltaCents)}
            </dd>
          </div>
          <div>
            <dt>Refund / owed delta</dt>
            <dd className="planner-mono" data-testid={`scenario-refund-delta-${outcome.id}`}>
              {formatSignedCents(outcome.refundOrOwedDeltaCents)}
            </dd>
          </div>
          <div>
            <dt>AGI delta</dt>
            <dd className="planner-mono" data-testid={`scenario-agi-delta-${outcome.id}`}>
              {formatSignedCents(outcome.agiDeltaCents)}
            </dd>
          </div>
          <div>
            <dt>Marginal / effective</dt>
            <dd className="planner-mono" data-testid={`scenario-rates-${outcome.id}`}>
              {outcome.marginalEffectiveRateBps === null ? "—" : formatBps(outcome.marginalEffectiveRateBps)} /{" "}
              {formatBps(outcome.effectiveRateBps)}
            </dd>
          </div>
        </dl>
      )}
      {(outcome.cliffsTriggered.length > 0 || outcome.cliffsResolved.length > 0) && (
        <div className="planner-cliff-pills">
          {outcome.cliffsTriggered.map((id) => (
            <Badge key={id} tone="danger">
              Triggers {id.replaceAll("_", " ")}
            </Badge>
          ))}
          {outcome.cliffsResolved.map((id) => (
            <Badge key={id} tone="success">
              Resolves {id.replaceAll("_", " ")}
            </Badge>
          ))}
        </div>
      )}
      {outcome.notes && outcome.notes.length > 0 && (
        <ul className="planner-notes">
          {outcome.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}
      <div className="planner-card-footer">
        <Button size="sm" variant={selected ? "primary" : "outline"} aria-pressed={selected} onClick={onInspectCliffs}>
          {selected ? "Inspecting cliffs" : "Inspect cliffs"}
        </Button>
      </div>
    </div>
  );
}

export function ScenarioCard({
  testId,
  title,
  description,
  controls,
  outcome,
  showStates,
  selected,
  onInspectCliffs,
}: {
  testId: string;
  title: string;
  description: string;
  controls?: ReactNode;
  outcome: ScenarioOutcome | undefined;
  showStates: boolean;
  selected: boolean;
  onInspectCliffs: () => void;
}) {
  return (
    <article className={`card planner-card${selected ? " is-selected" : ""}`} data-testid={testId}>
      <div className="planner-card-head">
        <h3>{title}</h3>
        <p className="planner-card-desc">{description}</p>
      </div>
      {controls && <div className="planner-controls">{controls}</div>}
      {outcome && <OutcomeMetrics outcome={outcome} showStates={showStates} selected={selected} onInspectCliffs={onInspectCliffs} />}
    </article>
  );
}
