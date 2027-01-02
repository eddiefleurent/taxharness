import { useState } from "react";
import { sumSafeCents } from "../../tax/core/money.js";
import { formatCents } from "../shared/format-cents.js";
import {
  CARRYOVER_LEDGER_REVIEWED_ANCHOR,
  FORM_2210_PENALTY_RESOLUTION_ANCHOR,
  FORM_2210_UNDERPAYMENT_ANCHOR,
  PRIVATE_ACTIVITY_BOND_CONFIRM_ANCHOR,
  SCHEDULE_D_RATE_GAIN_ANCHOR,
} from "../shared/review-anchor-registry.js";
import type { AdvancedEditorProps } from "./AdvancedFormsEditor.js";
import {
  type Form8606Draft,
  privateActivityBondCents,
  safeHarborText,
  setForm2210Field,
  setForm8606Field,
  setPriorYearTax,
  techImpact,
  validateTech,
} from "./advanced-edits.js";
import { announceRows, EditorSection, ImpactTiles, IssueList, MoneyGrid, type MoneySpec, ResultLine } from "./EditorKit.js";
import { isJoint, type Owner, setReturnField } from "./editor-patch.js";
import { MoneyInput } from "./ReviewInputs.js";
import { CheckboxField } from "./ReviewSelect.js";

const TECH_SECTION_ID = "review-section-tech";

type AmtField = "isoBargainElementCents" | "privateActivityBondInterestCents" | "priorYearAmtCreditCents";

const AMT_FIELDS: MoneySpec<AmtField> = [
  ["isoBargainElementCents", "ISO bargain element (exercised and held at year end)"],
  ["privateActivityBondInterestCents", "Private activity bond interest not on a 1099"],
  ["priorYearAmtCreditCents", "Prior-year AMT credit available (Form 8801)"],
];
const IRA_BASIS: Record<Owner, MoneySpec<keyof Form8606Draft>> = {
  primary: [
    ["nondeductibleBasisCents", "Nondeductible contributions this year"],
    ["priorBasisCents", "Basis from earlier years (last year's line 14)"],
    ["yearEndTraditionalIraValueCents", "Value of all traditional, SEP and SIMPLE IRAs on Dec 31"],
    ["traditionalIraDistributionsCents", "Traditional IRA distributions this year"],
    ["rothConversionCents", "Amount converted to a Roth IRA"],
  ],
  spouse: [
    ["nondeductibleBasisCents", "Spouse's nondeductible contributions this year"],
    ["priorBasisCents", "Spouse's basis from earlier years"],
    ["yearEndTraditionalIraValueCents", "Spouse's traditional IRA value on Dec 31"],
    ["traditionalIraDistributionsCents", "Spouse's traditional IRA distributions"],
    ["rothConversionCents", "Spouse's Roth conversion"],
  ],
};

