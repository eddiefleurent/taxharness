import { sumSafeCents } from "./core/money.js";
import { type Holding, isoDay, type Piece } from "./wash-sale-holdings.js";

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
