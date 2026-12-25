import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import { Button } from "../components/primitives.js";
import { FORM_4684_ANCHOR, FORM_5695_ANCHOR, sectionFieldAnchorId } from "../shared/review-anchor-registry.js";
import type { BreakSectionProps } from "./BreakAdjustmentSections.js";
import {
  addAdoptionCarryforward,
  addAdoptionChild,
  addCasualtyEvent,
  addCasualtyProperty,
  type CasualtyEvent,
  ENERGY_CREDIT_LAST_COST_YEAR,
  removeAdoptionCarryforward,
  removeAdoptionChild,
  removeCasualtyEvent,
  removeCasualtyProperty,
  setAdoptionCarryforward,
  setAdoptionChildField,
  setAdoptionMfsException,
  setCasualtyEventField,
  setCasualtyPropertyField,
  setSaversField,
  setSectionField,
} from "./break-edits.js";
import { keyedRows, MoneyGrid, type MoneySpec, ResultLine } from "./EditorKit.js";
import { isJoint, type Owner } from "./editor-patch.js";
import { MoneyInput, TextInput } from "./ReviewInputs.js";
import { CheckboxField, SelectField } from "./ReviewSelect.js";

const BREAKS = "review-section-breaks";

type SaversMoney = "contributionsCents" | "distributionsCents";
type ChildMoney = "qualifiedExpensesCents" | "priorYearExpensesCents";
type PropertyMoney = "costOrAdjustedBasisCents" | "insuranceOrReimbursementCents" | "fmvBeforeCents" | "fmvAfterCents";
type EnergyMoney =
  | "solarElectricCostCents"
  | "batteryStorageCostCents"
  | "geothermalHeatPumpCostCents"
  | "heatPumpCostCents"
  | "insulationAndAirSealingCostCents"
  | "windowsAndSkylightsCostCents"
  | "homeEnergyAuditCostCents";

const SAVERS: Record<Owner, MoneySpec<SaversMoney>> = {
  primary: [
    ["contributionsCents", "Your retirement contributions"],
    ["distributionsCents", "Retirement distributions you took (testing period)"],
  ],
  spouse: [
    ["contributionsCents", "Spouse's retirement contributions"],
    ["distributionsCents", "Retirement distributions your spouse took (testing period)"],
  ],
};
const CHILD_FIELDS: MoneySpec<ChildMoney> = [
  ["qualifiedExpensesCents", "Qualified adoption expenses this year"],
  ["priorYearExpensesCents", "Expenses paid in earlier years"],
];
const PROPERTY_FIELDS: MoneySpec<PropertyMoney> = [
  ["costOrAdjustedBasisCents", "Cost or adjusted basis"],
  ["insuranceOrReimbursementCents", "Insurance or other reimbursement"],
  ["fmvBeforeCents", "Fair market value before"],
  ["fmvAfterCents", "Fair market value after"],
];
const ENERGY_COSTS: MoneySpec<EnergyMoney> = [
  ["solarElectricCostCents", "Solar electric property"],
  ["batteryStorageCostCents", "Battery storage"],
  ["geothermalHeatPumpCostCents", "Geothermal heat pump"],
  ["heatPumpCostCents", "Air-source heat pump"],
  ["insulationAndAirSealingCostCents", "Insulation and air sealing"],
  ["windowsAndSkylightsCostCents", "Windows and skylights"],
  ["homeEnergyAuditCostCents", "Home energy audit"],
];

function SaversFields({ input, result, onChange }: BreakSectionProps) {
  const people: readonly Owner[] = isJoint(input) ? ["primary", "spouse"] : ["primary"];
  return (
    <fieldset id={sectionFieldAnchorId(BREAKS, "saversCredit")} className="editor-group" tabIndex={-1} data-testid="breaks-savers">
      <legend>Saver's credit (Form 8880)</legend>
      {people.map((who) => {
        const person = input.saversCredit?.[who];
        return (
          <div key={who} className="editor-grid">
            <MoneyGrid
              prefix={`breaks-savers-${who}`}
              fields={SAVERS[who]}
              values={person}
              onSet={(field, cents) => onChange(setSaversField(input, who, field, cents))}
            />
            <CheckboxField
              label={who === "spouse" ? "Spouse was a full-time student or a dependent" : "I was a full-time student or a dependent"}
              checked={person?.ineligible === true}
              testId={`breaks-savers-${who}-ineligible`}
              onChange={(checked) => onChange(setSaversField(input, who, "ineligible", checked || undefined))}
            />
          </div>
        );
      })}
      <ResultLine
        label="Saver's credit"
        cents={result?.federal.individualBreaks?.saversCredit?.creditCents ?? (result ? 0 : undefined)}
        testId="breaks-result-savers"
      />
    </fieldset>
  );
}

