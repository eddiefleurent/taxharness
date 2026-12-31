import { buildCapitalLotContext, type CapitalLotContext, computeWashSaleEligibleIds, unsoldParsedBuys } from "./capital-lot-context.js";
import { withholdingOnFirstPiece } from "./core/capital-lot-withholding.js";
import { sumSafeCents } from "./core/money.js";
import type { CapitalAcquisition, CapitalLot } from "./core/schemas.js";
import { inferHoldingPeriod } from "./holding-period.js";
import {
  buildSecurityGroup,
  buildUndatedIndex,
  compareHoldings,
  findLive,
  findNextDiffAcct,
  type Holding,
  hasUndatedReplacement,
  isoDay,
  type Piece,
  parsedAcquisitionOrBlocker,
  parsedLotOrBlocker,
  parsedUndated,
  pieceGainCents,
  type SecurityGroup,
  type Undated,
  windowStart,
} from "./wash-sale-holdings.js";
import { SHARE_SCALE, WASH_SALE_WINDOW_DAYS } from "./wash-sale-ledger.js";
import {
  closesCycle,
  createWashSaleChainBudget,
  isSale,
  proRata,
  revise,
  type Sale,
  takeReplacementUnits,
  type WashSaleChainBudget,
} from "./wash-sale-revisions.js";
import { applyWashSaleRollover, priorDeferredWash, type WashSaleRolloverSummary } from "./wash-sale-rollover.js";

export { shareOfCents } from "./wash-sale-holdings.js";

export interface WashSaleChainLink {
  securityKey: string;
  lossLotId: string;
  replacementId: string;
  replacementSource: "lot" | "acquisition";
  lossSoldDate: string;
  replacementAcquiredDate: string;
  tackedAcquiredDate: string;
  matchedMicroShares: number;
  disallowedLossCents: number;
  basisAdjustmentCents: number;
  permanentDisallowance: boolean;
}

interface DeferredWashBasis {
  acquisitionId: string;
  submittedAcquisitionId?: string;
  lossLotId: string;
  securityKey: string;
  microShares: number;
  basisAdjustmentCents: number;
  tackedAcquiredDate: string;
  replacementAcquiredDate: string;
}

export interface WashSaleChainResult {
  lots: CapitalLot[];
  links: WashSaleChainLink[];
  deferred: DeferredWashBasis[];
  appliedDisallowedCents: number;
  deferredBasisCarryforwardCents: number;
  permanentIraDisallowedCents: number;
  eligibleIds: ReadonlySet<string>;
  rollover?: WashSaleRolloverSummary;
  truncated?: boolean;
}

function compareSales(a: Sale, b: Sale): number {
  return a.soldDay - b.soldDay || compareHoldings(a, b);
}

function reserve(loss: Sale, units: number, group: SecurityGroup): void {
  let left = units;
  const index = group.reserveByAccount?.get(loss.account);
  if (!index) return;
  const { soldDay } = loss;
  const maxDay = soldDay + WASH_SALE_WINDOW_DAYS;
  const { holdings, nextLive } = index;
  const len = holdings.length;
  for (let i = findLive(nextLive, len, windowStart(holdings, soldDay - WASH_SALE_WINDOW_DAYS)); i < len; ) {
    const rep = holdings[i];
    if (rep === undefined || rep.acquiredDay > maxDay) return;
    const units = Math.min(left, rep.unused);
    rep.unused -= units;
    if (rep.unused <= 0) nextLive[i] = i + 1;
    left -= units;
    if (left === 0) return;
    i = findLive(nextLive, len, i + 1);
  }
}

function orderedPieces(holding: Holding): Piece[] {
  const [first, ...rest] = holding.pieces;
  return first === undefined ? [] : [first, ...rest.reverse()];
}

