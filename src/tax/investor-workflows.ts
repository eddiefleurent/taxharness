import { buildCapitalLotContext } from "./capital-lot-context.js";
import { expectDefined, sumSafeCents } from "./core/money.js";
import { taxParamsFor } from "./core/params.js";
import { type CapitalAcquisition, type CapitalLot, type TaxReturnInput, type TaxReturnInputDraft, TaxYearSchema } from "./core/schemas.js";
import { zip } from "./core/zip.js";
import {
  assignWalletBasis,
  type WalletBasisAssignment,
  type WalletBasisResult,
  type WalletLotMethod,
  type WalletLotOptions,
  type WalletShortfall,
  walletKey,
} from "./crypto-1099da-lots.js";
import {
  type EquityCompReconciliation,
  type EquityLotReconciliation,
  fixedEquityLot,
  reconcileEquityComp,
} from "./equity-comp-reconciler.js";
import { dayNumber } from "./holding-period.js";
import { alignWalletAccounts, restoreWalletAccounts } from "./wallet-account-alignment.js";
import {
  applyWashSaleChainsWithContext,
  type WashSaleChainLink,
  type WashSaleChainResult,
  withoutLossLots,
  withWashSaleChains,
} from "./wash-sale-chains.js";
import { shareUnits } from "./wash-sale-ledger.js";

export interface LotDiffRow {
  rowId: string;
  lotIndex: number;
  sourceId: string;
  kind: "changed" | "added";
  description: string;
  wallet?: string;
  quantity?: number;
  proceedsCents: number;
  basisBeforeCents: number;
  basisAfterCents: number;
  dateAcquiredBefore?: string;
  dateAcquiredAfter?: string;
  termBefore: CapitalLot["term"];
  termAfter: CapitalLot["term"];
}

interface SkippedWalletLot {
  lotId: string;
  lotIndex: number;
  reason: string;
  message: string;
}

export interface WalletBasisPreviewData {
  method: WalletLotMethod;
  excludesSpouse: boolean;
  rows: LotDiffRow[];
  basisAddedCents: number;
  shortfallCount: number;
  assignments: WalletBasisAssignment[];
  shortfalls: WalletShortfall[];
  mismatchHint?: string;
  skippedLots?: SkippedWalletLot[];
  lots: CapitalLot[];
}

const WALLET_MISMATCH_HINT =
  "Found acquisition(s) for the same asset under a different broker/wallet name; wallet-basis matching partitions by broker/wallet. Align acquisition.broker or check lot.broker (and accountId) without exposing account numbers.";

function hasCrossWalletAssetMatch(
  shortfalls: readonly WalletShortfall[],
  capitalLots: readonly CapitalLot[],
  acquisitions: readonly CapitalAcquisition[],
): boolean {
  const unmatched = shortfalls.filter((entry) => entry.missingBasisAcquisitionId === undefined);
  if (unmatched.length === 0 || acquisitions.length === 0) return false;
  const acqsByAsset = new Map<string, Array<{ wallet: string; acquiredDay: number }>>();
  for (const acq of acquisitions) {
    const units = shareUnits(acq.quantity);
    const acquiredDay = dayNumber(acq.dateAcquired);
    if (units === undefined || units <= 0 || acquiredDay === undefined) continue;
    const assetKey = (acq.symbol?.trim() || acq.cusip?.trim() || acq.description.trim()).toUpperCase();
    if (!assetKey) continue;
    const wallet = walletKey(acq.broker, acq.accountId);
    const existing = acqsByAsset.get(assetKey);
    if (existing) existing.push({ wallet, acquiredDay });
    else acqsByAsset.set(assetKey, [{ wallet, acquiredDay }]);
  }
  return unmatched.some((entry) => {
    const soldDay = dayNumber(capitalLots[entry.lotIndex]?.dateSold);
    if (soldDay === undefined) return false;
    const candidates = acqsByAsset.get(entry.assetKey);
    if (!candidates) return false;
    return candidates.some((candidate) => candidate.wallet !== entry.wallet && candidate.acquiredDay <= soldDay);
  });
}

export interface EquityCompReturnReconciliation {
  excludesSpouse: boolean;
  reconciliation: EquityCompReconciliation;
  totalDoubleTaxedCents: number;
}

