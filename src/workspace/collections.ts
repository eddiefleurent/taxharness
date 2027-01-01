import { z } from "zod";
import { isRecord } from "../tax/core/guards.js";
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
  form1095As: ["form1095As"],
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
  ga529Contributions: ["ga529Contributions"],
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

function closestCollectionName(raw: unknown): WorkspaceCollection | undefined {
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

export function knownCollection(raw: unknown): WorkspaceCollection | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return COLLECTION_NAMES.find((name) => name === trimmed);
}

function collectionFieldIssue(col: WorkspaceCollection, path: string): { path: string; message: string } {
  if (PRIMITIVE_COLLECTIONS.has(col)) {
    return {
      path,
      message: `"${col}" is a primitive collection, not a mergeable field. Use op "set" with an array while it is empty, op "add" with collection: "${col}" and value, op "update" with collection, index, and value, or op "remove" with collection and index.`,
    };
  }
  return {
    path,
    message: `"${col}" is a collection, not a settable field. Use op "add" with collection: "${col}" and record, op "update" with collection, id (or index), and changes, or op "remove" with collection and id (or index).`,
  };
}

export function setCollectionIssue(col: WorkspaceCollection, path: string, existingCount: number): { path: string; message: string } {
  const primitive = PRIMITIVE_COLLECTIONS.has(col);
  const reason =
    existingCount > 0
      ? `"${col}" is a collection that already has ${existingCount} ${primitive ? "value" : "record"}(s), and op "set" only fills an empty one.`
      : `op "set" on the collection "${col}" needs an array of ${primitive ? "values" : "records"}.`;
  if (primitive) {
    return {
      path,
      message: `${reason} Use { op: "add", collection: "${col}", value } to append, { op: "update", collection: "${col}", index, value } to edit, or { op: "remove", collection: "${col}", index }.`,
    };
  }
  return {
    path,
    message: `${reason} Use { op: "add", collection: "${col}", record: { id: "new-id", ... } } to append, { op: "update", collection: "${col}", id: "record-id", changes: { ... } } to edit, or { op: "remove", collection: "${col}", id: "record-id" }.`,
  };
}

export function dottedSetFieldIssue(raw: unknown, index: number): { path: string; message: string } | null {
  if (!isRecord(raw) || raw.op !== "set" || typeof raw.field !== "string") return null;
  const field = raw.field.trim();
  if (!field.includes(".")) return null;
  const shown = /^[A-Za-z][A-Za-z0-9_.]{0,119}$/.test(field) ? ` (got "${field}")` : "";
  return {
    path: `operations.${index}.field`,
    message: `field must be a top-level TaxReturnInput key, not a dotted path${shown}. Replace the whole nested object with op "set" and value, or use op "update" with collection, id, and changes for array records.`,
  };
}

const OP_ALLOWED_KEYS: Record<string, string> = {
  set: 'op "set" accepts: op, field, value.',
  merge: 'op "merge" accepts: op, field, value.',
  add: 'op "add" accepts: op, collection, record (object collections) or value (primitive collections).',
  update: 'op "update" accepts: op, collection, id or index, changes (object collections) or value (primitive collections).',
  remove: 'op "remove" accepts: op, collection, id or index.',
};

function collectionAsFieldIssue(raw: unknown, path: string): { path: string; message: string } | null {
  if (!isRecord(raw) || (raw.op !== "set" && raw.op !== "merge")) return null;
  const col = knownCollection(raw.field);
  return col === undefined ? null : collectionFieldIssue(col, path);
}

function opKeyGuidance(raw: unknown, key: PropertyKey | undefined): string | null {
  if (!isRecord(raw) || (raw.op !== "add" && raw.op !== "update")) return null;
  if (key !== "value" && key !== "record" && key !== "changes") return null;
  const col = knownCollection(raw.collection);
  const payloadKey = raw.op === "add" ? "record" : "changes";
  if (col !== undefined && PRIMITIVE_COLLECTIONS.has(col)) {
    return `Primitive collection "${col}" takes a scalar in "value" (string, number, or boolean) for op "${raw.op}".`;
  }
  if (col !== undefined) {
    const example =
      raw.op === "add"
        ? `{ op: "add", collection: "${col}", record: { ... } }`
        : `{ op: "update", collection: "${col}", id, changes: { ... } }`;
    return `op "${raw.op}" on collection "${col}" requires "${payloadKey}" (object), not "value". Use ${example}.`;
  }
  return `op "${raw.op}" uses "${payloadKey}" (object) for object collections and "value" (scalar) for primitive collections.`;
}

export function parseOperationIssue(
  issue: { path: PropertyKey[]; code: string; message: string },
  raw: unknown,
): { path: string; message: string } {
  const index = typeof issue.path[0] === "number" ? issue.path[0] : 0;
  const rawOp = Array.isArray(raw) ? raw[index] : undefined;
  const path = ["operations", ...issue.path.map(String)].join(".");
  const dotted = dottedSetFieldIssue(rawOp, index);
  if (dotted) return dotted;
  const key = issue.path.at(-1);
  if (key === "field") {
    const collectionField = collectionAsFieldIssue(rawOp, path);
    if (collectionField) return collectionField;
    const opName = isRecord(rawOp) && rawOp.op === "merge" ? "merge" : "set";
    return {
      path,
      message: `Unknown field for op="${opName}". field must be a top-level non-collection TaxReturnInput key, not a dotted path; replace the whole nested object or use op "add"/"update"/"remove" with collection for arrays. Use workspace_status with includeFields:true for settableFields.`,
    };
  }
  const guided = opKeyGuidance(rawOp, key);
  if (guided) return { path, message: guided };
  if (key === "collection") {
    const rawCollection = isRecord(rawOp) ? rawOp.collection : undefined;
    const trimmed = typeof rawCollection === "string" ? rawCollection.trim() : "";
    const shown = /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(trimmed) ? ` (got "${trimmed}")` : "";
    const suggestion = closestCollectionName(rawCollection);
    const hint = suggestion ? ` Did you mean "${suggestion}"?` : "";
    return { path, message: `Unknown collection${shown}.${hint} Use workspace_status with includeFields:true to list collection names.` };
  }
  if (issue.code === "unrecognized_keys") {
    const opHint =
      isRecord(rawOp) && typeof rawOp.op === "string" && Object.hasOwn(OP_ALLOWED_KEYS, rawOp.op) ? ` ${OP_ALLOWED_KEYS[rawOp.op]}` : "";
    return { path, message: `Unrecognized field(s) in operation.${opHint}` };
  }
  const message = issue.message.length > 240 ? `${issue.message.slice(0, 200)}…` : issue.message;
  return { path, message };
}
