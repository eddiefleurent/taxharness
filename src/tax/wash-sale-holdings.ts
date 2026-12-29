import type { ParsedCapitalAcquisition, ParsedCapitalLot } from "./capital-lot-context.js";
import { expectDefined, sumSafeCents } from "./core/money.js";
import type { CapitalAcquisition, CapitalLot } from "./core/schemas.js";
import { isIraAccountType, WASH_SALE_WINDOW_DAYS, washSaleSecurityKey } from "./wash-sale-ledger.js";

export interface Piece {
  units: number;
  proceedsCents: number;
  costBasisCents: number;
  esppCents: number;
  reductionCents: number;
  basisAddCents: number;
  washedCents: number;
  acquiredDay: number;
  tacked: boolean;
  longHeld: boolean;
  used: boolean;
  washedBy?: string;
  allocation?: {
    units: number;
    loss: number;
    matches: { target: Piece; holding: Holding; link: import("./wash-sale-chains.js").WashSaleChainLink }[];
  };
}

export interface Holding {
  id: string;
  purchaseId?: string;
  source: "lot" | "acquisition";
  security: string;
  account: string;
  ira: boolean;
  acquiredDay: number;
  soldDay: number | undefined;
  lot: CapitalLot | undefined;
  unused: number;
  pieces: Piece[];
  blocker?: boolean;
  reserves?: number;
}

export function isoDay(day: number): string {
  return new Date(day * 86_400_000).toISOString().slice(0, 10);
}

export function shareOfCents(cents: number, part: number, whole: number): number {
  if (part >= whole) return cents;
  const magnitude = BigInt(Math.abs(cents));
  const share = Number((magnitude * BigInt(part) + BigInt(whole) / 2n) / BigInt(whole));
  return cents < 0 ? -share : share;
}

function identified(entry: { symbol?: string | undefined; cusip?: string | undefined }): boolean {
  return Boolean(entry.cusip?.trim() || entry.symbol?.trim());
}

function chainableLot(lot: CapitalLot): boolean {
  return (
    lot.source !== "crypto" &&
    lot.isMarkToMarket !== true &&
    identified(lot) &&
    lot.washSaleDisallowedCents === 0 &&
    lot.adjustmentCents === undefined &&
    (lot.adjustmentCode === undefined || lot.adjustmentCode === "B") &&
    lot.isQsbs !== true
  );
}

function buildLotHolding(
  lot: CapitalLot,
  units: number,
  account: string,
  acquiredDay: number,
  soldDay: number,
  security = washSaleSecurityKey(lot),
  ira = isIraAccountType(lot.accountType),
): Holding[] {
  const piece: Piece = {
    units,
    proceedsCents: lot.proceedsCents,
    costBasisCents: lot.costBasisCents,
    esppCents: lot.esppOrdinaryIncomeCents ?? 0,
    reductionCents: lot.basisReductionCents ?? 0,
    basisAddCents: lot.washBasisAdjustmentCents ?? 0,
    washedCents: 0,
    acquiredDay,
    tacked: false,
    longHeld: lot.term === "long",
    used: false,
  };
  return [{ id: lot.id, source: "lot", security, account, ira, acquiredDay, soldDay, lot, unused: units, pieces: [piece] }];
}

function buildAcquisitionHolding(
  acquisition: CapitalAcquisition,
  submittedId: string,
  units: number,
  account: string,
  acquiredDay: number,
  security = washSaleSecurityKey(acquisition),
  ira = isIraAccountType(acquisition.accountType),
): Holding[] {
  const piece: Piece = {
    units,
    proceedsCents: 0,
    costBasisCents: 0,
    esppCents: 0,
    reductionCents: 0,
    basisAddCents: 0,
    washedCents: 0,
    acquiredDay,
    tacked: false,
    longHeld: false,
    used: false,
  };
  return [
    {
      id: acquisition.id,
      purchaseId: submittedId,
      source: "acquisition",
      security,
      account,
      ira,
      acquiredDay,
      soldDay: undefined,
      lot: undefined,
      unused: units,
      pieces: [piece],
    },
  ];
}

