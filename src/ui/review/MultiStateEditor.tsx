import { useState } from "react";
import { sumSafeCents } from "../../tax/core/money.js";
import { RATIO_ABOVE_ONE_STATES, type StateResidency, type TaxReturnInputDraft, US_STATE_CODES } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { stateName } from "../../tax/states/client.js";
import { Button, DataTable } from "../components/primitives.js";
import { formatCents } from "../shared/format-cents.js";
import {
  CO_SOURCE_MODIFIED_AMTI_ANCHOR,
  WA_CAPITAL_GAINS_CONFIRMED_ANCHOR,
  WA_MFS_STANDARD_DEDUCTION_ANCHOR,
} from "../shared/review-anchor-registry.js";
import { setReturnField } from "./editor-patch.js";
import {
  addResidencyEntry,
  changeResidencyKind,
  changeResidencyState,
  dateIssue,
  homeStateMissing,
  isResidencyKind,
  isResidencyStateCode,
  type MultiStateIssue,
  type MultiStateSummaryRow,
  multiStateSummaryRows,
  type OstcMoneyField,
  otherStateCreditValue,
  otherStatesFor,
  RESIDENCY_OPTIONS,
  type ResidencyKind,
  type ResidencyStateCode,
  ratioIssue,
  removeResidencyEntry,
  residencyEntries,
  residencyLabel,
  setOtherStateCredit,
  setResidencyDate,
  setResidencyMoney,
  setResidencyRatio,
  unusedStateCodes,
  validateResidencies,
} from "./multi-state-edits.js";
import { MoneyInput, TextInput } from "./ReviewInputs.js";
import { CheckboxField, SelectField } from "./ReviewSelect.js";
import { StateLocalFields } from "./StateLocalFields.js";
import "./multi-state-editor.css";

const stateOption = (code: ResidencyStateCode) => ({ value: code, label: `${code} · ${stateName(code)}` });
const STATE_OPTIONS = US_STATE_CODES.map(stateOption);

interface EditorProps {
  input: TaxReturnInputDraft;
  onChange: (next: TaxReturnInputDraft) => void;
}

function OstcFields({ input, index, entry, onChange }: EditorProps & { index: number; entry: StateResidency }) {
  const others = otherStatesFor(input, index);
  if (entry.residency === "nonresident" || others.length === 0) return null;
  const bind = (other: ResidencyStateCode, field: OstcMoneyField) => ({
    value: otherStateCreditValue(input, index, other, field),
    onChange: (cents: number | undefined) => onChange(setOtherStateCredit(input, index, other, field, cents)),
  });
  return (
    <fieldset className="multistate-ostc" data-testid={`multistate-ostc-${entry.state}`}>
      <legend>Credit for tax paid to other states</legend>
      <p className="field-hint">
        As a resident of {entry.state}, enter income that another state also taxed and the tax you paid there. Leave blank to let TaxHarness
        estimate it.
      </p>
      {others.map((other) => (
        <div key={other} className="multistate-grid">
          <MoneyInput
            id={`multistate-${entry.state}-ostc-${other}-income`}
            label={`Income taxed by both ${entry.state} and ${other}`}
            optional
            {...bind(other, "doubleTaxedIncomeCents")}
          />
          <MoneyInput
            id={`multistate-${entry.state}-ostc-${other}-tax`}
            label={`Tax paid to ${other}`}
            optional
            {...bind(other, "actualOtherStateTaxPaidCents")}
          />
        </div>
      ))}
    </fieldset>
  );
}

function SourcedIncomeFields({ input, index, entry, onChange }: EditorProps & { index: number; entry: StateResidency }) {
  if (entry.residency === "full_year") return null;
  const ratio = entry.apportionmentRatio;
  const allowsAboveOne = RATIO_ABOVE_ONE_STATES.has(entry.state);
  return (
    <div className="multistate-grid">
      {entry.residency === "part_year" &&
        (["startDate", "endDate"] as const).map((field) => (
          <TextInput
            key={field}
            id={`multistate-${entry.state}-${field}`}
            label={field === "startDate" ? "Residency start (YYYY-MM-DD)" : "Residency end (YYYY-MM-DD)"}
            value={entry[field]}
            optional
            validate={(text) => dateIssue(text.trim(), input.taxYear) === null}
            error={`Enter a real date in ${input.taxYear} as YYYY-MM-DD.`}
            onChange={(text) => onChange(setResidencyDate(input, index, field, text.trim() === "" ? undefined : text.trim()))}
          />
        ))}
      <MoneyInput
        id={`multistate-${entry.state}-source-income`}
        label={`Income sourced to ${entry.state}`}
        optional
        value={entry.stateSourceIncomeCents}
        onChange={(cents) => onChange(setResidencyMoney(input, index, "stateSourceIncomeCents", cents))}
      />
      <TextInput
        id={`multistate-${entry.state}-ratio`}
        label={allowsAboveOne ? "Income share (may exceed 1)" : "Income share (0 to 1)"}
        value={ratio === undefined ? "" : String(ratio)}
        optional
        validate={(text) => ratioIssue(text, entry.state) === null}
        error={allowsAboveOne ? "Enter a decimal share such as 0.25." : "Enter a share from 0 to 1."}
        sameValue={(draft) => draft.trim() !== "" && Number(draft) === ratio}
        onChange={(text) => onChange(setResidencyRatio(input, index, text.trim() === "" ? undefined : Number(text)))}
      />
      {entry.state === "CO" && (
        <MoneyInput
          id={CO_SOURCE_MODIFIED_AMTI_ANCHOR}
          label="Colorado modified AMTI (DR 0104AMT line 9)"
          signed
          optional
          value={entry.coSourceModifiedAmtiCents}
          onChange={(cents) => onChange(setResidencyMoney(input, index, "coSourceModifiedAmtiCents", cents))}
        />
      )}
    </div>
  );
}

