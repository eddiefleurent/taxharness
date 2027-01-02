import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { Badge } from "../components/primitives.js";
import { formatCents } from "../shared/format-cents.js";
import {
  MFS_LIVED_APART_ANCHOR,
  MFS_SPOUSE_ITEMIZING_ANCHOR,
  NON_ITEMIZER_CHARITABLE_ANCHOR,
  SCHEDULE_A_ANCHOR,
  STATE_REFUND_WORKSHEET_ANCHOR,
  STATE_REFUND_WORKSHEET_ID,
} from "../shared/review-anchor-registry.js";
import {
  type DeductionComparison,
  type DependentCareMoneyField,
  deductionComparison,
  NON_ITEMIZER_CHARITY_FIRST_TAX_YEAR,
  OBBB_FIRST_TAX_YEAR,
  type ObbbFlagField,
  type ObbbMoneyField,
  type ScheduleAMoneyField,
  setDeductionChoice,
  setDependentCareMoney,
  setDependentCarePersons,
  setMfsLivedApartChoice,
  setMortgageGrandfathered,
  setObbbFlag,
  setObbbMoney,
  setScheduleAMoney,
  validateDeductions,
} from "./deduction-edits.js";
import { CountInput, MoneyInput } from "./ReviewInputs.js";
import { CheckboxField, ChoiceGroup } from "./ReviewSelect.js";
import "./deductions-editor.css";

interface EditorProps {
  input: TaxReturnInputDraft;
  onChange: (next: TaxReturnInputDraft) => void;
}

type FieldSpec<F extends string> = readonly (readonly [F, string])[];

const SCHEDULE_A_GROUPS: readonly { title: string; fields: FieldSpec<ScheduleAMoneyField> }[] = [
  {
    title: "Taxes you paid (SALT)",
    fields: [
      ["stateAndLocalTaxesCents", "State and local income or sales tax"],
      ["realEstateTaxesCents", "Real estate taxes"],
      ["personalPropertyTaxesCents", "Personal property taxes"],
    ],
  },
  {
    title: "Home mortgage",
    fields: [
      ["mortgageInterestCents", "Mortgage interest (Form 1098 box 1)"],
      ["mortgageInsurancePremiumsCents", "Mortgage insurance premiums"],
      ["mortgageAverageBalanceCents", "Average mortgage principal balance"],
      ["mortgagePreDec2017AverageBalanceCents", "Balance borrowed before Dec 16, 2017"],
      ["mortgagePostDec2017AverageBalanceCents", "Balance borrowed after Dec 15, 2017 or refinanced above it"],
    ],
  },
  {
    title: "Gifts, medical and other",
    fields: [
      ["charitableCashCents", "Charitable gifts by cash or check"],
      ["charitableNonCashCents", "Charitable gifts other than cash"],
      ["medicalExpensesCents", "Medical and dental expenses (before the AGI floor)"],
      ["otherItemizedCents", "Other itemized deductions"],
    ],
  },
];

const OBBB_FIELDS: FieldSpec<ObbbMoneyField> = [
  ["qualifiedTipsCents", "Qualified tips"],
  ["qualifiedOvertimeCents", "Qualified overtime premium pay"],
  ["qualifiedAutoLoanInterestCents", "Interest on a new US-assembled car loan"],
];

const DEPENDENT_CARE_FIELDS: FieldSpec<DependentCareMoneyField> = [
  ["dependentCareExpensesCents", "Care expenses you paid"],
  ["employerDependentCareBenefitsCents", "Employer dependent care benefits (W-2 box 10)"],
];

function comparisonSummary({ used, standardCents, itemizedCents, deductionCents }: DeductionComparison): string {
  const gap = formatCents(Math.abs(standardCents - itemizedCents));
  if (used === "itemized") {
    return itemizedCents >= standardCents
      ? `Itemizing: Schedule A deducts ${formatCents(deductionCents)}, ${gap} more than the standard deduction.`
      : `Itemizing by choice: Schedule A deducts ${formatCents(deductionCents)}, ${gap} less than the standard deduction.`;
  }
  return itemizedCents < standardCents
    ? `Standard deduction: ${formatCents(deductionCents)}. Itemized deductions would need ${gap} more to beat it.`
    : `Standard deduction: ${formatCents(deductionCents)}. With the Form 1040 line 12f charitable deduction it still beats itemizing.`;
}

