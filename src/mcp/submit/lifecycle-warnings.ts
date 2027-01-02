import type { PostExtractionAssemblyResult } from "../../pipeline/post-extract-assembly.js";
import type { RecordLifecycles } from "../../pipeline/statement-lifecycle.js";
import type { IngestPipelineResult, Native1095A, PdfSource } from "../../pipeline/types.js";
import type { Finding } from "./records.js";
import type { SpecialContrib } from "./special.js";

type EduContribLike = { form1095A: boolean; documentNumber?: number };

const SUPERSEDED_RE = /^Superseded original (.+?) on .+ was replaced by a corrected statement\./;
const UNMATCHED_BATCH_RE = /^Corrected (.+?) on page (\d+) of document (\d+) does not match any original statement/;
const UNMATCHED_ANY_RE = /^Corrected (.+?) on .+ does not match any original statement/;
const PAGE_LOC_RE = / on page (\d+) of document (\d+)\b/;

const CORE_CROSS_BATCH_LABELS = new Set([
  "Form W-2",
  "Form 1099-INT",
  "Form 1099-DIV",
  "Form 1099-R",
  "Form 1099-NEC",
  "Form 1099-MISC",
  "Form 1099-G",
  "Form 1099-K",
  "Form W-2G",
  "Form 1098-E",
  "Form 1099-Q",
  "Form 1099-SA",
  "Form SSA-1099",
  "Form 1098",
]);

export function incomingLifecycleSources<T>(
  incoming: readonly T[],
  lifecycles: RecordLifecycles | undefined,
  resolveOriginal?: (record: T) => unknown,
): Partial<Record<number, PdfSource>> | undefined {
  if (!lifecycles) return undefined;
  const sources: Partial<Record<number, PdfSource>> = {};
  let hasAny = false;
  incoming.forEach((record, index) => {
    const original = resolveOriginal ? resolveOriginal(record) : record;
    const meta = typeof original === "object" && original !== null ? lifecycles.get(original) : undefined;
    if (!meta) return;
    sources[index] = meta.source ?? { uploadIndex: meta.documentIndex, physicalPage: meta.pageIndex + 1 };
    hasAny = true;
  });
  return hasAny ? sources : undefined;
}

function addActiveCorrectedKey(keys: Set<string>, label: string, record: object, lifecycles: RecordLifecycles): void {
  const meta = lifecycles.get(record);
  if (meta?.lifecycle !== "corrected") return;
  keys.add(`${label}:${meta.documentIndex}:${meta.pageIndex + 1}`);
}

function activeNonCoreCorrectedKeys(args: {
  reconciled: PostExtractionAssemblyResult["reconciled"];
  lifecycles: RecordLifecycles;
  keptObjects: ReadonlySet<object>;
  activeForm1095As: readonly Native1095A[];
  form1095ADuplicateDocs: readonly boolean[];
  form1095AStatusByDoc: ReadonlyArray<"new" | "replay" | "conflict" | null>;
  eduContrib: readonly EduContribLike[];
  specialContrib: readonly SpecialContrib[];
  specialDuplicateDocs: readonly boolean[];
  apply8863: boolean;
}): Set<string> {
  const keys = new Set<string>();
  const { reconciled, lifecycles, keptObjects, activeForm1095As, form1095ADuplicateDocs, form1095AStatusByDoc } = args;
  for (const lot of reconciled.capitalLots) {
    if (!keptObjects.has(lot)) continue;
    addActiveCorrectedKey(keys, lot.source === "crypto" ? "Form 1099-DA" : "Form 1099-B", lot, lifecycles);
  }
  for (const rec of reconciled.form3921s) {
    if (!keptObjects.has(rec)) continue;
    addActiveCorrectedKey(keys, "Form 3921", rec, lifecycles);
  }
  const active1095ADocNums = new Set<number>();
  args.eduContrib.forEach((contrib, index) => {
    if (!contrib.form1095A || contrib.documentNumber === undefined) return;
    if (form1095ADuplicateDocs[index] || form1095AStatusByDoc[index] === "replay") return;
    active1095ADocNums.add(contrib.documentNumber);
  });
  for (const rec of activeForm1095As) {
    const meta = lifecycles.get(rec);
    if (meta && active1095ADocNums.has(meta.documentIndex)) addActiveCorrectedKey(keys, "Form 1095-A", rec, lifecycles);
  }
  if (args.apply8863) {
    for (const rec of reconciled.form1098Ts) addActiveCorrectedKey(keys, "Form 1098-T", rec, lifecycles);
  }
  const isSpecialDocActive = (docIndex: number): boolean => {
    if (docIndex <= 0) return true;
    const idx = docIndex - 1;
    return !args.specialDuplicateDocs[idx] && Boolean(args.specialContrib[idx]);
  };
  for (const rec of reconciled.scheduleK1s) {
    const meta = lifecycles.get(rec);
    if (meta && isSpecialDocActive(meta.documentIndex)) addActiveCorrectedKey(keys, "Schedule K-1", rec, lifecycles);
  }
  for (const rec of reconciled.form1099Ltcs) {
    const meta = lifecycles.get(rec);
    if (meta && isSpecialDocActive(meta.documentIndex)) addActiveCorrectedKey(keys, "Form 1099-LTC", rec, lifecycles);
  }
  for (const rec of reconciled.form1099Cs) {
    const meta = lifecycles.get(rec);
    if (meta && isSpecialDocActive(meta.documentIndex)) addActiveCorrectedKey(keys, "Form 1099-C", rec, lifecycles);
  }
  return keys;
}

