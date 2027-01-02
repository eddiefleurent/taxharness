import type { z } from "zod";
import {
  CapitalLotExtract,
  type EngineRecords,
  ExtractedForm1098Schema,
  ExtractedForm3921Schema,
  ExtractedForm3922Schema,
  Form1095AExtract,
  Form1098EExtract,
  Form1098Extract,
  Form1098TExtract,
  Form1099BSummaryExtract,
  Form1099CExtract,
  Form1099DivExtract,
  Form1099GExtract,
  Form1099IntExtract,
  Form1099KExtract,
  Form1099LtcExtract,
  Form1099MiscExtract,
  Form1099NecExtract,
  Form1099QExtract,
  Form1099RExtract,
  Form1099SaExtract,
  Form3921Extract,
  Form3922Extract,
  FormSsa1099Extract,
  FormW2GExtract,
  MONEY_KEYS,
  type NormalizedPage,
  PER_SHARE_MONEY_KEYS,
  RECORD_ARRAY_KEYS,
  ScheduleK1Extract,
  stripUnsupported1099MiscBoxes,
  toEngine1098,
  toEngine3921,
  toEngine3922,
  W2Extract,
} from "../../ai/index.js";
import type { NativeRecordSinks } from "../../pipeline/ingest-records.js";
import { hasExplicitSummaryEvidence } from "../../pipeline/multi-account-summary.js";
import { nativeIdentities } from "../../pipeline/native-pdf/native-record-map.js";
import { type NativeAssemblyMeta, registerNativeBatchMeta } from "../../pipeline/post-extract-assembly.js";
import { isRecord } from "../../tax/core/guards.js";
import {
  Box12EntrySchema,
  CapitalLotSchema,
  Form1098ESchema,
  Form1099DivSchema,
  Form1099GSchema,
  Form1099IntSchema,
  Form1099KSchema,
  Form1099MiscSchema,
  Form1099NecSchema,
  Form1099RSchema,
  FormSSA1099Schema,
  FormW2GSchema,
  type TaxReturnInput,
  W2Schema,
} from "../../tax/core/schemas.js";
import { Form1099QSchema, Form1099SaSchema } from "../../tax/core/schemas-forms.js";
import type { SubmittedFormKind } from "../../workspace/submitted-provenance.js";
import { applyBrokerWrapperSource, type EngineSaleEvidence, engineSaleEvidence, prepareEngineCapitalBox } from "./capital.js";
import { strictSchema } from "./cents.js";
import {
  ACCEPTED_FORM_TYPES,
  ACCEPTED_KINDS,
  canonicalBrokerFormType,
  DOCUMENT_METADATA_KEYS,
  KIND_KEYS,
  resolveFormTarget,
} from "./document-keys.js";
import { type EngineSpecialForms, isNativeSpecialRow, storeEngineSpecial } from "./special.js";
import { extractValidationDetails, hasUnexpectedNegativeCents, type SchemaValidationIssue } from "./validation-issues.js";

export type Finding = {
  pageNumber?: number;
  code: string;
  message: string;
  path?: string;
  pathDigest?: string | null;
  documentId?: string;
  fields?: string[];
  issues?: SchemaValidationIssue[];
};
export type DocState = {
  pageNumber?: number;
  explicitPageNumber?: number;
  duplicatePage?: boolean;
  page?: NormalizedPage;
  engineEvidence?: WeakMap<object, EngineSaleEvidence>;
  pathDigest: string | null;
  contentHashes?: Partial<Record<SubmittedFormKind, string>>;
  extracted: object[];
  legacyCryptoReplayLots?: WeakSet<object>;
  counts: Record<string, number>;
  findings: Finding[];
  nativeRowIndexes?: Map<string, number[]>;
};
const StrictW2 = W2Schema.extend({ box12: Box12EntrySchema.strict().array().max(50).optional() }).strict();
type AnySchema = z.ZodTypeAny;

