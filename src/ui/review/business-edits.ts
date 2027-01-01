import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/results.js";

export type ScheduleCDraft = NonNullable<TaxReturnInputDraft["scheduleCBusinesses"]>[number];
export type ScheduleEDraft = NonNullable<TaxReturnInputDraft["scheduleEProperties"]>[number];

export type ScheduleCMoneyField =
  | "grossReceiptsCents"
  | "returnsAndAllowancesCents"
  | "costOfGoodsSoldCents"
  | "otherIncomeCents"
  | "advertisingCents"
  | "carAndTruckCents"
  | "contractLaborCents"
  | "depreciationCents"
  | "insuranceCents"
  | "legalAndProfessionalCents"
  | "officeExpenseCents"
  | "rentOtherPropertyCents"
  | "repairsAndMaintenanceCents"
  | "suppliesCents"
  | "taxesAndLicensesCents"
  | "travelCents"
  | "deductibleMealsCents"
  | "utilitiesCents"
  | "wagesCents"
  | "homeOfficeCents"
  | "ubiaCents";
export type ScheduleCCountField = "homeTotalSquareFeet" | "homeBusinessSquareFeet";
export type ScheduleEMoneyField =
  | "rentsReceivedCents"
  | "advertisingCents"
  | "autoAndTravelCents"
  | "cleaningAndMaintenanceCents"
  | "insuranceCents"
  | "managementFeesCents"
  | "mortgageInterestCents"
  | "repairsCents"
  | "suppliesCents"
  | "taxesCents"
  | "utilitiesCents"
  | "depreciationCents"
  | "otherExpensesCents"
  | "priorSuspendedLossCents";
export type ScheduleECountField = "fairRentalDays" | "personalUseDays";
export type QbiMoneyField = "qbiW2WagesCents" | "qbiUbiaCents" | "priorQbiLossCarryforwardCents";
type QbiFlagField = "qbiIsSstb" | "qbiMaterialParticipation";
type PropertyType = NonNullable<ScheduleEDraft["propertyType"]>;

export const PROPERTY_TYPES: readonly { value: PropertyType; label: string }[] = [
  { value: "1", label: "Single family residence" },
  { value: "2", label: "Multi-family residence" },
  { value: "3", label: "Vacation or short-term rental" },
  { value: "4", label: "Commercial" },
  { value: "5", label: "Land" },
  { value: "6", label: "Royalties" },
  { value: "7", label: "Self-rental" },
  { value: "8", label: "Other" },
];

interface BusinessIssue {
  anchor: string;
  message: string;
}

export interface BusinessSummary {
  scheduleCNetProfitCents: number;
  seTaxCents: number;
  scheduleEIncomeCents: number;
  passiveLossDisallowedCents: number;
  qbiDeductionCents: number;
}

export function businessRecordAnchor(kind: "scheduleCBusinesses" | "scheduleEProperties", index: number): string {
  return `review-record-${kind}-${index}`;
}

function newId(prefix: string, count: number): string {
  return `${prefix}-${count + 1}-${Date.now().toString(36)}`;
}

function withBusinesses(input: TaxReturnInputDraft, businesses: readonly ScheduleCDraft[]): TaxReturnInputDraft {
  const { scheduleCBusinesses: _previous, ...rest } = input;
  return businesses.length > 0 ? { ...rest, scheduleCBusinesses: [...businesses] } : rest;
}

function withProperties(input: TaxReturnInputDraft, properties: readonly ScheduleEDraft[]): TaxReturnInputDraft {
  const { scheduleEProperties: _previous, ...rest } = input;
  return properties.length > 0 ? { ...rest, scheduleEProperties: [...properties] } : rest;
}

function replaceAt<T>(items: readonly T[], index: number, next: T): T[] {
  return items.map((item, position) => (position === index ? next : item));
}

export function addScheduleCBusiness(input: TaxReturnInputDraft): TaxReturnInputDraft {
  const businesses = input.scheduleCBusinesses ?? [];
  return withBusinesses(input, [
    ...businesses,
    { id: newId("schedule-c", businesses.length), businessName: `Business ${businesses.length + 1}` },
  ]);
}

export function removeScheduleCBusiness(input: TaxReturnInputDraft, index: number): TaxReturnInputDraft {
  const removed = (input.scheduleCBusinesses ?? [])[index];
  const isRemovedRef = (ref: string | undefined): boolean =>
    Boolean(ref && removed && (removed.id === ref || removed.businessName === ref));
  const isRemovedNecLink = (nec: { owner?: "primary" | "spouse" | undefined; scheduleCBusinessId?: string | undefined }): boolean =>
    isRemovedRef(nec.scheduleCBusinessId) &&
    (nec.scheduleCBusinessId === removed?.id || (nec.owner ?? "primary") === (removed?.owner ?? "primary"));
  const unlinked = input.form1099Necs?.some(isRemovedNecLink)
    ? {
        ...input,
        form1099Necs: input.form1099Necs.map((nec) => {
          if (!isRemovedNecLink(nec)) return nec;
          const { scheduleCBusinessId: _cleared, ...rest } = nec;
          return rest;
        }),
      }
    : input;
  const next = withBusinesses(
    unlinked,
    (input.scheduleCBusinesses ?? []).filter((_, position) => position !== index),
  );
  const plan = next.seRetirement;
  const ref = plan?.scheduleCBusinessId;
  if (plan && isRemovedRef(ref)) {
    const { scheduleCBusinessId: _cleared, ...restPlan } = plan;
    return { ...next, seRetirement: Object.keys(restPlan).length > 0 ? restPlan : undefined };
  }
  return next;
}

