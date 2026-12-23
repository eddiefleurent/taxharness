import type { SourceFormat, StructuredSource } from "./dedupe.js";

export {
  canonicalAdjustmentKey,
  effectiveWashSaleCents,
  hasVerifiedAccountId,
  hasVerifiedLotIdentity,
  isMaskedAccountId,
  isTokenizedAccountId,
  normalizeAccountId,
  reconcileTxfLots,
  reconcileVerifiedExtractedLots,
  type SourceFormat,
  type StructuredSource,
  saleDateKey,
  structuredLotKey,
} from "./dedupe.js";

function hasMultipleStructuredFormats(records: readonly object[], sources: WeakMap<object, StructuredSource>): boolean {
  let first: SourceFormat | undefined;
  for (const record of records) {
    const format = sources.get(record)?.format;
    if (!format) continue;
    if (first === undefined) first = format;
    else if (first !== format) return true;
  }
  return false;
}

function prepareCrossFormatIncome<T extends { payer: string }>(
  tabularRecords: readonly T[],
  aiPdfCount: number,
  structuredSources: WeakMap<object, StructuredSource>,
): T[] {
  if (tabularRecords.length === 0) return [];
  if (aiPdfCount > 0 || hasMultipleStructuredFormats(tabularRecords, structuredSources)) {
    return [...tabularRecords];
  }
  return [];
}

export function prepareCrossFormatIncomes<TInt extends { payer: string }, TDiv extends { payer: string }>(input: {
  tabularInts: readonly TInt[];
  tabularDivs: readonly TDiv[];
  aiPdfIntCount: number;
  aiPdfDivCount: number;
  structuredSources: WeakMap<object, StructuredSource>;
}): { structuredInts: TInt[]; structuredDivs: TDiv[] } {
  return {
    structuredInts: prepareCrossFormatIncome(input.tabularInts, input.aiPdfIntCount, input.structuredSources),
    structuredDivs: prepareCrossFormatIncome(input.tabularDivs, input.aiPdfDivCount, input.structuredSources),
  };
}