const MONEY_BASES = new Set<string>([...MONEY_KEYS, ...PER_SHARE_MONEY_KEYS]);
export const ALL_ARRAY_KEYS: readonly string[] = [...RECORD_ARRAY_KEYS];
const RECORD_BEARING_KEYS: readonly string[] = ["record", "records", ...ALL_ARRAY_KEYS];
function hasRecordData(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (Array.isArray(value)) return value.length > 0;
  return true;
}
const DOCUMENT_METADATA_KEY_SET: ReadonlySet<string> = new Set<string>(DOCUMENT_METADATA_KEYS);
export const NATIVE_ONLY_KEYS = new Set<string>(["form1099BSummaries", "form1098Ts", "form1095As"]);
const SPECIAL_ENGINE_KEYS = new Set<string>(["form3921s", "form3922s", "form1098s", "form1099Ltcs", "form1099Cs", "scheduleK1s"]);

export { KIND_KEYS };
export const NATIVE_ROW_SCHEMAS: Partial<Record<string, AnySchema>> = Object.fromEntries(
  Object.entries({
    w2s: W2Extract,
    form1099Ints: Form1099IntExtract,
    form1099Divs: Form1099DivExtract,
    form1099BSummaries: Form1099BSummaryExtract,
    capitalLots: CapitalLotExtract,
    form1099Gs: Form1099GExtract,
    form1098Ts: Form1098TExtract,
    form1099Rs: Form1099RExtract,
    form1099Necs: Form1099NecExtract,
    form1099Miscs: Form1099MiscExtract,
    form3921s: Form3921Extract,
    form3922s: Form3922Extract,
    form1098s: Form1098Extract,
    form1099Ks: Form1099KExtract,
    formW2Gs: FormW2GExtract,
    form1098Es: Form1098EExtract,
    form1099Qs: Form1099QExtract,
    form1099SAs: Form1099SaExtract,
    form1095As: Form1095AExtract,
    ssa1099s: FormSsa1099Extract,
    form1099Ltcs: Form1099LtcExtract,
    form1099Cs: Form1099CExtract,
    scheduleK1s: ScheduleK1Extract,
  }).map(([key, schema]) => [key, strictSchema(schema)]),
);
type StoreOutcome<T extends object = object> =
  { ok: true; record: T; batch?: EngineRecords } | { ok: false; issues: readonly z.core.$ZodIssue[] };
function storeRow<T extends object>(schema: z.ZodType<T>, destination: NoInfer<T>[], raw: unknown): StoreOutcome<T> {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return { ok: false, issues: parsed.error.issues };
  destination.push(parsed.data);
  return { ok: true, record: parsed.data };
}
function storeBatch<T extends object>(
  schema: z.ZodType<T>,
  destination: NoInfer<T>[],
  raw: unknown,
  wrap: (record: T) => EngineRecords,
): StoreOutcome<T> {
  const result = storeRow(schema, destination, raw);
  return result.ok ? { ok: true, record: result.record, batch: wrap(result.record) } : result;
}
const PAYER_FIELDS: Record<string, string> = {
  w2s: "employer",
  form1099Gs: "payerName",
  form1099Ks: "payerName",
  formW2Gs: "payerName",
  form1098Es: "lenderName",
  form1099SAs: "payerName",
  capitalLots: "broker",
};
export function tagLocalLotId(id: string, pathDigest: string | null): string {
  return pathDigest ? `doc:${pathDigest.slice(0, 16)}:${id}` : id;
}
export { isRecord };

export function isNativeRow(row: Record<string, unknown>): boolean {
  if ("payerOrEmployerName" in row || "box5AccountType" in row) return true;
  if (Array.isArray(row.box12) && row.box12.some((e) => isRecord(e) && "amount" in e)) return true;
  if (
    Array.isArray(row.months) &&
    row.months.some(
      (e) =>
        isRecord(e) && ("enrollmentPremium" in e || "slcsp" in e || "aptc" in e || Object.keys(e).some((key) => key.endsWith("Cents"))),
    )
  ) {
    return true;
  }
  if (Array.isArray(row.states) || Array.isArray(row.locals)) return true;
  if (isNativeSpecialRow(row)) return true;
  return Object.entries(row).some(([key, value]) => MONEY_BASES.has(key) && typeof value === "string");
}

