import { useState } from "react";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { Button } from "../components/primitives.js";
import { formatCents } from "../shared/format-cents.js";
import {
  ADVANCED_FORMS_SECTION_ID,
  FOREIGN_QDCG_ANCHOR,
  FORM_1116_ANCHOR,
  FORM_8582_ANCHOR,
  FORM_8962_ANCHOR,
} from "../shared/review-anchor-registry.js";
import {
  addPassiveActivity,
  advancedImpact,
  isPassiveKind,
  PASSIVE_KINDS,
  type PassiveActivityDraft,
  removePassiveActivity,
  setMarketplaceAnnual,
  setMarketplaceCoverage,
  setMarketplaceField,
  setPassiveField,
  slipForeignTaxCents,
  validateAdvanced,
} from "./advanced-edits.js";
import { announceRows, EditorSection, ImpactTiles, IssueList, keyedRows, MoneyGrid, type MoneySpec, ResultLine } from "./EditorKit.js";
import { setReturnField } from "./editor-patch.js";
import { KiddieSiblingFields } from "./KiddieSiblingFields.js";
import { CountInput, MoneyInput, TextInput } from "./ReviewInputs.js";
import { CheckboxField, SelectField } from "./ReviewSelect.js";

export interface AdvancedEditorProps {
  input: TaxReturnInputDraft;
  result?: TaxCalculationResult | null | undefined;
  onChange: (next: TaxReturnInputDraft) => void;
}

type ForeignField =
  | "foreignPassiveIncomeCents"
  | "foreignPassiveExpensesCents"
  | "foreignQualifiedDividendsAndLtcgCents"
  | "priorForeignTaxCreditCarryforwardCents"
  | "foreignGeneralIncomeCents"
  | "foreignGeneralExpensesCents"
  | "foreignGeneralTaxPaidCents"
  | "priorForeignGeneralTaxCreditCarryforwardCents";
type PassiveCarryField = "priorYearSuspendedPassiveLossCents" | "priorYearNonActivePassiveLossCents";

const FOREIGN_PASSIVE: MoneySpec<Exclude<ForeignField, "foreignQualifiedDividendsAndLtcgCents">> = [
  ["foreignPassiveIncomeCents", "Foreign passive income, before expenses (dividends, interest and rent)"],
  ["foreignPassiveExpensesCents", "Expenses tied to that income, without interest"],
  ["priorForeignTaxCreditCarryforwardCents", "Passive foreign tax credit carried over"],
];
const FOREIGN_GENERAL: MoneySpec<ForeignField> = [
  ["foreignGeneralIncomeCents", "Foreign wages or business income, before expenses"],
  ["foreignGeneralExpensesCents", "Business expenses tied to that income, without interest"],
  ["foreignGeneralTaxPaidCents", "Foreign tax paid on that income"],
  ["priorForeignGeneralTaxCreditCarryforwardCents", "General-category credit carried over"],
];
const PASSIVE_CARRY: MoneySpec<PassiveCarryField> = [
  ["priorYearSuspendedPassiveLossCents", "Suspended rental losses from earlier years"],
  ["priorYearNonActivePassiveLossCents", "Other suspended passive losses from earlier years"],
];
const ANNUAL_1095A: MoneySpec<"enrollmentPremiumsCents" | "slcspCents" | "aptcCents"> = [
  ["enrollmentPremiumsCents", "Enrollment premiums (1095-A column A)"],
  ["slcspCents", "Second-lowest cost silver plan (column B)"],
  ["aptcCents", "Advance premium tax credit paid (column C)"],
];