function ComparisonCard({ comparison }: { comparison: DeductionComparison }) {
  const tiles = [
    { key: "standard", label: "Standard deduction", cents: comparison.standardCents },
    { key: "itemized", label: "Itemized deductions", cents: comparison.itemizedCents },
  ] as const;
  const summary = comparisonSummary(comparison);
  return (
    <div className="deductions-compare" data-testid="deduction-comparison" data-used={comparison.used}>
      <div className="deductions-compare-tiles">
        {tiles.map((tile) => (
          <div
            key={tile.key}
            className={tile.key === comparison.used ? "deductions-tile is-used" : "deductions-tile"}
            data-testid={`deduction-${tile.key}-cents`}
            data-cents={tile.cents}
          >
            <span className="deductions-tile-label">
              {tile.label}
              {tile.key === comparison.used && <Badge tone="success">In use</Badge>}
            </span>
            <span className="deductions-tile-amount">{formatCents(tile.cents)}</span>
          </div>
        ))}
      </div>
      <p className="field-hint" aria-live="polite" data-testid="deduction-summary">
        {summary}
      </p>
    </div>
  );
}

function ScheduleAFields({ input, onChange }: EditorProps) {
  const scheduleA = input.scheduleA;
  return (
    <fieldset id={SCHEDULE_A_ANCHOR} className="deductions-group" tabIndex={-1} data-testid="deductions-schedule-a">
      <legend>Itemized deductions (Schedule A)</legend>
      {SCHEDULE_A_GROUPS.map((group) => (
        <div key={group.title} className="deductions-subgroup">
          <h4>{group.title}</h4>
          <div className="deductions-grid">
            {group.fields.map(([field, label]) => (
              <MoneyInput
                key={field}
                id={`deductions-${field}`}
                label={label}
                optional
                value={scheduleA?.[field]}
                onChange={(cents) => onChange(setScheduleAMoney(input, field, cents))}
              />
            ))}
          </div>
        </div>
      ))}
      <CheckboxField
        label="Mortgage taken out before Dec 16, 2017 (or its refinance) keeps the $1 million limit"
        checked={scheduleA?.mortgagePreDec2017Grandfathered === true}
        testId="deductions-mortgage-grandfathered"
        onChange={(checked) => onChange(setMortgageGrandfathered(input, checked))}
      />
      <CheckboxField
        label="Itemize even if the standard deduction is larger"
        checked={input.electItemized === true}
        testId="deductions-elect-itemized"
        onChange={(checked) => onChange(setDeductionChoice(input, "electItemized", checked ? true : undefined))}
      />
    </fieldset>
  );
}

function SpouseItemizingChoice({ input, onChange }: EditorProps) {
  if (input.filingStatus !== "mfs") return null;
  const value = input.spouseItemizes === undefined ? undefined : input.spouseItemizes ? "yes" : "no";
  return (
    <ChoiceGroup
      id={MFS_SPOUSE_ITEMIZING_ANCHOR}
      legend="Does your spouse itemize on their separate return? If yes, you must itemize too."
      value={value}
      testId="deductions-spouse-itemizes"
      options={[
        { value: "yes", label: "Yes, my spouse itemizes" },
        { value: "no", label: "No" },
      ]}
      onChange={(choice) => onChange(setDeductionChoice(input, "spouseItemizes", choice === "yes"))}
    />
  );
}