export function rowsForDocument(
  doc: Record<string, unknown>,
  state: DocState,
  addFinding: (f: Finding) => void,
): Partial<Record<string, unknown[]>> {
  const arrays: Partial<Record<string, unknown[]>> = {};
  const unroutedKeys: string[] = [];
  for (const key of ALL_ARRAY_KEYS) {
    if (Array.isArray(doc[key])) arrays[key] = doc[key];
    else if (doc[key] !== undefined && doc[key] !== null) unroutedKeys.push(key);
  }
  const rawFormType = typeof doc.formType === "string" && doc.formType.trim() ? doc.formType.trim() : undefined;
  const rawKind = typeof doc.kind === "string" && doc.kind.trim() ? doc.kind.trim() : undefined;
  const formTarget = rawFormType ? resolveFormTarget(rawFormType) : undefined;
  const kindTarget = rawKind ? resolveFormTarget(rawKind) : undefined;
  const unsupportedForm = () =>
    addFinding({
      code: "unsupported_form",
      message: `Form type has no TaxHarness draft field and was not imported. Accepted values: ${ACCEPTED_FORM_TYPES}.`,
      pathDigest: state.pathDigest,
    });
  const unsupportedKind = () =>
    addFinding({
      code: "unsupported_form",
      message: `Document kind has no TaxHarness draft field and was not imported. Accepted values: ${ACCEPTED_KINDS}.`,
      pathDigest: state.pathDigest,
    });
  const selectorTarget =
    rawFormType && formTarget && formTarget !== "unsupported"
      ? formTarget
      : rawKind && kindTarget && kindTarget !== "unsupported"
        ? kindTarget
        : undefined;
  const hasUnsupportedForm = Boolean(rawFormType && (!formTarget || formTarget === "unsupported"));
  const hasUnsupportedKind = Boolean(rawKind && (!kindTarget || kindTarget === "unsupported"));
  if (doc.record !== undefined && doc.record !== null) {
    if (isRecord(doc.record) && selectorTarget) arrays[selectorTarget] = [...(arrays[selectorTarget] ?? []), doc.record];
    else if (hasUnsupportedForm) unsupportedForm();
    else if (hasUnsupportedKind) unsupportedKind();
    else if (!(Array.isArray(doc.record) && doc.record.length === 0)) unroutedKeys.push("record");
  }
  if (doc.records !== undefined && doc.records !== null) {
    if (Array.isArray(doc.records)) {
      if (selectorTarget) arrays[selectorTarget] = [...(arrays[selectorTarget] ?? []), ...doc.records];
      else if (doc.records.length > 0) {
        if (hasUnsupportedForm) unsupportedForm();
        else if (hasUnsupportedKind) unsupportedKind();
        else unroutedKeys.push("records");
      }
    } else if (hasUnsupportedForm) unsupportedForm();
    else if (hasUnsupportedKind) unsupportedKind();
    else unroutedKeys.push("records");
  }
  if ((doc.record === undefined || doc.record === null) && (doc.records === undefined || doc.records === null)) {
    if (hasUnsupportedForm && Object.keys(arrays).length === 0) unsupportedForm();
    else if (hasUnsupportedKind && Object.keys(arrays).length === 0) unsupportedKind();
    else if (rawFormType && formTarget && formTarget !== "unsupported" && Object.keys(arrays).length === 0) {
      const rest = Object.fromEntries(
        Object.entries(doc).filter(([key]) => key !== "formType" && key !== "kind" && !DOCUMENT_METADATA_KEY_SET.has(key)),
      );
      if (Object.keys(rest).length > 0) arrays[formTarget] = [rest];
    }
  }
  const routedCount = Object.values(arrays).reduce((sum, rows) => sum + (rows?.length ?? 0), 0);
  const hasRecordKey = unroutedKeys.length > 0 || RECORD_BEARING_KEYS.some((key) => hasRecordData(doc[key]));
  if (
    (unroutedKeys.length > 0 || (hasRecordKey && routedCount === 0)) &&
    !state.findings.some((finding) => finding.code === "unsupported_form")
  ) {
    const label = unroutedKeys.length > 0 ? unroutedKeys.join(", ") : "submitted records";
    addFinding({
      code: "unrouted_records",
      message: `Document contained record data (${label}) that could not be routed; verify the shape before filing.`,
      pathDigest: state.pathDigest,
    });
  }
  return applyBrokerWrapperSource(arrays, canonicalBrokerFormType(rawFormType));
}

