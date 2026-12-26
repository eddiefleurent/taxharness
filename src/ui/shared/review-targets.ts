import { useCallback, useEffect, useState } from "react";
import type { RecordKind } from "../../pipeline/return-merge.js";
import type { PdfSource, RecordSources } from "../../pipeline/types.js";
import type { WarningTarget } from "../../tax/core/engine-warning.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import { hasPositiveW2Box12Code } from "../../tax/core/w2-box12-evidence.js";
import { capitalDateWarnings, isW2Jurisdiction } from "../../tax/index.js";
import { findAnchorElement, openSectionAndFocus } from "./anchor-focus.js";

export const UNREAD_PAGES_ANCHOR = "review-unread-pages";
const JUMP_ANCHOR_EVENT = "taxharness:jump-anchor";
export const INVALID_FIELD_ANCHOR = "__invalid_field__";
export const INVALID_REVIEW_FIELD_SELECTOR = '.quick-edit-inspector .review-field [aria-invalid="true"]';

export * from "./review-anchor-registry.js";

import {
  ADVANCED_FORMS_SECTION_ID,
  BLOCKER_FIELD_ANCHORS,
  COMBAT_PAY_ANCHOR,
  fieldAnchorId,
  HOUSEHOLD_EDUCATION_SECTION_ID,
  JSON_ONLY_FIELD_ANCHOR,
  recordAnchorId,
  sectionFieldAnchorId,
  WARNING_CODE_TARGETS,
  WARNING_PREFIX_TARGETS,
} from "./review-anchor-registry.js";

const STATE_WARNING_PREFIX = /^[A-Z]{2}_/;

function resolveTargetAnchor(target: WarningTarget | undefined): string | undefined {
  if (!target) return undefined;
  if (target.group && target.index !== undefined) {
    return target.field ? fieldAnchorId(target.group, target.index, target.field) : recordAnchorId(target.group, target.index);
  }
  if (target.section && target.field) return sectionFieldAnchorId(target.section, target.field);
  if (target.section) return target.section;
  if (target.group) return `review-group-${target.group}`;
  return undefined;
}

function fallbackWarningAnchor(code: string): string | undefined {
  const exact = WARNING_CODE_TARGETS[code];
  if (exact) return exact;
  for (const [prefix, anchor] of WARNING_PREFIX_TARGETS) {
    if (code.startsWith(prefix)) return anchor;
  }
  if (STATE_WARNING_PREFIX.test(code)) return "review-section-multistate";
  return undefined;
}

function sectionlessStateAnchor(input: TaxReturnInputDraft | null | undefined): string {
  const slips = [
    ["form1099Ints", input?.form1099Ints?.map((row) => ({ ...row, withheld: row.box17StateWithholdingCents }))],
    ["form1099Divs", input?.form1099Divs?.map((row) => ({ ...row, withheld: row.box16StateWithholdingCents }))],
  ] as const;
  for (const [group, rows] of slips) {
    const index = (rows ?? []).findIndex(
      (row) => (row.withheld ?? 0) > 0 && !isW2Jurisdiction(row.state) && (input?.filingStatus === "mfj" || row.owner !== "spouse"),
    );
    if (index >= 0) return fieldAnchorId(group, index, "state");
  }
  return JSON_ONLY_FIELD_ANCHOR;
}

const SOURCE_GROUPS: readonly RecordKind[] = [
  "w2s",
  "form1099Ints",
  "form1099Divs",
  "capitalLots",
  "form1099Gs",
  "form1099Ks",
  "formW2Gs",
  "form1098Es",
  "form1099SAs",
  "ssa1099s",
];

export const MAX_INDEXED_RECORD_ENTRIES = 10_000;

interface RecordAnchorIndex {
  byUploadAndPage: ReadonlyMap<string, string>;
  byUpload: ReadonlyMap<number, string>;
  truncated: boolean;
  sources: RecordSources;
}

const anchorIndexCache = new WeakMap<RecordSources, RecordAnchorIndex>();

function linearRecordAnchor(sources: RecordSources, source: PdfSource): string | undefined {
  for (const group of SOURCE_GROUPS) {
    for (const [rawIndex, candidate] of Object.entries(sources[group] ?? {})) {
      if (candidate?.uploadIndex !== source.uploadIndex) continue;
      if (source.physicalPage !== undefined && candidate.physicalPage !== source.physicalPage) continue;
      return recordAnchorId(group, Number(rawIndex));
    }
  }
  return undefined;
}