function MfsLivedApartChoice({ input, onChange }: EditorProps) {
  if (input.filingStatus !== "mfs") return null;
  const value = input.mfsLivedApartAllYear === undefined ? undefined : input.mfsLivedApartAllYear ? "yes" : "no";
  return (
    <ChoiceGroup
      id={MFS_LIVED_APART_ANCHOR}
      legend="Did you live apart from your spouse for the entire year?"
      value={value}
      testId="deductions-mfs-lived-apart"
      options={[
        { value: "yes", label: "Yes, we lived apart all year" },
        { value: "no", label: "No, we lived together at some point" },
      ]}
      onChange={(choice) => onChange(setMfsLivedApartChoice(input, choice === "yes"))}
    />
  );
}

function NonItemizerCharitableFields({ input, comparison, onChange }: EditorProps & { comparison: DeductionComparison | null }) {
  if (input.taxYear < NON_ITEMIZER_CHARITY_FIRST_TAX_YEAR) return null;
  return (
    <fieldset
      id={NON_ITEMIZER_CHARITABLE_ANCHOR}
      className="deductions-group"
      tabIndex={-1}
      data-testid="deductions-non-itemizer-charitable"
    >
      <legend>Charitable deduction for non-itemizers (Form 1040 line 12f)</legend>
      <p className="field-hint">
        Starting in 2026 (IRC § 170(p)), filers taking the standard deduction can deduct qualifying cash gifts separately from Schedule 1-A.
      </p>
      <div className="deductions-grid">
        <MoneyInput
          id="deductions-nonItemizerCharitableCashCents"
          label="Cash gifts to charity if you take the standard deduction"
          optional
          value={input.obbbDeductions?.nonItemizerCharitableCashCents}
          onChange={(cents) => onChange(setObbbMoney(input, "nonItemizerCharitableCashCents", cents))}
        />
      </div>
      {comparison && (
        <dl className="deductions-lines" data-testid="deductions-12f-results">
          <div data-testid="deductions-12f-total" data-cents={comparison.nonItemizerCharitableCents}>
            <dt>Form 1040 line 12f charitable deduction</dt>
            <dd>{formatCents(comparison.nonItemizerCharitableCents)}</dd>
          </div>
        </dl>
      )}
    </fieldset>
  );
}

function Schedule1AFields({ input, comparison, onChange }: EditorProps & { comparison: DeductionComparison | null }) {
  if (input.taxYear < OBBB_FIRST_TAX_YEAR) {
    return <p className="field-hint">Schedule 1-A deductions for tips, overtime, car loan interest and seniors start in 2025.</p>;
  }
  const obbb = input.obbbDeductions;
  const flags: FieldSpec<ObbbFlagField> = [
    ["primaryAge65OrOlder", "I was 65 or older at the end of the year"],
    ...(input.filingStatus === "mfj" ? ([["spouseAge65OrOlder", "My spouse was 65 or older at the end of the year"]] as const) : []),
  ];
  const lines = comparison?.schedule1a.filter((line) => line.cents > 0) ?? [];
  return (
    <fieldset className="deductions-group" data-testid="deductions-schedule-1a">
      <legend>Schedule 1-A deductions (tips, overtime, car loans, seniors)</legend>
      {input.filingStatus === "mfs" && (
        <p className="field-hint">
          Married filing separately can't take the tips, overtime or senior deductions. Car loan interest still counts.
        </p>
      )}
      <div className="deductions-grid">
        {OBBB_FIELDS.map(([field, label]) => (
          <MoneyInput
            key={field}
            id={`deductions-${field}`}
            label={label}
            optional
            value={obbb?.[field]}
            onChange={(cents) => onChange(setObbbMoney(input, field, cents))}
          />
        ))}
      </div>
      {flags.map(([field, label]) => {
        const age = field === "primaryAge65OrOlder" ? input.primaryAge : input.spouseAge;
        return (
          <CheckboxField
            key={field}
            label={label}
            checked={obbb?.[field] === true}
            hint={age === undefined ? undefined : `The return lists age ${age}, which TaxHarness uses instead of this box.`}
            testId={`deductions-${field}`}
            onChange={(checked) => onChange(setObbbFlag(input, field, checked))}
          />
        );
      })}
      {comparison && (
        <dl className="deductions-lines" data-testid="deductions-schedule-1a-results">
          {lines.map((line) => (
            <div key={line.key} data-testid={`deductions-1a-${line.key}`} data-cents={line.cents}>
              <dt>{line.label}</dt>
              <dd>{formatCents(line.cents)}</dd>
            </div>
          ))}
          <div data-testid="deductions-1a-total" data-cents={comparison.schedule1aTotalCents}>
            <dt>Schedule 1-A total</dt>
            <dd>{formatCents(comparison.schedule1aTotalCents)}</dd>
          </div>
        </dl>
      )}
    </fieldset>
  );
}