function AdoptionFields({ input, result, onChange }: BreakSectionProps) {
  const children = input.adoptionCredit?.children ?? [];
  const carryforwards = input.adoptionCredit?.carryforwards ?? [];
  const years = [1, 2, 3, 4, 5].map((back) => String(input.taxYear - back));
  const adoption = hasAdoptionInput(input) ? result?.federal.individualBreaks?.adoptionCredit : undefined;
  return (
    <fieldset id={sectionFieldAnchorId(BREAKS, "adoptionCredit")} className="editor-group" tabIndex={-1} data-testid="breaks-adoption">
      <legend>Adoption credit (Form 8839)</legend>
      {input.filingStatus === "mfs" && (
        <CheckboxField
          label="Lived apart from spouse last 6 months and meet Form 8839 MFS exception"
          checked={input.adoptionCredit?.mfsLivedApartException === true}
          testId="breaks-adoption-mfs-exception"
          onChange={(checked) => onChange(setAdoptionMfsException(input, checked))}
        />
      )}
      {children.length > 0 && (
        <ol className="editor-cards">
          {children.map((child, index) => (
            <li key={child.id} className="editor-card" data-testid={`breaks-adoption-child-${index}`}>
              <fieldset>
                <legend>Child {index + 1}</legend>
                <MoneyGrid
                  prefix={`breaks-adoption-${index}`}
                  fields={CHILD_FIELDS}
                  values={child}
                  onSet={(field, cents) => onChange(setAdoptionChildField(input, index, field, cents))}
                />
                <CheckboxField
                  label="Special-needs adoption finalized this year"
                  checked={child.specialNeedsFinalized === true}
                  onChange={(checked) => onChange(setAdoptionChildField(input, index, "specialNeedsFinalized", checked || undefined))}
                />
                <div className="editor-actions">
                  <Button size="sm" variant="ghost" onClick={() => onChange(removeAdoptionChild(input, index))}>
                    Remove child {index + 1}
                  </Button>
                </div>
              </fieldset>
            </li>
          ))}
        </ol>
      )}
      {keyedRows(carryforwards, "carryforward").map(({ item: row, index, key }) => (
        <div key={key} className="editor-grid" data-testid={`breaks-adoption-carryforward-${index}`}>
          <SelectField
            label={`Carryforward ${index + 1} from tax year`}
            value={String(row.originYear)}
            options={(years.includes(String(row.originYear)) ? years : [String(row.originYear), ...years]).map((year) => ({
              value: year,
              label: year,
            }))}
            onChange={(year) => onChange(setAdoptionCarryforward(input, index, { originYear: Number(year) }))}
          />
          <MoneyInput
            label={`Carryforward ${index + 1} amount`}
            value={row.amountCents}
            onChange={(cents) => onChange(setAdoptionCarryforward(input, index, { amountCents: cents ?? 0 }))}
          />
          <Button size="sm" variant="ghost" onClick={() => onChange(removeAdoptionCarryforward(input, index))}>
            Remove carryforward {index + 1}
          </Button>
        </div>
      ))}
      <div className="editor-actions">
        <Button size="sm" variant="outline" data-testid="breaks-adoption-add-child" onClick={() => onChange(addAdoptionChild(input))}>
          Add adopted child
        </Button>
        <Button size="sm" variant="outline" onClick={() => onChange(addAdoptionCarryforward(input))}>
          Add prior-year carryforward
        </Button>
      </div>
      <ResultLine label="Nonrefundable adoption credit" cents={adoption?.nonrefundableCreditCents} testId="breaks-result-adoption" />
      <ResultLine
        label="Refundable adoption credit"
        cents={adoption?.refundableCreditCents || undefined}
        testId="breaks-result-adoption-refundable"
      />
    </fieldset>
  );
}

function EnergyFields({ input, result, onChange }: BreakSectionProps) {
  const energy = input.form5695;
  const costsAllowed = input.taxYear <= ENERGY_CREDIT_LAST_COST_YEAR;
  const credit = result?.federal.individualBreaks?.form5695;
  return (
    <fieldset id={FORM_5695_ANCHOR} className="editor-group" tabIndex={-1} data-testid="breaks-energy">
      <legend>Residential energy credits (Form 5695)</legend>
      <div className="editor-grid">
        <MoneyInput
          id="breaks-energy-carryforward"
          label="Clean energy credit carried forward from last year"
          optional
          value={energy?.priorYearCarryforwardCents}
          onChange={(cents) => onChange(setSectionField(input, "form5695", "priorYearCarryforwardCents", cents))}
        />
      </div>
      {costsAllowed ? (
        <details className="editor-section" open={ENERGY_COSTS.some(([field]) => (energy?.[field] ?? 0) > 0)}>
          <summary>Improvements paid for this year</summary>
          <div className="editor-section-body">
            <MoneyGrid
              prefix="breaks-energy"
              fields={ENERGY_COSTS}
              values={energy}
              onSet={(field, cents) => onChange(setSectionField(input, "form5695", field, cents))}
            />
          </div>
        </details>
      ) : (
        <p className="field-hint">
          The clean energy and home improvement credits ended for costs paid after {ENERGY_CREDIT_LAST_COST_YEAR}. Only an unused clean
          energy credit from an earlier year still counts.
        </p>
      )}
      <ResultLine label="Energy credits used" cents={credit?.totalCreditCents} testId="breaks-result-energy" />
      <ResultLine
        label="Carried forward to next year"
        cents={credit?.carryforwardToNextYearCents || undefined}
        testId="breaks-result-energy-carry"
      />
    </fieldset>
  );
}

