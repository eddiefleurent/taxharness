import {
  FORM_1099_MISC_SE_TAX_REVIEW_WARNING,
  type NativePageExtraction,
  normalizePageToCents,
  PriorYearForm1040Extract,
} from "../../ai/index.js";
import { type NativeRecordSinks, pushNativeRecords } from "../../pipeline/ingest-records.js";
import {
  hasEducationHealth,
  mapNativeEducationHealth,
  type NativeEducationHealth,
} from "../../pipeline/native-pdf/native-education-health.js";
import { nativePageRecords, nativePriorReturnSummary } from "../../pipeline/native-pdf/native-pdf-records.js";
import type { UncertainOwnerNotice } from "../../pipeline/native-pdf/native-record-map.js";
import { hasSpecialForms, mapNativeSpecialForms, type NativeSpecialForms } from "../../pipeline/native-pdf/native-special-forms.js";
import { type NativeAssemblyMeta, registerNativeBatchMeta } from "../../pipeline/post-extract-assembly.js";
import type { W2OwnerHints } from "../../pipeline/types.js";
import type { PriorYearReturnSummary } from "../../tax/prior-return-summary.js";
import { parseOwnerNames } from "../ingest/metadata.js";
import { centsToNativeRow } from "./cents.js";
import { type DocState, type Finding, isRecord, KIND_KEYS, NATIVE_ROW_SCHEMAS } from "./records.js";
import { extractValidationDetails } from "./validation-issues.js";

export function parseSubmitOwnerHints(
  rawArgs: Record<string, unknown>,
): { ok: true; ownerHints: W2OwnerHints | undefined } | { ok: false; error: string } {
  const parsed = parseOwnerNames(rawArgs);
  if (!parsed.ok) return parsed;
  const ownerHints =
    parsed.primaryNames.length > 0 || parsed.spouseNames.length > 0
      ? { primaryNames: parsed.primaryNames, spouseNames: parsed.spouseNames }
      : undefined;
  return { ok: true, ownerHints };
}

function printsRecipient(page: object, noticePath: string): boolean {
  const formKey = noticePath.slice(0, noticePath.indexOf("["));
  const rows: unknown = Object.entries(page).find(([key]) => key === formKey)?.[1];
  return Array.isArray(rows) && rows.some((row) => isRecord(row) && Boolean(row.recipientName));
}

