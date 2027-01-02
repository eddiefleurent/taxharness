import { EXTRACTION_REVIEW_CODE } from "../../export/export-readiness.js";
import { RECORD_KINDS, type RecordKind } from "../../pipeline/return-merge.js";
import type { PageAuditRecord, PdfSource, RecordSources } from "../../pipeline/types.js";
import type { EngineWarning, EngineWarningCode, WarningTarget } from "../../tax/core/engine-warning.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import { type FilingReadiness, warningReadinessPolicy } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import type { ReturnImportWarnings } from "../draft/return-state.js";
import { engineNotices, legibilityPrompts } from "../shared/filing-notices.js";
import type { ReviewFinding } from "../shared/review-findings.js";
import {
  recordAnchorForSource,
  STATE_REFUND_WORKSHEET_ID,
  UNREAD_PAGES_ANCHOR,
  unreadPageSource,
  warningAnchor,
} from "../shared/review-targets.js";

export type ReviewQueueCategory = "blocking" | "notice" | "finding" | "legibility" | "import" | "manual";

export interface ReviewQueueItem {
  id: string;
  category: ReviewQueueCategory;
  severityLabel: string;
  code?: string;
  scope?: string;
  message: string;
  anchor?: string;
  sources?: readonly PdfSource[];
  findingKey?: string;
  findingContext?: string;
  confirmable?: boolean;
  confirmWarningCode?: string;
  confirmLabel?: string;
  ownerConfirmW2Index?: number;
  manualStepCode?: string;
}

export interface ConfirmedWarningItem {
  code: string;
  label: string;
  message: string;
  canUnconfirm?: boolean;
}

interface ReviewQueueSummary {
  total: number;
  blocking: number;
  notices: number;
  findings: number;
  legibility: number;
  other: number;
}

interface ReviewQueueData {
  items: ReviewQueueItem[];
  confirmedWarnings: ConfirmedWarningItem[];
  summary: ReviewQueueSummary;
}

interface BuildReviewQueueParams {
  input: TaxReturnInputDraft;
  result: TaxCalculationResult | null;
  readiness: FilingReadiness | null;
  openFindings: readonly ReviewFinding[];
  audit: readonly PageAuditRecord[];
  importWarnings: ReturnImportWarnings;
  records?: RecordSources;
}

const RECORD_KIND_SET = new Set<string>(RECORD_KINDS);
const RECORD_OR_FIELD_ANCHOR = /^review-(?:record|field)-([a-zA-Z0-9]+)-(\d+)(?:-.+)?$/;
const GROUP_ANCHOR = /^review-group-([a-zA-Z0-9]+)$/;
const INGEST_WARNING_CODE = "INGEST_WARNING" satisfies EngineWarningCode;
const SIDECAR_CONFIRMED_CODES = new Set<string>([EXTRACTION_REVIEW_CODE, INGEST_WARNING_CODE]);

function isRecordKind(value: string): value is RecordKind {
  return RECORD_KIND_SET.has(value);
}