export function splitPiece(piece: Piece, units: number): Piece {
  const taken: Piece = {
    ...piece,
    units,
    proceedsCents: shareOfCents(piece.proceedsCents, units, piece.units),
    costBasisCents: shareOfCents(piece.costBasisCents, units, piece.units),
    esppCents: shareOfCents(piece.esppCents, units, piece.units),
    reductionCents: shareOfCents(piece.reductionCents, units, piece.units),
    basisAddCents: shareOfCents(piece.basisAddCents, units, piece.units),
    washedCents: shareOfCents(piece.washedCents, units, piece.units),
  };
  piece.units -= units;
  piece.proceedsCents = sumSafeCents([piece.proceedsCents, -taken.proceedsCents]);
  piece.costBasisCents = sumSafeCents([piece.costBasisCents, -taken.costBasisCents]);
  piece.esppCents = sumSafeCents([piece.esppCents, -taken.esppCents]);
  piece.reductionCents = sumSafeCents([piece.reductionCents, -taken.reductionCents]);
  piece.basisAddCents = sumSafeCents([piece.basisAddCents, -taken.basisAddCents]);
  piece.washedCents = sumSafeCents([piece.washedCents, -taken.washedCents]);
  return taken;
}

export function pieceGainCents(piece: Piece): number {
  return sumSafeCents([piece.proceedsCents, -piece.costBasisCents, -piece.basisAddCents, -piece.esppCents, piece.reductionCents]);
}

export function parsedLotOrBlocker(parsed: ParsedCapitalLot): Holding[] {
  const { lot, units, accountKey: account, acquiredDay, soldDay, securityKey, isIra, identified: hasId } = parsed;
  if (lot.source === "crypto" || lot.isMarkToMarket === true) return [];
  if (units && account && acquiredDay !== undefined && soldDay !== undefined && acquiredDay <= soldDay && chainableLot(lot)) {
    return buildLotHolding(lot, units, account, acquiredDay, soldDay, securityKey, isIra);
  }
  if (acquiredDay === undefined || !hasId) return [];
  const reported = lot.washSaleDisallowedCents > 0 || (lot.adjustmentCode ?? "").includes("W");
  const reserves = reported && soldDay !== undefined && account !== undefined ? units : undefined;
  return [
    {
      id: lot.id,
      source: "lot",
      security: securityKey,
      account: account ?? "",
      ira: isIra,
      acquiredDay,
      soldDay,
      lot: undefined,
      unused: 1,
      pieces: [],
      blocker: true,
      ...(reserves !== undefined ? { reserves } : {}),
    },
  ];
}

export function parsedAcquisitionOrBlocker(parsed: ParsedCapitalAcquisition): Holding[] {
  const { acquisition, submittedId, units, accountKey: account, acquiredDay, securityKey, isIra, identified: hasId } = parsed;
  if (units && account && acquiredDay !== undefined && hasId) {
    return buildAcquisitionHolding(acquisition, submittedId, units, account, acquiredDay, securityKey, isIra);
  }
  if (acquiredDay === undefined || !hasId) return [];
  return [
    {
      id: acquisition.id,
      source: "acquisition",
      security: securityKey,
      account: account ?? "",
      ira: isIra,
      acquiredDay,
      soldDay: undefined,
      lot: undefined,
      unused: 1,
      pieces: [],
      blocker: true,
    },
  ];
}

export function parsedUndated(parsed: ParsedCapitalLot | ParsedCapitalAcquisition): Undated[] {
  if (("lot" in parsed && parsed.lot.source === "crypto") || !parsed.identified || parsed.acquiredDay !== undefined) return [];
  const soldDay = "soldDay" in parsed ? parsed.soldDay : undefined;
  return [{ security: parsed.securityKey, account: parsed.accountKey ?? "", soldDay }];
}

export interface Undated {
  security: string;
  account: string;
  soldDay: number | undefined;
}

interface UndatedSecurityTop {
  firstAccount: string;
  firstMaxSold: number;
  secondAccount: string | undefined;
  secondMaxSold: number;
}

export function buildUndatedIndex(entries: readonly Undated[]): Map<string, UndatedSecurityTop> {
  const index = new Map<string, UndatedSecurityTop>();
  for (const entry of entries) {
    const effSold = entry.soldDay ?? Number.POSITIVE_INFINITY;
    const top = index.get(entry.security);
    if (!top) {
      index.set(entry.security, {
        firstAccount: entry.account,
        firstMaxSold: effSold,
        secondAccount: undefined,
        secondMaxSold: Number.NEGATIVE_INFINITY,
      });
      continue;
    }
    if (entry.account === top.firstAccount) {
      if (effSold > top.firstMaxSold) top.firstMaxSold = effSold;
    } else if (entry.account === top.secondAccount) {
      if (effSold > top.secondMaxSold) {
        top.secondMaxSold = effSold;
        if (top.secondMaxSold > top.firstMaxSold) {
          const acc = top.firstAccount;
          const sold = top.firstMaxSold;
          top.firstAccount = top.secondAccount;
          top.firstMaxSold = top.secondMaxSold;
          top.secondAccount = acc;
          top.secondMaxSold = sold;
        }
      }
    } else if (effSold > top.firstMaxSold) {
      top.secondAccount = top.firstAccount;
      top.secondMaxSold = top.firstMaxSold;
      top.firstAccount = entry.account;
      top.firstMaxSold = effSold;
    } else if (top.secondAccount === undefined || effSold > top.secondMaxSold) {
      top.secondAccount = entry.account;
      top.secondMaxSold = effSold;
    }
  }
  return index;
}

