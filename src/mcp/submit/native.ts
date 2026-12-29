import { z } from "zod";
import {
  FORM_1099_MISC_SE_TAX_REVIEW_WARNING,
  type NativePageExtraction,
  type NormalizedPage,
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
import {
  collectDocumentPriorTaxYears,
  isInvalidPriorYear1040TaxYear,
  isNativePriorYear1040Candidate,
} from "../../pipeline/native-pdf/native-prior-return.js";
import type { UncertainOwnerNotice } from "../../pipeline/native-pdf/native-record-map.js";
import { hasSpecialForms, mapNativeSpecialForms, type NativeSpecialForms } from "../../pipeline/native-pdf/native-special-forms.js";
import { type NativeAssemblyMeta, registerNativeBatchMeta } from "../../pipeline/post-extract-assembly.js";
import type { W2OwnerHints } from "../../pipeline/types.js";
import type { PriorYearReturnSummary } from "../../tax/prior-return-summary.js";
import type { PriorYearsByDigest } from "../../workspace/return-snapshot-schemas.js";
import { centsToNativeRow } from "./cents.js";
import { reportUncertainOwners, submittedRowPath } from "./owner.js";
import { priorPageUsable } from "./pages.js";
import { type DocState, type Finding, isRecord, KIND_KEYS, NATIVE_ROW_SCHEMAS } from "./records.js";
import { extractValidationDetails } from "./validation-issues.js";

const StrictPriorYearForm1040 = PriorYearForm1040Extract.extend({ taxYear: z.number().int().min(1900).max(2100).optional() }).strict();

export function processNativeArrays(args: {
  nativeArrays: Record<string, unknown[]>;
  rawDoc: Record<string, unknown>;
  taxYear: number;
  filingStatus: Parameters<typeof nativePageRecords>[3];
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
  warnings?: Finding[];
}): void {
  const {
    nativeArrays,
    rawDoc,
    taxYear,
    filingStatus,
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
    warnings,
  } = args;
  const nestedPriorTaxYear =
    isRecord(rawDoc.priorYearForm1040) &&
    typeof rawDoc.priorYearForm1040.taxYear === "number" &&
    Number.isInteger(rawDoc.priorYearForm1040.taxYear)
      ? rawDoc.priorYearForm1040.taxYear
      : null;
  const pageTaxYear =
    typeof rawDoc.taxYear === "number" && Number.isInteger(rawDoc.taxYear)
      ? rawDoc.taxYear
      : isRecord(rawDoc.priorYearForm1040)
        ? nestedPriorTaxYear
        : taxYear;
  const page: NativePageExtraction = {
    pageKind: rawDoc.pageKind === "tax_form" || rawDoc.pageKind === "continuation" ? rawDoc.pageKind : "tax_form",
    taxYear: pageTaxYear,
    legibility: rawDoc.legibility === "illegible" || rawDoc.legibility === "degraded" ? rawDoc.legibility : "clear",
    ...nativeArrays,
  };
  if (isRecord(rawDoc.priorYearForm1040)) {
    const prior = StrictPriorYearForm1040.safeParse(rawDoc.priorYearForm1040);
    if (prior.success) {
      const { taxYear: _nestedTaxYear, ...priorFields } = prior.data;
      page.priorYearForm1040 = priorFields;
    } else {
      const details = extractValidationDetails(prior.error.issues, "priorYearForm1040", "native");
      state.findings.push({
        code: "schema_validation",
        message: details.message,
        path: "priorYearForm1040",
        pathDigest: state.pathDigest,
        ...(details.fields.length > 0 ? { fields: details.fields } : {}),
        ...(details.issues.length > 0 ? { issues: details.issues } : {}),
      });
    }
  }
  const { page: normalized, issues } = normalizePageToCents(page);
  for (const issue of issues) {
    state.findings.push({
      code: `money_${issue.reason}`,
      message: "A money value could not be used as submitted and was left blank for review; no value was invented.",
      path: submittedRowPath(issue.path, state.nativeRowIndexes),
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
    const submitted = state.nativeRowIndexes?.get(key);
    if (submitted)
      state.nativeRowIndexes?.set(
        key,
        submitted.filter((_, index) => !indexes.has(index)),
      );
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
  reportUncertainOwners(
    state,
    uncertainOwners.map((notice) => ({ ...notice, path: submittedRowPath(notice.path, state.nativeRowIndexes) })),
    warnings,
  );
}

export function resolveSubmittedPriors(
  pages: readonly unknown[],
  docStates: readonly DocState[],
  taxYear: number,
  priors: PriorYearReturnSummary[],
  yearsByDigest: PriorYearsByDigest,
  appliedPriorPages?: Set<number>,
): { error: string; pageNumber?: number; needs_review?: Finding[] } | undefined {
  const groups = new Map<string, { index: number; state: DocState; page: NormalizedPage }[]>();
  for (const [index, state] of docStates.entries()) {
    if (!state.page) continue;
    const key = state.pathDigest ?? `single:${index}`;
    const group = groups.get(key) ?? [];
    groups.set(key, group);
    group.push({ index, state, page: state.page });
  }
  const acceptedPriorPages = new Set<number>();
  for (const group of groups.values()) {
    const priorTaxYears = collectDocumentPriorTaxYears(group, taxYear);
    const digest = group[0]?.state.pathDigest;
    if (digest) {
      const saved = yearsByDigest[digest];
      const byPage: Record<string, number> = Array.isArray(saved)
        ? Object.fromEntries(saved.map((year) => [`year:${year}`, year]))
        : { ...saved };
      for (const entry of group) {
        const [year] = collectDocumentPriorTaxYears([entry], taxYear);
        if (year === undefined) continue;
        const raw = pages[entry.index];
        const key = isRecord(raw) && typeof raw.pageNumber === "number" ? `page:${entry.state.pageNumber}` : `year:${year}`;
        byPage[key] = year;
      }
      for (const year of Object.values(byPage)) priorTaxYears.add(year);
      if (priorTaxYears.size) yearsByDigest[digest] = byPage;
    }
    const [onlyPriorTaxYear] = priorTaxYears;
    const fallbackPriorTaxYear = priorTaxYears.size === 1 ? onlyPriorTaxYear : undefined;
    for (const { index, state, page } of group) {
      const prior = nativePriorReturnSummary(page, taxYear, fallbackPriorTaxYear);
      if (prior) {
        priors.push(prior);
        acceptedPriorPages.add(index);
        if (prior.priorTaxYear === taxYear - 1) {
          appliedPriorPages?.add(index);
          state.counts.priorYearForm1040 = (state.counts.priorYearForm1040 ?? 0) + 1;
        }
      } else if (isInvalidPriorYear1040TaxYear(page, taxYear)) {
        state.findings.push({
          code: "prior_year_mismatch",
          message: `Prior-year Form 1040 tax year (${page.taxYear}) must be earlier than the filing tax year (${taxYear}) and was not applied.`,
          path: "priorYearForm1040",
          pathDigest: state.pathDigest,
        });
      } else if (page.taxYear == null && isNativePriorYear1040Candidate(page, taxYear)) {
        const yearsList = [...priorTaxYears].sort((a, b) => a - b).join(", ");
        state.findings.push({
          code: "prior_year_missing_tax_year",
          message:
            priorTaxYears.size > 1
              ? `This prior-year Form 1040 page has no printed tax year and the document contains multiple prior tax years (${yearsList}). Review before filing.`
              : "This prior-year Form 1040 page has no printed tax year and could not be matched to a prior tax year. Review before filing.",
          path: "priorYearForm1040",
          pathDigest: state.pathDigest,
        });
      }
    }
  }
  for (const [index, state] of docStates.entries()) {
    const rawDoc = pages[index];
    if (isRecord(rawDoc) && state.page && !priorPageUsable(rawDoc, state, acceptedPriorPages.has(index))) {
      const missing = state.findings.find((finding) => finding.code === "prior_year_missing_tax_year");
      return {
        error: "Prior-year Form 1040 page contains no usable prior-return data.",
        pageNumber: state.pageNumber,
        ...(missing ? { needs_review: [missing] } : {}),
      };
    }
  }
  return undefined;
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
  state.nativeRowIndexes ??= new Map();
  const submitted = state.nativeRowIndexes.get(key);
  if (submitted) submitted.push(rowIndex);
  else state.nativeRowIndexes.set(key, [rowIndex]);
}