export function excludesSpouseForInput(
  input: Pick<TaxReturnInputDraft, "taxYear" | "filingStatus" | "qualifyingSurvivingSpouse">,
): boolean {
  const year = TaxYearSchema.safeParse(input.taxYear);
  if (!year.success) return false;
  return !taxParamsFor(year.data, input.filingStatus ?? "mfj", input.qualifyingSurvivingSpouse === true).includesSpouseWages;
}

export function filterEquityReconciliation(
  result: EquityCompReconciliation,
  capitalLots: readonly CapitalLot[],
  spouseOut: boolean,
  factIds?: ReadonlySet<string>,
): EquityCompReconciliation {
  const fixes = result.fixes.filter(
    (entry) => !(spouseOut && capitalLots[entry.lotIndex]?.owner === "spouse") && (!factIds || factIds.has(entry.factId)),
  );
  const totalAdjustmentChangeCents = sumSafeCents(
    fixes.map((entry) => sumSafeCents([entry.neededAdjustmentCents, -entry.currentAdjustmentCents])),
  );
  return { ...result, fixes, totalAdjustmentChangeCents };
}

export function reconcileEquityCompForReturn(
  input: Pick<TaxReturnInput, "taxYear" | "filingStatus" | "qualifyingSurvivingSpouse" | "capitalLots" | "equityCompFacts" | "w2s">,
  factIds?: ReadonlySet<string>,
): EquityCompReturnReconciliation {
  const spouseOut = excludesSpouseForInput(input);
  const w2s = spouseOut ? input.w2s.filter((w2) => w2.owner !== "spouse") : input.w2s;
  const raw = reconcileEquityComp({ capitalLots: input.capitalLots, equityCompFacts: input.equityCompFacts, w2s }, spouseOut);
  const reconciliation = filterEquityReconciliation(raw, input.capitalLots, spouseOut, factIds);
  const totalDoubleTaxedCents = sumSafeCents(reconciliation.fixes.map((entry) => entry.doubleTaxedCents));
  return { excludesSpouse: spouseOut, reconciliation, totalDoubleTaxedCents };
}

export function applyEquityCompFixesForReturn<
  T extends Pick<TaxReturnInput, "taxYear" | "filingStatus" | "qualifyingSurvivingSpouse" | "capitalLots" | "equityCompFacts" | "w2s">,
>(
  input: T,
  factIds?: ReadonlySet<string>,
): { input: T; applied: EquityLotReconciliation[]; reconciliation: EquityCompReturnReconciliation } {
  const reconciliation = reconcileEquityCompForReturn(input, factIds);
  const fixes = reconciliation.reconciliation.fixes;
  if (fixes.length === 0) return { input, applied: [], reconciliation };
  const capitalLots = [...input.capitalLots];
  for (const entry of fixes) {
    const lot = capitalLots[entry.lotIndex];
    if (lot) capitalLots[entry.lotIndex] = fixedEquityLot(lot, entry);
  }
  return { input: { ...input, capitalLots }, applied: fixes, reconciliation };
}

function walletDiffRow(before: CapitalLot | undefined, after: CapitalLot, lotIndex: number, sourceId: string): LotDiffRow {
  return {
    rowId: after.id,
    lotIndex,
    sourceId,
    kind: before ? "changed" : "added",
    description: after.description,
    wallet: [after.broker, after.accountId].filter((part) => part?.trim()).join(" "),
    ...(after.quantity !== undefined ? { quantity: after.quantity } : {}),
    proceedsCents: after.proceedsCents,
    basisBeforeCents: before?.costBasisCents ?? 0,
    basisAfterCents: after.costBasisCents,
    ...(before?.dateAcquired !== undefined ? { dateAcquiredBefore: before.dateAcquired } : {}),
    ...(after.dateAcquired !== undefined ? { dateAcquiredAfter: after.dateAcquired } : {}),
    termBefore: before?.term ?? after.term,
    termAfter: after.term,
  };
}

export function buildWalletBasisDiffRows(beforeLots: readonly CapitalLot[], result: WalletBasisResult): LotDiffRow[] {
  const sourceOf = new Map([...result.assignments, ...result.shortfalls].map((row) => [row.rowId, row.disposalId]));
  return result.lots.flatMap((lot, index) => {
    const before = beforeLots[index];
    if (before === lot) return [];
    return [walletDiffRow(before, lot, index, sourceOf.get(lot.id) ?? lot.id)];
  });
}

