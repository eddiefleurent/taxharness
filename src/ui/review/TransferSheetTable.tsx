import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { buildFilingPlan, type FilingPlan, type FilingPlanSection } from "../../export/filing-plan/filing-plan.js";
import type { FilingLine } from "../../export/transfer-sheet.js";
import { formatUsd } from "../../tax/core/money.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { FilingReadiness } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { CheckIcon, CopyIcon } from "../components/icons.js";
import { DataTable, useLiveAnnouncer } from "../components/primitives.js";
import { activeStateCodes } from "../shared/return-guide.js";
import { EFileGuide } from "./EFileGuide.js";
import { FilingRunner } from "./FilingRunner.js";
import { type RunnerProviderId, recommendedProvider } from "./filing-runner.js";
import { savedRunnerProvider } from "./filing-runner-store.js";
import { groupByForm, plainAmount, workspaceTransferLines } from "./transfer-lines.js";
import { useCopyFeedback } from "./use-copy-feedback.js";
import { toWizardVisibleSections, WizardSectionsTable } from "./WizardSectionsTable.js";

export function transferLineKey(row: FilingLine): string {
  return `${row.form}-${row.line}-${row.label}`;
}

export interface TransferSheetTableProps {
  lines?: readonly FilingLine[] | undefined;
  input?: TaxReturnInputDraft | null;
  result?: TaxCalculationResult | null;
  readiness?: FilingReadiness | null;
  onServerReadiness?: (readiness: FilingReadiness, submittedInput?: TaxReturnInputDraft, epoch?: number) => void;
  serverReadinessEpoch?: number;
  checkedLines?: readonly string[];
  onToggleCheckedLine?: (key: string) => void;
  onClearCheckedLines?: () => void;
  onInspect?: (row: FilingLine, trigger: HTMLElement) => boolean;
  canInspectRow?: ((row: FilingLine) => boolean) | undefined;
  onLineCountChange?: ((count: number) => void) | undefined;
}