export function buildRecordAnchorIndex(sources: RecordSources): RecordAnchorIndex {
  const cached = anchorIndexCache.get(sources);
  if (cached) return cached;
  const byUploadAndPage = new Map<string, string>();
  const byUpload = new Map<number, string>();
  let indexed = 0;
  let truncated = false;
  scan: for (const group of SOURCE_GROUPS) {
    for (const [rawIndex, candidate] of Object.entries(sources[group] ?? {})) {
      if (!candidate) continue;
      if (indexed >= MAX_INDEXED_RECORD_ENTRIES) {
        truncated = true;
        break scan;
      }
      indexed += 1;
      const anchor = recordAnchorId(group, Number(rawIndex));
      if (!byUpload.has(candidate.uploadIndex)) {
        byUpload.set(candidate.uploadIndex, anchor);
      }
      if (candidate.physicalPage !== undefined) {
        const key = `${candidate.uploadIndex}:${candidate.physicalPage}`;
        if (!byUploadAndPage.has(key)) {
          byUploadAndPage.set(key, anchor);
        }
      }
    }
  }
  const index: RecordAnchorIndex = { byUploadAndPage, byUpload, truncated, sources };
  anchorIndexCache.set(sources, index);
  return index;
}

export function lookupRecordAnchor(index: RecordAnchorIndex | undefined, source: PdfSource | undefined): string | undefined {
  if (!index || !source) return undefined;
  const hit =
    source.physicalPage !== undefined
      ? index.byUploadAndPage.get(`${source.uploadIndex}:${source.physicalPage}`)
      : index.byUpload.get(source.uploadIndex);
  if (hit !== undefined) return hit;
  return index.truncated ? linearRecordAnchor(index.sources, source) : undefined;
}

export function recordAnchorForSource(sources: RecordSources | undefined, source: PdfSource | undefined): string | undefined {
  if (!sources || !source) return undefined;
  return lookupRecordAnchor(buildRecordAnchorIndex(sources), source);
}

export function unreadPageSource(page: { document: number; page: number }): PdfSource {
  return { uploadIndex: Math.max(0, page.document - 1), physicalPage: page.page };
}

export function warningAnchor(code: string, input: TaxReturnInputDraft | null | undefined, target?: WarningTarget): string | undefined {
  if (code === "DEPENDENT_CREDIT_SPECIAL_SITUATIONS") {
    const hasCombatPayElection =
      input != null &&
      hasPositiveW2Box12Code(input.w2s, input, "Q", input.qualifyingSurvivingSpouse === true) &&
      input.includeCombatPayInEarnedIncome === undefined;
    return hasCombatPayElection ? COMBAT_PAY_ANCHOR : "review-section-dependents";
  }
  const blockerAnchor = BLOCKER_FIELD_ANCHORS[code];
  if (blockerAnchor) return blockerAnchor;
  const w2s = input?.w2s ?? [];
  if (code === "W2_OWNER_UNCONFIRMED") {
    const index = w2s.findIndex((row) => row.ownerUncertain);
    return index >= 0 ? recordAnchorId("w2s", index) : "review-group-w2s";
  }
  if (code === "W2_STATE_MISSING" || code === "W2_STATE_WITHHOLDING_WITHOUT_STATE") {
    const index = w2s.findIndex((row) => (row.box17StateWithheldCents ?? 0) > 0 && !isW2Jurisdiction(row.state));
    return index >= 0 ? recordAnchorId("w2s", index) : "review-group-w2s";
  }
  if (code === "FORM_1099_STATE_MISSING" && !target?.group) return sectionlessStateAnchor(input);
  const structured = resolveTargetAnchor(target);
  if (structured) return structured;
  if (code === "CAPITAL_LOT_INVALID_DATE" || code === "CAPITAL_LOT_DATE_ORDER") {
    const lots = input?.capitalLots ?? [];
    const index = lots.findIndex((lot) =>
      capitalDateWarnings({ covered: true, washSaleDisallowedCents: 0, ...lot }).some((warning) => warning.code === code),
    );
    return index >= 0 ? recordAnchorId("capitalLots", index) : fallbackWarningAnchor(code);
  }
  if (code === "EXTRACTION_FAILED") {
    return (input?.unreadPages ?? []).length > 0 ? UNREAD_PAGES_ANCHOR : undefined;
  }
  if (code === "DISABILITY_PENSION_REVIEW") {
    const rows = input?.form1099Rs ?? [];
    const index = rows.findIndex((row) => !row.iraSepSimple && (row.box7DistributionCode ?? "").trim().startsWith("3"));
    const fallbackIndex = rows.findIndex((row) => (row.box7DistributionCode ?? "").trim().toUpperCase().startsWith("3"));
    const targetIndex = index >= 0 ? index : fallbackIndex;
    return targetIndex >= 0 ? fieldAnchorId("form1099Rs", targetIndex, "disabilityBeforeMinimumRetirementAge") : "review-section-tech";
  }
  return fallbackWarningAnchor(code);
}

