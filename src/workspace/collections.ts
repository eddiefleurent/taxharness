import { z } from "zod";
import { TaxReturnInputSchema } from "../tax/core/schemas.js";

export const WORKSPACE_COLLECTIONS = {
  w2s: ["w2s"],
  form1099Ints: ["form1099Ints"],
  form1099Divs: ["form1099Divs"],
  form1099Rs: ["form1099Rs"],
  form1099Necs: ["form1099Necs"],
  form1099Miscs: ["form1099Miscs"],
  form1099Gs: ["form1099Gs"],
  form1099Ks: ["form1099Ks"],
  formW2Gs: ["formW2Gs"],
  form1098Es: ["form1098Es"],
  form1098s: ["form1098s"],
  form1099SAs: ["form1099SAs"],
  form1099Qs: ["form1099Qs"],
  form1099Cs: ["form1099Cs"],
  form1099Ltcs: ["form1099Ltcs"],
  ssa1099s: ["ssa1099s"],
  capitalLots: ["capitalLots"],
  capitalAcquisitions: ["capitalAcquisitions"],
  equityCompFacts: ["equityCompFacts"],
  isoExercises: ["isoExercises"],
  foreignTaxCreditVintages: ["foreignTaxCreditVintages"],
  scheduleCBusinesses: ["scheduleCBusinesses"],
  scheduleEProperties: ["scheduleEProperties"],
  k1s: ["k1s"],
  sCorpBases: ["sCorpBases"],
  partnershipBases: ["partnershipBases"],
  atRiskActivities: ["atRiskActivities"],
  scheduleK1s: ["scheduleK1s"],
  foreignEarnedIncome: ["foreignEarnedIncome"],
  foreignAssets: ["foreignAssets", "assets"],
  passiveActivities: ["passiveActivities"],
  qbiTrades: ["qbiTrades"],
  qbiAggregations: ["qbiAggregations"],
  partYearStates: ["partYearStates"],
  reviewedWarnings: ["reviewedWarnings"],
  unreadPages: ["unreadPages"],
  dependents: ["federalDependentCredits", "dependents"],
  form8863Students: ["form8863", "students"],
  form6781Contracts: ["form6781", "contracts"],
  section1244Losses: ["section1244", "losses"],
  worthlessSecurities: ["worthlessSecurities"],
  nonbusinessBadDebts: ["nonbusinessBadDebts"],
  oilGasProperties: ["oilGasBreaks", "properties"],
  opportunityZoneBeginningHoldings: ["opportunityZones", "beginningHoldings"],
  opportunityZoneCurrentYearDeferrals: ["opportunityZones", "currentYearDeferrals"],
  opportunityZoneInclusionEvents: ["opportunityZones", "inclusionEvents"],
  opportunityZoneEndingHoldings: ["opportunityZones", "endingHoldings"],
  traderMtmAdjustments: ["traderMtm", "adjustments"],
  adoptionCreditChildren: ["adoptionCredit", "children"],
  adoptionCreditCarryforwards: ["adoptionCredit", "carryforwards"],
  form4562Assets: ["form4562", "assets"],
  form8958OwnershipItems: ["form8958", "ownershipItems"],
  form8958OtherItems: ["form8958", "otherItems"],
  form8962Months: ["form8962", "months"],
  form8962SharedPolicyAllocations: ["form8962", "sharedPolicyAllocations"],
  form4137Employers: ["form4137", "employers"],
  form8919Employers: ["form8919", "employers"],
  form8919Entries: ["form8919", "entries"],
  scheduleHEmployees: ["scheduleH", "employees"],
  form2210EstimatedPayments: ["form2210", "penaltyTiming", "estimatedPayments"],
  form2210RatePeriods: ["form2210", "penaltyTiming", "ratePeriods"],
  form5695ExteriorDoorCostsCents: ["form5695", "exteriorDoorCostsCents"],
  carryoverLedgerEntries: ["carryoverLedger", "entries"],
  carryoverLedgerExpectedDocuments: ["carryoverLedger", "expectedDocuments"],
  carryoverLedgerWarnings: ["carryoverLedger", "warnings"],
  form4684SectionAEvents: ["form4684", "sectionAEvents"],
  form4684SectionBEvents: ["form4684", "sectionBEvents"],
  scheduleALongTermCarePremiums: ["scheduleA", "longTermCarePremiums"],
  scheduleAMedicalHomeImprovements: ["scheduleA", "medicalHomeImprovements"],
  form2106Vehicles: ["form2106", "vehicleExpenses", "vehicles"],
} as const satisfies Record<string, readonly string[]>;

export type WorkspaceCollection = keyof typeof WORKSPACE_COLLECTIONS;

function unwrapSchema(schema: z.ZodType): z.ZodType {
  let current: z.ZodType = schema;
  for (;;) {
    if (
      current instanceof z.ZodOptional ||
      current instanceof z.ZodNullable ||
      current instanceof z.ZodDefault ||
      current instanceof z.ZodPrefault ||
      current instanceof z.ZodReadonly ||
      current instanceof z.ZodCatch
    ) {
      const next: unknown = current.unwrap();
      if (!(next instanceof z.ZodType)) return current;
      current = next;
    } else if (current instanceof z.ZodPipe) {
      const next: unknown = current.in;
      if (!(next instanceof z.ZodType)) return current;
      current = next;
    } else {
      return current;
    }
  }
}

