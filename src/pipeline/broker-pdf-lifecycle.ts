import type { IncomeIdentities } from "../parsers/index.js";
import type { CapitalLot, Form1099Div, Form1099Int } from "../tax/core/schemas.js";
import { saleMatchKey } from "./cross-format-warnings.js";
import { form1099DivDedupKey, form1099IntDedupKey, type RecordAccountIds, reconcileVerifiedExtractedLots } from "./dedupe.js";
import { dedupeBrokerIncome } from "./duplicates.js";
import { type LifecycleReconcileResult, type RecordLifecycles, reconcileStatementLifecycle } from "./statement-lifecycle.js";
import { dropMatchedByKey, dropMatchedIncome, payerlessDivKey, payerlessIntKey } from "./structured-digest.js";
import type { IngestPipelineResult } from "./types.js";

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
  const { structured1099Ints: rawTabularInts, structured1099Divs: rawTabularDivs, capitalLots: tabularLots } = input.structured;
  const reconciled =
    input.reconciled ?? reconcileStatementLifecycle({ ...input.deduped, capitalLots: [...input.extractedLots] }, input.lifecycles);
  const verifiedAiLots = reconcileVerifiedExtractedLots(
    reconciled.capitalLots,
    tabularLots,
    input.structured.accountIds,
    input.structured.accountIds,
  );
  const keptAiLots = new Set(verifiedAiLots.kept);
  reconciled.capitalLots = reconciled.capitalLots.filter((lot) => keptAiLots.has(lot));
  const identifiedInts = dedupeBrokerIncome(
    [...rawTabularInts],
    form1099IntDedupKey,
    input.structured.pdfIncomeIdentities,
    input.structured.tabularIncomeIdentities,
  );
  const identifiedDivs = dedupeBrokerIncome(
    [...rawTabularDivs],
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
  const lotEntry = (lot: CapitalLot) => {
    const trackedBroker = brokerIdentities?.has(lot) ? brokerIdentities.get(lot) : undefined;
    return {
      key: saleMatchKey(lot),
      account: accountIds?.get(lot) ?? lot.accountId ?? "",
      owner: lot.owner,
      broker: trackedBroker !== undefined ? trackedBroker : lot.broker,
    };
  };
  const isCrypto = (lot: CapitalLot) => lot.source === "crypto";
  const cryptoPool = tabularLots.filter((lot) => isCrypto(lot) && !verifiedAiLots.matchedStructured.has(lot)).map(lotEntry);
  const cryptoMatch = dropMatchedByKey(reconciled.capitalLots.filter(isCrypto), cryptoPool, lotEntry);
  const cryptoKept = new Set(cryptoMatch.kept);
  reconciled.capitalLots = reconciled.capitalLots.filter((lot) => !isCrypto(lot) || cryptoKept.has(lot));
  const crossFormatIncomeDropped = ints.dropped.length + divs.dropped.length;
  const crossFormatWarnings: IngestPipelineResult["importWarnings"] = [];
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
  const duplicateIncomeDropped =
    rawTabularInts.length - identifiedInts.length + rawTabularDivs.length - identifiedDivs.length + crossFormatIncomeDropped;
  return {
    reconciled,
    tabularInts,
    tabularDivs,
    tabularLots: [...tabularLots],
    duplicateIncomeDropped,
    verifiedLotsDropped: verifiedAiLots.dropped + cryptoMatch.dropped.length,
    ambiguousVerifiedLots: verifiedAiLots.ambiguous,
    crossFormatWarnings,
  };
}