function formatActionList(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
}

function collectSkippedWalletLots(
  beforeLots: readonly CapitalLot[],
  afterLots: readonly CapitalLot[],
  spouseOut: boolean,
): SkippedWalletLot[] {
  const skipped: SkippedWalletLot[] = [];
  beforeLots.forEach((lot, lotIndex) => {
    if (lot.source !== "crypto") return;
    if (spouseOut && lot.owner === "spouse") return;
    if (afterLots[lotIndex] !== lot) return;
    if (lot.proceedsCents <= 0 || lot.costBasisCents !== 0 || lot.basisAcquisitionId !== undefined) return;
    const reasons: string[] = [];
    const actions: string[] = [];
    if (!lot.symbol?.trim()) {
      reasons.push("missing_symbol");
      actions.push("capitalLots[].symbol");
    }
    if (shareUnits(lot.quantity) === undefined) {
      reasons.push("missing_quantity");
      actions.push("capitalLots[].quantity");
    }
    if (lot.covered) {
      reasons.push("covered");
      actions.push("covered: false");
    }
    const unreported = lot.reportedOn1099B === false;
    if (unreported) reasons.push("unreported_on_1099");
    if (dayNumber(lot.dateSold) === undefined) {
      reasons.push("missing_date_sold");
      actions.push("capitalLots[].dateSold");
    }
    if (reasons.length === 0) return;
    const messageParts: string[] = [];
    if (actions.length > 0) messageParts.push(`Set ${formatActionList(actions)} to match against capitalAcquisitions.`);
    if (unreported) {
      messageParts.push(
        "Only set reportedOn1099B: true if the broker reported proceeds to the IRS on Form 1099-DA (Box H/K); for unreported sales (Box I/L), patch costBasisCents and dateAcquired directly via taxharness_workspace_patch.",
      );
    }
    skipped.push({ lotId: lot.id, lotIndex, reason: reasons.join(","), message: messageParts.join(" ") });
  });
  return skipped;
}

export function previewWalletBasisForReturn(
  capitalLots: readonly CapitalLot[],
  capitalAcquisitions: readonly CapitalAcquisition[],
  options: WalletLotOptions & { excludesSpouse?: boolean } = {},
): WalletBasisPreviewData {
  const method: WalletLotMethod = options.method ?? "fifo";
  const spouseOut = options.excludesSpouse === true;
  const aligned = alignWalletAccounts(capitalLots, capitalAcquisitions);
  let mergedResult: WalletBasisResult;
  if (!spouseOut) {
    mergedResult = assignWalletBasis(aligned.lots, aligned.acquisitions, { method, specificIds: options.specificIds });
  } else {
    const activeIndices: number[] = [];
    const activeLots: CapitalLot[] = [];
    aligned.lots.forEach((lot, index) => {
      if (lot.owner !== "spouse") {
        activeIndices.push(index);
        activeLots.push(lot);
      }
    });
    const activeResult = assignWalletBasis(activeLots, aligned.acquisitions, { method, specificIds: options.specificIds });
    const reassembled = [...aligned.lots];
    activeIndices.forEach((origIndex, activeIndex) => {
      const updated = activeResult.lots[activeIndex];
      if (updated !== undefined) reassembled[origIndex] = updated;
    });
    const appended = activeResult.lots.slice(activeLots.length);
    const shortfalls = activeResult.shortfalls.map((row) => ({ ...row, lotIndex: expectDefined(activeIndices[row.lotIndex]) }));
    mergedResult = { ...activeResult, shortfalls, lots: [...reassembled, ...appended] };
  }
  const mismatchHint = hasCrossWalletAssetMatch(mergedResult.shortfalls, aligned.lots, aligned.acquisitions)
    ? WALLET_MISMATCH_HINT
    : undefined;
  mergedResult = restoreWalletAccounts(mergedResult, capitalLots, aligned.lots);
  const rows = buildWalletBasisDiffRows(capitalLots, mergedResult);
  const skippedLots = collectSkippedWalletLots(capitalLots, mergedResult.lots, spouseOut);
  return {
    method,
    excludesSpouse: spouseOut,
    rows,
    basisAddedCents: sumSafeCents(mergedResult.assignments.map((row) => row.costBasisCents)),
    shortfallCount: mergedResult.shortfalls.length,
    assignments: mergedResult.assignments,
    shortfalls: mergedResult.shortfalls,
    ...(mismatchHint !== undefined ? { mismatchHint } : {}),
    skippedLots,
    lots: mergedResult.lots,
  };
}

