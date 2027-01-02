import { form8949AdjustmentCents, form8949GainLossCents } from "./core/capital-adjustments.js";
import { expectDefined, rateToRational, roundRationalHalfUpToCents, sumSafeCents } from "./core/money.js";
import type { CapitalAcquisition, CapitalLot } from "./core/schemas.js";
import { dayNumber } from "./holding-period.js";

export const SHARE_SCALE = 1_000_000;
export const WASH_SALE_WINDOW_DAYS = 30;
const WINDOW_DAYS = WASH_SALE_WINDOW_DAYS;
const WHOLE_LOT_UNITS = 1;
const IRA_ACCOUNT = /\b(ira|roth)\b/i;

export function isIraAccountType(accountType: string | undefined): boolean {
  return IRA_ACCOUNT.test(accountType ?? "");
}

export interface CrossAccountWashSaleMatch {
  securityKey: string;
  lossLotId: string;
  replacementLotId: string;
  replacementSource: "lot" | "acquisition";
  lossSoldDate: string;
  replacementAcquiredDate: string;
  matchedMicroShares: number | undefined;
  disallowedLossCents: number;
  basisAdjustmentCents: number;
  permanentDisallowance: boolean;
  quantityEstimated: boolean;
}

interface CrossAccountWashSaleAnalysis {
  matches: CrossAccountWashSaleMatch[];
  totalEstimatedDisallowedCents: number;
  permanentDisallowanceCents: number;
}

interface LossEntry {
  lot: CapitalLot;
  soldDay: number;
  lossCents: number;
  units: number | undefined;
}

interface ReplacementEntry {
  id: string;
  source: "lot" | "acquisition";
  accountId: string | undefined;
  broker: string;
  accountType: string | undefined;
  acquiredDay: number;
  soldDay: number | undefined;
  dateAcquired: string;
  units: number | undefined;
}

export function washSaleSecurityKey(lot: Pick<CapitalLot, "cusip" | "symbol" | "description">): string {
  return (lot.cusip ?? lot.symbol ?? lot.description).trim().toUpperCase();
}

const MAX_INTEGER_QUANTITY = Math.floor(Number.MAX_SAFE_INTEGER / SHARE_SCALE);
const MAX_FAST_SCALED_QUANTITY = 1e11;

interface ParsedLedgerLot {
  readonly lot: CapitalLot;
  readonly acquiredDay: number | undefined;
  readonly soldDay: number | undefined;
  readonly units: number | undefined;
  readonly ledgerAccountKey: string | undefined;
  readonly isIra: boolean;
}

interface ParsedLedgerAcquisition {
  readonly acquisition: CapitalAcquisition;
  readonly acquiredDay: number | undefined;
  readonly units: number | undefined;
  readonly ledgerAccountKey: string | undefined;
  readonly isIra: boolean;
}