export function updateScheduleCBusiness(input: TaxReturnInputDraft, index: number, patch: Partial<ScheduleCDraft>): TaxReturnInputDraft {
  const businesses = input.scheduleCBusinesses ?? [];
  const current = businesses[index];
  return current ? withBusinesses(input, replaceAt(businesses, index, { ...current, ...patch })) : input;
}

export function setScheduleCNumber(
  input: TaxReturnInputDraft,
  index: number,
  field: ScheduleCMoneyField | ScheduleCCountField,
  value: number | undefined,
): TaxReturnInputDraft {
  const businesses = input.scheduleCBusinesses ?? [];
  const current = businesses[index];
  if (!current) return input;
  const { [field]: _previous, ...rest } = current;
  return withBusinesses(input, replaceAt(businesses, index, value === undefined ? rest : { ...rest, [field]: value }));
}

export function addScheduleEProperty(input: TaxReturnInputDraft): TaxReturnInputDraft {
  const properties = input.scheduleEProperties ?? [];
  return withProperties(input, [...properties, { id: newId("schedule-e", properties.length), name: `Rental ${properties.length + 1}` }]);
}

export function removeScheduleEProperty(input: TaxReturnInputDraft, index: number): TaxReturnInputDraft {
  return withProperties(
    input,
    (input.scheduleEProperties ?? []).filter((_, position) => position !== index),
  );
}

export function updateScheduleEProperty(input: TaxReturnInputDraft, index: number, patch: Partial<ScheduleEDraft>): TaxReturnInputDraft {
  const properties = input.scheduleEProperties ?? [];
  const current = properties[index];
  return current ? withProperties(input, replaceAt(properties, index, { ...current, ...patch })) : input;
}

export function setScheduleENumber(
  input: TaxReturnInputDraft,
  index: number,
  field: ScheduleEMoneyField | ScheduleECountField,
  value: number | undefined,
): TaxReturnInputDraft {
  const properties = input.scheduleEProperties ?? [];
  const current = properties[index];
  if (!current) return input;
  const { [field]: _previous, ...rest } = current;
  return withProperties(input, replaceAt(properties, index, value === undefined ? rest : { ...rest, [field]: value }));
}

export function setQbiMoney(input: TaxReturnInputDraft, field: QbiMoneyField, cents: number | undefined): TaxReturnInputDraft {
  const { [field]: _previous, ...rest } = input;
  return cents === undefined ? rest : { ...rest, [field]: cents };
}

export function setQbiFlag(input: TaxReturnInputDraft, field: QbiFlagField, checked: boolean): TaxReturnInputDraft {
  return { ...input, [field]: checked };
}

export function isPropertyType(value: string): value is PropertyType {
  return PROPERTY_TYPES.some((option) => option.value === value);
}

function negativeFields(record: object): string[] {
  return Object.entries(record).flatMap(([key, value]) => (key.endsWith("Cents") && typeof value === "number" && value < 0 ? [key] : []));
}

export function validateBusinesses(input: TaxReturnInputDraft): BusinessIssue[] {
  const issues: BusinessIssue[] = [];
  (input.scheduleCBusinesses ?? []).forEach((business, index) => {
    const anchor = businessRecordAnchor("scheduleCBusinesses", index);
    const label = business.businessName ?? `Business ${index + 1}`;
    if (negativeFields(business).length > 0) issues.push({ anchor, message: `${label}: amounts cannot be negative.` });
    const total = business.homeTotalSquareFeet;
    if (total !== undefined && (business.homeBusinessSquareFeet ?? 0) > total) {
      issues.push({ anchor, message: `${label}: the business area is larger than the whole home.` });
    }
  });
  (input.scheduleEProperties ?? []).forEach((property, index) => {
    const anchor = businessRecordAnchor("scheduleEProperties", index);
    const label = property.name ?? `Rental ${index + 1}`;
    if (negativeFields(property).length > 0) issues.push({ anchor, message: `${label}: amounts cannot be negative.` });
    if ((property.fairRentalDays ?? 0) + (property.personalUseDays ?? 0) > 366) {
      issues.push({ anchor, message: `${label}: rental and personal-use days add up to more than a year.` });
    }
  });
  return issues;
}

export function businessSummary(result: TaxCalculationResult | null | undefined): BusinessSummary | null {
  if (!result) return null;
  const federal = result.federal;
  return {
    scheduleCNetProfitCents: federal.scheduleCNetProfitCents,
    seTaxCents: federal.seTaxCents,
    scheduleEIncomeCents: federal.scheduleEOrdinaryIncomeCents,
    passiveLossDisallowedCents: federal.passiveLossDisallowedCents,
    qbiDeductionCents: federal.qbiDeductionCents,
  };
}
