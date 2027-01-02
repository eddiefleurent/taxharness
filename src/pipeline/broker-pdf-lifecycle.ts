import type { IncomeIdentities } from "../parsers/index.js";
import type { CapitalLot, Form1099Div, Form1099Int } from "../tax/core/schemas.js";
import { reconcileCrossFormatCapitalLots } from "./broker-lot-reconcile.js";
import {
  form1099DivDedupKey,
  form1099IntDedupKey,
  type RecordAccountIds,
  reconcileVerifiedExtractedLots,
  structuredLotKey,
} from "./dedupe.js";
import { dedupeBrokerIncome } from "./duplicates.js";
import { LOT_ELECTION_CONFLICT_MESSAGE } from "./lot-election-merge.js";
import { carryDroppedLotWithholding, LOT_WITHHOLDING_CONFLICT_MESSAGE } from "./lot-withholding-merge.js";
import { type LifecycleReconcileResult, type RecordLifecycles, reconcileStatementLifecycle } from "./statement-lifecycle.js";
import { normalizeLifecycleParty } from "./statement-scope.js";
import { dropMatchedIncome, payerlessDivKey, payerlessIntKey } from "./structured-digest.js";
import type { IngestPipelineResult } from "./types.js";

const BROKER_LIFECYCLE_WARNING_RE = /\bForm 1099-(?:INT|DIV|B|DA)\b/;

function nonEmptyTrimmed(value: string | undefined | null): string | null {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : null;
}

type StructuredDocumentSources = WeakMap<object, { documentIndex: number }>;

function registerStructuredBrokerLifecycles(
  lifecycles: RecordLifecycles,
  structured: {
    structured1099Ints: readonly Form1099Int[];
    structured1099Divs: readonly Form1099Div[];
    capitalLots: readonly CapitalLot[];
    tabularIncomeIdentities: IncomeIdentities;
    accountIds?: RecordAccountIds;
    sources?: StructuredDocumentSources;
  },
): void {
  const attach = (
    record: { accountLast4?: string; recipientName?: string; ownerHint?: string; corrected?: boolean },
    index: number,
    kind: "1099_int" | "1099_div" | "1099_b",
    account: string | null,
    broker?: string,
  ) => {
    if (lifecycles.has(record)) return;
    const recipient = nonEmptyTrimmed(record.recipientName)?.replace(/\s+/g, " ").toLowerCase() ?? null;
    const hint = record.ownerHint?.trim().toLowerCase();
    const ownerHint = hint === "primary" || hint === "spouse" || hint === "joint" ? hint : null;
    const statementKey =
      kind === "1099_b"
        ? `structured:1099_b:${structured.sources?.get(record)?.documentIndex ?? ""}:${normalizeLifecycleParty(broker ?? "")}:${account ?? ""}:${recipient ?? ""}:${ownerHint ?? ""}`
        : `structured:${kind}:${account ?? ""}:${index}`;
    lifecycles.set(record, {
      lifecycle: record.corrected === true ? "corrected" : "normal",
      account,
      recipient,
      ...(ownerHint ? { ownerHint } : {}),
      documentIndex: 0,
      pageIndex: index,
      statementKey,
    });
  };
  structured.structured1099Ints.forEach((record, index) => {
    const account =
      nonEmptyTrimmed(structured.accountIds?.get(record)) ??
      nonEmptyTrimmed(structured.tabularIncomeIdentities.get(record)?.account) ??
      nonEmptyTrimmed(record.accountLast4);
    attach(record, index, "1099_int", account);
  });
  structured.structured1099Divs.forEach((record, index) => {
    const account =
      nonEmptyTrimmed(structured.accountIds?.get(record)) ??
      nonEmptyTrimmed(structured.tabularIncomeIdentities.get(record)?.account) ??
      nonEmptyTrimmed(record.accountLast4);
    attach(record, index, "1099_div", account);
  });
  structured.capitalLots.forEach((lot, index) => {
    const account = nonEmptyTrimmed(structured.accountIds?.get(lot)) ?? nonEmptyTrimmed(lot.accountLast4) ?? nonEmptyTrimmed(lot.accountId);
    attach(lot, index, "1099_b", account, lot.broker);
  });
}