export const REVIEW_JUMP_MISSED_EVENT = "taxharness:review-jump-missed";
export const REVIEW_JUMP_SUCCEEDED_EVENT = "taxharness:review-jump-succeeded";

export function isHouseholdEducationAnchor(anchor: string): boolean {
  return anchor.startsWith(HOUSEHOLD_EDUCATION_SECTION_ID);
}

export function isAdvancedFormsAnchor(anchor: string): boolean {
  return anchor.startsWith(ADVANCED_FORMS_SECTION_ID);
}

function dispatchJumpSucceeded(anchor: string): void {
  if (typeof window !== "undefined" && typeof window.CustomEvent !== "undefined") {
    window.dispatchEvent(new window.CustomEvent(REVIEW_JUMP_SUCCEEDED_EVENT, { detail: { anchor } }));
  }
}

function jumpToFirstInvalidField(): boolean {
  const invalid = document.querySelector<HTMLElement>(INVALID_REVIEW_FIELD_SELECTOR);
  if (!invalid) return false;
  return openSectionAndFocus(invalid);
}

export function jumpToAnchor(anchor: string): boolean {
  if (anchor === INVALID_FIELD_ANCHOR) {
    const ok = jumpToFirstInvalidField();
    if (ok) dispatchJumpSucceeded(anchor);
    return ok;
  }
  if (typeof window !== "undefined" && typeof window.CustomEvent !== "undefined") {
    window.dispatchEvent(new window.CustomEvent(JUMP_ANCHOR_EVENT, { detail: { anchor } }));
  }
  if (openSectionAndFocus(anchor)) {
    dispatchJumpSucceeded(anchor);
    return true;
  }
  if (typeof window !== "undefined" && typeof window.CustomEvent !== "undefined") {
    window.setTimeout(() => {
      if (findAnchorElement(anchor)) {
        dispatchJumpSucceeded(anchor);
        return;
      }
      window.dispatchEvent(new window.CustomEvent(REVIEW_JUMP_MISSED_EVENT, { detail: { anchor } }));
    }, 300);
  }
  return false;
}

export function useRecordJump(ready: boolean): (anchor: string) => void {
  const [request, setRequest] = useState<{ anchor: string; seq: number } | null>(null);
  useEffect(() => {
    if (!request || !ready) return;
    let cancelled = false;
    let frame = 0;
    let observer: MutationObserver | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = () => {
      if (cancelled) return;
      cancelled = true;
      observer?.disconnect();
      if (timer !== null) clearTimeout(timer);
      setRequest((current) => (current?.seq === request.seq ? null : current));
    };
    const ObserverCtor =
      typeof window !== "undefined" && typeof window.MutationObserver === "function"
        ? window.MutationObserver
        : typeof MutationObserver === "function"
          ? MutationObserver
          : null;
    let retries = 0;
    const attempt = () => {
      if (cancelled) return;
      if (jumpToAnchor(request.anchor)) {
        finish();
        return;
      }
      if (!observer && ObserverCtor && typeof document !== "undefined" && document.body) {
        observer = new ObserverCtor(() => {
          const hasTarget =
            request.anchor === INVALID_FIELD_ANCHOR
              ? document.querySelector<HTMLElement>(INVALID_REVIEW_FIELD_SELECTOR) !== null
              : findAnchorElement(request.anchor) !== null;
          if (hasTarget && jumpToAnchor(request.anchor)) finish();
        });
        observer.observe(document.body, { childList: true, subtree: true });
        timer = setTimeout(finish, 3000);
        return;
      }
      if (retries < 120) {
        retries += 1;
        frame = requestAnimationFrame(attempt);
      } else {
        finish();
      }
    };
    frame = requestAnimationFrame(attempt);
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      observer?.disconnect();
      if (timer !== null) clearTimeout(timer);
    };
  }, [request, ready]);
  return useCallback((next: string) => setRequest((current) => ({ anchor: next, seq: (current?.seq ?? 0) + 1 })), []);
}