function EstimatedTaxFields({ input, result, onChange }: AdvancedEditorProps) {
  const form = input.form2210;
  const outcome = safeHarborText(result);
  return (
    <fieldset id={FORM_2210_UNDERPAYMENT_ANCHOR} className="editor-group" tabIndex={-1} data-testid="tech-estimated">
      <legend>Estimated tax and underpayment penalty (Form 2210)</legend>
      <div className="editor-grid">
        <MoneyInput
          id="tech-estimated-payments"
          label="Federal estimated tax payments made"
          optional
          value={input.fedEstimatedPaymentsCents}
          onChange={(cents) => onChange(setReturnField(input, "fedEstimatedPaymentsCents", cents))}
        />
        <MoneyInput
          id="tech-prior-year-tax"
          label="Last year's total tax (Form 1040 line 24)"
          optional
          value={form?.priorYearTaxCents}
          onChange={(cents) => onChange(setPriorYearTax(input, cents))}
        />
        <MoneyInput
          id="tech-prior-year-agi"
          label="Last year's adjusted gross income"
          signed
          optional
          value={form?.priorYearAgiCents}
          onChange={(cents) => onChange(setForm2210Field(input, "priorYearAgiCents", cents))}
        />
      </div>
      {outcome && (
        <p className="field-hint" data-testid="tech-safe-harbor">
          {outcome}
        </p>
      )}
      <div id={FORM_2210_PENALTY_RESOLUTION_ANCHOR} tabIndex={-1}>
        <CheckboxField
          label="Let the IRS figure any penalty and bill me"
          checked={form?.letIrsCalculatePenalty === true}
          testId="tech-irs-penalty"
          onChange={(checked) => onChange(setForm2210Field(input, "letIrsCalculatePenalty", checked || undefined))}
        />
        {form?.priorYearTaxCents === undefined && form?.letIrsCalculatePenalty !== true && (
          <p className="field-hint">Enter last year's tax to check the safe harbor or choose IRS penalty billing.</p>
        )}
      </div>
      <ResultLine
        label="Required annual payment"
        cents={result?.federal.form2210?.requiredAnnualPaymentCents}
        testId="tech-result-required"
      />
      <ResultLine label="Estimated tax penalty" cents={result?.federal.form2210?.estimatedPenaltyCents} testId="tech-result-penalty" />
    </fieldset>
  );
}

function AmtFields({ input, result, onChange }: AdvancedEditorProps) {
  const bondCents = privateActivityBondCents(input);
  return (
    <fieldset id={PRIVATE_ACTIVITY_BOND_CONFIRM_ANCHOR} className="editor-group" tabIndex={-1} data-testid="tech-amt">
      <legend>Alternative minimum tax (Form 6251)</legend>
      <MoneyGrid
        prefix="tech-amt"
        fields={AMT_FIELDS}
        values={input}
        onSet={(field, cents) => onChange(setReturnField(input, field, cents))}
      />
      {bondCents > 0 && (
        <>
          <CheckboxField
            label={`Include ${formatCents(bondCents)} of private activity bond interest in AMT (Form 6251 line 2g)`}
            checked={input.privateActivityBondAmtConfirmed === true}
            testId="tech-pab-confirm"
            onChange={(checked) => onChange(setReturnField(input, "privateActivityBondAmtConfirmed", checked || undefined))}
          />
          <MoneyInput
            id="tech-pab-excluded"
            label="Bond interest excluded from AMT (2009 and 2010 issues, refundings)"
            optional
            value={input.privateActivityBondExcludedCents}
            onChange={(cents) => onChange(setReturnField(input, "privateActivityBondExcludedCents", cents))}
          />
        </>
      )}
      <ResultLine label="Alternative minimum tax" cents={result?.federal.amtCents} testId="tech-result-amt" />
      <ResultLine
        label="AMT credit carried forward"
        cents={result?.federal.amtCreditCarryforwardOutCents || undefined}
        testId="tech-result-amt-carry"
      />
    </fieldset>
  );
}

function IraBasisFields({ input, result, onChange }: AdvancedEditorProps) {
  const people: readonly Owner[] = isJoint(input) ? ["primary", "spouse"] : ["primary"];
  return (
    <fieldset id="review-section-tech-form8606" className="editor-group" tabIndex={-1} data-testid="tech-ira-basis">
      <legend>IRA basis and nondeductible contributions (Form 8606)</legend>
      {people.map((who) => {
        const form = who === "spouse" ? input.spouseForm8606 : input.form8606;
        const outcome = who === "spouse" ? result?.federal.spouseForm8606 : result?.federal.form8606;
        return (
          <div key={who} className="editor-group">
            <MoneyGrid
              prefix={`tech-8606-${who}`}
              fields={IRA_BASIS[who]}
              values={form}
              onSet={(field, cents) => onChange(setForm8606Field(input, who, field, cents))}
            />
            <ResultLine
              label={who === "spouse" ? "Spouse's taxable conversion and distributions" : "Taxable conversion and distributions"}
              cents={outcome ? sumSafeCents([outcome.taxableConversionCents, outcome.taxableTraditionalIraDistributionsCents]) : undefined}
              testId={`tech-result-8606-${who}`}
            />
            <ResultLine
              label={who === "spouse" ? "Spouse's basis carried to next year" : "Basis carried to next year"}
              cents={outcome?.remainingBasisCarryforwardCents}
              testId={`tech-result-8606-${who}-basis`}
            />
          </div>
        );
      })}
    </fieldset>
  );
}