export function inspectWashSaleChains(
  capitalLots: readonly CapitalLot[],
  capitalAcquisitions: readonly CapitalAcquisition[],
  excludesSpouse = false,
): WashSaleChainResult {
  const context = buildCapitalLotContext(capitalLots, capitalAcquisitions);
  const chain = applyWashSaleChainsWithContext(context);
  if (!excludesSpouse) return chain;
  return withoutLossLots(chain, new Set(context.rawLots.filter((lot) => lot.owner === "spouse").map((lot) => lot.id)));
}

function submittedRows(own: readonly { id: string }[], submitted: readonly { id: string }[]) {
  const rows = new Map(Array.from(zip(own, submitted), ([{ id }, entered], index) => [id, { id: entered.id, index }]));
  return (ownId: string) => expectDefined(rows.get(ownId));
}

export function inspectWashSaleRows(
  capitalLots: readonly CapitalLot[],
  capitalAcquisitions: readonly CapitalAcquisition[],
  excludesSpouse: boolean,
  rolloverInput?: Pick<TaxReturnInput, "carryoverLedger" | "taxYear">,
) {
  const given = buildCapitalLotContext(capitalLots, capitalAcquisitions);
  const rolled = rolloverInput
    ? withWashSaleChains({ ...rolloverInput, capitalLots: [...capitalLots], capitalAcquisitions: [...capitalAcquisitions] }, given)
    : undefined;
  const effective = rolled?.context ?? given;
  const rawChain = rolled ? rolled.chain : applyWashSaleChainsWithContext(given);
  const chain = excludesSpouse
    ? withoutLossLots(rawChain, new Set(effective.rawLots.filter((lot) => lot.owner === "spouse").map((lot) => lot.id)))
    : rawChain;
  const saleMap = new Map(Array.from(zip(given.rawLots, capitalLots), ([{ id }, entered], index) => [id, { id: entered.id, index }]));
  const sale = (ownId: string) => expectDefined(saleMap.get(ownId) ?? saleMap.get(ownId.replace(/#rollover-\d+$/, "")));
  const purchase = submittedRows(effective.rawAcquisitions, capitalAcquisitions);
  const links = chain.links.map((link) => {
    const loss = sale(link.lossLotId);
    const replacement = link.replacementSource === "lot" ? sale(link.replacementId) : purchase(link.replacementId);
    return { ...link, lossLotId: loss.id, lossLotIndex: loss.index, replacementId: replacement.id, replacementIndex: replacement.index };
  });
  const deferred = chain.deferred.map(({ submittedAcquisitionId: _submitted, ...entry }) => {
    const loss = sale(entry.lossLotId);
    const bought = purchase(entry.acquisitionId);
    return { ...entry, acquisitionId: bought.id, acquisitionIndex: bought.index, lossLotId: loss.id, lossLotIndex: loss.index };
  });
  const rollover = chain.rollover
    ? {
        ...chain.rollover,
        applied: chain.rollover.applied.map((entry) => ({ ...entry, lotId: sale(entry.lotId).id })),
        held: chain.rollover.held.map((entry) => ({ ...entry, lotId: entry.lotId ? sale(entry.lotId).id : "" })),
      }
    : undefined;
  return { ...chain, links, deferred, ...(rollover ? { rollover } : {}) };
}

export function groupWashSaleLinksBySecurity<T extends WashSaleChainLink>(links: readonly T[]): Array<[string, T[]]> {
  const groups = new Map<string, T[]>();
  for (const link of links) groups.set(link.securityKey, [...(groups.get(link.securityKey) ?? []), link]);
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, rows]) => [
      key,
      [...rows].sort((x, y) => x.lossSoldDate.localeCompare(y.lossSoldDate) || x.lossLotId.localeCompare(y.lossLotId)),
    ]);
}