function ForeignTaxFields({ input, result, onChange }: AdvancedEditorProps) {
  const set = (field: ForeignField, cents: number | undefined) => onChange(setReturnField(input, field, cents));
  return (
    <fieldset id={FORM_1116_ANCHOR} className="editor-group" tabIndex={-1} data-testid="advanced-ftc">
      <legend>Foreign tax credit (Form 1116)</legend>
      <p className="field-hint" data-testid="advanced-ftc-slips">
        Foreign tax on your 1099-DIV and 1099-INT slips: {formatCents(slipForeignTaxCents(input))}.
      </p>
      <MoneyGrid prefix="advanced-ftc" fields={FOREIGN_PASSIVE} values={input} onSet={set} />
      <div className="editor-grid">
        <MoneyInput
          id={FOREIGN_QDCG_ANCHOR}
          label="Part of it that is qualified dividends or long-term gains"
          optional
          value={input.foreignQualifiedDividendsAndLtcgCents}
          onChange={(cents) => set("foreignQualifiedDividendsAndLtcgCents", cents)}
        />
      </div>
      <MoneyGrid prefix="advanced-ftc" fields={FOREIGN_GENERAL} values={input} onSet={set} />
      <p className="field-hint" data-testid="advanced-ftc-gross-hint">
        Enter business income after the cost of goods sold but before other expenses. If you filled in Form 2555 here, include the income it
        excludes. Leave interest and Schedule A deductions out of the expenses.
      </p>
      <ResultLine label="Foreign tax credit" cents={result?.federal.foreignTaxCreditCents} testId="advanced-result-ftc" />
      <ResultLine
        label="Carried forward to next year"
        cents={result?.federal.foreignTaxCreditCarryforwardOutCents || undefined}
        testId="advanced-result-ftc-carry"
      />
    </fieldset>
  );
}

function PassiveCard({ input, onChange, activity, index }: AdvancedEditorProps & { activity: PassiveActivityDraft; index: number }) {
  const label = activity.name ?? `Activity ${index + 1}`;
  const prefix = `advanced-passive-${index}`;
  return (
    <li className="editor-card" data-testid={prefix}>
      <fieldset>
        <legend>{label}</legend>
        <div className="editor-grid">
          <TextInput
            id={`${prefix}-name`}
            label="Activity name"
            value={activity.name}
            onChange={(name) => onChange(setPassiveField(input, index, "name", name))}
          />
          <SelectField
            label="Kind of activity"
            value={activity.activityKind ?? "rental"}
            options={PASSIVE_KINDS}
            onChange={(value) => isPassiveKind(value) && onChange(setPassiveField(input, index, "activityKind", value))}
          />
          <MoneyInput
            id={`${prefix}-income`}
            label="Income or loss this year (negative for a loss)"
            signed
            value={activity.currentIncomeOrLossCents}
            onChange={(cents) => onChange(setPassiveField(input, index, "currentIncomeOrLossCents", cents ?? 0))}
          />
          <MoneyInput
            id={`${prefix}-suspended`}
            label="Suspended loss from earlier years"
            optional
            value={activity.priorSuspendedLossCents}
            onChange={(cents) => onChange(setPassiveField(input, index, "priorSuspendedLossCents", cents))}
          />
        </div>
        <CheckboxField
          label="I actively participated (rental real estate)"
          checked={activity.activeRentalParticipation === true}
          onChange={(checked) => onChange(setPassiveField(input, index, "activeRentalParticipation", checked || undefined))}
        />
        <CheckboxField
          label="I materially participated (not passive)"
          checked={activity.materialParticipation === true}
          onChange={(checked) => onChange(setPassiveField(input, index, "materialParticipation", checked || undefined))}
        />
        <CheckboxField
          label="I sold or disposed of my entire interest this year"
          checked={activity.disposedInFull === true}
          onChange={(checked) => onChange(setPassiveField(input, index, "disposedInFull", checked || undefined))}
        />
        <div className="editor-actions">
          <Button size="sm" variant="ghost" onClick={() => onChange(removePassiveActivity(input, index))}>
            Remove {label}
          </Button>
        </div>
      </fieldset>
    </li>
  );
}

function PassiveFields(props: AdvancedEditorProps) {
  const { input, result, onChange } = props;
  const activities = keyedRows(input.passiveActivities ?? [], "passive", (activity) => activity.id);
  return (
    <fieldset id={FORM_8582_ANCHOR} className="editor-group" tabIndex={-1} data-testid="advanced-passive">
      <legend>Passive activity losses (Form 8582)</legend>
      <MoneyGrid
        prefix="advanced-passive"
        fields={PASSIVE_CARRY}
        values={input}
        onSet={(field, cents) => onChange(setReturnField(input, field, cents))}
      />
      <CheckboxField
        label="I qualify as a real estate professional"
        checked={input.realEstateProfessional === true}
        testId="advanced-passive-reps"
        onChange={(checked) => onChange(setReturnField(input, "realEstateProfessional", checked || undefined))}
      />
      {activities.length > 0 && (
        <ol className="editor-cards">
          {activities.map(({ item, index, key }) => (
            <PassiveCard key={key} {...props} activity={item} index={index} />
          ))}
        </ol>
      )}
      <div className="editor-actions">
        <Button size="sm" variant="outline" data-testid="advanced-passive-add" onClick={() => onChange(addPassiveActivity(input))}>
          Add passive activity
        </Button>
      </div>
      <ResultLine label="Passive loss allowed" cents={result?.federal.passiveLossAllowedCents} testId="advanced-result-passive-allowed" />
      <ResultLine
        label="Passive loss suspended"
        cents={result?.federal.passiveLossDisallowedCents}
        testId="advanced-result-passive-suspended"
      />
    </fieldset>
  );
}

