import { Fragment, useEffect, useMemo, useState } from "react";
import type { FilingPlan } from "../../export/filing-plan/filing-plan.js";
import type { FilingLine } from "../../export/transfer-sheet.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { CheckIcon, CopyIcon } from "../components/icons.js";
import { Badge, DataTable, FieldGroup, useLiveAnnouncer } from "../components/primitives.js";
import {
  buildRunnerSections,
  providerLabel,
  RUNNER_PROVIDERS,
  type RunnerProviderId,
  type RunnerRow,
  ZERO_AMOUNT_FINGERPRINT,
} from "./filing-runner.js";
import { readRunnerRecord, runnerSaveFailed, runnerStorageKey, subscribeRunner, writeRunnerRecord } from "./filing-runner-store.js";
import { type CopyAmount, useCopyFeedback } from "./use-copy-feedback.js";
import "./filing-runner.css";

interface FilingRunnerProps {
  plan: FilingPlan;
  lines: readonly FilingLine[];
  result: TaxCalculationResult;
  provider: RunnerProviderId;
  onProviderChange: (provider: RunnerProviderId) => void;
  hideZero: boolean;
}

export const EXTERNAL_SUMMARY_TITLE_ID = "external-summary-title";

export function FilingRunner(props: FilingRunnerProps) {
  const { plan, provider, onProviderChange } = props;
  const option = plan.options.find((candidate) => candidate.id === provider);
  return (
    <section className="filing-runner" aria-label="Filing runner" data-testid="filing-runner">
      <div className="sheet-controls">
        <FieldGroup className="sheet-form-filters" legend="Where you are filing" legendHidden>
          {RUNNER_PROVIDERS.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              data-testid={`runner-provider-${id}`}
              className={`pill${provider === id ? " is-active" : ""}`}
              aria-pressed={provider === id}
              onClick={() => onProviderChange(id)}
            >
              {label}
            </button>
          ))}
        </FieldGroup>
      </div>
      <p className="efile-note">{RUNNER_PROVIDERS.find(({ id }) => id === provider)?.hint}</p>
      {option && !option.eligible && (
        <p className="filing-runner-warning" role="status" data-testid="runner-ineligible">
          <strong>May not fit this return.</strong> {option.disqualifiers.join(" ")}
        </p>
      )}
      <RunnerChecklist key={runnerStorageKey(plan.taxYear, provider)} {...props} />
    </section>
  );
}