function washPiece(
  loss: Sale,
  piece: Piece,
  group: SecurityGroup,
  links: WashSaleChainLink[],
  pending: Set<Sale>,
  budget: WashSaleChainBudget,
): void {
  const lossCents = -pieceGainCents(piece);
  if (lossCents <= 0) return;
  const { soldDay } = loss;
  const maxDay = soldDay + WASH_SALE_WINDOW_DAYS;
  const { holdings, nextDiffAcct, nextLive } = group;
  const len = holdings.length;
  let matched = 0;
  let allocated = 0;
  for (let i = findLive(nextLive, len, windowStart(holdings, soldDay - WASH_SALE_WINDOW_DAYS)); i < len; ) {
    const rep = holdings[i];
    if (rep === undefined) break;
    if (rep.acquiredDay > maxDay || matched >= piece.units) break;
    if (rep.unused <= 0) {
      nextLive[i] = i + 1;
      i = findLive(nextLive, len, i + 1);
      continue;
    }
    if (rep.account === loss.account) {
      i = findNextDiffAcct(holdings, nextDiffAcct, nextLive, i);
      continue;
    }
    if (rep.source === "lot" && rep.id === piece.washedBy) {
      i = findLive(nextLive, len, i + 1);
      continue;
    }
    if (rep.blocker) break;
    if (rep.pieces.some((part) => !part.used && part.allocation && closesCycle(piece, part))) {
      i = findLive(nextLive, len, i + 1);
      continue;
    }
    const wanted = Math.min(piece.units - matched, rep.unused);
    if (wanted > 0) {
      const taken = takeReplacementUnits(rep, wanted, links, budget);
      if (taken === undefined) break;
      for (const part of taken) {
        matched += part.units;
        const disallowed = sumSafeCents([proRata(lossCents, matched, piece.units), -allocated]);
        allocated = sumSafeCents([allocated, disallowed]);
        const tackedDay = sumSafeCents([rep.acquiredDay, -sumSafeCents([soldDay, -piece.acquiredDay])]);
        if (!rep.ira) {
          part.basisAddCents = sumSafeCents([part.basisAddCents, disallowed]);
          part.acquiredDay = tackedDay;
          part.tacked = true;
          part.longHeld = part.longHeld || piece.longHeld;
          part.washedBy = loss.id;
          if (part.allocation) revise(part, disallowed, rep.acquiredDay - tackedDay, pending);
          if (isSale(rep)) pending.add(rep);
        }
        const link: WashSaleChainLink = {
          securityKey: loss.security,
          lossLotId: loss.id,
          replacementId: rep.id,
          replacementSource: rep.source,
          lossSoldDate: loss.lot?.dateSold ?? isoDay(soldDay),
          replacementAcquiredDate: isoDay(rep.acquiredDay),
          tackedAcquiredDate: rep.ira ? "" : isoDay(tackedDay),
          matchedMicroShares: part.units,
          disallowedLossCents: disallowed,
          basisAdjustmentCents: rep.ira ? 0 : disallowed,
          permanentDisallowance: rep.ira,
        };
        links.push(link);
        piece.allocation ??= { units: piece.units, loss: lossCents, matches: [] };
        piece.allocation.matches.push({ target: part, holding: rep, link });
      }
      if (rep.unused <= 0) nextLive[i] = i + 1;
    }
    if (matched >= piece.units) break;
    i = findLive(nextLive, len, i + 1);
  }
  piece.washedCents = sumSafeCents([piece.washedCents, allocated]);
}

function pieceLot(lot: CapitalLot, piece: Piece, index: number, whole: boolean): CapitalLot {
  const changed = !whole || piece.washedCents !== 0 || piece.basisAddCents !== 0 || piece.tacked;
  if (!changed) return lot;
  const soldDate = lot.dateSold ?? "";
  const dateAcquired = piece.tacked ? isoDay(piece.acquiredDay) : lot.dateAcquired;
  const inferred = piece.tacked ? (inferHoldingPeriod(dateAcquired ?? "", soldDate) ?? lot.term) : lot.term;
  const term = piece.longHeld ? "long" : inferred;
  const {
    esppOrdinaryIncomeCents: _espp,
    washBasisAdjustmentCents: _wash,
    basisReductionCents: _cut,
    ...rest
  } = withholdingOnFirstPiece(lot, index);
  return {
    ...rest,
    id: index === 0 ? lot.id : `${lot.id}#wash-${index + 1}`,
    quantity: whole ? lot.quantity : piece.units / SHARE_SCALE,
    term,
    ...(dateAcquired !== undefined ? { dateAcquired } : {}),
    proceedsCents: piece.proceedsCents,
    costBasisCents: piece.costBasisCents,
    washSaleDisallowedCents: piece.washedCents,
    ...(lot.esppOrdinaryIncomeCents !== undefined ? { esppOrdinaryIncomeCents: piece.esppCents } : {}),
    ...(lot.basisReductionCents !== undefined ? { basisReductionCents: piece.reductionCents } : {}),
    ...(piece.basisAddCents !== 0 || lot.washBasisAdjustmentCents !== undefined ? { washBasisAdjustmentCents: piece.basisAddCents } : {}),
  };
}