function DependentCareFields({ input, onChange }: EditorProps) {
  return (
    <fieldset className="deductions-group" data-testid="deductions-dependent-care">
      <legend>Child and dependent care (Form 2441)</legend>
      <div className="deductions-grid">
        {DEPENDENT_CARE_FIELDS.map(([field, label]) => (
          <MoneyInput
            key={field}
            id={`deductions-${field}`}
            label={label}
            optional
            value={input[field]}
            onChange={(cents) => onChange(setDependentCareMoney(input, field, cents))}
          />
        ))}
        <CountInput
          id="deductions-dependentCareQualifyingPersons"
          label="Qualifying people cared for"
          value={input.dependentCareQualifyingPersons}
          onChange={(count) => onChange(setDependentCarePersons(input, count))}
        />
      </div>
    </fieldset>
  );
}

function StateRefundWorksheetFields({ input, onChange }: EditorProps) {
  const itemized =
    input.priorYearStateRefundWorksheet?.itemizedDeductions ??
    input.priorYearStateRefundWorksheet?.priorYearItemizedDeductions ??
    input.priorYearItemizedDeductions;
  const value = itemized === undefined ? undefined : itemized ? "yes" : "no";
  return (
    <fieldset id={STATE_REFUND_WORKSHEET_ID} className="deductions-group" tabIndex={-1} data-testid="deductions-state-refund-worksheet">
      <legend>Prior-year state tax refund worksheet (Form 1099-G)</legend>
      <ChoiceGroup
        id={STATE_REFUND_WORKSHEET_ANCHOR}
        legend="Did you itemize deductions on your prior-year federal return?"
        value={value}
        testId="deductions-prior-year-itemized"
        options={[
          { value: "yes", label: "Yes, I itemized last year" },
          { value: "no", label: "No, I took the standard deduction" },
        ]}
        onChange={(choice) => {
          const nextItemized = choice === "yes";
          onChange({
            ...input,
            priorYearItemizedDeductions: nextItemized,
            ...(input.priorYearStateRefundWorksheet
              ? { priorYearStateRefundWorksheet: { ...input.priorYearStateRefundWorksheet, itemizedDeductions: nextItemized } }
              : {}),
          });
        }}
      />
    </fieldset>
  );
}

export function DeductionsEditor({ input, result, onChange }: EditorProps & { result?: TaxCalculationResult | null | undefined }) {
  const comparison = deductionComparison(input, result);
  const issues = validateDeductions(input);
  return (
    <section
      id="review-section-obbb"
      className="deductions-editor"
      tabIndex={-1}
      aria-labelledby="deductions-editor-title"
      data-testid="deductions-editor"
    >
      <h3 id="deductions-editor-title">Deductions</h3>
      {comparison && <ComparisonCard comparison={comparison} />}
      <ScheduleAFields input={input} onChange={onChange} />
      <SpouseItemizingChoice input={input} onChange={onChange} />
      <MfsLivedApartChoice input={input} onChange={onChange} />
      <StateRefundWorksheetFields input={input} onChange={onChange} />
      <NonItemizerCharitableFields input={input} comparison={comparison} onChange={onChange} />
      <Schedule1AFields input={input} comparison={comparison} onChange={onChange} />
      <DependentCareFields input={input} onChange={onChange} />
      {issues.length > 0 && (
        <ul className="field-error deductions-issues" role="alert" data-testid="deductions-issues">
          {issues.map((issue) => (
            <li key={`${issue.field}-${issue.message}`}>{issue.message}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
