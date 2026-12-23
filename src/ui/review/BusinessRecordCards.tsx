import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import { Button } from "../components/primitives.js";
import {
  businessRecordAnchor,
  isPropertyType,
  PROPERTY_TYPES,
  removeScheduleCBusiness,
  removeScheduleEProperty,
  type ScheduleCCountField,
  type ScheduleCDraft,
  type ScheduleCMoneyField,
  type ScheduleECountField,
  type ScheduleEDraft,
  type ScheduleEMoneyField,
  setScheduleCNumber,
  setScheduleENumber,
  updateScheduleCBusiness,
  updateScheduleEProperty,
} from "./business-edits.js";
import { CountInput, MoneyInput, TextInput } from "./ReviewInputs.js";
import { CheckboxField, SelectField } from "./ReviewSelect.js";

interface CardProps {
  input: TaxReturnInputDraft;
  index: number;
  onChange: (next: TaxReturnInputDraft) => void;
}

type FieldSpec<F extends string> = readonly (readonly [F, string])[];

const C_INCOME: FieldSpec<ScheduleCMoneyField> = [
  ["grossReceiptsCents", "Gross receipts or sales"],
  ["returnsAndAllowancesCents", "Returns and allowances"],
  ["costOfGoodsSoldCents", "Cost of goods sold"],
  ["otherIncomeCents", "Other business income"],
];
const C_EXPENSES: FieldSpec<ScheduleCMoneyField> = [
  ["advertisingCents", "Advertising"],
  ["carAndTruckCents", "Car and truck expenses"],
  ["contractLaborCents", "Contract labor"],
  ["depreciationCents", "Depreciation and section 179"],
  ["insuranceCents", "Insurance (not health)"],
  ["legalAndProfessionalCents", "Legal and professional services"],
  ["officeExpenseCents", "Office expense"],
  ["rentOtherPropertyCents", "Rent on business property"],
  ["repairsAndMaintenanceCents", "Repairs and maintenance"],
  ["suppliesCents", "Supplies"],
  ["taxesAndLicensesCents", "Taxes and licenses"],
  ["travelCents", "Travel"],
  ["deductibleMealsCents", "Deductible meals"],
  ["utilitiesCents", "Utilities"],
];
const C_QBI: FieldSpec<ScheduleCMoneyField> = [
  ["wagesCents", "W-2 wages paid to employees"],
  ["ubiaCents", "UBIA of qualified property (QBI)"],
  ["homeOfficeCents", "Home office deduction (Form 8829)"],
];
const C_HOME: FieldSpec<ScheduleCCountField> = [
  ["homeTotalSquareFeet", "Home square feet"],
  ["homeBusinessSquareFeet", "Square feet used for business"],
];
const E_INCOME: FieldSpec<ScheduleEMoneyField> = [["rentsReceivedCents", "Rents received"]];
const E_EXPENSES: FieldSpec<ScheduleEMoneyField> = [
  ["mortgageInterestCents", "Mortgage interest"],
  ["taxesCents", "Property taxes"],
  ["insuranceCents", "Insurance"],
  ["repairsCents", "Repairs"],
  ["managementFeesCents", "Management fees"],
  ["utilitiesCents", "Utilities"],
  ["cleaningAndMaintenanceCents", "Cleaning and maintenance"],
  ["advertisingCents", "Advertising"],
  ["autoAndTravelCents", "Auto and travel"],
  ["suppliesCents", "Supplies"],
  ["depreciationCents", "Depreciation"],
  ["otherExpensesCents", "Other expenses"],
];
const E_DAYS: FieldSpec<ScheduleECountField> = [
  ["fairRentalDays", "Days rented at fair rental"],
  ["personalUseDays", "Days of personal use"],
];

function moneyGrid<F extends string>(
  prefix: string,
  fields: FieldSpec<F>,
  values: Partial<Record<F, number>>,
  onSet: (field: F, cents: number | undefined) => void,
) {
  return (
    <div className="business-grid">
      {fields.map(([field, label]) => (
        <MoneyInput
          key={field}
          id={`${prefix}-${field}`}
          label={label}
          optional
          value={values[field]}
          onChange={(cents) => onSet(field, cents)}
        />
      ))}
    </div>
  );
}

function countGrid<F extends string>(
  prefix: string,
  fields: FieldSpec<F>,
  values: Partial<Record<F, number>>,
  max: number,
  onSet: (field: F, count: number) => void,
) {
  return (
    <div className="business-grid">
      {fields.map(([field, label]) => (
        <CountInput
          key={field}
          id={`${prefix}-${field}`}
          label={label}
          max={max}
          value={values[field]}
          onChange={(count) => onSet(field, count)}
        />
      ))}
    </div>
  );
}