function CasualtyCard({ input, onChange, event, index }: BreakSectionProps & { event: CasualtyEvent; index: number }) {
  const label = event.description ?? `Disaster ${index + 1}`;
  return (
    <li className="editor-card" data-testid={`breaks-casualty-${index}`}>
      <fieldset>
        <legend>{label}</legend>
        <div className="editor-grid">
          <TextInput
            id={`breaks-casualty-${index}-description`}
            label="Disaster description"
            value={event.description}
            onChange={(description) => onChange(setCasualtyEventField(input, index, "description", description))}
          />
          <TextInput
            id={`breaks-casualty-${index}-fema`}
            label="FEMA disaster number"
            optional
            value={event.femaDisasterCode}
            onChange={(code) => onChange(setCasualtyEventField(input, index, "femaDisasterCode", code || undefined))}
          />
        </div>
        <CheckboxField
          label="Federally declared disaster"
          checked={event.federallyDeclaredDisaster !== false}
          onChange={(checked) => onChange(setCasualtyEventField(input, index, "federallyDeclaredDisaster", checked ? undefined : false))}
        />
        <CheckboxField
          label="Qualified disaster loss (no 10% of AGI floor)"
          checked={event.isQualifiedDisasterLoss === true}
          onChange={(checked) => onChange(setCasualtyEventField(input, index, "isQualifiedDisasterLoss", checked || undefined))}
        />
        {keyedRows(event.properties, "property").map(({ item: property, index: propertyIndex, key }) => (
          <div key={key} className="editor-grid">
            <MoneyGrid
              prefix={`breaks-casualty-${index}-${propertyIndex}`}
              fields={PROPERTY_FIELDS}
              values={property}
              onSet={(field, cents) => onChange(setCasualtyPropertyField(input, index, propertyIndex, field, cents))}
            />
            {event.properties.length > 1 && (
              <Button size="sm" variant="ghost" onClick={() => onChange(removeCasualtyProperty(input, index, propertyIndex))}>
                Remove property {propertyIndex + 1}
              </Button>
            )}
          </div>
        ))}
        <div className="editor-actions">
          <Button size="sm" variant="outline" onClick={() => onChange(addCasualtyProperty(input, index))}>
            Add damaged property
          </Button>
          <Button size="sm" variant="ghost" onClick={() => onChange(removeCasualtyEvent(input, index))}>
            Remove {label}
          </Button>
        </div>
      </fieldset>
    </li>
  );
}

function CasualtyFields(props: BreakSectionProps) {
  const { input, result, onChange } = props;
  const events = input.form4684?.sectionAEvents ?? [];
  const otherEvents = input.form4684?.sectionBEvents?.length ?? 0;
  const loss = result?.federal.form4684;
  return (
    <fieldset id={FORM_4684_ANCHOR} className="editor-group" tabIndex={-1} data-testid="breaks-casualty">
      <legend>Disaster and casualty losses (Form 4684)</legend>
      {events.length > 0 && (
        <ol className="editor-cards">
          {keyedRows(events, "event").map(({ item: event, index, key }) => (
            <CasualtyCard key={key} {...props} event={event} index={index} />
          ))}
        </ol>
      )}
      {otherEvents > 0 && (
        <p className="field-hint">
          {otherEvents} business or income-producing loss{otherEvents === 1 ? "" : "es"} stay as entered in the JSON inspector.
        </p>
      )}
      <div className="editor-actions">
        <Button size="sm" variant="outline" data-testid="breaks-casualty-add" onClick={() => onChange(addCasualtyEvent(input))}>
          Add personal disaster loss
        </Button>
      </div>
      <ResultLine label="Casualty loss on Schedule A" cents={loss?.scheduleALine15CasualtyLossCents} testId="breaks-result-casualty" />
      <ResultLine
        label="Net qualified disaster loss"
        cents={loss?.netQualifiedDisasterLossCents || undefined}
        testId="breaks-result-disaster"
      />
    </fieldset>
  );
}

export function CreditSections(props: BreakSectionProps) {
  return (
    <>
      <SaversFields {...props} />
      <AdoptionFields {...props} />
      <EnergyFields {...props} />
      <CasualtyFields {...props} />
    </>
  );
}

function hasAdoptionInput(input: TaxReturnInputDraft): boolean {
  const adoption = input.adoptionCredit;
  if (!adoption) return false;
  return (
    (adoption.children?.length ?? 0) > 0 ||
    (adoption.carryforwards?.length ?? 0) > 0 ||
    (input.filingStatus === "mfs" && adoption.mfsLivedApartException === true)
  );
}

export function hasCreditInput(input: TaxReturnInputDraft): boolean {
  return hasAdoptionInput(input) || [input.saversCredit, input.form5695, input.form4684].some((value) => value !== undefined);
}