export function hasUndatedReplacement(index: ReadonlyMap<string, UndatedSecurityTop>, loss: Holding): boolean {
  const top = index.get(loss.security);
  if (!top) return false;
  const maxSold = top.firstAccount !== loss.account ? top.firstMaxSold : top.secondAccount !== undefined ? top.secondMaxSold : undefined;
  if (maxSold === undefined) return false;
  return loss.soldDay === undefined || maxSold >= loss.soldDay - WASH_SALE_WINDOW_DAYS;
}

interface AccountReserveIndex {
  holdings: Holding[];
  nextLive: Int32Array;
}

export interface SecurityGroup {
  holdings: Holding[];
  nextDiffAcct: Int32Array;
  nextLive: Int32Array;
  reserveByAccount: Map<string, AccountReserveIndex> | undefined;
}

export function compareHoldings(a: Holding, b: Holding): number {
  return (
    a.acquiredDay - b.acquiredDay || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) || (a.source < b.source ? -1 : a.source > b.source ? 1 : 0)
  );
}

export function windowStart(group: readonly Holding[], day: number): number {
  let lo = 0;
  let hi = group.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const holding = group[mid];
    if (holding === undefined) throw new Error("Wash-sale holding is missing");
    if (holding.acquiredDay < day) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function buildReserveIndex(holdings: readonly Holding[]): Map<string, AccountReserveIndex> | undefined {
  if (!holdings.some((h) => h.blocker && !h.ira && h.soldDay !== undefined && (h.reserves ?? 0) > 0)) return undefined;
  const byAccount = new Map<string, Holding[]>();
  for (const h of holdings) {
    if (h.blocker) continue;
    const list = byAccount.get(h.account);
    if (list) list.push(h);
    else byAccount.set(h.account, [h]);
  }
  const index = new Map<string, AccountReserveIndex>();
  for (const [account, list] of byAccount) {
    const nextLive = new Int32Array(list.length + 1);
    for (let i = 0; i <= list.length; i++) nextLive[i] = i;
    index.set(account, { holdings: list, nextLive });
  }
  return index;
}

export function buildSecurityGroup(holdings: Holding[]): SecurityGroup {
  holdings.sort(compareHoldings);
  const len = holdings.length;
  const nextDiffAcct = new Int32Array(len);
  for (let i = len - 1; i >= 0; i--) {
    const current = holdings[i];
    const next = holdings[i + 1];
    const sameAccount = current !== undefined && next !== undefined && next.account === current.account;
    nextDiffAcct[i] = sameAccount ? expectDefined(nextDiffAcct[i + 1]) : i + 1;
  }
  const nextLive = new Int32Array(len + 1);
  for (let i = 0; i <= len; i++) nextLive[i] = i;
  return { holdings, nextDiffAcct, nextLive, reserveByAccount: buildReserveIndex(holdings) };
}

export function findLive(nextLive: Int32Array, len: number, start: number): number {
  let cur = start;
  while (cur < len) {
    const next = nextLive[cur];
    if (next === undefined || next === cur) break;
    cur = next;
  }
  let ptr = start;
  while (ptr < cur) {
    const next = nextLive[ptr] ?? cur;
    nextLive[ptr] = cur;
    ptr = next;
  }
  return cur;
}

export function findNextDiffAcct(holdings: readonly Holding[], nextDiffAcct: Int32Array, nextLive: Int32Array, start: number): number {
  const len = holdings.length;
  const acct = holdings[start]?.account;
  let cur = findLive(nextLive, len, expectDefined(nextDiffAcct[start]));
  if (cur >= len || holdings[cur]?.account !== acct) {
    nextDiffAcct[start] = cur;
    return cur;
  }
  const visited = [start];
  while (cur < len && holdings[cur]?.account === acct) {
    visited.push(cur);
    cur = findLive(nextLive, len, expectDefined(nextDiffAcct[cur]));
  }
  for (const idx of visited) nextDiffAcct[idx] = cur;
  return cur;
}
