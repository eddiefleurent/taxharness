import type { IncomeIdentities } from "../parsers/index.js";
import type { CapitalLot, Form1099Div, Form1099Int } from "../tax/core/schemas.js";
import { saleMatchKey } from "./cross-format-warnings.js";
import {
  form1099DivDedupKey,
  form1099IntDedupKey,
  hasVerifiedAccountId,
  type RecordAccountIds,
  reconcileVerifiedExtractedLots,
  structuredLotKey,
} from "./dedupe.js";
import { dedupeBrokerIncome } from "./duplicates.js";
import { carryDroppedLotWithholding, LOT_WITHHOLDING_CONFLICT_MESSAGE } from "./lot-withholding-merge.js";
import { type LifecycleReconcileResult, type RecordLifecycles, reconcileStatementLifecycle } from "./statement-lifecycle.js";
import { normalizeLifecycleParty } from "./statement-scope.js";
import { dropMatchedByKey, dropMatchedIncome, payerlessDivKey, payerlessIntKey } from "./structured-digest.js";
import type { IngestPipelineResult } from "./types.js";

const BROKER_LIFECYCLE_WARNING_RE = /\bForm 1099-(?:INT|DIV|B|DA)\b/;

function nonEmptyTrimmed(value: string | undefined | null): string | null {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : null;
}

