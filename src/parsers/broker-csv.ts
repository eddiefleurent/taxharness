import { isInheritedDate } from "../tax/core/guards.js";
import type { CapitalLot } from "../tax/core/schemas.js";
import { capitalDateWarnings, inferHoldingPeriod, parseHoldingPeriod } from "../tax/index.js";
import { parseQuantity, requiredMoneyCents } from "./amount.js";
import {
  type ActiveSection,
  acceptedAdjustments,
  brokerIncludedWashInAdjustment,
  buildDescription,
  type CapitalCsvResult,
  type CapitalRowsOptions,
  cleanSymbol,
  createActiveSection,
  cryptoGainWarning,
  cryptoProceedsWarning,
  inferDefaultSource,
  missingCoverageWarning,
  missingCryptoReportingWarning,
  negativeBasisMessage,
  optionalMoney,
  parseAdjustmentCodeFast,
  resolveIbkrShortCover,
  resolveProceedsWithFee,
  validateCapitalLotFast,
  washMoney,
} from "./broker-csv-checks.js";
import { type ConsolidatedRetry, createConsolidatedCsvAccumulator, isConsolidated1099Csv } from "./broker-csv-consolidated.js";
import { createIbkrCsvAccumulator, isIbkrMultiSectionCsv } from "./broker-csv-ibkr.js";
import { parseCapitalCsvStream } from "./broker-csv-stream.js";
import { parseAccountIdCell } from "./broker-dialect-values.js";
import {
  BASIS_HEADER_SET,
  columnsFor,
  coveredStatus,
  coveredStatusFromNoncovered,
  DESCRIPTION_HEADER_SET,
  detectBrokerDialect,
  isBrokerDisclaimerRow,
  isCryptoIncomeType,
  isDigitalAssetBox,
  isSplitGainsSummary,
  isTotalOrSummaryRow,
  normalizeDateCell,
  normalizeHeader,
  normalizeOptionalPlaceholder,
  OPTIONAL_PLACEHOLDER,
  PROCEEDS_HEADER_SET,
  reportingBox,
} from "./broker-dialects.js";
import {
  classifyIbkrTradeCode,
  filterIbkrDiscriminatorRow,
  findIbkrOrderAssetCategories,
  findIbkrOrderCategoriesByHeader,
  isZeroOptionAssignmentOrExercise,
  readIbkrTradeCode,
} from "./ibkr-cent-total.js";
import { enforceRowsBounds, resolveParserBounds } from "./row-limit.js";

export { type ActiveSection, type CapitalCsvResult, type CapitalRowsOptions, createActiveSection } from "./broker-csv-checks.js";
export { type BrokerDialect, detectBrokerDialect } from "./broker-dialects.js";
export { type ReadCsvOptions, readCsv } from "./csv-reader.js";

function hasAsciiLetter(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) return true;
  }
  return false;
}

export function isCapitalHeaderRow(row: string[]): boolean {
  let hasDescription = false;
  let hasProceeds = false;
  let hasBasis = false;
  let hasCurrency = false;
  let hasCurrencyDate = false;
  for (let i = 0; i < row.length; i++) {
    const cell = row[i];
    if (!cell || cell.length < 4) continue;
    const c0 = cell.charCodeAt(0);
    const c1 = cell.charCodeAt(1);
    if (c0 >= 48 && c0 <= 57 && c1 >= 48 && c1 <= 57) continue;
    if (!hasAsciiLetter(cell)) continue;
    const normalized = normalizeHeader(cell);
    if (normalized.length < 4) continue;
    if (!hasDescription && DESCRIPTION_HEADER_SET.has(normalized)) hasDescription = true;
    if (!hasProceeds && PROCEEDS_HEADER_SET.has(normalized)) hasProceeds = true;
    if (!hasBasis && BASIS_HEADER_SET.has(normalized)) hasBasis = true;
    if (!hasDescription) {
      if (normalized === "currency") hasCurrency = true;
      else if (normalized === "datereceived" || normalized === "datedisposed") hasCurrencyDate = true;
      if (hasCurrency && hasCurrencyDate) hasDescription = true;
    }
    if (hasDescription && hasProceeds && hasBasis) return true;
  }
  return false;
}