function makeWashSaleChainResult(
  lots: CapitalLot[],
  links: WashSaleChainLink[],
  deferred: DeferredWashBasis[],
  computeEligibleIds: () => ReadonlySet<string>,
  rollover?: WashSaleRolloverSummary,
  truncated?: boolean,
): WashSaleChainResult {
  let cached: ReadonlySet<string> | undefined;
  return {
    ...(rollover && { rollover }),
    ...(truncated && { truncated }),
    lots,
    links,
    deferred,
    appliedDisallowedCents: sumSafeCents(links.map((link) => link.disallowedLossCents)),
    deferredBasisCarryforwardCents: sumSafeCents(deferred.map((entry) => entry.basisAdjustmentCents)),
    permanentIraDisallowedCents: sumSafeCents(links.filter((link) => link.permanentDisallowance).map((link) => link.disallowedLossCents)),
    get eligibleIds(): ReadonlySet<string> {
      if (cached === undefined) cached = computeEligibleIds();
      return cached;
    },
  };
}

export function applyWashSaleChainsWithContext(context: CapitalLotContext): WashSaleChainResult {
  const lazyEligible = () => computeWashSaleEligibleIds(context);
  if (context.singleAccount) return makeWashSaleChainResult([...context.rawLots], [], [], lazyEligible);
  const activeSecurities = new Set<string>();
  for (const [securityKey, group] of context.securityGroups) {
    if (!group.singleAccount) activeSecurities.add(securityKey);
  }
  if (activeSecurities.size === 0) return makeWashSaleChainResult([...context.rawLots], [], [], lazyEligible);

  const activeLots = context.lots.filter((p) => activeSecurities.has(p.securityKey));
  const activeAcqs = context.acquisitions.filter((p) => activeSecurities.has(p.securityKey));
  const holdings: Holding[] = [];
  const unknown: Undated[] = [];
  for (const parsed of activeLots) {
    for (const h of parsedLotOrBlocker(parsed)) holdings.push(h);
    for (const u of parsedUndated(parsed)) unknown.push(u);
  }
  for (const parsed of unsoldParsedBuys(activeLots, activeAcqs)) {
    for (const h of parsedAcquisitionOrBlocker(parsed)) holdings.push(h);
  }
  for (const parsed of activeAcqs) {
    for (const u of parsedUndated(parsed)) unknown.push(u);
  }
  const undatedIndex = buildUndatedIndex(unknown);
  const rawGroups = new Map<string, Holding[]>();
  for (const holding of holdings) {
    const group = rawGroups.get(holding.security);
    if (group) group.push(holding);
    else rawGroups.set(holding.security, [holding]);
  }
  const groups = new Map<string, SecurityGroup>();
  for (const [security, list] of rawGroups) groups.set(security, buildSecurityGroup(list));
  const links: WashSaleChainLink[] = [];
  const sales = holdings
    .filter(isSale)
    .filter((h) => !h.ira)
    .sort(compareSales);
  for (const sale of sales) {
    if (!sale.reserves) continue;
    const group = groups.get(sale.security);
    if (group) reserve(sale, sale.reserves, group);
  }
  const budget = createWashSaleChainBudget(holdings.reduce((sum, h) => sum + h.pieces.length, 0));
  const pending = new Set<Sale>();
  const washSale = (sale: Sale) => {
    if (budget.truncated || sale.blocker) return;
    const group = groups.get(sale.security);
    if (!group || hasUndatedReplacement(undatedIndex, sale)) return;
    const { pieces } = sale;
    const count = pieces.length;
    const first = pieces[0];
    if (first !== undefined && !first.allocation) washPiece(sale, first, group, links, pending, budget);
    for (let i = count - 1; i >= 1 && !budget.truncated; i--) {
      const piece = pieces[i];
      if (piece !== undefined && !piece.allocation) washPiece(sale, piece, group, links, pending, budget);
    }
  };
  for (const sale of sales) if (!budget.truncated) washSale(sale);
  while (pending.size && !budget.truncated) {
    const batch = [...pending].sort(compareSales);
    pending.clear();
    for (const sale of batch) if (!budget.truncated) washSale(sale);
  }
  const byLot = new Map<CapitalLot, Holding>();
  for (const holding of holdings) if (holding.lot) byLot.set(holding.lot, holding);
  const extras: CapitalLot[] = [];
  const outLots = context.rawLots.map((lot) => {
    const holding = byLot.get(lot);
    if (!holding || holding.ira) return lot;
    const pieces = orderedPieces(holding);
    const whole = pieces.length === 1;
    pieces.slice(1).forEach((piece, index) => {
      extras.push(pieceLot(lot, piece, index + 1, whole));
    });
    const piece = pieces[0];
    if (piece === undefined) throw new Error("Wash-sale holding has no pieces");
    return pieceLot(lot, piece, 0, whole);
  });
  const deferred = holdings.flatMap((h) => {
    const { purchaseId } = h;
    if (purchaseId === undefined) return [];
    return orderedPieces(h)
      .filter((piece) => piece.basisAddCents !== 0)
      .map((piece) => ({
        acquisitionId: h.id,
        ...(purchaseId !== h.id && { submittedAcquisitionId: purchaseId }),
        lossLotId: piece.washedBy ?? "",
        securityKey: h.security,
        microShares: piece.units,
        basisAdjustmentCents: piece.basisAddCents,
        tackedAcquiredDate: isoDay(piece.acquiredDay),
        replacementAcquiredDate: isoDay(h.acquiredDay),
      }));
  });
  return makeWashSaleChainResult([...outLots, ...extras], links, deferred, lazyEligible, undefined, budget.truncated);
}