function registerStructuredBrokerLifecycles(
  lifecycles: RecordLifecycles,
  structured: {
    structured1099Ints: readonly Form1099Int[];
    structured1099Divs: readonly Form1099Div[];
    capitalLots: readonly CapitalLot[];
    tabularIncomeIdentities: IncomeIdentities;
    accountIds?: RecordAccountIds;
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
        ? `structured:1099_b:${normalizeLifecycleParty(broker ?? "")}:${account ?? ""}:${recipient ?? ""}:${index}`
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
    sources?: WeakMap<object, unknown>;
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
  const fallbackLotKey = (lot: CapitalLot): string =>
    lot.source === "1099-b" ? JSON.stringify([saleMatchKey(lot), lot.reportedOn1099B === false ? 0 : 1]) : saleMatchKey(lot);
  const lotEntry = (lot: CapitalLot) => {
    const trackedBroker = brokerIdentities?.has(lot) ? brokerIdentities.get(lot) : undefined;
    return {
      key: fallbackLotKey(lot),
      account: nonEmptyTrimmed(accountIds?.get(lot)) ?? nonEmptyTrimmed(lot.accountId) ?? nonEmptyTrimmed(lot.accountLast4) ?? "",
      owner: lot.owner,
      broker: trackedBroker !== undefined ? trackedBroker : lot.broker,
    };
  };
  const lotIdentityKey = (source: CapitalLot["source"], entry: ReturnType<typeof lotEntry>) =>
    JSON.stringify([source, entry.key, entry.account, entry.owner, entry.broker]);
  const matchFallbackLots = (source: CapitalLot["source"]) => {
    const poolLots = tabularLots.filter((lot) => lot.source === source && !verifiedAiLots.matchedStructured.has(lot));
    const pool = poolLots.map(lotEntry);
    const match = dropMatchedByKey(
      reconciled.capitalLots.filter((lot) => lot.source === source),
      pool,
      lotEntry,
    );
    const poolKeys = pool.map((entry) => lotIdentityKey(source, entry));
    const identityKeys = new Map(poolLots.map((lot, index) => [lot, poolKeys[index] ?? ""]));
    for (const [lot, index] of match.matches) identityKeys.set(lot, poolKeys[index] ?? "");
    return { ...match, poolLots, identityKeys };
  };
  const cryptoMatch = matchFallbackLots("crypto");
  const brokerMatch = matchFallbackLots("1099-b");
  const fallbackDropped = new Set<CapitalLot>([...cryptoMatch.dropped, ...brokerMatch.dropped]);
  reconciled.capitalLots = reconciled.capitalLots.filter((lot) => !fallbackDropped.has(lot));
  let droppedAmbiguous = 0;
  if (verifiedAiLots.ambiguous > 0 && fallbackDropped.size > 0) {
    const bareStructuredKeys = new Set(tabularLots.map((lot) => structuredLotKey({ ...lot, accountId: undefined })));
    for (const lot of fallbackDropped) {
      if (bareStructuredKeys.has(structuredLotKey({ ...lot, accountId: undefined }))) droppedAmbiguous++;
    }
  }
  const originalTabularLots = [...tabularLots];
  const originalIndexByLot = new Map(originalTabularLots.map((lot, index) => [lot, index]));
  const fallbackMatchedIndices = new Set<number>();
  for (const { matches, poolLots } of [cryptoMatch, brokerMatch]) {
    for (const poolIndex of matches.values()) {
      const matchedLot = poolLots[poolIndex];
      const tabularIndex = matchedLot ? originalIndexByLot.get(matchedLot) : undefined;
      if (tabularIndex !== undefined) fallbackMatchedIndices.add(tabularIndex);
    }
  }
  const verifiedClaimedIndices = new Set(fallbackMatchedIndices);
  const verifiedWithholding = carryDroppedLotWithholding(
    tabularLots,
    tabularLots.length,
    droppedVerifiedAiLots,
    (lot) => {
      const accountId = nonEmptyTrimmed(accountIds?.get(lot)) ?? nonEmptyTrimmed(lot.accountId);
      return structuredLotKey(accountId ? { ...lot, accountId } : lot);
    },
    verifiedClaimedIndices,
  );
  const fallbackClaimedIndices = new Set([...verifiedClaimedIndices].filter((index) => !fallbackMatchedIndices.has(index)));
  const cryptoWithholding = carryDroppedLotWithholding(
    tabularLots,
    tabularLots.length,
    cryptoMatch.dropped,
    (lot) => cryptoMatch.identityKeys.get(lot) ?? "",
    fallbackClaimedIndices,
  );
  const brokerWithholding = carryDroppedLotWithholding(
    tabularLots,
    tabularLots.length,
    brokerMatch.dropped,
    (lot) => brokerMatch.identityKeys.get(lot) ?? "",
    fallbackClaimedIndices,
  );
  for (const { matches, poolLots } of [cryptoMatch, brokerMatch]) {
    for (const [droppedLot, poolIndex] of matches) {
      const matchedOrig = poolLots[poolIndex];
      if (!matchedOrig) continue;
      const tabularIndex = originalIndexByLot.get(matchedOrig);
      if (tabularIndex === undefined) continue;
      const current = tabularLots[tabularIndex];
      if (!current) continue;
      const currentAccount = nonEmptyTrimmed(current.accountId);
      const droppedAccount = nonEmptyTrimmed(droppedLot.accountId);
      const carryAccount =
        droppedAccount !== null &&
        (currentAccount === null || (!hasVerifiedAccountId(currentAccount) && hasVerifiedAccountId(droppedAccount)));
      const currentLast4 = nonEmptyTrimmed(current.accountLast4);
      const droppedLast4 = nonEmptyTrimmed(droppedLot.accountLast4);
      const carryLast4 = currentLast4 === null && droppedLast4 !== null;
      const nextLot =
        carryAccount || carryLast4
          ? { ...current, ...(carryAccount ? { accountId: droppedAccount } : {}), ...(carryLast4 ? { accountLast4: droppedLast4 } : {}) }
          : current;
      tabularLots[tabularIndex] = nextLot;
      const trackedDropped = nonEmptyTrimmed(accountIds?.get(droppedLot)) ?? droppedAccount;
      const trackedCurrent = nonEmptyTrimmed(accountIds?.get(matchedOrig));
      if (
        trackedDropped !== null &&
        (trackedCurrent === null || (!hasVerifiedAccountId(trackedCurrent) && hasVerifiedAccountId(trackedDropped)))
      ) {
        accountIds?.set(nextLot, trackedDropped);
      }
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
  const lotWithholdingConflicts = verifiedWithholding.conflicts + cryptoWithholding.conflicts + brokerWithholding.conflicts;
  if (lotWithholdingConflicts > 0) {
    crossFormatWarnings.push({ filename: "Import", message: `${lotWithholdingConflicts} ${LOT_WITHHOLDING_CONFLICT_MESSAGE}` });
  }
  if (crossFormatIncomeDropped > 0) {
    crossFormatWarnings.push({
      filename: "Import",
      message:
        `${crossFormatIncomeDropped} CSV, spreadsheet, or TXF 1099-INT or 1099-DIV record(s) matched a PDF record with the same payer ` +
        "and box amounts and were dropped to avoid counting income twice. Compare the source files before filing.",
    });
  }
  if (cryptoMatch.dropped.length > 0) {
    crossFormatWarnings.push({
      filename: "Import",
      message:
        `${cryptoMatch.dropped.length} PDF digital-asset lot(s) matched a CSV, spreadsheet, or TXF lot with the same asset, dates, ` +
        "proceeds, and cost basis and were dropped to avoid counting gains twice. Compare the source files before filing.",
    });
  }
  if (brokerMatch.dropped.length > 0) {
    crossFormatWarnings.push({
      filename: "Import",
      message:
        `${brokerMatch.dropped.length} PDF Form 1099-B lot(s) matched a CSV, spreadsheet, or TXF lot with the same sale details ` +
        "and were dropped to avoid counting gains twice. Compare the source files before filing.",
    });
  }
  const duplicateIncomeDropped =
    remainingTabularInts.length - identifiedInts.length + remainingTabularDivs.length - identifiedDivs.length + crossFormatIncomeDropped;
  return {
    reconciled,
    tabularInts,
    tabularDivs,
    tabularLots,
    duplicateIncomeDropped,
    verifiedLotsDropped: verifiedAiLots.dropped + fallbackDropped.size,
    ambiguousVerifiedLots: Math.max(0, verifiedAiLots.ambiguous - droppedAmbiguous),
    crossFormatWarnings,
  };
}
