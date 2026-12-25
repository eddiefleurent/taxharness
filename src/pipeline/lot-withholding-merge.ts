import { hasLotStateWithholding, hasLotWithholding, type LotWithholding } from "../tax/core/capital-lot-withholding.js";

type MergeableLot = LotWithholding & { corrected?: boolean | undefined };

interface CarriedLotWithholding<T> {
  stateCarried: Set<T>;
  conflicts: number;
}

export const LOT_WITHHOLDING_CONFLICT_MESSAGE =
  "duplicate lot(s) report different Form 1099-B or 1099-DA tax withholding than the matching lot already in the draft. TaxHarness kept the existing amounts. Compare the source documents before filing.";

function stateRowsKey(lot: LotWithholding): string {
  if (!hasLotStateWithholding(lot)) return "";
  const rows = [{ state: lot.state ?? "", withheldCents: lot.box16StateWithholdingCents ?? 0 }, ...(lot.additionalStates ?? [])];
  return rows
    .filter((row) => row.withheldCents > 0)
    .map((row) => `${row.state.trim().toUpperCase()}:${row.withheldCents}`)
    .sort()
    .join("|");
}

function agrees(kept: LotWithholding, dropped: LotWithholding, blanksAgree: boolean): boolean {
  const pairs = [
    [kept.box4FedWithheldCents ?? 0, dropped.box4FedWithheldCents ?? 0],
    [stateRowsKey(kept), stateRowsKey(dropped)],
  ];
  return pairs.every(([left, right]) => left === right || (blanksAgree && (!left || !right)));
}

function overlay<T extends MergeableLot>(base: T, source: T): T {
  const { box4FedWithheldCents, state, box16StateWithholdingCents, additionalStates } = source;
  return {
    ...base,
    ...((box4FedWithheldCents ?? 0) > 0 ? { box4FedWithheldCents } : {}),
    ...(hasLotStateWithholding(source) ? { state, box16StateWithholdingCents, additionalStates } : {}),
  };
}

export function carryDroppedLotWithholding<T extends MergeableLot>(
  records: T[],
  candidateCount: number,
  dropped: readonly T[],
  keyOf: (lot: T) => string,
  claimedIndices?: Set<number>,
): CarriedLotWithholding<T> {
  const result: CarriedLotWithholding<T> = { stateCarried: new Set(), conflicts: 0 };
  let pending = dropped.filter(hasLotWithholding);
  if (pending.length === 0) return result;
  const openByKey = new Map<string, number[]>();
  records.slice(0, candidateCount).forEach((record, index) => {
    if (claimedIndices?.has(index)) return;
    const key = keyOf(record);
    const open = openByKey.get(key);
    if (open) open.push(index);
    else openByKey.set(key, [index]);
  });
  const claim = (lot: T, accepts: (kept: T) => boolean): boolean => {
    const open = openByKey.get(keyOf(lot)) ?? [];
    const position = open.findIndex((index) => {
      const kept = records[index];
      return kept !== undefined && accepts(kept);
    });
    const index = open[position];
    const kept = index === undefined ? undefined : records[index];
    if (index === undefined || kept === undefined) return false;
    open.splice(position, 1);
    claimedIndices?.add(index);
    if (agrees(kept, lot, false)) return true;
    if (hasLotStateWithholding(lot) && stateRowsKey(kept) !== stateRowsKey(lot)) result.stateCarried.add(lot);
    records[index] = overlay(kept, lot);
    return true;
  };
  pending = pending.filter((lot) => !claim(lot, (kept) => agrees(kept, lot, false)));
  pending = pending.filter((lot) => !claim(lot, (kept) => agrees(kept, lot, true)));
  pending = pending.filter((lot) => lot.corrected !== true || !claim(lot, (kept) => kept.corrected !== true));
  result.conflicts = pending.length;
  return result;
}