export function TransferSheetTable(props: TransferSheetTableProps) {
  const { lines: providedLines, input, result, readiness, onServerReadiness, serverReadinessEpoch } = props;
  const { checkedLines, onToggleCheckedLine, onClearCheckedLines, onInspect, canInspectRow, onLineCountChange } = props;
  const lines = useMemo(
    () => providedLines ?? workspaceTransferLines(result ?? null, input?.state ?? null),
    [providedLines, result, input?.state],
  );
  const onLineCountChangeRef = useRef(onLineCountChange);
  onLineCountChangeRef.current = onLineCountChange;
  useEffect(() => {
    onLineCountChangeRef.current?.(lines.length);
  }, [lines]);
  const { copied, copy: copyText } = useCopyFeedback();
  const [localChecked, setLocalChecked] = useState<readonly string[]>([]);
  const [hideZero, setHideZero] = useState(false);
  const [formFilter, setFormFilter] = useState<string>("All");
  const [wizardSectionFilter, setWizardSectionFilter] = useState<string>("All");
  const [savedProvider] = useState(() => (input ? savedRunnerProvider(input.taxYear) : null));
  const [view, setView] = useState<"form" | "wizard" | "runner">(savedProvider ? "runner" : "form");
  const [chosenProvider, setChosenProvider] = useState<RunnerProviderId | null>(savedProvider);
  const announce = useLiveAnnouncer();
  const filingPlan = useMemo<FilingPlan | null>(() => {
    if (!input || !result) return null;
    try {
      return buildFilingPlan(input, result);
    } catch {
      return null;
    }
  }, [input, result]);
  const wizardSections: readonly FilingPlanSection[] | null = view !== "wizard" || !input || !result ? [] : (filingPlan?.sections ?? null);
  const provider = chosenProvider ?? recommendedProvider(filingPlan);
  const controlled = checkedLines !== undefined && onToggleCheckedLine !== undefined;
  const checked = controlled ? checkedLines : localChecked;
  const checkedSet = useMemo(() => new Set(checked), [checked]);
  const forms = useMemo<readonly string[]>(() => groupByForm(lines).map(([form]) => form), [lines]);
  const activeFormFilter = formFilter === "All" || forms.includes(formFilter) ? formFilter : "All";
  const visible = useMemo(
    () => lines.filter((row) => (activeFormFilter === "All" || row.form === activeFormFilter) && !(hideZero && row.amountCents === 0)),
    [lines, activeFormFilter, hideZero],
  );
  const groupedVisible = useMemo(() => groupByForm(visible), [visible]);
  const countable = useMemo(() => lines.filter((row) => !(hideZero && row.amountCents === 0)), [lines, hideZero]);
  const checkedCount = useMemo(() => countable.filter((row) => checkedSet.has(transferLineKey(row))).length, [countable, checkedSet]);
  const anyCheckedCount = useMemo(() => lines.filter((row) => checkedSet.has(transferLineKey(row))).length, [lines, checkedSet]);

  const wizardAllVisible = useMemo(
    () => (wizardSections ? toWizardVisibleSections(wizardSections, hideZero, "All") : []),
    [wizardSections, hideZero],
  );
  const wizardFilterSections = useMemo(
    () => wizardAllVisible.filter((entry) => entry.items.length > 0).map((entry) => entry.section),
    [wizardAllVisible],
  );
  const activeWizardSectionFilter =
    wizardSectionFilter === "All" || wizardFilterSections.some((section) => section.id === wizardSectionFilter)
      ? wizardSectionFilter
      : "All";
  const wizardVisible = useMemo(
    () => (wizardSections ? toWizardVisibleSections(wizardSections, hideZero, activeWizardSectionFilter) : []),
    [wizardSections, hideZero, activeWizardSectionFilter],
  );
  const wizardCountableKeys = useMemo(
    () => wizardAllVisible.flatMap((entry) => entry.items.filter((item) => item.copyValue !== null).map((item) => item.key)),
    [wizardAllVisible],
  );
  const wizardCheckedCount = useMemo(
    () => wizardCountableKeys.filter((key) => checkedSet.has(key)).length,
    [wizardCountableKeys, checkedSet],
  );
  const wizardAllKeys = useMemo(
    () =>
      wizardSections
        ? toWizardVisibleSections(wizardSections, false, "All").flatMap((entry) =>
            entry.items.filter((item) => item.copyValue !== null).map((item) => item.key),
          )
        : [],
    [wizardSections],
  );
  const wizardAnyCheckedCount = useMemo(() => wizardAllKeys.filter((key) => checkedSet.has(key)).length, [wizardAllKeys, checkedSet]);

  const activeCheckedCount = view === "form" ? checkedCount : wizardCheckedCount;
  const activeCountableLength = view === "form" ? countable.length : wizardCountableKeys.length;
  const activeAnyCheckedCount = view === "form" ? anyCheckedCount : wizardAnyCheckedCount;
  const showWizardControls = view === "wizard" && wizardSections !== null;
  const stateCodes = input ? activeStateCodes(input) : [];

  const prevProgress = useRef({ view, count: activeCheckedCount });

  useEffect(() => {
    if (prevProgress.current.view !== view) {
      prevProgress.current = { view, count: activeCheckedCount };
      return;
    }
    if (prevProgress.current.count === activeCheckedCount) return;
    prevProgress.current = { view, count: activeCheckedCount };
    announce(`${activeCheckedCount} of ${activeCountableLength} lines entered.`);
  }, [view, activeCheckedCount, activeCountableLength, announce]);

  function toggle(key: string) {
    if (controlled) onToggleCheckedLine(key);
    else setLocalChecked((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  }

  function clearChecked() {
    if (controlled) {
      if (onClearCheckedLines) onClearCheckedLines();
      else
        checked.forEach((key) => {
          onToggleCheckedLine(key);
        });
    } else {
      setLocalChecked([]);
    }
  }

  function openRunner() {
    setChosenProvider(provider);
    setView("runner");
  }

  function copy(key: string, row: FilingLine) {
    copyText(key, `${row.form} line ${row.line} amount`, plainAmount(row.amountCents), formatUsd(row.amountCents));
  }

  return (
    <div className="table-block">
      <div className="table-toolbar">
        <p>
          The transfer sheet is free. Type each federal{stateCodes.length > 0 ? ` and ${stateCodes.join(", ")}` : ""} amount into the
          matching screen of your filing software. Click an amount to copy it.
        </p>
        {(lines.length > 0 || (input && result)) && (
          <div className="sheet-controls">
            <div className="sheet-form-filters" role="group" aria-label="Transfer sheet view">
              <button
                type="button"
                data-testid="sheet-view-form"
                className={`pill${view === "form" ? " is-active" : ""}`}
                aria-pressed={view === "form"}
                onClick={() => setView("form")}
              >
                By IRS form
              </button>
              <button
                type="button"
                data-testid="sheet-view-wizard"
                className={`pill${view === "wizard" ? " is-active" : ""}`}
                aria-pressed={view === "wizard"}
                onClick={() => setView("wizard")}
              >
                By wizard screen
              </button>
              {input && result && (
                <button
                  type="button"
                  data-testid="sheet-view-runner"
                  className={`pill${view === "runner" ? " is-active" : ""}`}
                  aria-pressed={view === "runner"}
                  onClick={openRunner}
                >
                  Filing runner
                </button>
              )}
            </div>
            {(view === "form" || showWizardControls) && (
              <span className="sheet-progress" data-testid="sheet-progress">
                {activeCheckedCount} / {activeCountableLength} entered
              </span>
            )}
            {(view !== "wizard" || showWizardControls) && (
              <label className="sheet-hide-zero">
                <input
                  type="checkbox"
                  data-testid="hide-zero-lines"
                  checked={hideZero}
                  onChange={(event) => setHideZero(event.currentTarget.checked)}
                />
                Hide $0 lines
              </label>
            )}
            {view === "form" && (
              <div className="sheet-form-filters" role="group" aria-label="Filter by form">
                {["All", ...forms].map((form) => (
                  <button
                    key={form}
                    type="button"
                    data-testid="sheet-form-filter"
                    className={`pill${activeFormFilter === form ? " is-active" : ""}`}
                    aria-pressed={activeFormFilter === form}
                    onClick={() => setFormFilter(form)}
                  >
                    {form}
                  </button>
                ))}
              </div>
            )}
            {showWizardControls && (
              <div className="sheet-form-filters" role="group" aria-label="Filter by section">
                <button
                  type="button"
                  data-testid="sheet-section-filter"
                  className={`pill${activeWizardSectionFilter === "All" ? " is-active" : ""}`}
                  aria-pressed={activeWizardSectionFilter === "All"}
                  onClick={() => setWizardSectionFilter("All")}
                >
                  All
                </button>
                {wizardFilterSections.map((section) => (
                  <button
                    key={section.id}
                    type="button"
                    data-testid="sheet-section-filter"
                    className={`pill${activeWizardSectionFilter === section.id ? " is-active" : ""}`}
                    aria-pressed={activeWizardSectionFilter === section.id}
                    onClick={() => setWizardSectionFilter(section.id)}
                  >
                    {section.title}
                  </button>
                ))}
              </div>
            )}
            {view !== "runner" && activeAnyCheckedCount > 0 && (
              <button type="button" className="pill" onClick={clearChecked}>
                Clear entered
              </button>
            )}
            <button type="button" className="pill" onClick={() => window.print()}>
              Print summary
            </button>
          </div>
        )}
      </div>
      {view === "form" ? (
        <DataTable
          caption="Transfer sheet"
          wrapRegionLabel="Transfer sheet"
          tableClassName="sheet-table"
          colGroupSpan={4}
          columns={[
            { key: "entered", label: "Entered", className: "col-entered" },
            { key: "line", label: "Line", className: "col-line" },
            { key: "description", label: "Description" },
            { key: "amount", label: "Amount", className: "num" },
          ]}
        >
          {lines.length === 0 ? (
            <tr>
              <td colSpan={4} className="table-empty">
                No transfer lines yet.
              </td>
            </tr>
          ) : (
            groupedVisible.map(([form, rows]) => (
              <Fragment key={form}>
                <tr className="group-row">
                  <th scope="colgroup" colSpan={4}>
                    {form}
                  </th>
                </tr>
                {rows.map((row) => {
                  const key = transferLineKey(row);
                  const entered = checkedSet.has(key);
                  const rowClass = [row.amountCents === 0 ? "is-zero" : "", entered ? "is-entered" : ""].filter(Boolean).join(" ");
                  return (
                    <tr key={key} className={rowClass || undefined}>
                      <td className="col-entered">
                        <label className="sheet-entered-target">
                          <input
                            type="checkbox"
                            checked={entered}
                            aria-label={`Mark ${row.form} line ${row.line} as entered`}
                            onChange={() => toggle(key)}
                          />
                        </label>
                      </td>
                      <th scope="row" className="td-mono col-line">
                        {row.line}
                      </th>
                      <td>
                        {onInspect && (!canInspectRow || canInspectRow(row)) ? (
                          <button
                            type="button"
                            className="sheet-inspect-btn"
                            aria-label={`Inspect ${row.form} line ${row.line} ${row.label}`}
                            onClick={(event) => {
                              if (!onInspect(row, event.currentTarget))
                                announce(`Calculation trace is unavailable for ${row.form} line ${row.line || row.label}.`);
                            }}
                          >
                            {row.label}
                          </button>
                        ) : (
                          row.label
                        )}
                      </td>
                      <td className="num">
                        <button
                          type="button"
                          className={`copy-amount${copied === key ? " is-copied" : ""}`}
                          aria-label={`Copy ${row.form} line ${row.line} amount ${formatUsd(row.amountCents)}`}
                          onClick={() => copy(key, row)}
                        >
                          {formatUsd(row.amountCents)}
                          <span className="copy-icon" aria-hidden="true">
                            {copied === key ? <CheckIcon size={13} /> : <CopyIcon />}
                          </span>
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </Fragment>
            ))
          )}
        </DataTable>
      ) : view === "runner" && filingPlan && result ? (
        <FilingRunner
          plan={filingPlan}
          lines={lines}
          result={result}
          provider={provider}
          onProviderChange={setChosenProvider}
          hideZero={hideZero}
        />
      ) : view === "wizard" && wizardSections ? (
        <WizardSectionsTable sections={wizardVisible} checkedSet={checkedSet} copied={copied} onToggle={toggle} onCopy={copyText} />
      ) : (
        <p className="review-empty" data-testid="wizard-plan-fallback" role="status">
          {view === "runner" ? "The filing runner" : "Wizard screen view"} is unavailable for this draft. Switch to By IRS form to continue.
        </p>
      )}
      {input && result && filingPlan && (
        <EFileGuide
          input={input}
          result={result}
          plan={filingPlan}
          provider={provider}
          onProviderChange={setChosenProvider}
          readiness={readiness}
          onServerReadiness={onServerReadiness}
          serverReadinessEpoch={serverReadinessEpoch}
        />
      )}
    </div>
  );
}