function RunnerChecklist({ plan, lines, result, provider, hideZero }: FilingRunnerProps) {
  const { taxYear } = plan;
  const [saved, setSaved] = useState(() => readRunnerRecord(taxYear, provider));
  const [writeFailed, setWriteFailed] = useState(false);
  const [syncFailed, setSyncFailed] = useState(() => runnerSaveFailed(taxYear));
  useEffect(() => {
    const reload = () => {
      setSaved(readRunnerRecord(taxYear, provider));
      setSyncFailed(runnerSaveFailed(taxYear));
    };
    reload();
    return subscribeRunner(reload);
  }, [taxYear, provider]);
  const { copied, copy } = useCopyFeedback();
  const announce = useLiveAnnouncer();
  const sections = useMemo(() => buildRunnerSections(provider, plan, lines, result), [provider, plan, lines, result]);
  const visible = useMemo(
    () =>
      sections
        .map((section) => ({ ...section, rows: section.rows.filter((row) => !(hideZero && row.isZero) || hasChanged(saved, row)) }))
        .filter((section) => section.rows.length > 0 || section.notes.length > 0),
    [sections, hideZero, saved],
  );
  const rows = visible.flatMap((section) => section.rows);
  const enteredCount = rows.filter((row) => saved[row.id] === row.fingerprint).length;
  const changedCount = rows.filter((row) => hasChanged(saved, row)).length;
  const listedIds = useMemo(() => new Set(sections.flatMap((section) => section.rows.map((row) => row.id))), [sections]);
  const listedEntries = Object.entries(saved).filter(([id]) => listedIds.has(id));
  const removedCount = Object.entries(saved).filter(
    ([id, fingerprint]) => !listedIds.has(id) && fingerprint !== ZERO_AMOUNT_FINGERPRINT,
  ).length;

  function save(next: Readonly<Record<string, string>>) {
    setSaved(next);
    setWriteFailed(!writeRunnerRecord(taxYear, provider, next));
  }

  function toggle(row: RunnerRow) {
    const wasEntered = saved[row.id] === row.fingerprint;
    const next = Object.fromEntries(Object.entries(saved).filter(([id]) => id !== row.id));
    if (!wasEntered) next[row.id] = row.fingerprint;
    save(next);
    announce(`${enteredCount + (wasEntered ? -1 : 1)} of ${rows.length} lines entered.`);
  }

  return (
    <>
      <div className="sheet-controls">
        <span className="sheet-progress" data-testid="runner-progress">
          {enteredCount} / {rows.length} entered
        </span>
        {changedCount > 0 && (
          <Badge tone="warning" data-testid="runner-changed">
            {changedCount} changed since you entered {changedCount === 1 ? "it" : "them"}
          </Badge>
        )}
        {Object.keys(saved).length > 0 && (
          <button type="button" className="pill" data-testid="runner-clear" onClick={() => save({})}>
            Clear entered
          </button>
        )}
        <button
          type="button"
          className="pill"
          data-testid="runner-compare"
          onClick={() => document.getElementById(EXTERNAL_SUMMARY_TITLE_ID)?.focus()}
        >
          Compare final totals
        </button>
      </div>
      {(writeFailed || syncFailed) && (
        <p className="field-error" role="alert">
          TaxHarness did not save your checkmarks. They will be lost when you leave this tab.
        </p>
      )}
      {removedCount > 0 && (
        <div className="sheet-controls">
          <p className="filing-runner-warning" role="status" data-testid="runner-removed">
            {removedCount === 1 ? "1 line you entered was" : `${removedCount} lines you entered were`} removed or replaced in this
            checklist. Correct {provider === "paper" ? "your printed return" : providerLabel(provider)} to match.
          </p>
          <button type="button" className="pill" data-testid="runner-removed-done" onClick={() => save(Object.fromEntries(listedEntries))}>
            Done correcting
          </button>
        </div>
      )}
      <DataTable
        caption={`${providerLabel(provider)} checklist`}
        wrapRegionLabel={`${providerLabel(provider)} checklist`}
        tableClassName="sheet-table"
        testId="runner-table"
        colGroupSpan={4}
        columns={[
          { key: "entered", label: "Entered", className: "col-entered" },
          { key: "step", label: "Line", className: "col-line" },
          { key: "description", label: "Description" },
          { key: "amount", label: "Amount", className: "num" },
        ]}
      >
        {visible.map((section, index) => (
          <Fragment key={section.id}>
            <tr className="group-row">
              <th scope="colgroup" colSpan={4}>
                {index + 1}. {section.title}
              </th>
            </tr>
            {section.notes.map((note) => (
              <tr key={note}>
                <td colSpan={2} />
                <td colSpan={2} className="efile-note">
                  {note}
                </td>
              </tr>
            ))}
            {section.rows.map((row) => (
              <RunnerRowView
                key={row.id}
                row={row}
                section={section.title}
                entered={saved[row.id] === row.fingerprint}
                changed={hasChanged(saved, row)}
                copied={copied === row.id}
                onToggle={toggle}
                onCopy={copy}
              />
            ))}
          </Fragment>
        ))}
      </DataTable>
    </>
  );
}

function hasChanged(saved: Readonly<Record<string, string>>, row: RunnerRow): boolean {
  const fingerprint = saved[row.id];
  return fingerprint !== undefined && fingerprint !== row.fingerprint;
}

function RunnerRowView({
  row,
  section,
  entered,
  changed,
  copied,
  onToggle,
  onCopy,
}: {
  row: RunnerRow;
  section: string;
  entered: boolean;
  changed: boolean;
  copied: boolean;
  onToggle: (row: RunnerRow) => void;
  onCopy: CopyAmount;
}) {
  const name = row.step ? `${section} line ${row.step} ${row.label}` : row.label;
  const { copyValue } = row;
  return (
    <tr className={[row.isZero ? "is-zero" : "", entered ? "is-entered" : ""].filter(Boolean).join(" ") || undefined}>
      <td className="col-entered">
        <label className="sheet-entered-target">
          <input type="checkbox" checked={entered} aria-label={`Mark ${name} as entered`} onChange={() => onToggle(row)} />
        </label>
      </td>
      <th scope="row" className="td-mono col-line">
        {row.step}
      </th>
      <td>
        {row.label}
        {changed && (
          <>
            {" "}
            <Badge tone="warning">Changed since you entered it</Badge>
          </>
        )}
      </td>
      <td className="num">
        {copyValue !== null && (
          <button
            type="button"
            className={`copy-amount${copied ? " is-copied" : ""}`}
            aria-label={`Copy ${name} ${row.display}`}
            onClick={() => onCopy(row.id, name, copyValue, row.display)}
          >
            {row.display}
            <span className="copy-icon" aria-hidden="true">
              {copied ? <CheckIcon size={13} /> : <CopyIcon />}
            </span>
          </button>
        )}
      </td>
    </tr>
  );
}
