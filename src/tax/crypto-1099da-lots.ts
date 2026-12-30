import { withOwnIds } from "./capital-lot-context.js";
import { withholdingOnFirstPiece } from "./core/capital-lot-withholding.js";
import { sumSafeCents } from "./core/money.js";
import type { CapitalAcquisition, CapitalLot } from "./core/schemas.js";
import { zip } from "./core/zip.js";
import { form1099DAAssetKey } from "./form-1099-da-reconcile.js";
import { isBrokerReportedLot } from "./form-8949-boxes.js";
import { dayNumber, inferHoldingPeriod } from "./holding-period.js";
import { SHARE_SCALE, shareUnits } from "./wash-sale-ledger.js";

export type WalletLotMethod = "fifo" | "hifo";

export interface WalletLotOptions {
  method?: WalletLotMethod;
  specificIds?: Readonly<Record<string, readonly string[]>>;
}

export interface WalletBasisAssignment {
  disposalId: string;
  rowId: string;
  acquisitionId: string;
  wallet: string;
  assetKey: string;
  microUnits: number;
  costBasisCents: number;
  proceedsCents: number;
  acquiredDate: string;
}

export interface WalletShortfall {
  disposalId: string;
  lotIndex: number;
  rowId: string;
  wallet: string;
  assetKey: string;
  microUnits: number;
  proceedsCents: number;
  missingBasisAcquisitionId?: string;
}

interface WalletInventoryRemaining {
  acquisitionId: string;
  wallet: string;
  assetKey: string;
  microUnits: number;
  costBasisCents?: number;
}

export interface WalletBasisResult {
  lots: CapitalLot[];
  assignments: WalletBasisAssignment[];
  shortfalls: WalletShortfall[];
  remaining: WalletInventoryRemaining[];
}

interface InventoryLot {
  acquisition: CapitalAcquisition;
  submittedId: string;
  wallet: string;
  assetKey: string;
  acquiredDay: number;
  units: number;
  costCents: number | undefined;
  takenUnits: number;
  takenCents: number;
}

interface Disposal {
  lot: CapitalLot;
  index: number;
  wallet: string;
  assetKey: string;
  soldDay: number;
  units: number;
}

interface Chunk {
  inventory: InventoryLot | undefined;
  units: number;
  costCents: number;
  missing?: InventoryLot;
}

const SPLIT_FIELDS = [
  "adjustmentCents",
  "washSaleDisallowedCents",
  "esppOrdinaryIncomeCents",
  "washBasisAdjustmentCents",
  "basisReductionCents",
] as const;