export function shareUnits(quantity: number | undefined): number | undefined {
  if (quantity === undefined || !Number.isFinite(quantity) || quantity <= 0) return undefined;
  if (Number.isInteger(quantity)) {
    return quantity <= MAX_INTEGER_QUANTITY ? quantity * SHARE_SCALE : undefined;
  }
  const scaled = quantity * SHARE_SCALE;
  if (scaled < MAX_FAST_SCALED_QUANTITY) {
    const floor = Math.floor(scaled);
    const frac = scaled - floor;
    if (Math.abs(frac - 0.5) > 1e-3) {
      const units = frac > 0.5 ? floor + 1 : floor;
      return units > 0 ? units : undefined;
    }
  }
  const quantityRate = rateToRational(quantity);
  const scaledNum = quantityRate.num * BigInt(SHARE_SCALE);
  const maxRoundingNum = quantityRate.den * (2n * BigInt(Number.MAX_SAFE_INTEGER) + 1n);
  if (2n * scaledNum >= maxRoundingNum) return undefined;
  const units = roundRationalHalfUpToCents(scaledNum, quantityRate.den);
  return Number.isSafeInteger(units) && units > 0 ? units : undefined;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function lossEntry(lot: CapitalLot): LossEntry[] {
  if (lot.isMarkToMarket === true) return [];
  const soldDay = dayNumber(lot.dateSold);
  if (soldDay === undefined || lot.washSaleDisallowedCents !== 0 || lot.adjustmentCode?.includes("W")) return [];
  const economic = form8949GainLossCents(lot.proceedsCents, lot.costBasisCents, form8949AdjustmentCents(lot));
  return economic < 0 ? [{ lot, soldDay, lossCents: -economic, units: shareUnits(lot.quantity) }] : [];
}

function lotReplacement(lot: CapitalLot): ReplacementEntry[] {
  if (lot.isMarkToMarket === true) return [];
  const acquiredDay = dayNumber(lot.dateAcquired);
  return acquiredDay === undefined
    ? []
    : [
        {
          id: lot.id,
          source: "lot",
          accountId: lot.accountId,
          broker: lot.broker,
          accountType: lot.accountType,
          acquiredDay,
          soldDay: dayNumber(lot.dateSold),
          dateAcquired: lot.dateAcquired ?? "",
          units: shareUnits(lot.quantity),
        },
      ];
}

function acquisitionReplacement(acquisition: CapitalAcquisition): ReplacementEntry[] {
  const acquiredDay = dayNumber(acquisition.dateAcquired);
  return acquiredDay === undefined
    ? []
    : [
        {
          id: acquisition.id,
          source: "acquisition",
          accountId: acquisition.accountId,
          broker: acquisition.broker,
          accountType: acquisition.accountType,
          acquiredDay,
          soldDay: undefined,
          dateAcquired: acquisition.dateAcquired,
          units: shareUnits(acquisition.quantity),
        },
      ];
}

function compareLoss(a: LossEntry, b: LossEntry): number {
  return a.soldDay - b.soldDay || compareText(a.lot.dateAcquired ?? "", b.lot.dateAcquired ?? "") || compareText(a.lot.id, b.lot.id);
}

function compareReplacement(a: ReplacementEntry, b: ReplacementEntry): number {
  return a.acquiredDay - b.acquiredDay || compareText(a.id, b.id);
}

function sameAccount(lot: CapitalLot, replacement: ReplacementEntry): boolean {
  return Boolean(lot.accountId && replacement.accountId && lot.accountId === replacement.accountId && lot.broker === replacement.broker);
}

function proRataCents(lossCents: number, matchedUnits: number, lossUnits: number): number {
  const loss = BigInt(lossCents);
  const total = BigInt(lossUnits);
  return Number((loss * BigInt(matchedUnits) + total / 2n) / total);
}

function blockedUnits(incoming: Map<string, Map<string, number>>, loss: string, replacement: string): number {
  let blocked = 0;
  for (const [source, units] of incoming.get(loss) ?? []) {
    const ancestors = new Set([source]);
    for (const ancestor of ancestors) {
      if (ancestor === replacement) {
        blocked += units;
        break;
      }
      for (const parent of incoming.get(ancestor)?.keys() ?? []) ancestors.add(parent);
    }
  }
  return blocked;
}

type WorkStats = { candidateSteps: number };
type Match = CrossAccountWashSaleMatch;

function matchEntries(key: string, losses: LossEntry[], replacements: ReplacementEntry[], work?: WorkStats): Match[] {
  if (losses.length === 0 || replacements.length === 0) return [];
  losses.sort(compareLoss);
  replacements.sort(compareReplacement);
  const capacity = replacements.map((rep) => rep.units ?? WHOLE_LOT_UNITS);
  const acctKeys = replacements.map((rep) => (rep.broker && rep.accountId ? `${rep.broker}\0${rep.accountId}` : ""));
  const nextDiffAcct = new Int32Array(replacements.length);
  for (let i = replacements.length - 1; i >= 0; i--) {
    nextDiffAcct[i] = acctKeys[i + 1] === acctKeys[i] ? expectDefined(nextDiffAcct[i + 1]) : i + 1;
  }
  const nextLive = new Int32Array(replacements.length + 1);
  for (let i = 0; i <= replacements.length; i++) nextLive[i] = i;
  const findLive = (start: number): number => {
    let cur = start;
    while (cur < replacements.length && nextLive[cur] !== cur) cur = nextLive[cur] ?? cur;
    let ptr = start;
    while (ptr < cur) {
      const next = nextLive[ptr] ?? ptr;
      nextLive[ptr] = cur;
      ptr = next;
    }
    return cur;
  };
  const findNextDiffAcct = (start: number): number => {
    const len = replacements.length;
    const acct = acctKeys[start] ?? "";
    if (acct === "") return findLive(start + 1);
    let cur = findLive(expectDefined(nextDiffAcct[start]));
    if (cur >= len || acctKeys[cur] !== acct) {
      nextDiffAcct[start] = cur;
      return cur;
    }
    const visited = [start];
    while (cur < len && acctKeys[cur] === acct) {
      visited.push(cur);
      cur = findLive(expectDefined(nextDiffAcct[cur]));
    }
    for (const idx of visited) nextDiffAcct[idx] = cur;
    return cur;
  };
  const matches: CrossAccountWashSaleMatch[] = [];
  const incoming = new Map<string, Map<string, number>>();
  let windowStart = 0;
  for (const loss of losses) {
    const minDay = loss.soldDay - WINDOW_DAYS;
    const maxDay = loss.soldDay + WINDOW_DAYS;
    while (windowStart < replacements.length) {
      windowStart = findLive(windowStart);
      if (windowStart >= replacements.length) break;
      const rep = replacements[windowStart];
      if (rep === undefined) break;
      if (rep.acquiredDay < minDay || expectDefined(capacity[windowStart]) <= 0) {
        nextLive[windowStart] = windowStart + 1;
        windowStart += 1;
      } else {
        break;
      }
    }
    const lossUnits = loss.units ?? WHOLE_LOT_UNITS;
    let remainingUnits = lossUnits;
    let matchedUnitsTotal = 0;
    let allocatedCentsTotal = 0;
    for (let i = findLive(windowStart); i < replacements.length; ) {
      if (work) work.candidateSteps++;
      const rep = replacements[i];
      if (rep === undefined) break;
      if (rep.acquiredDay > maxDay) break;
      const available = expectDefined(capacity[i]);
      if (sameAccount(loss.lot, rep)) {
        i = findNextDiffAcct(i);
        continue;
      }
      if (rep.source === "lot" && rep.id === loss.lot.id) {
        i = findLive(i + 1);
        continue;
      }
      const blocked = rep.source === "lot" ? blockedUnits(incoming, loss.lot.id, rep.id) : 0;
      const eligible = Math.min(remainingUnits, lossUnits - blocked);
      if (eligible <= 0) {
        i = findLive(i + 1);
        continue;
      }
      const exact = loss.units !== undefined && rep.units !== undefined;
      const matchedUnits = exact ? Math.min(eligible, available) : available;
      const leftoverUnits = exact ? remainingUnits - matchedUnits : 0;
      matchedUnitsTotal += matchedUnits;
      const remainingCents = sumSafeCents([loss.lossCents, -allocatedCentsTotal]);
      const disallowed =
        exact && leftoverUnits > 0
          ? Math.min(remainingCents, sumSafeCents([proRataCents(loss.lossCents, matchedUnitsTotal, lossUnits), -allocatedCentsTotal]))
          : remainingCents;
      allocatedCentsTotal = sumSafeCents([allocatedCentsTotal, disallowed]);
      const updatedCapacity = available - matchedUnits;
      capacity[i] = updatedCapacity;
      if (updatedCapacity <= 0) nextLive[i] = i + 1;
      remainingUnits = leftoverUnits;
      const permanent = isIraAccountType(rep.accountType);
      if (rep.source === "lot" && !permanent) {
        const sources = incoming.get(rep.id) ?? new Map<string, number>();
        sources.set(loss.lot.id, exact ? matchedUnits : Number.MAX_SAFE_INTEGER);
        incoming.set(rep.id, sources);
      }
      matches.push({
        securityKey: key,
        lossLotId: loss.lot.id,
        replacementLotId: rep.id,
        replacementSource: rep.source,
        lossSoldDate: loss.lot.dateSold ?? "",
        replacementAcquiredDate: rep.dateAcquired,
        matchedMicroShares: rep.units === undefined ? undefined : matchedUnits,
        disallowedLossCents: disallowed,
        basisAdjustmentCents: permanent ? 0 : disallowed,
        permanentDisallowance: permanent,
        quantityEstimated: !exact,
      });
      if (remainingUnits <= 0) break;
      i = findLive(i + 1);
    }
  }
  return matches;
}

export function matchParsedCrossAccountGroup(
  key: string,
  group: readonly ParsedLedgerLot[],
  acquisitions: readonly ParsedLedgerAcquisition[],
  work?: WorkStats,
): CrossAccountWashSaleMatch[] {
  const losses: LossEntry[] = [];
  const replacements: ReplacementEntry[] = [];
  for (const entry of group) {
    const { lot, soldDay, acquiredDay, units } = entry;
    if (lot.source === "crypto" || lot.isMarkToMarket === true) continue;
    if (soldDay !== undefined && lot.washSaleDisallowedCents === 0 && !lot.adjustmentCode?.includes("W")) {
      const economic = form8949GainLossCents(lot.proceedsCents, lot.costBasisCents, form8949AdjustmentCents(lot));
      if (economic < 0) losses.push({ lot, soldDay, lossCents: -economic, units });
    }
    if (acquiredDay !== undefined) {
      replacements.push({
        id: lot.id,
        source: "lot",
        accountId: lot.accountId,
        broker: lot.broker,
        accountType: lot.accountType,
        acquiredDay,
        soldDay,
        dateAcquired: lot.dateAcquired ?? "",
        units,
      });
    }
  }
  for (const entry of acquisitions) {
    if (entry.acquiredDay === undefined) continue;
    const { acquisition } = entry;
    if (acquisition.source === "crypto") continue;
    replacements.push({
      id: acquisition.id,
      source: "acquisition",
      accountId: acquisition.accountId,
      broker: acquisition.broker,
      accountType: acquisition.accountType,
      acquiredDay: entry.acquiredDay,
      soldDay: undefined,
      dateAcquired: acquisition.dateAcquired,
      units: entry.units,
    });
  }
  return matchEntries(key, losses, replacements, work);
}

function matchGroup(key: string, group: readonly CapitalLot[], acquisitions: readonly CapitalAcquisition[], work?: WorkStats): Match[] {
  const pairs = new Set<string>();
  let singlePair = group.length + acquisitions.length > 0;
  for (const entry of [...group, ...acquisitions]) {
    if (!entry.broker || !entry.accountId) singlePair = false;
    else pairs.add(`${entry.broker}\0${entry.accountId}`);
  }
  if (singlePair && pairs.size === 1) return [];
  const reps = [...group.flatMap(lotReplacement), ...acquisitions.flatMap(acquisitionReplacement)];
  return matchEntries(key, group.flatMap(lossEntry), reps, work);
}

export function analyzeCrossAccountWashSales(
  lots: readonly CapitalLot[],
  acquisitions: readonly CapitalAcquisition[] = [],
  work?: WorkStats,
): CrossAccountWashSaleAnalysis {
  const groups = new Map<string, { lots: CapitalLot[]; acquisitions: CapitalAcquisition[] }>();
  const groupFor = (key: string) => {
    const existing = groups.get(key) ?? { lots: [], acquisitions: [] };
    if (!groups.has(key)) groups.set(key, existing);
    return existing;
  };
  for (const lot of lots) {
    if (lot.source === "crypto" || lot.isMarkToMarket === true) continue;
    groupFor(washSaleSecurityKey(lot)).lots.push(lot);
  }
  for (const acquisition of acquisitions) {
    if (acquisition.source === "crypto") continue;
    groupFor(washSaleSecurityKey(acquisition)).acquisitions.push(acquisition);
  }
  const matches = [...groups.keys()].sort(compareText).flatMap((key) => {
    const g = groups.get(key);
    return g ? matchGroup(key, g.lots, g.acquisitions, work) : [];
  });
  return {
    matches,
    totalEstimatedDisallowedCents: sumSafeCents(matches.map((m) => m.disallowedLossCents)),
    permanentDisallowanceCents: sumSafeCents(matches.filter((m) => m.permanentDisallowance).map((m) => m.disallowedLossCents)),
  };
}