export function collectSchemaArrayPaths(schema: z.ZodType, prefix: readonly string[] = []): string[][] {
  const inner = unwrapSchema(schema);
  if (inner instanceof z.ZodObject) {
    const out: string[][] = [];
    for (const [key, field] of Object.entries(inner.shape)) {
      if (field instanceof z.ZodType) {
        out.push(...collectSchemaArrayPaths(field, [...prefix, key]));
      }
    }
    return out;
  }
  if (inner instanceof z.ZodArray) return [[...prefix]];
  return [];
}

export function resolveFieldSchema(schema: z.ZodType, path: readonly string[]): z.ZodType | undefined {
  let current: z.ZodType = schema;
  for (const key of path) {
    const inner = unwrapSchema(current);
    if (!(inner instanceof z.ZodObject)) return undefined;
    const shape: Record<string, unknown> = inner.shape;
    const next = Object.hasOwn(shape, key) ? shape[key] : undefined;
    if (!(next instanceof z.ZodType)) return undefined;
    current = next;
  }
  return current;
}

export const COLLECTION_NAMES = Object.keys(WORKSPACE_COLLECTIONS).filter((key): key is WorkspaceCollection =>
  Object.hasOwn(WORKSPACE_COLLECTIONS, key),
);

function editDistance(left: string, right: string): number {
  const row = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i += 1) {
    let diagonal = row[0] ?? 0;
    row[0] = i;
    for (let j = 1; j <= right.length; j += 1) {
      const above = row[j] ?? 0;
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;
      row[j] = Math.min(above + 1, (row[j - 1] ?? 0) + 1, diagonal + cost);
      diagonal = above;
    }
  }
  return row[right.length] ?? 0;
}

export function closestCollectionName(raw: unknown): WorkspaceCollection | undefined {
  if (typeof raw !== "string") return undefined;
  const needle = raw.trim().toLowerCase();
  if (needle.length === 0) return undefined;
  let best: WorkspaceCollection | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const name of COLLECTION_NAMES) {
    const candidate = name.toLowerCase();
    const distance =
      candidate === needle
        ? 0
        : candidate.startsWith(needle) || needle.startsWith(candidate)
          ? Math.abs(candidate.length - needle.length)
          : editDistance(needle, candidate);
    if (distance < bestDistance || (distance === bestDistance && best !== undefined && name < best)) {
      best = name;
      bestDistance = distance;
    }
  }
  if (best === undefined) return undefined;
  const threshold = Math.max(2, Math.ceil(Math.max(needle.length, best.length) / 2));
  return bestDistance <= threshold ? best : undefined;
}

function referenceTaxYear(input: Record<string, unknown>): number {
  const year = input.taxYear;
  return typeof year === "number" && Number.isInteger(year) ? year : 2025;
}

function parentDefaultsFor(prefix: readonly string[], input: Record<string, unknown>): Record<string, unknown> | undefined {
  const key = prefix.join(".");
  if (key === "form8962") return { familySize: 1 };
  if (key === "form2106") return { category: "reservist" };
  if (key === "foreignAssets") return { foreignTrustGrantorOrDistribution: false };
  if (key === "form2106.vehicleExpenses") {
    return { availableForPersonalUseOffDuty: false, anotherVehicleAvailableForPersonalUse: false, hasEvidenceToSupportDeduction: false };
  }
  if (key === "form2210") return { priorYearTaxCents: 0 };
  if (key === "form2210.penaltyTiming") return { estimatedPayments: [], asOfDate: `${referenceTaxYear(input) + 1}-04-15` };
  if (key === "carryoverLedger")
    return {
      version: 1,
      sourceYear: Math.max(1980, referenceTaxYear(input) - 1),
      provenance: "calculated",
      entries: [],
      expectedDocuments: [],
      warnings: [],
    };
  return undefined;
}

export function initializeParentDefaults(node: Record<string, unknown>, prefix: readonly string[], input: Record<string, unknown>): void {
  const defaults = parentDefaultsFor(prefix, input);
  if (defaults === undefined) return;
  for (const [key, value] of Object.entries(defaults)) {
    if (node[key] === undefined) node[key] = Array.isArray(value) ? [...value] : value;
  }
}

export const PRIMITIVE_COLLECTIONS: ReadonlySet<WorkspaceCollection> = new Set(
  COLLECTION_NAMES.filter((name) => {
    const field = resolveFieldSchema(TaxReturnInputSchema, WORKSPACE_COLLECTIONS[name]);
    if (field === undefined) return false;
    const inner = unwrapSchema(field);
    if (!(inner instanceof z.ZodArray)) return false;
    const element: unknown = inner.element;
    if (!(element instanceof z.ZodType)) return false;
    return !(unwrapSchema(element) instanceof z.ZodObject);
  }),
);