function ResidencyEntryCard({
  input,
  index,
  entry,
  issues,
  calculated,
  onChange,
}: EditorProps & { index: number; entry: StateResidency; issues: readonly MultiStateIssue[]; calculated: boolean }) {
  const [stateError, setStateError] = useState<string | null>(null);
  function selectState(value: string) {
    if (!isResidencyStateCode(value)) return;
    if (value !== entry.state && residencyEntries(input).some((other) => other.state === value)) {
      setStateError(`${value} is already on this return. Edit that entry instead.`);
      return;
    }
    setStateError(null);
    onChange(changeResidencyState(input, index, value));
  }
  return (
    <li className="multistate-entry" data-testid={`multistate-entry-${entry.state}`}>
      <fieldset>
        <legend>
          {entry.state} · {residencyLabel(entry.residency)}
        </legend>
        <div className="multistate-grid">
          <SelectField
            label="State"
            value={entry.state}
            options={STATE_OPTIONS}
            error={stateError}
            testId={`multistate-${entry.state}-state`}
            onChange={selectState}
          />
          <SelectField
            label="Residency"
            value={entry.residency}
            options={RESIDENCY_OPTIONS}
            testId={`multistate-${entry.state}-residency`}
            onChange={(value) => isResidencyKind(value) && onChange(changeResidencyKind(input, index, value))}
          />
        </div>
        <SourcedIncomeFields input={input} index={index} entry={entry} onChange={onChange} />
        <OstcFields input={input} index={index} entry={entry} onChange={onChange} />
        {!calculated && (
          <p className="field-hint multistate-note" data-testid={`multistate-pending-${entry.state}`}>
            {entry.state} is not calculated yet. Check its residency dates and add income sourced to {entry.state} or an income share.
          </p>
        )}
        {issues.length > 0 && (
          <ul className="field-error multistate-entry-issues">
            {issues.map((issue) => (
              <li key={`${issue.field}-${issue.message}`}>{issue.message}</li>
            ))}
          </ul>
        )}
        <div className="multistate-entry-actions">
          <Button
            size="sm"
            variant="ghost"
            data-testid={`multistate-remove-${entry.state}`}
            onClick={() => onChange(removeResidencyEntry(input, index))}
          >
            Remove {entry.state}
          </Button>
        </div>
      </fieldset>
    </li>
  );
}

function AddStateRow({ input, onChange }: EditorProps) {
  const available = unusedStateCodes(input);
  const [code, setCode] = useState("");
  const [residency, setResidency] = useState<ResidencyKind>("nonresident");
  const selected = isResidencyStateCode(code) && available.includes(code) ? code : null;
  return (
    <div className="multistate-add" data-testid="multistate-add">
      <SelectField
        label="State to add"
        value={selected ?? ""}
        placeholder="Choose a state"
        options={available.map(stateOption)}
        testId="multistate-add-state"
        onChange={setCode}
      />
      <SelectField
        label="Residency for new state"
        value={residency}
        options={RESIDENCY_OPTIONS}
        testId="multistate-add-residency"
        onChange={(value) => isResidencyKind(value) && setResidency(value)}
      />
      <Button
        variant="outline"
        data-testid="multistate-add-button"
        disabled={selected === null}
        onClick={() => {
          if (selected === null) return;
          onChange(addResidencyEntry(input, selected, residency));
          setCode("");
        }}
      >
        Add state
      </Button>
    </div>
  );
}

const SUMMARY_COLUMNS = [
  { key: "state", label: "State" },
  { key: "residency", label: "Residency" },
  { key: "share", label: "Income share" },
  { key: "before", label: "Tax before credits" },
  { key: "credit", label: "Other-state credit" },
  { key: "net", label: "Net tax" },
];

