import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { Badge, Button } from "../components/primitives.js";
import { formatCents } from "../shared/format-cents.js";
import { FORM_8962_ANCHOR } from "../shared/review-anchor-registry.js";
import { setMarketplaceAnnual, setMarketplaceCoverage, setMarketplaceField } from "./advanced-edits.js";
import { keyedRows, MoneyGrid, type MoneySpec, ResultLine } from "./EditorKit.js";
import {
  addForm1095APolicy,
  type Form1095ACoverageRow,
  type Form1095ADraft,
  form1095ALifecycleStatus,
  form1095APolicyTitle,
  hasMixedCoverage,
  removeForm1095APolicy,
  setForm1095AAnnual,
  setForm1095AMeta,
  summarizeForm1095AMonths,
} from "./marketplace-edits.js";
import { CountInput, TextInput } from "./ReviewInputs.js";
import { CheckboxField, SelectField } from "./ReviewSelect.js";

interface MarketplaceFieldsProps {
  input: TaxReturnInputDraft;
  result?: TaxCalculationResult | null | undefined;
  onChange: (next: TaxReturnInputDraft) => void;
}

const ANNUAL_1095A: MoneySpec<keyof Form1095ACoverageRow> = [
  ["enrollmentPremiumsCents", "Enrollment premiums (1095-A column A)"],
  ["slcspCents", "Second-lowest cost silver plan (column B)"],
  ["aptcCents", "Advance premium tax credit paid (column C)"],
];

function PolicyCard({
  input,
  onChange,
  policy,
  index,
}: {
  input: TaxReturnInputDraft;
  onChange: (next: TaxReturnInputDraft) => void;
  policy: Form1095ADraft;
  index: number;
}) {
  const prefix = `advanced-marketplace-policy-${index}`;
  const title = form1095APolicyTitle(policy, index);
  const status = form1095ALifecycleStatus(policy);
  const monthlySummary = summarizeForm1095AMonths(policy);
  return (
    <li className="editor-card" data-testid={prefix}>
      <fieldset>
        <legend>
          {title}
          {status.corrected && (
            <>
              {" "}
              <Badge tone="warning" data-testid={`${prefix}-corrected`}>
                Corrected
              </Badge>
            </>
          )}
          {status.voided && (
            <>
              {" "}
              <Badge tone="danger" data-testid={`${prefix}-voided`}>
                Voided
              </Badge>
            </>
          )}
        </legend>
        <div className="editor-grid">
          <TextInput
            id={`${prefix}-marketplace`}
            label="Marketplace identifier"
            optional
            value={policy.marketplaceIdentifier}
            onChange={(value) => onChange(setForm1095AMeta(input, index, "marketplaceIdentifier", value))}
          />
          <TextInput
            id={`${prefix}-policy`}
            label="Policy number"
            optional
            value={policy.policyNumber}
            onChange={(value) => onChange(setForm1095AMeta(input, index, "policyNumber", value))}
          />
        </div>
        {monthlySummary ? (
          <>
            <dl className="editor-tiles" data-testid={`${prefix}-monthly-summary`}>
              <div>
                <dt>Coverage months</dt>
                <dd>{monthlySummary.monthCount}</dd>
              </div>
              <div>
                <dt>Enrollment premiums (col. A)</dt>
                <dd>{formatCents(monthlySummary.enrollmentPremiumsCents)}</dd>
              </div>
              <div>
                <dt>SLCSP (col. B)</dt>
                <dd>{formatCents(monthlySummary.slcspCents)}</dd>
              </div>
              <div>
                <dt>Advance credit (col. C)</dt>
                <dd>{formatCents(monthlySummary.aptcCents)}</dd>
              </div>
            </dl>
            <p className="field-hint" data-testid={`${prefix}-monthly-hint`}>
              Monthly 1095-A coverage rows are read-only here. Use the JSON inspector below for per-month edits.
            </p>
          </>
        ) : (
          <MoneyGrid
            prefix={prefix}
            fields={ANNUAL_1095A}
            values={policy.annual}
            onSet={(field, cents) => onChange(setForm1095AAnnual(input, index, field, cents ?? 0))}
          />
        )}
        <div className="editor-actions">
          <Button size="sm" variant="ghost" data-testid={`${prefix}-remove`} onClick={() => onChange(removeForm1095APolicy(input, index))}>
            Remove {title}
          </Button>
        </div>
      </fieldset>
    </li>
  );
}

export function MarketplaceFields({ input, result, onChange }: MarketplaceFieldsProps) {
  const form = input.form8962;
  const policies = keyedRows(input.form1095As ?? [], "1095a", (policy) => policy.id);
  const hasPolicies = policies.length > 0;
  const covered = form !== undefined || hasPolicies;
  const ptc = result?.federal.form8962;
  return (
    <fieldset id={FORM_8962_ANCHOR} className="editor-group" tabIndex={-1} data-testid="advanced-marketplace">
      <legend>Marketplace health insurance (Form 1095-A and Form 8962)</legend>
      <CheckboxField
        label="I had Marketplace coverage and received Form 1095-A"
        checked={covered}
        testId="advanced-marketplace-covered"
        onChange={(checked) => onChange(setMarketplaceCoverage(input, checked))}
      />
      {form && (
        <div className="editor-grid">
          <CountInput
            id="advanced-marketplace-family"
            label="Tax family size"
            max={20}
            value={form.familySize}
            onChange={(size) => onChange(setMarketplaceField(input, "familySize", Math.max(1, size)))}
          />
          <SelectField
            label="Where you lived"
            value={form.region ?? "contiguous"}
            options={[
              { value: "contiguous", label: "48 contiguous states or DC" },
              { value: "alaska", label: "Alaska" },
              { value: "hawaii", label: "Hawaii" },
            ]}
            onChange={(value) =>
              onChange(setMarketplaceField(input, "region", value === "alaska" || value === "hawaii" ? value : undefined))
            }
          />
        </div>
      )}
      {hasMixedCoverage(input.form1095As ?? []) && (
        <p className="field-hint">
          Policy card edits spread annual totals across all 12 months and use one column B benchmark per month, preferring monthly entries.
          Verify coverage dates and amounts before filing. Use the JSON inspector for uneven or partial-year coverage.
        </p>
      )}
      {hasPolicies && (
        <ol className="editor-cards" data-testid="advanced-marketplace-policies">
          {policies.map(({ item, index, key }) => (
            <PolicyCard key={key} input={input} onChange={onChange} policy={item} index={index} />
          ))}
        </ol>
      )}
      {!hasPolicies && form && !form.months && (
        <MoneyGrid
          prefix="advanced-marketplace"
          fields={ANNUAL_1095A}
          values={form.annual}
          onSet={(field, cents) => onChange(setMarketplaceAnnual(input, field, cents ?? 0))}
        />
      )}
      {!hasPolicies && form?.months && <p className="field-hint">Monthly 1095-A amounts entered in the JSON inspector are used.</p>}
      {covered && (
        <div className="editor-actions">
          <Button
            size="sm"
            variant="outline"
            data-testid="advanced-marketplace-add-policy"
            onClick={() => onChange(addForm1095APolicy(input))}
          >
            Add Form 1095-A policy
          </Button>
        </div>
      )}
      <ResultLine label="Premium tax credit allowed" cents={ptc?.totalPtcCents} testId="advanced-result-ptc" />
      <ResultLine label="Excess advance credit to repay" cents={ptc?.excessAptcRepaymentCents || undefined} testId="advanced-result-aptc" />
    </fieldset>
  );
}