export function parseCapitalCsv(input: string, broker: string, filename = "", options: CapitalRowsOptions = {}): CapitalCsvResult {
  return parseCapitalCsvStream(input, broker, filename, options, { isHeaderRow: isCapitalHeaderRow, parseRow: parseCapitalLotRow });
}

export function parseCapitalRows(rows: string[][], broker: string, filename = "", options: CapitalRowsOptions = {}): CapitalCsvResult {
  if (options.bounds || options.rowBudget) {
    enforceRowsBounds(rows, resolveParserBounds(options.bounds), options.rowBudget);
  }
  const kind = options.kind ?? "CSV";
  if (isConsolidated1099Csv(rows)) {
    const orderCategories = findIbkrOrderCategoriesByHeader(rows);
    const feed = (retry?: ConsolidatedRetry) => {
      const acc = createConsolidatedCsvAccumulator(broker, filename, options, parseCapitalLotRow, retry, orderCategories);
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        if (row) acc.onRow(row, i);
      }
      return acc;
    };
    const first = feed();
    const retry = first.cryptoRetry();
    return retry ? feed(retry).finalize() : first.finalize();
  }
  if (isIbkrMultiSectionCsv(rows)) {
    const orderCategoriesByHeader = findIbkrOrderCategoriesByHeader(rows);
    const feed = (cryptoHeaderIndices?: ReadonlySet<number>) => {
      const acc = createIbkrCsvAccumulator(broker, filename, options, parseCapitalLotRow, cryptoHeaderIndices, orderCategoriesByHeader);
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        if (row) acc.onRow(row, i);
      }
      return acc;
    };
    const first = feed();
    const retryHeaders = first.retryCryptoHeaders();
    return retryHeaders.size > 0 ? feed(retryHeaders).finalize() : first.finalize();
  }
  const header = rows.findIndex(isCapitalHeaderRow);
  if (header < 0) throw new Error(`${kind} missing required columns (description, proceeds, cost basis)`);

  const firstHeaders = rows[header] ?? [];
  const firstCols = columnsFor(firstHeaders);
  if (isSplitGainsSummary(firstCols)) throw new Error(`${kind} contains position totals. Export the individual tax lots.`);

  const orderAssetCategories = findIbkrOrderAssetCategories(rows, header + 1, firstHeaders);
  const primarySection = createActiveSection(
    firstHeaders,
    firstCols,
    broker,
    inferDefaultSource(firstCols, firstHeaders, rows, broker, filename, options.source, header + 1),
    false,
    orderAssetCategories,
  );
  const dialect = detectBrokerDialect(firstHeaders, broker, filename);
  const capitalLots: CapitalLot[] = [];
  const warnings: string[] = [];
  const warnedMissingCoverage = new Set<ActiveSection>();

  const normalizeNegativeBasis = dialect === "ibkr";
  for (let i = header + 1; i < rows.length; i++) {
    const row = rows[i] ?? [];
    if (row.every((field) => !field)) continue;
    parseCapitalLotRow(row, i, primarySection, broker, options, normalizeNegativeBasis, capitalLots, warnings, warnedMissingCoverage);
  }

  return { capitalLots, warnings, dialect };
}

