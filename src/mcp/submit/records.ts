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
import { DOCUMENT_METADATA_KEYS } from "./document-keys.js";
import { type EngineSpecialForms, isNativeSpecialRow, storeEngineSpecial } from "./special.js";

export type Finding = {
  pageNumber?: number;
  code: string;
  message: string;
  path?: string;
  pathDigest?: string | null;
  documentId?: string;
  fields?: string[];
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
  counts: Record<string, number>;
  findings: Finding[];
};
const StrictW2 = W2Schema.extend({ box12: Box12EntrySchema.strict().array().max(50).optional() }).strict();
type AnySchema = z.ZodTypeAny;

const MONEY_BASES = new Set<string>([...MONEY_KEYS, ...PER_SHARE_MONEY_KEYS]);
export const ALL_ARRAY_KEYS: readonly string[] = [...RECORD_ARRAY_KEYS];
const DOCUMENT_METADATA_KEY_SET: ReadonlySet<string> = new Set<string>(DOCUMENT_METADATA_KEYS);
export const NATIVE_ONLY_KEYS = new Set<string>(["form1099BSummaries", "form1098Ts", "form1095As"]);
const SPECIAL_ENGINE_KEYS = new Set<string>(["form3921s", "form3922s", "form1098s", "form1099Ltcs", "form1099Cs", "scheduleK1s"]);
const FORM_TYPE_KEYS = new Map<string, string>([
  ["w-2", "w2s"],
  ["1099-int", "form1099Ints"],
  ["1099-div", "form1099Divs"],
  ["1099-b", "capitalLots"],
  ["1099-da", "capitalLots"],
  ["1099-r", "form1099Rs"],
  ["1099-nec", "form1099Necs"],
  ["1099-misc", "form1099Miscs"],
  ["1099-g", "form1099Gs"],
  ["1099-k", "form1099Ks"],
  ["1099-q", "form1099Qs"],
  ["1099-sa", "form1099SAs"],
  ["1099-ltc", "form1099Ltcs"],
  ["1099-c", "form1099Cs"],
  ["k-1", "scheduleK1s"],
  ["1098", "form1098s"],
  ["1098-e", "form1098Es"],
  ["1098-t", "form1098Ts"],
  ["1095-a", "form1095As"],
  ["ssa-1099", "ssa1099s"],
  ["w-2g", "formW2Gs"],
  ["3921", "form3921s"],
  ["3922", "form3922s"],
]);
export const KIND_KEYS = new Map<string, string>([
  ["w2", "w2s"],
  ["1099_int", "form1099Ints"],
  ["1099_div", "form1099Divs"],
  ["1099_b", "capitalLots"],
  ["crypto", "capitalLots"],
  ["1099_r", "form1099Rs"],
  ["1099_nec", "form1099Necs"],
  ["1099_misc", "form1099Miscs"],
  ["1099_g", "form1099Gs"],
  ["1099_k", "form1099Ks"],
  ["1099_q", "form1099Qs"],
  ["1099_sa", "form1099SAs"],
  ["1099_ltc", "form1099Ltcs"],
  ["1099_c", "form1099Cs"],
  ["schedule_k1", "scheduleK1s"],
  ["form_1098", "form1098s"],
  ["1098_e", "form1098Es"],
  ["1098_t", "form1098Ts"],
  ["1095_a", "form1095As"],
  ["ssa_1099", "ssa1099s"],
  ["w2_g", "formW2Gs"],
  ["form_3921", "form3921s"],
  ["form_3922", "form3922s"],
]);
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
function storeRow<T extends object>(schema: z.ZodType<T>, destination: NoInfer<T>[], raw: unknown) {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return;
  destination.push(parsed.data);
  return parsed.data;
}
function storeBatch<T extends object>(
  schema: z.ZodType<T>,
  destination: NoInfer<T>[],
  raw: unknown,
  wrap: (record: T) => EngineRecords,
): { record: T; batch?: EngineRecords } | undefined {
  const record = storeRow(schema, destination, raw);
  return record ? { record, batch: wrap(record) } : undefined;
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

const SIGNED_CENTS_KEYS = new Set<string>([
  "proceedsCents",
  "costBasisCents",
  "adjustmentCents",
  "gainLossCents",
  "box5NetBenefitsCents",
  "ordinaryBusinessCents",
  "netRentalRealEstateCents",
  "otherNetRentalCents",
  "netShortTermCapitalGainCents",
  "netLongTermCapitalGainCents",
  "netSection1231GainCents",
  "otherIncomeLossCents",
  "selfEmploymentEarningsCents",
  "amtAdjustmentCents",
  "qbiIncomeCents",
  "qbiPtpIncomeCents",
]);
function hasUnexpectedNegativeCents(value: unknown, key?: string): boolean {
  if (typeof value === "number") {
    return (key?.endsWith("Cents") === true && value < 0 && !SIGNED_CENTS_KEYS.has(key)) || (key?.endsWith("Micros") === true && value < 0);
  }
  if (Array.isArray(value)) return value.some((item) => hasUnexpectedNegativeCents(item, key));
  if (isRecord(value)) return Object.entries(value).some(([entryKey, entryValue]) => hasUnexpectedNegativeCents(entryValue, entryKey));
  return false;
}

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
  for (const key of ALL_ARRAY_KEYS) {
    if (Array.isArray(doc[key])) arrays[key] = doc[key];
  }
  const formType = typeof doc.formType === "string" ? doc.formType.trim().toLowerCase() : undefined;
  const target = formType ? (FORM_TYPE_KEYS.get(formType) ?? (formType === "5498" ? "unsupported" : undefined)) : undefined;
  const unsupported = (message: string) => addFinding({ code: "unsupported_form", message, pathDigest: state.pathDigest });
  if (isRecord(doc.record) && formType) {
    if (target && target !== "unsupported") arrays[target] = [...(arrays[target] ?? []), doc.record];
    else unsupported("Form type has no TaxHarness draft field and was not imported.");
  } else if (Array.isArray(doc.records) && typeof doc.kind === "string") {
    const kindTarget = KIND_KEYS.get(doc.kind.trim().toLowerCase());
    if (kindTarget) arrays[kindTarget] = [...(arrays[kindTarget] ?? []), ...doc.records];
    else unsupported("Document kind has no TaxHarness draft field and was not imported.");
  } else if (formType && !target && Object.keys(arrays).length === 0) {
    unsupported("Form type has no TaxHarness draft field and was not imported.");
  } else if (formType && target === "unsupported") {
    unsupported("Form type has no TaxHarness draft field and was not imported.");
  } else if (formType && target && target !== "unsupported" && Object.keys(arrays).length === 0) {
    const rest = Object.fromEntries(Object.entries(doc).filter(([key]) => key !== "formType" && !DOCUMENT_METADATA_KEY_SET.has(key)));
    if (Object.keys(rest).length > 0) arrays[target] = [rest];
  }
  return applyBrokerWrapperSource(arrays, formType);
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
): void {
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
    return;
  }
  for (const field of ["copyLabel", "isSummary"]) delete clean[field];
  if (key === "form1099Ltcs" || key === "form1099Cs" || key === "form3921s" || key === "form3922s") {
    delete clean.ownerHint;
    delete clean.corrected;
    delete clean.accountLast4;
  }
  const special = SPECIAL_ENGINE_KEYS.has(key);
  const payerField = PAYER_FIELDS[key] ?? (key === "ssa1099s" || key === "form1099Qs" ? undefined : "payer");
  const baseId = `local-${docIndex}-${key}-${rowIndex}`;
  const id = typeof clean.id === "string" && clean.id ? clean.id : tagLocalLotId(baseId, key === "capitalLots" ? state.pathDigest : null);
  const prepared: Record<string, unknown> = { ...clean, id };
  const missingPayer = payerField && !(typeof prepared[payerField] === "string" && prepared[payerField].trim());
  if (!special && missingPayer) prepared[payerField] = "Unknown payer";
  const saleFinding = (message: string) => addFinding("box_total_mismatch", message);
  if (key === "capitalLots") prepareEngineCapitalBox(prepared, saleFinding);
  if (key === "form1099Miscs") {
    for (const message of stripUnsupported1099MiscBoxes(prepared)) addFinding("unsupported_1099_misc_box", message);
  }
  const wrap = (record: object | undefined): { record: object } | undefined => (record ? { record } : undefined);
  const routes: Partial<Record<string, () => { record: object; batch?: EngineRecords } | undefined>> = {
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
      return wrap(storeRow(CapitalLotSchema.strict(), lots, lot));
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
  if (!route || !stored) {
    addFinding(
      route ? "schema_validation" : "unsupported_form",
      route
        ? "Record failed schema validation and was not imported."
        : `Form key ${key} has no TaxHarness draft field and was not imported.`,
    );
    return;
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
}