function dedupeSources(candidates: readonly (PdfSource | undefined)[]): PdfSource[] {
  const seen = new Set<string>();
  const resolved: PdfSource[] = [];
  for (const source of candidates) {
    if (!source) continue;
    const key = `${source.uploadIndex}:${source.physicalPage ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    resolved.push(source);
  }
  return resolved;
}

function collectGroupSources(records: RecordSources | undefined, group: RecordKind): PdfSource[] {
  const bucket = records?.[group];
  if (!bucket) return [];
  return Object.entries(bucket)
    .sort(([a], [b]) => Number(a) - Number(b))
    .map(([, source]) => source)
    .filter((source): source is PdfSource => source !== undefined);
}

function resolveQueueSources(
  records: RecordSources | undefined,
  anchor: string,
  input: TaxReturnInputDraft,
  target?: WarningTarget,
): PdfSource[] {
  if (target?.group && isRecordKind(target.group)) {
    if (target.index !== undefined) {
      const hit = records?.[target.group]?.[target.index];
      if (hit) return [hit];
    }
    const groupHits = dedupeSources(collectGroupSources(records, target.group));
    if (groupHits.length > 0) return groupHits;
  }

  const recordMatch = RECORD_OR_FIELD_ANCHOR.exec(anchor);
  if (recordMatch) {
    const group = recordMatch[1];
    const index = Number(recordMatch[2]);
    if (group && isRecordKind(group)) {
      const hit = records?.[group]?.[index];
      if (hit) return [hit];
    }
  }

  const groupMatch = GROUP_ANCHOR.exec(anchor);
  if (groupMatch) {
    const group = groupMatch[1];
    if (group && isRecordKind(group)) {
      const groupHits = dedupeSources(collectGroupSources(records, group));
      if (groupHits.length > 0) return groupHits;
    }
  }

  if (anchor === UNREAD_PAGES_ANCHOR && (input.unreadPages ?? []).length > 0) {
    return dedupeSources((input.unreadPages ?? []).map(unreadPageSource));
  }

  if (anchor.startsWith(STATE_REFUND_WORKSHEET_ID)) {
    return dedupeSources(collectGroupSources(records, "form1099Gs"));
  }

  return [];
}

function parseW2FindingKey(key: string): { index: number; kind: "owner" | "state" } | null {
  const match = /^w2-(\d+)-(owner|state)$/.exec(key);
  if (!match) return null;
  const kind = match[2] === "owner" ? "owner" : match[2] === "state" ? "state" : null;
  if (!kind) return null;
  return { index: Number(match[1]), kind };
}

export function buildReviewQueue({
  input,
  result,
  readiness,
  openFindings,
  audit,
  importWarnings,
  records,
}: BuildReviewQueueParams): ReviewQueueData {
  const items: ReviewQueueItem[] = [];
  const blockingCodes = new Set<string>();
  const engineBlockingCodes = new Set<string>();
  const reviewedSet = new Set(input.reviewedWarnings ?? []);
  const confirmedWarnings: ConfirmedWarningItem[] = [];
  const confirmedCodes = new Set<string>();
  if (reviewedSet.size > 0) {
    for (const warning of result?.warnings ?? []) {
      if (!reviewedSet.has(warning.code) || confirmedCodes.has(warning.code)) continue;
      const policy = warningReadinessPolicy(warning.code);
      if (policy?.disposition !== "confirmable") continue;
      confirmedCodes.add(warning.code);
      confirmedWarnings.push({ code: warning.code, label: policy.confirmedSummary ?? warning.message, message: warning.message });
    }
    for (const code of reviewedSet) {
      if (!SIDECAR_CONFIRMED_CODES.has(code) || confirmedCodes.has(code)) continue;
      const policy = warningReadinessPolicy(code);
      if (policy?.disposition !== "confirmable") continue;
      confirmedCodes.add(code);
      confirmedWarnings.push({
        code,
        label: policy.confirmedSummary ?? code,
        message: policy.manualStep ?? policy.confirmedSummary ?? code,
        ...(code === INGEST_WARNING_CODE ? { canUnconfirm: false } : {}),
      });
    }
  }

  const engine = result ? engineNotices(result) : null;
  const firstWarnings = new Map<string, EngineWarning>();
  for (const warning of result?.warnings ?? []) {
    if (!firstWarnings.has(warning.code)) firstWarnings.set(warning.code, warning);
  }
  if (engine) {
    for (const notice of engine.blocking) {
      blockingCodes.add(notice.code);
      engineBlockingCodes.add(notice.code);
      const anchor = warningAnchor(notice.code, input, notice.target) ?? "review-section-manual";
      const sources = resolveQueueSources(records, anchor, input, notice.target);
      items.push({
        id: notice.key,
        category: "blocking",
        severityLabel: "Blocking",
        code: notice.code,
        scope: notice.scope,
        message: notice.message,
        anchor,
        ...(sources.length > 0 ? { sources } : {}),
      });
    }
  }

  if (readiness) {
    const seenReadiness = new Set<string>();
    const readinessCodeCounts = new Map<string, number>();
    for (const reason of readiness.reasons) {
      if (engineBlockingCodes.has(reason.code)) continue;
      const key = `${reason.code}\u0000${reason.message}`;
      if (seenReadiness.has(key)) continue;
      seenReadiness.add(key);
      blockingCodes.add(reason.code);
      const count = readinessCodeCounts.get(reason.code) ?? 0;
      readinessCodeCounts.set(reason.code, count + 1);
      const target = firstWarnings.get(reason.code)?.target;
      const anchor = warningAnchor(reason.code, input, target) ?? "review-section-manual";
      const sources = resolveQueueSources(records, anchor, input, target);
      items.push({
        id: count === 0 ? `readiness-${reason.code}` : `readiness-${reason.code}-${count}`,
        category: "blocking",
        severityLabel: "Blocking",
        code: reason.code,
        scope: "Filing readiness",
        message: reason.message,
        anchor,
        ...(sources.length > 0 ? { sources } : {}),
        ...(reason.confirmable
          ? { confirmable: true, confirmWarningCode: reason.code, confirmLabel: reason.confirmLabel ?? "Confirm as accurate" }
          : {}),
      });
    }
  }

  if (engine) {
    for (const notice of engine.advisory) {
      if (blockingCodes.has(notice.code) || confirmedCodes.has(notice.code)) continue;
      const anchor = warningAnchor(notice.code, input, notice.target) ?? "review-section-manual";
      const sources = resolveQueueSources(records, anchor, input, notice.target);
      items.push({
        id: notice.key,
        category: "notice",
        severityLabel: "Notice",
        code: notice.code,
        scope: notice.scope,
        message: notice.message,
        anchor,
        ...(sources.length > 0 ? { sources } : {}),
      });
    }
  }

  for (const finding of openFindings) {
    const w2Meta = parseW2FindingKey(finding.key);
    const anchor = finding.anchor;
    items.push({
      id: `finding-${finding.key}`,
      category: "finding",
      severityLabel: "Scan finding",
      message: finding.message,
      ...(anchor ? { anchor } : {}),
      ...(finding.source ? { sources: [finding.source] } : {}),
      findingKey: finding.key,
      findingContext: finding.context,
      ...(finding.confirmable ? { confirmable: true } : {}),
      ...(w2Meta?.kind === "owner" ? { ownerConfirmW2Index: w2Meta.index } : {}),
    });
  }

  const prompts = legibilityPrompts(audit);
  const auditByKey = new Map(audit.map((page) => [`${page.filename}-${page.pageIndex}`, page]));
  for (const prompt of prompts) {
    const page = auditByKey.get(prompt.key);
    const source = page?.source;
    const matchedAnchor = source ? recordAnchorForSource(records, source) : undefined;
    const fallbackAnchor = (input.unreadPages ?? []).length > 0 ? UNREAD_PAGES_ANCHOR : "review-group-w2s";
    items.push({
      id: `legibility-${prompt.key}`,
      category: "legibility",
      severityLabel: prompt.status === "unresolved" ? "Legibility" : "Spot check",
      message: `${prompt.filename} · ${prompt.pageLabel} · ${prompt.message}`,
      anchor: matchedAnchor ?? fallbackAnchor,
      ...(source ? { sources: [source] } : {}),
    });
  }

  importWarnings.forEach(({ filename, message, sources }, index) => {
    const firstAnchor = sources?.map((source) => recordAnchorForSource(records, source)).find(Boolean);
    items.push({
      id: `import-${filename}-${index}`,
      category: "import",
      severityLabel: "Import",
      message: `${filename} · ${message}`,
      anchor: firstAnchor ?? "review-group-w2s",
      ...(sources && sources.length > 0 ? { sources } : {}),
    });
  });

  if (readiness) {
    for (const step of readiness.manualSteps) {
      if (blockingCodes.has(step.code)) continue;
      const target = firstWarnings.get(step.code)?.target;
      const anchor = warningAnchor(step.code, input, target) ?? "review-section-manual";
      const sources = resolveQueueSources(records, anchor, input, target);
      items.push({
        id: `manual-${step.code}`,
        category: "manual",
        severityLabel: "Manual step",
        code: step.code,
        message: step.message,
        anchor,
        ...(sources.length > 0 ? { sources } : {}),
        manualStepCode: step.code,
      });
    }
  }

  const blocking = items.filter((item) => item.category === "blocking").length;
  const notices = items.filter((item) => item.category === "notice").length;
  const findings = items.filter((item) => item.category === "finding").length;
  const legibility = items.filter((item) => item.category === "legibility").length;
  const other = items.length - blocking - notices - findings - legibility;

  return { items, confirmedWarnings, summary: { total: items.length, blocking, notices, findings, legibility, other } };
}