export function parseCapitalLotRow(
  row: string[],
  i: number,
  active: ActiveSection,
  broker: string,
  options: CapitalRowsOptions,
  normalizeNegativeBasis: boolean,
  capitalLots: CapitalLot[],
  warnings: string[],
  warnedMissingCoverage: Set<ActiveSection>,
): void {
  const { headers, normalizedHeaders, cols, isGenericWash, brokerSlug, defaultSource } = active;
  if (row.length === headers.length && row.every((field, j) => normalizeHeader(field) === normalizedHeaders[j])) {
    return;
  }
  if (isBrokerDisclaimerRow(row, cols)) return;

  const rowLabel = options.rowLabel?.(i) ?? `CSV record ${i + 1}`;
  const cell = (index: number) => (index >= 0 ? (row[index] ?? "") : "");
  const rawDescription = cell(cols.description);
  const totalLabel = rawDescription || cell(cols.symbol) || cell(0);
  const rawAcquired = cell(cols.acquired);
  const rawSold = cell(cols.sold);
  const rawType = cell(cols.transactionType);
  if (isTotalOrSummaryRow(totalLabel, rawType, rawAcquired, rawSold)) {
    warnings.push(`${rowLabel}: skipped a total row`);
    return;
  }
  if (normalizeNegativeBasis && active.ibkrDiscriminatorCol >= 0 && filterIbkrDiscriminatorRow(rowLabel, row, active, warnings)) return;
  const extraNonEmpty = row.length > headers.length && row.slice(headers.length).some((cellValue) => cellValue.trim() !== "");
  if (extraNonEmpty || (row.length < headers.length && row.length <= Math.max(cols.proceeds, cols.basis))) {
    throw new Error(`${rowLabel}: unexpected column count`);
  }
  if (normalizeNegativeBasis && active.ibkrTradeCodeCol >= 0) {
    const rawTradeCode = readIbkrTradeCode(row, active.ibkrTradeCodeCol, active.ibkrCodeCol);
    const codeKind = rawTradeCode ? classifyIbkrTradeCode(rawTradeCode) : "other";
    if (codeKind === "open") {
      warnings.push(`${rowLabel}: skipped IBKR opening trade (${rawTradeCode}; non-taxable acquisition/short open)`);
      return;
    }
    if (codeKind === "assignment" && isZeroOptionAssignmentOrExercise(row, cols)) {
      warnings.push(
        `${rowLabel}: skipped IBKR option assignment/exercise (${rawTradeCode} with $0 proceeds and $0 realized P/L; premium is reflected in underlying stock basis/proceeds)`,
      );
      return;
    }
    if (codeKind === "mixed") {
      warnings.push(
        `${rowLabel}: IBKR mixed opening/closing trade (${rawTradeCode}); verify proceeds, cost basis, and realized gain before filing.`,
      );
    }
  }
  if (defaultSource === "crypto" && isCryptoIncomeType(rawType)) {
    warnings.push(`${rowLabel}: skipped ordinary crypto income. Review and report it separately.`);
    return;
  }
  try {
    const rawBox = normalizeOptionalPlaceholder(cell(cols.box), "box");
    const rawCoverage = normalizeOptionalPlaceholder(cell(cols.covered), "coverage");
    const rawNoncovered = normalizeOptionalPlaceholder(cell(cols.noncovered), "coverage");
    const isUndeterminedBoxX = /^x$/i.test(rawBox.trim());
    const box = isUndeterminedBoxX ? undefined : (reportingBox(rawBox) ?? reportingBox(rawCoverage));
    const source: CapitalLot["source"] = options.source ?? (box ? (isDigitalAssetBox(box) ? "crypto" : "1099-b") : defaultSource);
    const crypto = source === "crypto";
    if (rawBox && !box && !isUndeterminedBoxX && coveredStatus(rawBox) === undefined) throw new Error("Unrecognized reporting box");
    if (isUndeterminedBoxX) {
      warnings.push(`${rowLabel}: undetermined Form 8949 box X (noncovered); verify holding period and cost basis before filing`);
    }
    if (box && options.source === "1099-b" && isDigitalAssetBox(box)) throw new Error("Unrecognized reporting box");
    const boxTerm = box ? ("ABCGHI".includes(box) ? "short" : "long") : undefined;
    const rawTerm = cell(cols.term);
    const explicitTerm = parseHoldingPeriod(rawTerm);
    const inheritedTermConflict = Boolean(boxTerm && explicitTerm && boxTerm !== explicitTerm && isInheritedDate(rawTerm));
    if (boxTerm && explicitTerm && boxTerm !== explicitTerm && !inheritedTermConflict) {
      throw new Error("Reporting box conflicts with the holding period");
    }
    if (inheritedTermConflict) {
      warnings.push(
        `${rowLabel}: inherited holding period conflicts with Form 8949 box ${box}; uses short term from box ${box}, verify against Form 1099-B before filing`,
      );
    }
    const dateAcquired = normalizeDateCell(rawAcquired);
    const dateSold = normalizeDateCell(rawSold);
    const term = boxTerm ?? explicitTerm ?? inferHoldingPeriod(dateAcquired, dateSold);
    const ibkrTradeRounding = !crypto && normalizeNegativeBasis && active.isIbkrTradeLedger;
    const roundFractional = crypto || ibkrTradeRounding;
    const gainToleranceCents = ibkrTradeRounding ? 1 : 0;
    const optionalProceeds = crypto ? optionalMoney(cell(cols.proceeds), true) : null;
    const missingCryptoProceeds = crypto && optionalProceeds === null;
    if (missingCryptoProceeds) warnings.push(cryptoProceedsWarning(rowLabel));
    const rawProceeds = crypto ? (optionalProceeds ?? 0) : requiredMoneyCents(cell(cols.proceeds), roundFractional);
    const parsedBasis = optionalMoney(cell(cols.basis), roundFractional);
    if (parsedBasis !== null && parsedBasis < 0) warnings.push(negativeBasisMessage(rowLabel, normalizeNegativeBasis));
    let basis = parsedBasis !== null && parsedBasis < 0 ? (normalizeNegativeBasis ? Math.abs(parsedBasis) : 0) : parsedBasis;
    const coverageFlag = coveredStatus(rawCoverage || rawBox);
    const noncoveredCoverageFlag = coveredStatusFromNoncovered(rawNoncovered);
    const covered =
      basis !== null &&
      (crypto
        ? box
          ? box === "G" || box === "J"
          : rawCoverage
            ? coverageFlag === true
            : rawNoncovered
              ? noncoveredCoverageFlag === true
              : coverageFlag === true
        : box
          ? box === "A" || box === "D"
          : isUndeterminedBoxX
            ? false
            : (coverageFlag ?? (rawNoncovered ? noncoveredCoverageFlag === true : !rawCoverage)));
    const rawCodes = normalizeNegativeBasis && active.ibkrCodeCol >= 0 && cols.codes === active.ibkrCodeCol ? "" : cell(cols.codes).trim();
    let adjustmentCode =
      rawCodes && !/^[-–—]+$/.test(rawCodes) && !OPTIONAL_PLACEHOLDER.test(rawCodes) ? parseAdjustmentCodeFast(rawCodes) : undefined;
    const parsedAdjustmentCents = optionalMoney(cell(cols.adjustment), roundFractional);
    const dedicatedWash = washMoney(cell(cols.wash), roundFractional, isGenericWash);
    const adjustmentCents =
      parsedAdjustmentCents === 0 && adjustmentCode === undefined && dedicatedWash !== null && dedicatedWash !== 0
        ? null
        : parsedAdjustmentCents;
    if (adjustmentCode === "W" && adjustmentCents !== null) {
      if (adjustmentCents < 0) throw new Error("Wash sale adjustment must be positive");
      if (dedicatedWash !== null && adjustmentCents !== Math.abs(dedicatedWash)) {
        throw new Error("Wash sale columns disagree");
      }
    }
    const wash = Math.abs(dedicatedWash ?? (adjustmentCode === "W" ? adjustmentCents : null) ?? 0);
    const feeCents = optionalMoney(cell(cols.fee), roundFractional);
    const feeAbs = feeCents === null ? 0 : Math.abs(feeCents);
    const gain = cols.gain >= 0 ? optionalMoney(cell(cols.gain), roundFractional) : null;
    const adjustments = acceptedAdjustments(adjustmentCents, wash, cols.adjustment >= 0, adjustmentCode);
    const shortCover =
      normalizeNegativeBasis && !crypto && parsedBasis !== null && parsedBasis > 0
        ? resolveIbkrShortCover(
            rowLabel,
            rawProceeds,
            parsedBasis,
            feeAbs,
            cols.proceedsIsNet,
            gain,
            adjustments,
            active.isIbkrTradeLedger,
            gainToleranceCents,
          )
        : null;
    let proceeds: number;
    if (shortCover !== null) {
      proceeds = shortCover.proceeds;
      basis = shortCover.basis;
      if (shortCover.warning) warnings.push(shortCover.warning);
    } else {
      proceeds = missingCryptoProceeds
        ? rawProceeds
        : resolveProceedsWithFee(
            rawProceeds,
            basis,
            feeAbs,
            cols.proceedsIsNet,
            gain,
            adjustments,
            !crypto && cols.gain >= 0,
            gainToleranceCents,
          );
    }
    if (
      dedicatedWash !== null &&
      brokerIncludedWashInAdjustment(proceeds, basis, adjustmentCents, wash, gain, adjustmentCode, crypto, gainToleranceCents)
    ) {
      adjustmentCode = adjustmentCode ? parseAdjustmentCodeFast(`${adjustmentCode}W`) : adjustmentCents === wash ? "W" : "OW";
    }
    const gainWarning = crypto ? cryptoGainWarning(rowLabel, proceeds, basis, adjustments, gain) : null;
    if (gainWarning) warnings.push(gainWarning);
    const boxlessCryptoHistory =
      crypto && box === undefined && !cols.has1099DaFormHeaders && cols.box < 0 && cols.covered < 0 && cols.noncovered < 0;
    if (options.kind === undefined && !warnedMissingCoverage.has(active)) {
      if (boxlessCryptoHistory) {
        warnedMissingCoverage.add(active);
        warnings.push(missingCryptoReportingWarning(rowLabel, cols.symbol < 0, cols.quantity < 0));
      } else if (!crypto && cols.covered < 0 && cols.noncovered < 0 && cols.box < 0) {
        warnedMissingCoverage.add(active);
        warnings.push(missingCoverageWarning(rowLabel));
      }
    }
    if (basis === null) {
      warnings.push(
        crypto
          ? `${rowLabel}: missing cost basis. Uses $0 until you supply the acquisition cost. Verify before filing.`
          : `${rowLabel}: missing cost basis`,
      );
    }
    if (!term) warnings.push(`${rowLabel}: unknown holding period, uses short term`);
    if (!box && ((rawCoverage && coverageFlag === undefined) || (rawNoncovered && noncoveredCoverageFlag === undefined))) {
      warnings.push(`${rowLabel}: unknown coverage, uses noncovered`);
    }
    const symbol = cols.symbol >= 0 ? cleanSymbol(cell(cols.symbol)) : undefined;
    const cusip = cols.cusip >= 0 ? cell(cols.cusip).trim() || undefined : undefined;
    const accountId = cols.accountId >= 0 ? parseAccountIdCell(cell(cols.accountId)) : undefined;
    const accountType = cols.accountType >= 0 ? cell(cols.accountType).trim() || undefined : undefined;
    const quantity = cols.quantity >= 0 ? parseQuantity(cell(cols.quantity)) : undefined;
    const rawPayer = cols.broker >= 0 ? cell(cols.broker).trim() : "";
    const lotBroker = rawPayer && !OPTIONAL_PLACEHOLDER.test(rawPayer) ? rawPayer : broker;
    const unreported = box === "C" || box === "F" || box === "I" || box === "L" || boxlessCryptoHistory;
    const reportedOn1099B =
      box && isDigitalAssetBox(box) ? box === "G" || box === "H" || box === "J" || box === "K" : unreported ? false : undefined;
    const lot = validateCapitalLotFast({
      id: options.lotId?.(source, i) ?? `${source}-${brokerSlug}-${i + 1}`,
      source,
      broker: lotBroker,
      description: buildDescription(cols, cell),
      ...(symbol ? { symbol } : {}),
      ...(cusip ? { cusip } : {}),
      ...(accountId ? { accountId } : {}),
      ...(accountType ? { accountType } : {}),
      ...(quantity !== undefined ? { quantity } : {}),
      term: term ?? "short",
      covered,
      ...(reportedOn1099B === undefined ? {} : { reportedOn1099B }),
      dateAcquired: dateAcquired || undefined,
      dateSold: dateSold || undefined,
      proceedsCents: proceeds,
      costBasisCents: basis ?? 0,
      washSaleDisallowedCents: wash,
      ...(adjustmentCents === null ? {} : { adjustmentCents }),
      ...(adjustmentCode === undefined ? {} : { adjustmentCode }),
    });
    capitalLots.push(lot);
    warnings.push(...capitalDateWarnings(lot).map((warning) => `${rowLabel}: ${warning.message}`));
  } catch (err) {
    throw new Error(`${rowLabel}: ${err instanceof Error ? err.message : "invalid lot"}`, { cause: err });
  }
}

export const parseBrokerCsv = (input: string, broker = "Brokerage"): CapitalCsvResult => parseCapitalCsv(input, broker);