export function processNativeArrays(args: {
  nativeArrays: Record<string, unknown[]>;
  rawDoc: Record<string, unknown>;
  taxYear: number;
  filingStatus: Parameters<typeof nativePageRecords>[3];
  filingStatusDeclared: boolean;
  ownerHints?: W2OwnerHints;
  scheduleCOwner: "primary" | "spouse";
  docIndex: number;
  documentNumber: number;
  docId: string;
  state: DocState;
  sinks: NativeRecordSinks;
  meta: NativeAssemblyMeta;
  eduPages: NativeEducationHealth[];
  specialPages: NativeSpecialForms[];
  priors: PriorYearReturnSummary[];
  warnings?: Finding[];
}): void {
  const {
    nativeArrays,
    rawDoc,
    taxYear,
    filingStatus,
    filingStatusDeclared,
    ownerHints,
    scheduleCOwner,
    docIndex,
    documentNumber,
    docId,
    state,
    sinks: newSinks,
    meta,
    eduPages,
    specialPages,
    priors,
    warnings,
  } = args;
  const pageTaxYear =
    typeof rawDoc.taxYear === "number" && Number.isInteger(rawDoc.taxYear)
      ? rawDoc.taxYear
      : isRecord(rawDoc.priorYearForm1040)
        ? taxYear - 1
        : taxYear;
  const page: NativePageExtraction = {
    pageKind: rawDoc.pageKind === "tax_form" || rawDoc.pageKind === "continuation" ? rawDoc.pageKind : "tax_form",
    taxYear: pageTaxYear,
    legibility: rawDoc.legibility === "illegible" || rawDoc.legibility === "degraded" ? rawDoc.legibility : "clear",
    ...nativeArrays,
  };
  if (isRecord(rawDoc.priorYearForm1040)) {
    const prior = PriorYearForm1040Extract.loose().safeParse(rawDoc.priorYearForm1040);
    if (prior.success) page.priorYearForm1040 = prior.data;
    else
      state.findings.push({
        code: "schema_validation",
        message: "Prior-year record failed validation and was not imported.",
        path: "priorYearForm1040",
        pathDigest: state.pathDigest,
      });
  }
  const { page: normalized, issues } = normalizePageToCents(page);
  for (const issue of issues) {
    state.findings.push({
      code: `money_${issue.reason}`,
      message: "A money value could not be used as submitted and was left blank for review; no value was invented.",
      path: issue.path,
      pathDigest: state.pathDigest,
    });
  }
  const brokenRows = new Map<string, Set<number>>();
  const brokenWhole = new Set<string>();
  for (const issue of issues) {
    const match = /^([A-Za-z0-9_]+)(?:\[(\d+)\])?/.exec(issue.path);
    if (!match) continue;
    const name = match[1];
    if (name === undefined) continue;
    if (match[2] === undefined) brokenWhole.add(name);
    else {
      const indexes = brokenRows.get(name) ?? new Set<number>();
      indexes.add(Number(match[2]));
      brokenRows.set(name, indexes);
    }
  }
  const normalizedRecord: Record<string, unknown> = normalized;
  for (const key of brokenWhole) delete normalizedRecord[key];
  for (const [key, indexes] of brokenRows) {
    const rows = normalizedRecord[key];
    if (Array.isArray(rows)) normalizedRecord[key] = rows.filter((_, index) => !indexes.has(index));
  }
  const failures: string[] = [];
  const reviewWarnings: string[] = [];
  const uncertainOwners: UncertainOwnerNotice[] = [];
  const pageIndex = Math.max(0, (state.pageNumber ?? docIndex + 1) - 1);
  for (const batch of nativePageRecords(
    normalized,
    `local-${docIndex}`,
    ownerHints,
    filingStatus,
    failures,
    reviewWarnings,
    uncertainOwners,
  )) {
    registerNativeBatchMeta(meta, batch, {
      documentIndex: documentNumber,
      pageIndex,
      docId,
      pageIdentity: "native-pdf",
      scheduleCOwner,
      trackNativeSource: true,
      isPdf: true,
      isNative: true,
    });
    pushNativeRecords(batch, newSinks);
    for (const record of batch.records) {
      state.extracted.push(record);
      const countKey = KIND_KEYS.get(batch.kind) ?? batch.kind;
      state.counts[countKey] = (state.counts[countKey] ?? 0) + 1;
    }
  }
  for (const message of new Set(reviewWarnings))
    warnings?.push({
      code: message === FORM_1099_MISC_SE_TAX_REVIEW_WARNING || message.startsWith("Form 1099-MISC") ? "form_1099_misc" : "form_1099_q",
      message,
    });
  for (const failure of failures) {
    state.findings.push({
      code: "schema_validation",
      message: "A record failed schema validation and was not imported.",
      path: failure,
      pathDigest: state.pathDigest,
    });
  }
  state.page = normalized;
  const edu = mapNativeEducationHealth(normalized, { documentIndex: documentNumber, pageIndex });
  if (hasEducationHealth(edu)) {
    eduPages.push(edu);
    if (edu.form1098Ts.length > 0) state.counts.form1098Ts = (state.counts.form1098Ts ?? 0) + edu.form1098Ts.length;
    if (edu.form1095As.length > 0) state.counts.form1095As = (state.counts.form1095As ?? 0) + edu.form1095As.length;
  }
  const special = mapNativeSpecialForms(
    normalized,
    { documentIndex: documentNumber, pageIndex },
    ownerHints,
    filingStatus,
    uncertainOwners,
  );
  if (hasSpecialForms(special)) {
    specialPages.push(special);
    if (special.form1099Ltcs.length > 0) state.counts.form1099Ltcs = (state.counts.form1099Ltcs ?? 0) + special.form1099Ltcs.length;
    if (special.form1099Cs.length > 0) state.counts.form1099Cs = (state.counts.form1099Cs ?? 0) + special.form1099Cs.length;
    const k1Count = special.scheduleK1s?.length ?? 0;
    if (k1Count > 0) state.counts.scheduleK1s = (state.counts.scheduleK1s ?? 0) + k1Count;
  }
  const jointEvidence = filingStatusDeclared || ownerHints !== undefined;
  const flagged = uncertainOwners.filter((notice) => jointEvidence || printsRecipient(normalized, notice.path));
  const { pageNumber, pathDigest } = state;
  for (const { message, path } of flagged) {
    state.findings.push({ code: "owner_uncertain", message, path, pathDigest, pageNumber });
  }
  for (const message of new Set(flagged.map((notice) => notice.message))) {
    warnings?.push({ code: "owner_uncertain", message, pageNumber });
  }
  const prior = nativePriorReturnSummary(normalized, taxYear);
  if (prior) priors.push(prior);
}

export function appendValidatedNativeRow(
  key: string,
  rawRow: Record<string, unknown>,
  rowIndex: number,
  state: DocState,
  nativeArrays: Record<string, unknown[]>,
  addFinding: (finding: Finding) => void,
): void {
  const nativeRow = centsToNativeRow(rawRow);
  const rowSchema = NATIVE_ROW_SCHEMAS[key];
  let accepted: unknown = nativeRow;
  if (rowSchema) {
    const parsedRow = rowSchema.safeParse(nativeRow);
    if (!parsedRow.success) {
      const details = extractValidationDetails(parsedRow.error.issues, key, "native");
      addFinding({
        code: "schema_validation",
        message: details.message,
        path: `${key}[${rowIndex}]`,
        pathDigest: state.pathDigest,
        fields: details.fields,
        ...(details.issues.length > 0 ? { issues: details.issues } : {}),
      });
      return;
    }
    accepted = parsedRow.data;
  }
  nativeArrays[key] ??= [];
  nativeArrays[key].push(accepted);
}