export function applyWashSaleChains(lots: readonly CapitalLot[], acquisitions: readonly CapitalAcquisition[] = []): WashSaleChainResult {
  return applyWashSaleChainsWithContext(buildCapitalLotContext(lots, acquisitions));
}

export function carriedWashBasis<T extends Pick<DeferredWashBasis, "acquisitionId" | "submittedAcquisitionId">>(deferred: readonly T[]) {
  return deferred.map(({ submittedAcquisitionId, ...entry }) => ({
    ...entry,
    acquisitionId: submittedAcquisitionId ?? entry.acquisitionId,
  }));
}

export interface WashSaleChainSummary {
  links: WashSaleChainLink[];
  deferred: DeferredWashBasis[];
  appliedDisallowedCents: number;
  deferredBasisCarryforwardCents: number;
  permanentIraDisallowedCents: number;
  truncated?: boolean;
}

export function washSaleChainSummary(chain: WashSaleChainResult): WashSaleChainSummary | undefined {
  if (chain.links.length === 0 && !chain.truncated) return undefined;
  const { links, deferred, appliedDisallowedCents, deferredBasisCarryforwardCents, permanentIraDisallowedCents, truncated } = chain;
  return {
    links,
    deferred,
    appliedDisallowedCents,
    deferredBasisCarryforwardCents,
    permanentIraDisallowedCents,
    ...(truncated && { truncated }),
  };
}

type ChainInput = Parameters<typeof priorDeferredWash>[0] & { capitalLots: CapitalLot[]; capitalAcquisitions: CapitalAcquisition[] };

export function withWashSaleChains<T extends ChainInput>(
  input: T,
  context?: CapitalLotContext,
): { input: T; chain: WashSaleChainResult; context: CapitalLotContext } {
  const deferred = priorDeferredWash(input);
  const given = context ?? buildCapitalLotContext(input.capitalLots, input.capitalAcquisitions);
  const rolled = deferred.length ? applyWashSaleRollover(given.rawLots, deferred) : undefined;
  const changed = Boolean(rolled?.applied.length);
  const effective = changed && rolled ? buildCapitalLotContext(rolled.lots, given.submittedAcquisitions) : given;
  const chain = applyWashSaleChainsWithContext(effective);
  if (rolled) {
    const { lots: _lots, ...summary } = rolled;
    chain.rollover = summary;
  }
  return { input: chain.links.length === 0 && !changed ? input : { ...input, capitalLots: chain.lots }, chain, context: effective };
}

export function chainedCapitalLots(input: ChainInput): CapitalLot[] {
  return withWashSaleChains(input).input.capitalLots;
}

export function withoutLossLots(chain: WashSaleChainResult, lossLotIds: ReadonlySet<string>): WashSaleChainResult {
  if (lossLotIds.size === 0) return chain;
  const links = chain.links.filter((link) => !lossLotIds.has(link.lossLotId));
  const deferred = chain.deferred.filter((entry) => !lossLotIds.has(entry.lossLotId));
  return makeWashSaleChainResult(chain.lots, links, deferred, () => chain.eligibleIds, chain.rollover, chain.truncated);
}