function normalizeWalletBroker(broker: string): string {
  return broker
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\b(?:incorporated|inc|corporation|corp|company|co|limited|ltd|llc|llp|plc)\b/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

export function walletKey(broker: string, accountId: string | undefined): string {
  return `${normalizeWalletBroker(broker)}\0${accountId?.trim().toLowerCase() ?? ""}`;
}

export function isMissingBasisDisposal(lot: CapitalLot): boolean {
  return (
    lot.source === "crypto" &&
    isBrokerReportedLot(lot) &&
    lot.proceedsCents > 0 &&
    lot.costBasisCents === 0 &&
    !lot.covered &&
    lot.basisAcquisitionId === undefined
  );
}

function proRata(totalCents: number, partUnits: number, wholeUnits: number): number {
  if (partUnits === wholeUnits) return totalCents;
  if (totalCents < 0) return -proRata(-totalCents, partUnits, wholeUnits);
  const numerator = BigInt(totalCents) * BigInt(partUnits) * 2n + BigInt(wholeUnits);
  return Number(numerator / (BigInt(wholeUnits) * 2n));
}

function amountSplitter(lot: CapitalLot, whole: number): (upTo: number) => Partial<CapitalLot> {
  const done = new Map<(typeof SPLIT_FIELDS)[number], number>();
  return (upTo) =>
    Object.fromEntries(
      SPLIT_FIELDS.flatMap((field) => {
        const totalCents = lot[field];
        if (totalCents === undefined) return [];
        const next = proRata(totalCents, upTo, whole);
        const share = sumSafeCents([next, -(done.get(field) ?? 0)]);
        done.set(field, next);
        return [[field, share]];
      }),
    );
}

function take(inventory: InventoryLot, units: number): number {
  const before = inventory.takenCents;
  inventory.takenUnits += units;
  if (inventory.costCents === undefined) return 0;
  inventory.takenCents = proRata(inventory.costCents, inventory.takenUnits, inventory.units);
  return sumSafeCents([inventory.takenCents, -before]);
}

function unitCostCompare(a: InventoryLot, b: InventoryLot): number {
  if (a.costCents === undefined || b.costCents === undefined) {
    if (a.costCents !== b.costCents) return a.costCents === undefined ? 1 : -1;
    return fifoCompare(a, b);
  }
  const left = BigInt(a.costCents) * BigInt(b.units);
  const right = BigInt(b.costCents) * BigInt(a.units);
  if (left !== right) return left > right ? -1 : 1;
  return a.acquiredDay - b.acquiredDay || a.acquisition.id.localeCompare(b.acquisition.id);
}

function fifoCompare(a: InventoryLot, b: InventoryLot): number {
  return a.acquiredDay - b.acquiredDay || a.acquisition.id.localeCompare(b.acquisition.id);
}

function inventoryFor(acquisitions: readonly CapitalAcquisition[]): Map<string, InventoryLot[]> {
  const groups = new Map<string, InventoryLot[]>();
  for (const [acquisition, { id: submittedId }] of zip(withOwnIds(acquisitions), acquisitions)) {
    const units = shareUnits(acquisition.quantity);
    const acquiredDay = dayNumber(acquisition.dateAcquired);
    if (units === undefined || acquiredDay === undefined) continue;
    const wallet = walletKey(acquisition.broker, acquisition.accountId);
    const assetKey = (acquisition.symbol?.trim() || acquisition.cusip?.trim() || acquisition.description.trim()).toUpperCase();
    const entry: InventoryLot = {
      acquisition,
      submittedId,
      wallet,
      assetKey,
      acquiredDay,
      units,
      costCents: acquisition.costBasisCents,
      takenUnits: 0,
      takenCents: 0,
    };
    const key = `${wallet}\0\0${assetKey}`;
    const group = groups.get(key);
    if (group) group.push(entry);
    else groups.set(key, [entry]);
  }
  return groups;
}

function disposalsFor(lots: readonly CapitalLot[]): Disposal[] {
  const disposals: Disposal[] = [];
  lots.forEach((lot, index) => {
    const units = shareUnits(lot.quantity);
    const soldDay = dayNumber(lot.dateSold);
    if (!isMissingBasisDisposal(lot) || units === undefined || soldDay === undefined) return;
    disposals.push({ lot, index, wallet: walletKey(lot.broker, lot.accountId), assetKey: form1099DAAssetKey(lot), soldDay, units });
  });
  return disposals.sort((a, b) => a.soldDay - b.soldDay || a.lot.id.localeCompare(b.lot.id));
}

function purchasesBehind(lot: CapitalLot, acquiredDay: number, pool: readonly InventoryLot[]): InventoryLot[] {
  const sameDay = pool.filter((entry) => entry.acquiredDay === acquiredDay);
  const named = lot.basisAcquisitionId;
  if (!named) return sameDay;
  const exact = (entry: InventoryLot): boolean => entry.acquisition.id === named;
  const shared = sameDay.filter((entry) => entry.submittedId === named || entry.submittedId === named.replace(/#\d+$/, ""));
  return [sameDay.filter(exact), shared, pool.filter(exact)].find((found) => found.length > 0) ?? [];
}

function consumeIdentified(lots: readonly CapitalLot[], groups: Map<string, InventoryLot[]>): void {
  const identified = lots
    .map((lot) => ({ lot, units: shareUnits(lot.quantity), acquiredDay: dayNumber(lot.dateAcquired) }))
    .filter((entry) => entry.lot.source === "crypto" && !isMissingBasisDisposal(entry.lot))
    .sort((a, b) => (a.lot.dateSold ?? "").localeCompare(b.lot.dateSold ?? "") || a.lot.id.localeCompare(b.lot.id));
  const exactFirst = [...identified].sort((a, b) => Number(!a.lot.basisAcquisitionId) - Number(!b.lot.basisAcquisitionId));
  for (const { lot, units, acquiredDay } of exactFirst) {
    if (units === undefined || acquiredDay === undefined) continue;
    const pool = groups.get(`${walletKey(lot.broker, lot.accountId)}\0\0${form1099DAAssetKey(lot)}`) ?? [];
    let needed = units;
    for (const inventory of purchasesBehind(lot, acquiredDay, pool).sort(fifoCompare)) {
      if (needed === 0) break;
      const taken = Math.min(needed, inventory.units - inventory.takenUnits);
      if (taken <= 0) continue;
      take(inventory, taken);
      needed -= taken;
    }
  }
}

function candidatesFor(disposal: Disposal, pool: readonly InventoryLot[], options: WalletLotOptions): InventoryLot[] {
  const open = pool.filter((entry) => entry.acquiredDay <= disposal.soldDay && entry.takenUnits < entry.units);
  const ids = options.specificIds ?? {};
  const own = (key: string) => (Object.hasOwn(ids, key) ? ids[key] : undefined);
  const specific = own(disposal.lot.id) ?? own(disposal.lot.id.replace(/(#lot-\d+)+$/, ""));
  if (specific) {
    return specific.flatMap((id) => open.filter((candidate) => candidate.acquisition.id === id || candidate.submittedId === id));
  }
  return [...open].sort(options.method === "hifo" ? unitCostCompare : fifoCompare);
}

function chunksFor(disposal: Disposal, pool: readonly InventoryLot[], options: WalletLotOptions): Chunk[] {
  const chunks: Chunk[] = [];
  let needed = disposal.units;
  for (const inventory of candidatesFor(disposal, pool, options)) {
    if (needed === 0) break;
    const units = Math.min(needed, inventory.units - inventory.takenUnits);
    if (units <= 0) continue;
    const costCents = take(inventory, units);
    chunks.push(
      inventory.costCents === undefined
        ? { inventory: undefined, units, costCents: 0, missing: inventory }
        : { inventory, units, costCents },
    );
    needed -= units;
  }
  const last = chunks.at(-1);
  if (needed > 0 && last?.inventory && needed * 2 <= chunks.length + 1) last.units += needed;
  else if (needed > 0) chunks.push({ inventory: undefined, units: needed, costCents: 0 });
  return chunks;
}

function quantityFor(units: number, whole: number, lot: CapitalLot): number | undefined {
  return units === whole ? lot.quantity : units / SHARE_SCALE;
}

function pieceLot(
  lot: CapitalLot,
  id: string,
  chunk: Chunk,
  proceedsCents: number,
  whole: number,
  amounts: Partial<CapitalLot>,
): CapitalLot {
  const quantity = quantityFor(chunk.units, whole, lot);
  const base: CapitalLot = { ...lot, ...amounts, id, proceedsCents, ...(quantity !== undefined ? { quantity } : {}) };
  if (!chunk.inventory) return base;
  const acquired = chunk.inventory.acquisition.dateAcquired;
  const term = lot.dateSold ? inferHoldingPeriod(acquired, lot.dateSold) : undefined;
  return {
    ...base,
    costBasisCents: chunk.costCents,
    dateAcquired: acquired,
    term: term ?? lot.term,
    basisAcquisitionId: chunk.inventory.acquisition.id,
  };
}

export function assignWalletBasis(
  lots: readonly CapitalLot[],
  acquisitions: readonly CapitalAcquisition[],
  options: WalletLotOptions = {},
): WalletBasisResult {
  const groups = inventoryFor(acquisitions);
  consumeIdentified(lots, groups);
  const output: CapitalLot[] = [...lots];
  const appended: CapitalLot[] = [];
  const assignments: WalletBasisAssignment[] = [];
  const shortfalls: WalletShortfall[] = [];
  const usedIds = new Set(lots.map((lot) => lot.id));
  for (const disposal of disposalsFor(lots)) {
    const pool = groups.get(`${disposal.wallet}\0\0${disposal.assetKey}`) ?? [];
    const chunks = chunksFor(disposal, pool, options);
    const unmatched = chunks.every((chunk) => chunk.inventory === undefined);
    let cumulativeUnits = 0;
    let cumulativeProceeds = 0;
    const splitAmounts = amountSplitter(disposal.lot, disposal.units);
    let suffix = 1;
    chunks.forEach((chunk, position) => {
      cumulativeUnits += chunk.units;
      const nextProceeds = proRata(disposal.lot.proceedsCents, cumulativeUnits, disposal.units);
      const proceedsCents = sumSafeCents([nextProceeds, -cumulativeProceeds]);
      cumulativeProceeds = nextProceeds;
      let rowId = disposal.lot.id;
      if (position > 0 && !unmatched) {
        do {
          suffix += 1;
          rowId = `${disposal.lot.id}#lot-${suffix}`;
        } while (usedIds.has(rowId));
        usedIds.add(rowId);
      }
      const amounts = splitAmounts(cumulativeUnits);
      if (!unmatched) {
        const row = pieceLot(withholdingOnFirstPiece(disposal.lot, position), rowId, chunk, proceedsCents, disposal.units, amounts);
        if (position === 0) output[disposal.index] = row;
        else appended.push(row);
      }
      if (chunk.inventory) {
        assignments.push({
          disposalId: disposal.lot.id,
          rowId,
          acquisitionId: chunk.inventory.acquisition.id,
          wallet: disposal.wallet,
          assetKey: disposal.assetKey,
          microUnits: chunk.units,
          costBasisCents: chunk.costCents,
          proceedsCents,
          acquiredDate: chunk.inventory.acquisition.dateAcquired,
        });
      } else {
        shortfalls.push({
          disposalId: disposal.lot.id,
          lotIndex: disposal.index,
          rowId,
          wallet: disposal.wallet,
          assetKey: disposal.assetKey,
          microUnits: chunk.units,
          proceedsCents,
          ...(chunk.missing ? { missingBasisAcquisitionId: chunk.missing.acquisition.id } : {}),
        });
      }
    });
  }
  const remaining = [...groups.values()]
    .flat()
    .map((entry) => ({
      acquisitionId: entry.acquisition.id,
      wallet: entry.wallet,
      assetKey: entry.assetKey,
      microUnits: entry.units - entry.takenUnits,
      ...(entry.costCents !== undefined ? { costBasisCents: sumSafeCents([entry.costCents, -entry.takenCents]) } : {}),
    }));
  return { lots: [...output, ...appended], assignments, shortfalls, remaining };
}
