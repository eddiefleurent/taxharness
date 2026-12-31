import { sumSafeCents } from "./core/money.js";
import { type Holding, isoDay, type Piece, splitPiece } from "./wash-sale-holdings.js";

export type Sale = Holding & { soldDay: number };

export function isSale(holding: Holding): holding is Sale {
  return holding.soldDay !== undefined;
}

export function proRata(cents: number, part: number, whole: number): number {
  return Number((BigInt(cents) * BigInt(part) + BigInt(whole) / 2n) / BigInt(whole));
}

export function closesCycle(piece: Piece, target: Piece): boolean {
  const reachable = new Set([target]);
  for (const current of reachable) {
    if (current === piece || (piece.allocation && current.allocation === piece.allocation)) return true;
    for (const match of current.allocation?.matches ?? []) reachable.add(match.target);
  }
  return false;
}

type Allocation = NonNullable<Piece["allocation"]>;
type Link = Allocation["matches"][number]["link"];

export const MAX_WASH_SALE_CHAIN_PIECES = 25_000;
export const MAX_WASH_SALE_CHAIN_LINKS = 25_000;

export interface WashSaleChainBudget {
  pieces: number;
  links: number;
  maxPieces: number;
  maxLinks: number;
  truncated: boolean;
}

interface SplitCost {
  pieces: number;
  links: number;
  exceeded: boolean;
}

export function createWashSaleChainBudget(
  initialPieces: number,
  maxPieces = MAX_WASH_SALE_CHAIN_PIECES,
  maxLinks = MAX_WASH_SALE_CHAIN_LINKS,
): WashSaleChainBudget {
  return { pieces: initialPieces, links: 0, maxPieces, maxLinks, truncated: false };
}

export function estimateSplitCost(piece: Piece, units: number, maxPieces: number, maxLinks: number): SplitCost {
  let addedPieces = 1;
  let addedLinks = 0;
  if (addedPieces > maxPieces) return { pieces: addedPieces, links: addedLinks, exceeded: true };
  let current: Piece | undefined = piece;
  let needed = units;
  while (current) {
    const plan = current.allocation;
    if (!plan) break;
    let left = needed;
    let next: Piece | undefined;
    for (const match of plan.matches) {
      if (!left) break;
      if (match.link.matchedMicroShares <= left) {
        left -= match.link.matchedMicroShares;
        continue;
      }
      addedPieces++;
      addedLinks++;
      if (addedPieces > maxPieces || addedLinks > maxLinks) {
        return { pieces: addedPieces, links: addedLinks, exceeded: true };
      }
      next = match.target;
      needed = left;
      break;
    }
    current = next;
  }
  return { pieces: addedPieces, links: addedLinks, exceeded: false };
}

function estimateTakeCost(holding: Holding, wanted: number, budget: WashSaleChainBudget): SplitCost {
  let remaining = wanted;
  let pieces = 0;
  let links = 0;
  const maxPieces = budget.maxPieces - budget.pieces;
  const maxLinks = budget.maxLinks - budget.links;
  for (let i = 0; i < holding.pieces.length && remaining > 0; i++) {
    const piece = holding.pieces[i];
    if (piece === undefined) throw new Error("Wash-sale piece is missing");
    if (piece.used) continue;
    const units = Math.min(remaining, piece.units);
    links++;
    if (links > maxLinks) return { pieces, links, exceeded: true };
    if (units < piece.units) {
      const split = estimateSplitCost(piece, units, maxPieces - pieces, maxLinks - links);
      pieces += split.pieces;
      links += split.links;
      if (split.exceeded) return { pieces, links, exceeded: true };
    }
    remaining -= units;
  }
  return { pieces, links, exceeded: false };
}

export function takeReplacementUnits(holding: Holding, wanted: number, links: Link[], budget: WashSaleChainBudget): Piece[] | undefined {
  const cost = estimateTakeCost(holding, wanted, budget);
  if (cost.exceeded) {
    budget.truncated = true;
    return undefined;
  }
  const taken: Piece[] = [];
  let remaining = wanted;
  for (let i = 0; i < holding.pieces.length && remaining > 0; i++) {
    const piece = holding.pieces[i];
    if (piece === undefined) throw new Error("Wash-sale piece is missing");
    if (piece.used) continue;
    const units = Math.min(remaining, piece.units);
    const part = units === piece.units ? piece : splitReplacement(piece, units, links);
    if (part !== piece) holding.pieces.push(part);
    part.used = true;
    taken.push(part);
    remaining -= units;
    holding.unused -= units;
  }
  budget.pieces += cost.pieces;
  budget.links += cost.links;
  return taken;
}

export function splitReplacement(piece: Piece, units: number, links: Link[]): Piece {
  const taken = splitPiece(piece, units);
  const queue = [{ original: piece, part: taken }];
  for (const { original, part } of queue) {
    const plan = original.allocation;
    if (!plan) continue;
    const loss = proRata(plan.loss, part.units, plan.units);
    const prefix: Allocation = { units: part.units, loss, matches: [] };
    part.allocation = prefix;
    plan.units -= part.units;
    plan.loss = sumSafeCents([plan.loss, -loss]);
    let left = part.units;
    let consumed = 0;
    for (const match of plan.matches) {
      if (!left) break;
      const { target, holding, link } = match;
      if (link.matchedMicroShares <= left) {
        prefix.matches.push(match);
        consumed++;
        left -= link.matchedMicroShares;
        continue;
      }
      const child = splitPiece(target, left);
      holding.pieces.push(child);
      queue.push({ original: target, part: child });
      const cents = proRata(link.disallowedLossCents, left, link.matchedMicroShares);
      const split = { ...link, matchedMicroShares: left, disallowedLossCents: cents, basisAdjustmentCents: holding.ira ? 0 : cents };
      link.matchedMicroShares -= left;
      link.disallowedLossCents = sumSafeCents([link.disallowedLossCents, -cents]);
      if (!holding.ira) link.basisAdjustmentCents = link.disallowedLossCents;
      links.push(split);
      prefix.matches.push({ target: child, holding, link: split });
      break;
    }
    plan.matches.splice(0, consumed);
    part.washedCents = sumSafeCents(prefix.matches.map(({ link }) => link.disallowedLossCents));
    original.washedCents = sumSafeCents(plan.matches.map(({ link }) => link.disallowedLossCents));
  }
  return taken;
}

export function revise(piece: Piece, extra: number, addedDays: number, pending: Set<Sale>): void {
  const queue = [{ piece, extra }];
  for (const item of queue) {
    const allocation = item.piece.allocation;
    if (!allocation) continue;
    allocation.loss = sumSafeCents([allocation.loss, item.extra]);
    let matched = 0;
    let allocated = 0;
    for (const { target, holding, link } of allocation.matches) {
      matched += link.matchedMicroShares;
      const cumulative = proRata(allocation.loss, matched, allocation.units);
      const revised = sumSafeCents([cumulative, -allocated]);
      allocated = cumulative;
      const delta = sumSafeCents([revised, -link.disallowedLossCents]);
      link.disallowedLossCents = revised;
      item.piece.washedCents = sumSafeCents([item.piece.washedCents, delta]);
      if (holding.ira) continue;
      target.acquiredDay -= addedDays;
      target.longHeld ||= item.piece.longHeld;
      link.tackedAcquiredDate = isoDay(target.acquiredDay);
      link.basisAdjustmentCents = revised;
      target.basisAddCents = sumSafeCents([target.basisAddCents, delta]);
      if (target.allocation) queue.push({ piece: target, extra: delta });
      else if (isSale(holding)) pending.add(holding);
    }
  }
}