export function pushSubmittedLifecycleWarnings(args: {
  assembledWarnings: readonly IngestPipelineResult["importWarnings"][number][];
  mergedLifecycleWarnings: readonly IngestPipelineResult["importWarnings"][number][];
  form1098LifecycleWarnings: readonly IngestPipelineResult["importWarnings"][number][];
  isoLifecycleWarnings?: readonly IngestPipelineResult["importWarnings"][number][];
  reconciled: PostExtractionAssemblyResult["reconciled"];
  lifecycles: RecordLifecycles;
  keptObjects: ReadonlySet<object>;
  activeForm1095As: readonly Native1095A[];
  form1095ADuplicateDocs: readonly boolean[];
  form1095AStatusByDoc: ReadonlyArray<"new" | "replay" | "conflict" | null>;
  eduContrib: readonly EduContribLike[];
  specialContrib: readonly SpecialContrib[];
  specialDuplicateDocs: readonly boolean[];
  apply8863: boolean;
  warningsList: Finding[];
}): void {
  const { assembledWarnings, mergedLifecycleWarnings, form1098LifecycleWarnings, isoLifecycleWarnings = [], warningsList } = args;
  const replacedForms = new Set<string>();
  const crossBatchUnmatchedKeys = new Set<string>();
  const crossBatchUnmatchedFallbackForms = new Set<string>();
  const externalUnmatchedForms = new Set<string>();

  for (const warning of [...warningsList, ...isoLifecycleWarnings]) {
    const replaced = SUPERSEDED_RE.exec(warning.message);
    if (replaced?.[1]) replacedForms.add(replaced[1]);
    const unmatched = UNMATCHED_ANY_RE.exec(warning.message);
    if (unmatched?.[1]) externalUnmatchedForms.add(unmatched[1]);
  }

  const coreWarnings = [
    ...mergedLifecycleWarnings.filter((warning) => !/Form 1098(?!-)/.test(warning.message)),
    ...form1098LifecycleWarnings,
  ];
  for (const warning of coreWarnings) {
    const replaced = SUPERSEDED_RE.exec(warning.message);
    if (replaced?.[1]) replacedForms.add(replaced[1]);
    const unmatched = UNMATCHED_ANY_RE.exec(warning.message);
    const src = warning.sources?.[0];
    const pageNumber = src?.physicalPage;
    if (unmatched?.[1]) {
      if (src !== undefined) crossBatchUnmatchedKeys.add(`${unmatched[1]}:${src.uploadIndex}:${src.physicalPage}`);
      else crossBatchUnmatchedFallbackForms.add(unmatched[1]);
      continue;
    }
    warningsList.push({ code: "statement_lifecycle", message: warning.message, ...(pageNumber !== undefined ? { pageNumber } : {}) });
  }

  const activeNonCore = activeNonCoreCorrectedKeys(args);
  for (const warning of assembledWarnings) {
    const unmatched = UNMATCHED_BATCH_RE.exec(warning.message);
    if (unmatched) {
      const label = unmatched[1] ?? "";
      const pageStr = unmatched[2] ?? "";
      const docStr = unmatched[3] ?? "";
      const pageNumber = Number(pageStr);
      const key = `${label}:${docStr}:${pageStr}`;
      if (CORE_CROSS_BATCH_LABELS.has(label)) {
        if (!crossBatchUnmatchedKeys.has(key) && !(crossBatchUnmatchedFallbackForms.has(label) && !replacedForms.has(label))) continue;
        warningsList.push({ code: "statement_lifecycle", message: warning.message, pageNumber });
        continue;
      }
      if (replacedForms.has(label) || externalUnmatchedForms.has(label) || !activeNonCore.has(key)) continue;
      warningsList.push({ code: "statement_lifecycle", message: warning.message, pageNumber });
      continue;
    }
    const loc = PAGE_LOC_RE.exec(warning.message);
    const pageNumber = loc?.[1] ? Number(loc[1]) : undefined;
    warningsList.push({ code: "statement_lifecycle", message: warning.message, ...(pageNumber !== undefined ? { pageNumber } : {}) });
  }
}