function OwnerSelect({
  input,
  owner,
  onSelect,
}: {
  input: TaxReturnInputDraft;
  owner: string | undefined;
  onSelect: (owner: "primary" | "spouse") => void;
}) {
  if (input.filingStatus !== "mfj") return null;
  return (
    <SelectField
      label="Whose business"
      value={owner ?? "primary"}
      options={[
        { value: "primary", label: "Mine" },
        { value: "spouse", label: "My spouse's" },
      ]}
      onChange={(value) => onSelect(value === "spouse" ? "spouse" : "primary")}
    />
  );
}

export function ScheduleCCard({ input, index, business, onChange }: CardProps & { business: ScheduleCDraft }) {
  const label = business.businessName ?? `Business ${index + 1}`;
  const prefix = `schedule-c-${index}`;
  const setMoney = (field: ScheduleCMoneyField, cents: number | undefined) => onChange(setScheduleCNumber(input, index, field, cents));
  return (
    <li
      id={businessRecordAnchor("scheduleCBusinesses", index)}
      className="business-card"
      tabIndex={-1}
      data-testid={`schedule-c-card-${index}`}
    >
      <fieldset>
        <legend>{label}</legend>
        <div className="business-grid">
          <TextInput
            id={`${prefix}-name`}
            label="Business name"
            value={business.businessName}
            onChange={(businessName) => onChange(updateScheduleCBusiness(input, index, { businessName }))}
          />
          <OwnerSelect
            input={input}
            owner={business.owner}
            onSelect={(owner) => onChange(updateScheduleCBusiness(input, index, { owner }))}
          />
        </div>
        {moneyGrid(prefix, C_INCOME, business, setMoney)}
        <details className="business-more" open={C_EXPENSES.some(([field]) => (business[field] ?? 0) !== 0)}>
          <summary>Expenses</summary>
          {moneyGrid(prefix, C_EXPENSES, business, setMoney)}
        </details>
        {moneyGrid(prefix, C_QBI, business, setMoney)}
        {countGrid(prefix, C_HOME, business, 100_000, (field, count) => onChange(setScheduleCNumber(input, index, field, count)))}
        <CheckboxField
          label="I materially participated in this business"
          checked={business.materialParticipation !== false}
          testId={`${prefix}-material`}
          onChange={(materialParticipation) => onChange(updateScheduleCBusiness(input, index, { materialParticipation }))}
        />
        <div className="business-card-actions">
          <Button
            size="sm"
            variant="ghost"
            data-testid={`${prefix}-remove`}
            onClick={() => onChange(removeScheduleCBusiness(input, index))}
          >
            Remove {label}
          </Button>
        </div>
      </fieldset>
    </li>
  );
}

export function ScheduleECard({ input, index, property, onChange }: CardProps & { property: ScheduleEDraft }) {
  const label = property.name ?? `Rental ${index + 1}`;
  const prefix = `schedule-e-${index}`;
  const setMoney = (field: ScheduleEMoneyField, cents: number | undefined) => onChange(setScheduleENumber(input, index, field, cents));
  return (
    <li
      id={businessRecordAnchor("scheduleEProperties", index)}
      className="business-card"
      tabIndex={-1}
      data-testid={`schedule-e-card-${index}`}
    >
      <fieldset>
        <legend>{label}</legend>
        <div className="business-grid">
          <TextInput
            id={`${prefix}-name`}
            label="Property name"
            value={property.name}
            onChange={(name) => onChange(updateScheduleEProperty(input, index, { name }))}
          />
          <SelectField
            label="Property type"
            value={property.propertyType ?? "1"}
            options={PROPERTY_TYPES}
            onChange={(value) => isPropertyType(value) && onChange(updateScheduleEProperty(input, index, { propertyType: value }))}
          />
        </div>
        {moneyGrid(prefix, E_INCOME, property, setMoney)}
        {countGrid(prefix, E_DAYS, property, 366, (field, count) => onChange(setScheduleENumber(input, index, field, count)))}
        <details className="business-more" open={E_EXPENSES.some(([field]) => (property[field] ?? 0) !== 0)}>
          <summary>Expenses</summary>
          {moneyGrid(prefix, E_EXPENSES, property, setMoney)}
        </details>
        {moneyGrid(prefix, [["priorSuspendedLossCents", "Passive loss carried over from last year"]], property, setMoney)}
        <CheckboxField
          label="I actively participated (for example, I approved tenants and set the rent)"
          checked={property.activeRentalParticipation !== false}
          testId={`${prefix}-active`}
          onChange={(activeRentalParticipation) => onChange(updateScheduleEProperty(input, index, { activeRentalParticipation }))}
        />
        <CheckboxField
          label="I materially participated as a real estate professional"
          checked={property.materialParticipation === true}
          testId={`${prefix}-material`}
          onChange={(materialParticipation) => onChange(updateScheduleEProperty(input, index, { materialParticipation }))}
        />
        <div className="business-card-actions">
          <Button
            size="sm"
            variant="ghost"
            data-testid={`${prefix}-remove`}
            onClick={() => onChange(removeScheduleEProperty(input, index))}
          >
            Remove {label}
          </Button>
        </div>
      </fieldset>
    </li>
  );
}
