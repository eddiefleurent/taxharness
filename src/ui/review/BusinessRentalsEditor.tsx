import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { Button } from "../components/primitives.js";
import { formatCents } from "../shared/format-cents.js";
import { QBI_ANCHOR, SCHEDULE_C_ANCHOR, SCHEDULE_E_ANCHOR } from "../shared/review-anchor-registry.js";
import { ScheduleCCard, ScheduleECard } from "./BusinessRecordCards.js";
import {
  addScheduleCBusiness,
  addScheduleEProperty,
  type BusinessSummary,
  businessSummary,
  type QbiMoneyField,
  setQbiFlag,
  setQbiMoney,
  validateBusinesses,
} from "./business-edits.js";
import { MoneyInput } from "./ReviewInputs.js";
import { CheckboxField } from "./ReviewSelect.js";
import "./business-rentals-editor.css";

interface EditorProps {
  input: TaxReturnInputDraft;
  onChange: (next: TaxReturnInputDraft) => void;
}

const QBI_MONEY: readonly (readonly [QbiMoneyField, string])[] = [
  ["qbiW2WagesCents", "W-2 wages for QBI (overrides the business totals)"],
  ["qbiUbiaCents", "UBIA of qualified property (overrides the business totals)"],
  ["priorQbiLossCarryforwardCents", "QBI loss carried over from last year"],
];

function withKeys<T extends { id?: string | undefined }>(items: readonly T[], prefix: string) {
  return items.map((item, index) => ({ item, index, key: item.id ?? `${prefix}-${index}` }));
}

function SummaryList({ summary }: { summary: BusinessSummary }) {
  const rows = [
    { key: "schedule-c", label: "Schedule C net profit", cents: summary.scheduleCNetProfitCents },
    { key: "se-tax", label: "Self-employment tax (Schedule SE)", cents: summary.seTaxCents },
    { key: "schedule-e", label: "Schedule E rental and royalty income", cents: summary.scheduleEIncomeCents },
    { key: "passive", label: "Passive loss not allowed this year", cents: summary.passiveLossDisallowedCents },
    { key: "qbi", label: "QBI deduction (Form 8995)", cents: summary.qbiDeductionCents },
  ];
  return (
    <>
      <dl className="business-summary" data-testid="business-summary">
        {rows.map((row) => (
          <div key={row.key} data-testid={`business-summary-${row.key}`} data-cents={row.cents}>
            <dt>{row.label}</dt>
            <dd>{formatCents(row.cents)}</dd>
          </div>
        ))}
      </dl>
      <p className="visually-hidden" aria-live="polite">
        Schedule C net profit {formatCents(summary.scheduleCNetProfitCents)}, self-employment tax {formatCents(summary.seTaxCents)}, rental
        income {formatCents(summary.scheduleEIncomeCents)}, QBI deduction {formatCents(summary.qbiDeductionCents)}.
      </p>
    </>
  );
}

function ScheduleCSection({ input, onChange }: EditorProps) {
  const businesses = withKeys(input.scheduleCBusinesses ?? [], "schedule-c");
  const scalar = input.scheduleCNetProfitCents ?? 0;
  return (
    <fieldset id={SCHEDULE_C_ANCHOR} className="business-group" tabIndex={-1} data-testid="business-schedule-c">
      <legend>Businesses (Schedule C)</legend>
      {businesses.length === 0 && <p className="field-hint">No Schedule C businesses yet.</p>}
      {businesses.length > 0 && (
        <ol className="business-cards">
          {businesses.map(({ item, index, key }) => (
            <ScheduleCCard key={key} input={input} index={index} business={item} onChange={onChange} />
          ))}
        </ol>
      )}
      {scalar !== 0 && (
        <MoneyInput
          id="business-scheduleCNetProfitCents"
          label="Other Schedule C net profit entered without a business"
          signed
          value={scalar}
          onChange={(cents) => onChange({ ...input, scheduleCNetProfitCents: cents ?? 0 })}
        />
      )}
      <div>
        <Button size="sm" variant="outline" data-testid="business-add-schedule-c" onClick={() => onChange(addScheduleCBusiness(input))}>
          Add business
        </Button>
      </div>
    </fieldset>
  );
}

function ScheduleESection({ input, onChange }: EditorProps) {
  const properties = withKeys(input.scheduleEProperties ?? [], "schedule-e");
  return (
    <fieldset id={SCHEDULE_E_ANCHOR} className="business-group" tabIndex={-1} data-testid="business-schedule-e">
      <legend>Rental properties (Schedule E)</legend>
      {properties.length === 0 && <p className="field-hint">No Schedule E rental properties yet.</p>}
      {properties.length > 0 && (
        <ol className="business-cards">
          {properties.map(({ item, index, key }) => (
            <ScheduleECard key={key} input={input} index={index} property={item} onChange={onChange} />
          ))}
        </ol>
      )}
      <div>
        <Button size="sm" variant="outline" data-testid="business-add-schedule-e" onClick={() => onChange(addScheduleEProperty(input))}>
          Add rental property
        </Button>
      </div>
    </fieldset>
  );
}

function QbiSection({ input, onChange }: EditorProps) {
  return (
    <fieldset id={QBI_ANCHOR} className="business-group" tabIndex={-1} data-testid="business-qbi">
      <legend>Qualified business income (Form 8995)</legend>
      <CheckboxField
        label="My Schedule C business is a specified service trade or business (SSTB)"
        hint="For example health, law, accounting, consulting or financial services. Above the income threshold an SSTB gets a smaller QBI deduction."
        checked={input.qbiIsSstb === true}
        testId="business-qbi-sstb"
        onChange={(checked) => onChange(setQbiFlag(input, "qbiIsSstb", checked))}
      />
      <CheckboxField
        label="I materially participated in my Schedule C business for QBI"
        checked={input.qbiMaterialParticipation !== false}
        testId="business-qbi-material"
        onChange={(checked) => onChange(setQbiFlag(input, "qbiMaterialParticipation", checked))}
      />
      <div className="business-grid">
        {QBI_MONEY.map(([field, label]) => (
          <MoneyInput
            key={field}
            id={`business-${field}`}
            label={label}
            optional
            value={input[field]}
            onChange={(cents) => onChange(setQbiMoney(input, field, cents))}
          />
        ))}
      </div>
    </fieldset>
  );
}

export function BusinessRentalsEditor({ input, result, onChange }: EditorProps & { result?: TaxCalculationResult | null | undefined }) {
  const summary = businessSummary(result);
  const issues = validateBusinesses(input);
  return (
    <section
      id="review-section-business-rentals"
      className="business-editor"
      tabIndex={-1}
      aria-labelledby="business-editor-title"
      data-testid="business-rentals-editor"
    >
      <h3 id="business-editor-title">Business, rentals and QBI</h3>
      {summary && <SummaryList summary={summary} />}
      <ScheduleCSection input={input} onChange={onChange} />
      <ScheduleESection input={input} onChange={onChange} />
      <QbiSection input={input} onChange={onChange} />
      {issues.length > 0 && (
        <ul className="field-error business-issues" role="alert" data-testid="business-issues">
          {issues.map((issue) => (
            <li key={`${issue.anchor}-${issue.message}`}>{issue.message}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
