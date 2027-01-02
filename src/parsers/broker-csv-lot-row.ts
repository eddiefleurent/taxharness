import { isInheritedDate } from "../tax/core/guards.js";
import { sumSafeCents } from "../tax/core/money.js";
import type { CapitalLot } from "../tax/core/schemas.js";
import { capitalDateWarnings, inferHoldingPeriod, isW2Jurisdiction, parseHoldingPeriod } from "../tax/index.js";
import { parseQuantity, requiredMoneyCents } from "./amount.js";
import {
  type ActiveSection,
  acceptedAdjustments,
  brokerIncludedWashInAdjustment,
  buildDescription,
  type CapitalRowsOptions,
  cleanSymbol,
  cryptoGainWarning,
  cryptoProceedsWarning,
  invalidBox14StateWarning,
  marketDiscountWarning,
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
import { normalizeState } from "./broker-csv-consolidated-cells.js";
import { parseAccountIdCell, resolveLotBroker } from "./broker-dialect-values.js";
import {
  brokerReportedStatus,
  brokerReportedStatusFromNonBroker,
  coveredStatus,
  coveredStatusFromNoncovered,
  hasDateCell,
  isBrokerDisclaimerRow,
  isCapitalSummaryLabel,
  isCryptoIncomeType,
  isDigitalAssetBox,
  isTotalOrSummaryRow,
  normalizeDateCell,
  normalizeHeader,
  normalizeOptionalPlaceholder,
  OPTIONAL_PLACEHOLDER,
  reportingBox,
} from "./broker-dialects.js";
import {
  classifyIbkrTradeCode,
  filterIbkrDiscriminatorRow,
  isZeroOptionAssignmentOrExercise,
  readIbkrTradeCode,
} from "./ibkr-cent-total.js";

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
  const rawSymbol = cell(cols.symbol);
  const rawAssetName = cols.assetName >= 0 ? cell(cols.assetName) : "";
  const rawCusip = cols.cusip >= 0 ? cell(cols.cusip) : "";
  const rawAcquired = cell(cols.acquired);
  const rawSold = cell(cols.sold);
  const rawType = cell(cols.transactionType);
  const col0 = cell(0);
  const col0IsFormTag = /^1099[a-z]+$/.test(normalizeHeader(col0));
  const totalLabel = rawDescription || rawSymbol || (col0IsFormTag ? "" : col0);
  if (isTotalOrSummaryRow(totalLabel, rawType, rawAcquired, rawSold)) {
    warnings.push(`${rowLabel}: skipped a total row`);
    return;
  }
  if (!rawDescription.trim() && !rawSymbol.trim() && !hasDateCell(rawAcquired) && !hasDateCell(rawSold)) {
    const startCol = col0IsFormTag ? 1 : 0;
    if (row.slice(startCol).some((field) => isCapitalSummaryLabel(field))) {
      warnings.push(`${rowLabel}: skipped a total row`);
      return;
    }
    if (capitalLots.length > 0 && !rawAssetName.trim() && !rawCusip.trim()) {
      warnings.push(`${rowLabel}: skipped an unlabeled summary/total row`);
      return;
    }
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
    const rawBrokerReported = normalizeOptionalPlaceholder(cell(cols.brokerReported), "box");
    const rawNonBroker = normalizeOptionalPlaceholder(cell(cols.nonBroker), "box");
    const isUndeterminedBoxX = /^x$/i.test(rawBox.trim());
    const box = isUndeterminedBoxX ? undefined : (reportingBox(rawBox) ?? reportingBox(rawCoverage));
    const source: CapitalLot["source"] = options.source ?? (box ? (isDigitalAssetBox(box) ? "crypto" : "1099-b") : defaultSource);
    const crypto = source === "crypto";
    if (rawBox && !box && !isUndeterminedBoxX && coveredStatus(rawBox) === undefined) throw new Error("Unrecognized reporting box");
    if (isUndeterminedBoxX) {
      warnings.push(`${rowLabel}: undetermined Form 8949 box X (noncovered); verify holding period and cost basis before filing`);
    }
    if (box && options.source === "1099-b" && isDigitalAssetBox(box)) throw new Error("Unrecognized reporting box");
    const brokerReportedFlag = rawBrokerReported
      ? brokerReportedStatus(rawBrokerReported)
      : rawNonBroker
        ? brokerReportedStatusFromNonBroker(rawNonBroker)
        : undefined;
    if ((rawBrokerReported || rawNonBroker) && brokerReportedFlag === undefined) {
      warnings.push(
        `${rowLabel}: unknown broker-reported status "${(rawBrokerReported || rawNonBroker).trim()}"; verify Form 8949 box before filing`,
      );
    }
    if (box && brokerReportedFlag !== undefined) {
      const boxIsReported = box !== "C" && box !== "F" && box !== "I" && box !== "L";
      if (boxIsReported !== brokerReportedFlag) {
        throw new Error("Reporting box conflicts with broker-reported status");
      }
    }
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
    const rawCovered =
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
    const covered = brokerReportedFlag === false ? false : rawCovered;
    if (brokerReportedFlag === false && rawCovered) {
      warnings.push(`${rowLabel}: non-broker transaction cannot be covered; uses noncovered (Form 8949 Box I/L or C/F)`);
    }
    const rawCodes = normalizeNegativeBasis && active.ibkrCodeCol >= 0 && cols.codes === active.ibkrCodeCol ? "" : cell(cols.codes).trim();
    let adjustmentCode =
      rawCodes && !/^[-–—]+$/.test(rawCodes) && !OPTIONAL_PLACEHOLDER.test(rawCodes) ? parseAdjustmentCodeFast(rawCodes) : undefined;
    const parsedAdjustmentCents = optionalMoney(cell(cols.adjustment), roundFractional);
    const dedicatedWash = washMoney(cell(cols.wash), roundFractional, isGenericWash);
    const dedicatedMarketDiscount = cols.marketDiscount >= 0 ? optionalMoney(cell(cols.marketDiscount), roundFractional) : null;
    const marketDiscount = dedicatedMarketDiscount !== null && dedicatedMarketDiscount !== 0 ? Math.abs(dedicatedMarketDiscount) : 0;
    let adjustmentCents =
      parsedAdjustmentCents === 0 && adjustmentCode === undefined && ((dedicatedWash !== null && dedicatedWash !== 0) || marketDiscount > 0)
        ? null
        : parsedAdjustmentCents;
    if (adjustmentCode === "W" && adjustmentCents !== null) {
      if (adjustmentCents < 0) throw new Error("Wash sale adjustment must be positive");
      if (dedicatedWash !== null && adjustmentCents !== Math.abs(dedicatedWash)) {
        throw new Error("Wash sale columns disagree");
      }
    }
    if (adjustmentCode === "D" && adjustmentCents !== null) {
      if (adjustmentCents > 0) throw new Error("Market discount adjustment must be negative");
      if (marketDiscount > 0 && Math.abs(adjustmentCents) !== marketDiscount) {
        throw new Error("Market discount columns disagree");
      }
    }
    const wash = Math.abs(dedicatedWash ?? (adjustmentCode === "W" ? adjustmentCents : null) ?? 0);
    if (marketDiscount > 0) {
      if (!adjustmentCode?.includes("D")) {
        if (adjustmentCents === null) {
          adjustmentCents = -marketDiscount;
          adjustmentCode = adjustmentCode ? parseAdjustmentCodeFast(`${adjustmentCode}D`) : "D";
        } else if (adjustmentCode === undefined && adjustmentCents === -marketDiscount) {
          adjustmentCode = "D";
        } else {
          adjustmentCents = sumSafeCents([adjustmentCents, -marketDiscount]);
          adjustmentCode = parseAdjustmentCodeFast(`${adjustmentCode ?? "O"}D`);
        }
      }
      warnings.push(marketDiscountWarning(rowLabel, marketDiscount));
    }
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
      crypto &&
      box === undefined &&
      brokerReportedFlag === undefined &&
      !cols.has1099DaFormHeaders &&
      cols.box < 0 &&
      cols.covered < 0 &&
      cols.noncovered < 0;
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
    const lotBroker = resolveLotBroker(broker, active.filename, cols.broker >= 0 ? cell(cols.broker) : "");
    const rawBox4 = cols.box4FedWithheld >= 0 ? optionalMoney(cell(cols.box4FedWithheld), roundFractional) : null;
    const box4FedWithheldCents = rawBox4 !== null ? Math.abs(rawBox4) : 0;
    const state = cols.state >= 0 ? normalizeState(cell(cols.state)) : undefined;
    const rawBox16 = cols.box16StateWithholding >= 0 ? optionalMoney(cell(cols.box16StateWithholding), roundFractional) : null;
    const box16StateWithholdingCents = rawBox16 !== null ? Math.abs(rawBox16) : 0;
    if (box16StateWithholdingCents > 0 && !isW2Jurisdiction(state)) {
      warnings.push(invalidBox14StateWarning(rowLabel, state));
    }
    const state2 = cols.state2 >= 0 ? normalizeState(cell(cols.state2)) : undefined;
    const rawBox16State2 = cols.box16StateWithholding2 >= 0 ? optionalMoney(cell(cols.box16StateWithholding2), roundFractional) : null;
    const box16StateWithholding2Cents = rawBox16State2 !== null ? Math.abs(rawBox16State2) : 0;
    if (box16StateWithholding2Cents > 0 && !isW2Jurisdiction(state2)) {
      warnings.push(invalidBox14StateWarning(rowLabel, state2, true));
    }
    const additionalStates =
      box16StateWithholding2Cents > 0 ? [{ state: state2 ?? "", withheldCents: box16StateWithholding2Cents }] : undefined;
    const unreported = box === "C" || box === "F" || box === "I" || box === "L" || brokerReportedFlag === false || boxlessCryptoHistory;
    const reportedOn1099B =
      brokerReportedFlag !== undefined
        ? brokerReportedFlag
        : box && isDigitalAssetBox(box)
          ? box === "G" || box === "H" || box === "J" || box === "K"
          : unreported
            ? false
            : crypto && active.isTagged1099Da
              ? true
              : undefined;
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
      ...(box4FedWithheldCents > 0 ? { box4FedWithheldCents } : {}),
      ...(state ? { state } : {}),
      ...(box16StateWithholdingCents > 0 ? { box16StateWithholdingCents } : {}),
      ...(additionalStates ? { additionalStates } : {}),
    });
    capitalLots.push(lot);
    warnings.push(...capitalDateWarnings(lot).map((warning) => `${rowLabel}: ${warning.message}`));
  } catch (err) {
    throw new Error(`${rowLabel}: ${err instanceof Error ? err.message : "invalid lot"}`, { cause: err });
  }
}