export async function reconcileIngestRecords(input: {
  deduped: Omit<Parameters<typeof reconcileStatementLifecycle>[0], "capitalLots">;
  extractedLots: readonly CapitalLot[];
  reconciled?: LifecycleReconcileResult;
  structured: {
    structured1099Ints: readonly Form1099Int[];
    structured1099Divs: readonly Form1099Div[];
    capitalLots: readonly CapitalLot[];
    pdfIncomeIdentities: IncomeIdentities;
    tabularIncomeIdentities: IncomeIdentities;
    accountIds?: RecordAccountIds;
    brokerIdentities?: WeakMap<object, string>;
    sources?: StructuredDocumentSources;
    sourceFormats?: WeakMap<object, unknown>;
    pdfSources?: WeakMap<object, unknown>;
  };
  lifecycles: RecordLifecycles;
}): Promise<{
  reconciled: LifecycleReconcileResult;
  tabularInts: Form1099Int[];
  tabularDivs: Form1099Div[];
  tabularLots: CapitalLot[];
  duplicateIncomeDropped: number;
  verifiedLotsDropped: number;
  ambiguousVerifiedLots: number;
  crossFormatWarnings: IngestPipelineResult["importWarnings"];
}> {
  const { structured1099Ints: rawTabularInts, structured1099Divs: rawTabularDivs, capitalLots: rawTabularLots } = input.structured;
  registerStructuredBrokerLifecycles(input.lifecycles, input.structured);
  const tabularIntSet = new Set<Form1099Int>(rawTabularInts);
  const tabularDivSet = new Set<Form1099Div>(rawTabularDivs);
  const tabularLotSet = new Set<CapitalLot>(rawTabularLots);
  const hasStructuredBroker = rawTabularInts.length > 0 || rawTabularDivs.length > 0 || rawTabularLots.length > 0;
  const hasNonNormalBrokerLifecycle =
    hasStructuredBroker &&
    [
      ...input.deduped.form1099Ints,
      ...rawTabularInts,
      ...input.deduped.form1099Divs,
      ...rawTabularDivs,
      ...input.extractedLots,
      ...rawTabularLots,
    ].some((record) => {
      const lc = input.lifecycles.get(record)?.lifecycle;
      return lc !== undefined && lc !== "normal";
    });
  let reconciled: LifecycleReconcileResult;
  let remainingTabularInts: Form1099Int[];
  let remainingTabularDivs: Form1099Div[];
  let tabularLots: CapitalLot[];
  if (!input.reconciled) {
    const combined = reconcileStatementLifecycle(
      {
        ...input.deduped,
        form1099Ints: [...input.deduped.form1099Ints, ...rawTabularInts],
        form1099Divs: [...input.deduped.form1099Divs, ...rawTabularDivs],
        capitalLots: [...input.extractedLots, ...rawTabularLots],
      },
      input.lifecycles,
    );
    remainingTabularInts = combined.form1099Ints.filter((r) => tabularIntSet.has(r));
    remainingTabularDivs = combined.form1099Divs.filter((r) => tabularDivSet.has(r));
    tabularLots = combined.capitalLots.filter((r) => tabularLotSet.has(r));
    reconciled = {
      ...combined,
      form1099Ints: combined.form1099Ints.filter((r) => !tabularIntSet.has(r)),
      form1099Divs: combined.form1099Divs.filter((r) => !tabularDivSet.has(r)),
      capitalLots: combined.capitalLots.filter((r) => !tabularLotSet.has(r)),
    };
  } else if (hasNonNormalBrokerLifecycle) {
    const pdfBrokerSuperseded =
      input.deduped.form1099Ints.length -
      input.reconciled.form1099Ints.length +
      (input.deduped.form1099Divs.length - input.reconciled.form1099Divs.length) +
      (input.extractedLots.length - input.reconciled.capitalLots.length);
    const brokerCombined = reconcileStatementLifecycle(
      {
        w2s: [],
        form1099Ints: [...input.deduped.form1099Ints, ...rawTabularInts],
        form1099Divs: [...input.deduped.form1099Divs, ...rawTabularDivs],
        capitalLots: [...input.extractedLots, ...rawTabularLots],
      },
      input.lifecycles,
    );
    remainingTabularInts = brokerCombined.form1099Ints.filter((r) => tabularIntSet.has(r));
    remainingTabularDivs = brokerCombined.form1099Divs.filter((r) => tabularDivSet.has(r));
    tabularLots = brokerCombined.capitalLots.filter((r) => tabularLotSet.has(r));
    const nonBrokerWarnings = input.reconciled.warnings.filter((w) => !BROKER_LIFECYCLE_WARNING_RE.test(w.message));
    reconciled = {
      ...input.reconciled,
      form1099Ints: brokerCombined.form1099Ints.filter((r) => !tabularIntSet.has(r)),
      form1099Divs: brokerCombined.form1099Divs.filter((r) => !tabularDivSet.has(r)),
      capitalLots: brokerCombined.capitalLots.filter((r) => !tabularLotSet.has(r)),
      supersededCount: Math.max(0, input.reconciled.supersededCount - pdfBrokerSuperseded) + brokerCombined.supersededCount,
      warnings: [...nonBrokerWarnings, ...brokerCombined.warnings],
    };
  } else {
    reconciled = input.reconciled;
    remainingTabularInts = [...rawTabularInts];
    remainingTabularDivs = [...rawTabularDivs];
    tabularLots = [...rawTabularLots];
  }
  const verifiedAiLots = reconcileVerifiedExtractedLots(
    reconciled.capitalLots,
    tabularLots,
    input.structured.accountIds,
    input.structured.accountIds,
  );
  const keptAiLots = new Set(verifiedAiLots.kept);
  const droppedVerifiedAiLots = reconciled.capitalLots.filter((lot) => !keptAiLots.has(lot));
  reconciled.capitalLots = reconciled.capitalLots.filter((lot) => keptAiLots.has(lot));
  const identifiedInts = dedupeBrokerIncome(
    remainingTabularInts,
    form1099IntDedupKey,
    input.structured.pdfIncomeIdentities,
    input.structured.tabularIncomeIdentities,
  );
  const identifiedDivs = dedupeBrokerIncome(
    remainingTabularDivs,
    form1099DivDedupKey,
    input.structured.pdfIncomeIdentities,
    input.structured.tabularIncomeIdentities,
  );
  const { pdfIncomeIdentities, tabularIncomeIdentities, accountIds, brokerIdentities } = input.structured;
  const unidentified = <T extends object>(records: readonly T[]): T[] => records.filter((record) => !pdfIncomeIdentities.get(record));
  const intEntry = (record: Form1099Int) => ({
    key: payerlessIntKey(record),
    payer: record.payer,
    account: accountIds?.get(record) ?? tabularIncomeIdentities.get(record)?.account ?? "",
  });
  const divEntry = (record: Form1099Div) => ({
    key: payerlessDivKey(record),
    payer: record.payer,
    account: accountIds?.get(record) ?? tabularIncomeIdentities.get(record)?.account ?? "",
  });
  const ints = dropMatchedIncome(identifiedInts, unidentified(reconciled.form1099Ints).map(intEntry), intEntry);
  const divs = dropMatchedIncome(identifiedDivs, unidentified(reconciled.form1099Divs).map(divEntry), divEntry);
  const tabularInts = ints.kept;
  const tabularDivs = divs.kept;
  const originalTabularLots = [...tabularLots];
  const claimedWithholdingIndices = new Set<number>();
  const verifiedWithholding = carryDroppedLotWithholding(
    tabularLots,
    tabularLots.length,
    droppedVerifiedAiLots,
    (lot) => {
      const accountId = nonEmptyTrimmed(accountIds?.get(lot)) ?? nonEmptyTrimmed(lot.accountId);
      return structuredLotKey(accountId ? { ...lot, accountId } : lot);
    },
    claimedWithholdingIndices,
  );
  const excludeStructured = new Set<CapitalLot>();
  originalTabularLots.forEach((orig, index) => {
    const current = tabularLots[index];
    if (!current) return;
    if (verifiedAiLots.matchedStructured.has(orig)) excludeStructured.add(current);
    if (current !== orig) {
      const acc = nonEmptyTrimmed(accountIds?.get(orig));
      if (acc !== null) accountIds?.set(current, acc);
      const broker = brokerIdentities?.get(orig);
      if (broker !== undefined) brokerIdentities?.set(current, broker);
    }
  });
  const crossFormat = reconcileCrossFormatCapitalLots(reconciled.capitalLots, tabularLots, {
    accountIds,
    brokerIdentities,
    excludeStructured,
    claimedWithholdingIndices,
  });
  reconciled.capitalLots = crossFormat.keptPdfLots;
  tabularLots = crossFormat.structuredLots;
  let droppedAmbiguous = 0;
  if (verifiedAiLots.ambiguous > 0 && crossFormat.droppedPdfLots.length > 0) {
    const bareStructuredKeys = new Set(tabularLots.map((lot) => structuredLotKey({ ...lot, accountId: undefined })));
    for (const lot of crossFormat.droppedPdfLots) {
      if (bareStructuredKeys.has(structuredLotKey({ ...lot, accountId: undefined }))) droppedAmbiguous++;
    }
  }
  tabularLots.forEach((lot, index) => {
    const prev = originalTabularLots[index];
    if (!prev || lot === prev) return;
    const lc = input.lifecycles.get(prev);
    if (lc) input.lifecycles.set(lot, lc);
    const acc = nonEmptyTrimmed(accountIds?.get(lot)) ?? nonEmptyTrimmed(accountIds?.get(prev));
    if (acc !== null) accountIds?.set(lot, acc);
    const broker = brokerIdentities?.get(prev);
    if (broker !== undefined) brokerIdentities?.set(lot, broker);
    const src = input.structured.sources?.get(prev);
    if (src !== undefined) input.structured.sources?.set(lot, src);
    const fmt = input.structured.sourceFormats?.get(prev);
    if (fmt !== undefined) input.structured.sourceFormats?.set(lot, fmt);
    const pdfSrc = input.structured.pdfSources?.get(prev);
    if (pdfSrc !== undefined) input.structured.pdfSources?.set(lot, pdfSrc);
  });
  const crossFormatIncomeDropped = ints.dropped.length + divs.dropped.length;
  const crossFormatWarnings: IngestPipelineResult["importWarnings"] = [];
  const lotWithholdingConflicts = verifiedWithholding.conflicts + crossFormat.withholdingConflicts;
  if (lotWithholdingConflicts > 0) {
    crossFormatWarnings.push({ filename: "Import", message: `${lotWithholdingConflicts} ${LOT_WITHHOLDING_CONFLICT_MESSAGE}` });
  }
  if (crossFormat.electionConflicts > 0) {
    crossFormatWarnings.push({ filename: "Import", message: `${crossFormat.electionConflicts} ${LOT_ELECTION_CONFLICT_MESSAGE}` });
  }
  if (crossFormatIncomeDropped > 0) {
    crossFormatWarnings.push({
      filename: "Import",
      message:
        `${crossFormatIncomeDropped} CSV, spreadsheet, or TXF 1099-INT or 1099-DIV record(s) matched a PDF record with the same payer ` +
        "and box amounts and were dropped to avoid counting income twice. Compare the source files before filing.",
    });
  }
  crossFormatWarnings.push(...crossFormat.warnings);
  const duplicateIncomeDropped =
    remainingTabularInts.length - identifiedInts.length + remainingTabularDivs.length - identifiedDivs.length + crossFormatIncomeDropped;
  return {
    reconciled,
    tabularInts,
    tabularDivs,
    tabularLots,
    duplicateIncomeDropped,
    verifiedLotsDropped: verifiedAiLots.dropped + crossFormat.droppedPdfLots.length,
    ambiguousVerifiedLots: Math.max(0, verifiedAiLots.ambiguous - droppedAmbiguous),
    crossFormatWarnings,
  };
}