function SummaryTable({ rows }: { rows: readonly MultiStateSummaryRow[] }) {
  const totalCredit = sumSafeCents(rows.map((row) => row.otherStateCreditCents));
  return (
    <div className="multistate-summary">
      <DataTable
        caption="Live state results"
        captionHidden={false}
        columns={SUMMARY_COLUMNS}
        wrapRegionLabel="Live state results"
        testId="multistate-summary"
      >
        {rows.map((row) => (
          <tr key={row.code} data-testid={`multistate-summary-${row.code}`}>
            <th scope="row">{row.code}</th>
            <td>{residencyLabel(row.residency)}</td>
            <td>{row.apportionmentRatio.toFixed(4)}</td>
            <td>{formatCents(row.taxBeforeCreditsCents)}</td>
            <td data-testid={`multistate-ostc-${row.code}-cents`} data-cents={row.otherStateCreditCents}>
              {formatCents(row.otherStateCreditCents)}
            </td>
            <td>{formatCents(row.netTaxCents)}</td>
          </tr>
        ))}
      </DataTable>
      <p className="visually-hidden" aria-live="polite" data-testid="multistate-ostc-total">
        Total other-state credit {formatCents(totalCredit)}
      </p>
    </div>
  );
}

function WashingtonCapitalGainsFields({ input, onChange }: EditorProps) {
  const isMfs = input.filingStatus === "mfs";
  return (
    <fieldset className="multistate-ostc" data-testid="wa-capital-gains-fields">
      <legend>Washington capital gains excise tax (RCW 82.87)</legend>
      {isMfs && (
        <MoneyInput
          id={WA_MFS_STANDARD_DEDUCTION_ANCHOR}
          label="Your share of the couple's WA standard deduction"
          optional
          help="Married individuals filing separately share one combined Washington capital gains standard deduction under RCW 82.87.060(1). Leave blank to default to 50%, or enter your agreed share."
          value={input.waMfsStandardDeductionCents}
          onChange={(cents) => onChange(setReturnField(input, "waMfsStandardDeductionCents", cents))}
        />
      )}
      <div id={WA_CAPITAL_GAINS_CONFIRMED_ANCHOR} tabIndex={-1}>
        <CheckboxField
          label="I reviewed Washington capital gains exemptions and want to include computed WA excise tax"
          checked={input.waCapitalGainsConfirmed === true}
          testId="wa-capital-gains-confirmed"
          onChange={(checked) => onChange(setReturnField(input, "waCapitalGainsConfirmed", checked ? true : undefined))}
        />
      </div>
    </fieldset>
  );
}

export function MultiStateEditor({ input, result, onChange }: EditorProps & { result?: TaxCalculationResult | null | undefined }) {
  const entries = residencyEntries(input);
  const issues = validateResidencies(input);
  const missingHome = homeStateMissing(input);
  const rows = multiStateSummaryRows(result);
  const hasWashington = entries.length > 0 ? entries.some((entry) => entry.state === "WA") : input.state === "WA";
  return (
    <section
      id="review-section-multistate"
      className="multistate-editor"
      tabIndex={-1}
      aria-labelledby="multistate-editor-title"
      data-testid="multistate-editor"
    >
      <h3 id="multistate-editor-title">States and residency</h3>
      {entries.length === 0 ? (
        <p className="field-hint">
          {input.state && input.state !== "none" ? `Single full-year ${input.state} return.` : "No state return."} Add a state if you moved
          or earned income in another state.
        </p>
      ) : (
        <ol className="multistate-entries">
          {entries.map((entry, index) => (
            <ResidencyEntryCard
              key={entry.state}
              input={input}
              index={index}
              entry={entry}
              issues={issues.filter((issue) => issue.index === index)}
              calculated={result?.stateReturns === undefined || rows.some((row) => row.code === entry.state)}
              onChange={onChange}
            />
          ))}
        </ol>
      )}
      {missingHome && (
        <p className="field-hint multistate-note" role="status">
          Your home state {missingHome} is not listed. Add it so TaxHarness prepares its return.
        </p>
      )}
      <AddStateRow input={input} onChange={onChange} />
      <StateLocalFields input={input} result={result} onChange={onChange} />
      {hasWashington && <WashingtonCapitalGainsFields input={input} onChange={onChange} />}
      {issues.length > 0 && (
        <p className="field-error" role="alert" data-testid="multistate-issues">
          {issues.length === 1 ? "1 state entry needs attention." : `${issues.length} state entries need attention.`}
        </p>
      )}
      {rows.length > 0 && <SummaryTable rows={rows} />}
    </section>
  );
}
