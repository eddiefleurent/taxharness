import { isDeepStrictEqual } from "node:util";
import { DOCUMENT_METADATA_KEYS } from "./document-keys.js";
import { ALL_ARRAY_KEYS, type DocState, isRecord } from "./records.js";

const DOCUMENT_WRAPPER_KEYS = ["formType", "record", "kind", "records", "priorYearForm1040"] as const;
export const ALLOWED_DOCUMENT_KEYS: readonly string[] = [...DOCUMENT_METADATA_KEYS, ...ALL_ARRAY_KEYS, ...DOCUMENT_WRAPPER_KEYS];
const ALLOWED_DOCUMENT_KEY_SET = new Set<string>(ALLOWED_DOCUMENT_KEYS);
const RECORDLESS_SUBMITTED_PAGE_KINDS = new Set(["instructions", "blank", "unsupported", "noise"]);

export function unknownDocumentKeysError(doc: Record<string, unknown>, docIndex: number): string | undefined {
  const flat =
    typeof doc.formType === "string" &&
    doc.formType.trim().length > 0 &&
    !["record", "records", "kind"].some((k) => k in doc) &&
    !ALL_ARRAY_KEYS.some((k) => k in doc);
  const unknown = flat ? [] : Object.keys(doc).filter((k) => !ALLOWED_DOCUMENT_KEY_SET.has(k));
  if (unknown.length === 0) return undefined;
  return `Unsupported document key(s) in documents[${docIndex}]: ${unknown.join(", ")}. Allowed keys: ${ALLOWED_DOCUMENT_KEYS.join(", ")}.`;
}

export function createSubmittedPageRegistry() {
  const seen = new Map<string, Record<string, unknown>>();
  return (state: DocState, document: Record<string, unknown>, explicitPage: number | undefined) => {
    if (!state.pathDigest || explicitPage === undefined) return true;
    const key = `${state.pathDigest}:${explicitPage}`;
    const previous = seen.get(key);
    if (!previous) {
      seen.set(key, document);
      return true;
    }
    if (isDeepStrictEqual(previous, document)) state.duplicatePage = true;
    else
      state.findings.push({
        code: "conflicting_page_submission",
        message: "This page was submitted with different records. Only its first submission was used; verify the printed values.",
      });
    return false;
  };
}

export function statementEvidenceOrder<T extends { pageIndex: number }>(group: readonly T[], states: readonly DocState[]) {
  const numbered = group
    .flatMap((row) => {
      const number = states[row.pageIndex]?.explicitPageNumber;
      return number === undefined ? [] : [{ row, number }];
    })
    .sort((a, b) => a.number - b.number);
  let next = 0;
  return group.map((row, statementOrder) => {
    if (states[row.pageIndex]?.explicitPageNumber === undefined) return { ...row, statementOrder };
    const entry = numbered[next++];
    return { ...(entry?.row ?? row), statementOrder };
  });
}

export function isPaginatedPage(doc: Record<string, unknown>): boolean {
  return typeof doc.documentId === "string" && doc.documentId.startsWith("taxharness-pdf-v1:");
}

export function paginatedStatementError(documents: unknown[]): string | undefined {
  const groups = new Map<string, { count: number; seen: Set<number> }>();
  for (const doc of documents) {
    if (
      !doc ||
      typeof doc !== "object" ||
      !("documentId" in doc) ||
      typeof doc.documentId !== "string" ||
      !doc.documentId.startsWith("taxharness-pdf-v1:")
    )
      continue;
    const match = /^taxharness-pdf-v1:([1-9]\d{0,2}):[a-f0-9]{64}$/.exec(doc.documentId);
    const count = Number(match?.[1]);
    if (
      !match ||
      count > 200 ||
      "sourcePath" in doc ||
      !("pageNumber" in doc) ||
      typeof doc.pageNumber !== "number" ||
      !Number.isInteger(doc.pageNumber) ||
      doc.pageNumber < 1 ||
      doc.pageNumber > count
    )
      return "Use the triage documentId and original pageNumber without sourcePath.";
    const group = groups.get(doc.documentId) ?? { count, seen: new Set<number>() };
    if (group.seen.has(doc.pageNumber)) return "Combine all chunks into one entry per original PDF page.";
    group.seen.add(doc.pageNumber);
    groups.set(doc.documentId, group);
  }
  for (const { count, seen } of groups.values())
    if (seen.size !== count) return "Incomplete PDF. Submit every page in one call, including verified noise.";
  return undefined;
}

export function paginatedTaxYear(pages: unknown[]): number | undefined {
  for (const page of pages)
    if (
      isRecord(page) &&
      isPaginatedPage(page) &&
      !isRecord(page.priorYearForm1040) &&
      page.pageKind !== "noise" &&
      typeof page.taxYear === "number"
    )
      return page.taxYear;
  return undefined;
}

export function validatePaginatedPage(
  doc: Record<string, unknown>,
  state: DocState,
  taxYear: number,
  hasRows: boolean,
): string | undefined {
  if (!isPaginatedPage(doc)) return undefined;
  const isPrior = isRecord(doc.priorYearForm1040);
  if (doc.taxYear !== undefined && doc.taxYear !== (isPrior ? taxYear - 1 : taxYear))
    return "PDF page tax year does not match this return.";
  if (isPrior && hasRows) return "Submit a prior-year Form 1040 separately from current-year records.";
  if (
    !isPrior &&
    !hasRows &&
    !(typeof doc.pageKind === "string" && RECORDLESS_SUBMITTED_PAGE_KINDS.has(doc.pageKind)) &&
    !state.findings.length
  )
    return "Missing PDF page extraction. Supply records, legibility: unclear for manual review, or pageKind: instructions, blank, unsupported, or noise after visual verification.";
  return undefined;
}

export function priorPageUsable(doc: Record<string, unknown>, state: DocState, accepted: boolean): boolean {
  if (!isPaginatedPage(doc) || !isRecord(doc.priorYearForm1040)) return true;
  return (
    accepted &&
    Object.entries(state.page?.priorYearForm1040 ?? {}).some(
      ([key, value]) => key !== "variant" && value !== undefined && value !== null && (!Array.isArray(value) || value.length > 0),
    )
  );
}