function MarketplaceFields({ input, result, onChange }: AdvancedEditorProps) {
  const form = input.form8962;
  const ptc = result?.federal.form8962;
  return (
    <fieldset id={FORM_8962_ANCHOR} className="editor-group" tabIndex={-1} data-testid="advanced-marketplace">
      <legend>Marketplace health insurance (Form 1095-A and Form 8962)</legend>
      <CheckboxField
        label="I had Marketplace coverage and received Form 1095-A"
        checked={form !== undefined}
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
      {form && !form.months && (
        <MoneyGrid
          prefix="advanced-marketplace"
          fields={ANNUAL_1095A}
          values={form.annual}
          onSet={(field, cents) => onChange(setMarketplaceAnnual(input, field, cents ?? 0))}
        />
      )}
      {form?.months && <p className="field-hint">Monthly 1095-A amounts entered in the JSON inspector are used.</p>}
      <ResultLine label="Premium tax credit allowed" cents={ptc?.totalPtcCents} testId="advanced-result-ptc" />
      <ResultLine label="Excess advance credit to repay" cents={ptc?.excessAptcRepaymentCents || undefined} testId="advanced-result-aptc" />
    </fieldset>
  );
}

function openGroups(input: TaxReturnInputDraft) {
  return {
    foreign: input.foreignPassiveIncomeCents !== undefined || input.foreignGeneralIncomeCents !== undefined,
    passive: input.passiveActivities !== undefined || (input.priorYearSuspendedPassiveLossCents ?? 0) > 0,
    marketplace: input.form8962 !== undefined,
    siblings: (input.form8615?.otherChildrenNetUnearnedIncomeCents ?? 0) > 0,
  };
}

export function AdvancedFormsEditor(props: AdvancedEditorProps) {
  const { input, result } = props;
  const [initiallyOpen] = useState(() => openGroups(input));
  const impact = advancedImpact(result);
  return (
    <section
      id={ADVANCED_FORMS_SECTION_ID}
      className="editor-panel"
      tabIndex={-1}
      aria-labelledby="advanced-forms-editor-title"
      data-testid="advanced-forms-editor"
    >
      <h3 id="advanced-forms-editor-title">Foreign tax, passive losses and Marketplace coverage</h3>
      {impact && <ImpactTiles rows={impact} testId="advanced-impact" announce={announceRows(impact)} />}
      <EditorSection id="advanced-group-foreign" title="Foreign tax credit" open={initiallyOpen.foreign} testId="advanced-group-foreign">
        <ForeignTaxFields {...props} />
      </EditorSection>
      <EditorSection
        id="advanced-group-passive"
        title="Passive activity losses"
        open={initiallyOpen.passive}
        testId="advanced-group-passive"
      >
        <PassiveFields {...props} />
      </EditorSection>
      <EditorSection
        id="advanced-group-marketplace"
        title="Marketplace health insurance"
        open={initiallyOpen.marketplace}
        testId="advanced-group-marketplace"
      >
        <MarketplaceFields {...props} />
      </EditorSection>
      {input.form8615 && (
        <EditorSection
          id="advanced-group-siblings"
          title="Kiddie tax: the parent's other children"
          open={initiallyOpen.siblings}
          testId="advanced-group-siblings"
        >
          <KiddieSiblingFields {...props} form={input.form8615} />
        </EditorSection>
      )}
      <p className="field-hint">
        The child and parent details on Form 8615, unreported tips (Form 4137) and Form 8919 wages are edited in the JSON inspector below.
      </p>
      <IssueList issues={validateAdvanced(input)} testId="advanced-issues" />
    </section>
  );
}