export function engineRecord(
  key: string,
  row: Record<string, unknown>,
  docIndex: number,
  rowIndex: number,
  state: DocState,
  sinks: NativeRecordSinks,
  lots: TaxReturnInput["capitalLots"],
  _qs?: TaxReturnInput["form1099Qs"],
  meta?: { assembly: NativeAssemblyMeta; documentNumber: number; docId: string; scheduleCOwner: "primary" | "spouse" },
  engineSpecial?: EngineSpecialForms,
): boolean {
  const addFinding = (code: string, message: string) =>
    state.findings.push({ code, message, path: `${key}[${rowIndex}]`, pathDigest: state.pathDigest });
  const clean: Record<string, unknown> = { ...row };
  delete clean.evidence;
  if (key === "capitalLots") delete clean.gainLossCents;
  if (hasUnexpectedNegativeCents(clean)) {
    addFinding(
      "money_unexpected_negative",
      "A money value was submitted as a negative amount and was not imported; no value was invented.",
    );
    return false;
  }
  for (const field of ["copyLabel", "isSummary"]) delete clean[field];
  if (key === "form1099Ltcs" || key === "form1099Cs" || key === "form3922s") {
    delete clean.ownerHint;
    delete clean.corrected;
    delete clean.accountLast4;
  }
  const special = SPECIAL_ENGINE_KEYS.has(key);
  const payerField = PAYER_FIELDS[key] ?? (key === "ssa1099s" || key === "form1099Qs" ? undefined : "payer");
  const baseId = `local-${docIndex}-${key}-${rowIndex}`;
  const id = typeof clean.id === "string" && clean.id ? clean.id : tagLocalLotId(baseId, key === "capitalLots" ? state.pathDigest : null);
  const prepared: Record<string, unknown> = key === "ssa1099s" ? { ...clean } : { ...clean, id };
  const missingPayer = payerField && !(typeof prepared[payerField] === "string" && prepared[payerField].trim());
  if (!special && missingPayer) prepared[payerField] = "Unknown payer";
  const saleFinding = (message: string) => addFinding("box_total_mismatch", message);
  if (key === "capitalLots") prepareEngineCapitalBox(prepared, saleFinding);
  if (key === "form1099Miscs") {
    for (const message of stripUnsupported1099MiscBoxes(prepared)) addFinding("unsupported_1099_misc_box", message);
  }
  const routes: Partial<Record<string, () => StoreOutcome>> = {
    w2s: () => storeBatch(StrictW2, sinks.w2s, prepared, (r) => ({ kind: "w2", records: [r] })),
    form1099Ints: () => storeBatch(Form1099IntSchema.strict(), sinks.form1099Ints, prepared, (r) => ({ kind: "1099_int", records: [r] })),
    form1099Divs: () => storeBatch(Form1099DivSchema.strict(), sinks.form1099Divs, prepared, (r) => ({ kind: "1099_div", records: [r] })),
    form1099Rs: () => storeBatch(Form1099RSchema.strict(), sinks.form1099Rs, prepared, (r) => ({ kind: "1099_r", records: [r] })),
    form1099Necs: () => storeBatch(Form1099NecSchema.strict(), sinks.form1099Necs, prepared, (r) => ({ kind: "1099_nec", records: [r] })),
    form1099Miscs: () =>
      storeBatch(Form1099MiscSchema.strict(), sinks.form1099Miscs, prepared, (r) => ({ kind: "1099_misc", records: [r] })),
    form1099Gs: () => storeBatch(Form1099GSchema.strict(), sinks.form1099Gs, prepared, (r) => ({ kind: "1099_g", records: [r] })),
    form1099Ks: () => storeBatch(Form1099KSchema.strict(), sinks.form1099Ks, prepared, (r) => ({ kind: "1099_k", records: [r] })),
    formW2Gs: () => storeBatch(FormW2GSchema.strict(), sinks.formW2Gs, prepared, (r) => ({ kind: "w2_g", records: [r] })),
    form1098Es: () => storeBatch(Form1098ESchema.strict(), sinks.form1098Es, prepared, (r) => ({ kind: "form_1098e", records: [r] })),
    form1099SAs: () => storeBatch(Form1099SaSchema.strict(), sinks.form1099SAs, prepared, (r) => ({ kind: "1099_sa", records: [r] })),
    ssa1099s: () => storeBatch(FormSSA1099Schema.strict(), sinks.ssa1099s, prepared, (r) => ({ kind: "ssa_1099", records: [r] })),
    capitalLots: () => {
      const { form8949Box: _box, ...lot } = prepared;
      return storeRow(CapitalLotSchema.strict(), lots, lot);
    },
    form1099Qs: () => storeBatch(Form1099QSchema.strict(), sinks.form1099Qs, prepared, (r) => ({ kind: "1099_q", records: [r] })),
    form1099Ltcs: () => storeEngineSpecial("form1099Ltcs", prepared, engineSpecial, docIndex),
    form1099Cs: () => storeEngineSpecial("form1099Cs", prepared, engineSpecial, docIndex),
    scheduleK1s: () => storeEngineSpecial("scheduleK1s", prepared, engineSpecial, docIndex),
    form3921s: () =>
      storeBatch(ExtractedForm3921Schema.strict().transform(toEngine3921), sinks.form3921s, prepared, (r) => ({
        kind: "form_3921",
        records: [r],
      })),
    form3922s: () =>
      storeBatch(ExtractedForm3922Schema.strict().transform(toEngine3922), sinks.form3922s, prepared, (r) => ({
        kind: "form_3922",
        records: [r],
      })),
    form1098s: () =>
      storeBatch(ExtractedForm1098Schema.strict().transform(toEngine1098), sinks.form1098s, prepared, (r) => ({
        kind: "form_1098",
        records: [r],
      })),
  };
  const route = routes[key];
  const stored = route?.();
  if (!route) {
    addFinding("unsupported_form", `Form key ${key} has no TaxHarness draft field and was not imported.`);
    return false;
  }
  if (!stored?.ok) {
    const details = extractValidationDetails(stored ? stored.issues : [], key, "engine");
    state.findings.push({
      code: "schema_validation",
      message: details.message,
      path: `${key}[${rowIndex}]`,
      pathDigest: state.pathDigest,
      ...(details.fields.length > 0 ? { fields: details.fields } : {}),
      ...(details.issues.length > 0 ? { issues: details.issues } : {}),
    });
    return false;
  }
  const { record, batch } = stored;
  if (key === "capitalLots") {
    state.engineEvidence ??= new WeakMap();
    state.engineEvidence.set(record, engineSaleEvidence(prepared, row.gainLossCents, Boolean(missingPayer)));
  } else if (meta && batch) {
    const accountLast4 = typeof row.accountLast4 === "string" && row.accountLast4.trim() ? row.accountLast4.trim() : undefined;
    const recipientName = typeof row.recipientName === "string" && row.recipientName.trim() ? row.recipientName.trim() : undefined;
    const copyLabel = typeof row.copyLabel === "string" && row.copyLabel.trim() ? row.copyLabel.trim() : undefined;
    const ownerHint = typeof row.ownerHint === "string" && row.ownerHint.trim() ? row.ownerHint.trim() : undefined;
    const corrected = row.corrected === true;
    const isSummary = hasExplicitSummaryEvidence(row.isSummary === true ? true : undefined, copyLabel);
    nativeIdentities.set(record, { accountLast4, recipientName, copyLabel, isSummary, corrected, ownerHint });
    registerNativeBatchMeta(meta.assembly, batch, {
      documentIndex: meta.documentNumber,
      pageIndex: Math.max(0, (state.pageNumber ?? docIndex + 1) - 1),
      docId: meta.docId,
      pageIdentity: "native-pdf",
      scheduleCOwner: meta.scheduleCOwner,
      trackNativeSource: true,
      isPdf: true,
      isNative: true,
    });
    const declaredOwner =
      row.ownerUncertain === true
        ? undefined
        : [row.owner, row.recipient].find((value) => value === "primary" || value === "spouse" || value === "joint");
    if (typeof declaredOwner === "string" && !meta.assembly.recordOwners.has(record)) meta.assembly.recordOwners.set(record, declaredOwner);
  }
  if (key !== "form1099Ltcs" && key !== "form1099Cs" && key !== "scheduleK1s") state.extracted.push(record);
  state.counts[key] = (state.counts[key] ?? 0) + 1;
  return true;
}