function ScheduleDAndCarryoverFields({ input, onChange }: AdvancedEditorProps) {
  const ledger = input.carryoverLedger;
  return (
    <fieldset className="editor-group" data-testid="tech-schedule-d-carryover">
      <legend>Schedule D rate gains and opening carryovers</legend>
      <div id={SCHEDULE_D_RATE_GAIN_ANCHOR} tabIndex={-1}>
        <CheckboxField
          label="Confirm $0 of 28% collectibles gain and $0 of 25% unrecaptured section 1250 gain on Schedule D"
          checked={input.scheduleDRateGainConfirmed === true}
          testId="tech-schedule-d-rate-gain-confirmed"
          onChange={(checked) => onChange(setReturnField(input, "scheduleDRateGainConfirmed", checked ? true : undefined))}
        />
      </div>
      <div id={CARRYOVER_LEDGER_REVIEWED_ANCHOR} tabIndex={-1}>
        {ledger ? (
          <CheckboxField
            label="I reviewed the opening carryover ledger against prior returns"
            checked={ledger.reviewed === true}
            testId="tech-carryover-ledger-reviewed"
            onChange={(checked) => onChange({ ...input, carryoverLedger: { ...ledger, reviewed: checked } })}
          />
        ) : (
          <p className="field-hint">No opening carryover ledger is attached to this return.</p>
        )}
      </div>
    </fieldset>
  );
}

export function TechInvestorEditor(props: AdvancedEditorProps) {
  const { input, result } = props;
  const [initiallyOpen] = useState(() => ({
    estimated: input.form2210 !== undefined || (input.fedEstimatedPaymentsCents ?? 0) > 0,
    amt: (input.isoBargainElementCents ?? 0) > 0 || privateActivityBondCents(input) > 0 || (input.priorYearAmtCreditCents ?? 0) > 0,
    basis: input.form8606 !== undefined || input.spouseForm8606 !== undefined,
    carryovers: input.carryoverLedger !== undefined || input.scheduleDRateGainConfirmed !== undefined,
  }));
  const impact = techImpact(result);
  return (
    <section
      id={TECH_SECTION_ID}
      className="editor-panel"
      tabIndex={-1}
      aria-labelledby="tech-editor-title"
      data-testid="tech-investor-editor"
    >
      <h3 id="tech-editor-title">Estimated tax, AMT and IRA basis</h3>
      {impact && <ImpactTiles rows={impact} testId="tech-impact" announce={announceRows(impact)} />}
      <EditorSection
        id="tech-group-estimated"
        title="Estimated tax and penalty"
        open={initiallyOpen.estimated}
        testId="tech-group-estimated"
      >
        <EstimatedTaxFields {...props} />
      </EditorSection>
      <EditorSection id="tech-group-amt" title="AMT, stock options and bonds" open={initiallyOpen.amt} testId="tech-group-amt">
        <AmtFields {...props} />
      </EditorSection>
      <EditorSection id="tech-group-basis" title="IRA basis" open={initiallyOpen.basis} testId="tech-group-basis">
        <IraBasisFields {...props} />
      </EditorSection>
      <EditorSection
        id="tech-group-carryovers"
        title="Schedule D rate gains and carryovers"
        open={initiallyOpen.carryovers}
        testId="tech-group-carryovers"
      >
        <ScheduleDAndCarryoverFields {...props} />
      </EditorSection>
      <p className="field-hint">
        1099-R distributions, Form 5329 exceptions and disaster distributions are edited in the JSON inspector below.
      </p>
      <IssueList issues={validateTech(input)} testId="tech-issues" />
    </section>
  );
}
