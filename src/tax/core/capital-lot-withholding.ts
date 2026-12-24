import { sumSafeCents } from "./money.js";
import type { CapitalLot } from "./schemas-capital-lot.js";

type WithholdingFields = "box4FedWithheldCents" | "state" | "box16StateWithholdingCents" | "additionalStates";
export type LotWithholding = Partial<Pick<CapitalLot, WithholdingFields>>;

export function lotFederalWithheldCents(lots: readonly LotWithholding[]): number {
  return sumSafeCents(lots.map((lot) => lot.box4FedWithheldCents ?? 0));
}

export function lotStateWithheldCents(lots: readonly LotWithholding[]): number {
  return sumSafeCents(
    lots.flatMap((lot) => [lot.box16StateWithholdingCents ?? 0, ...(lot.additionalStates ?? []).map((row) => row.withheldCents)]),
  );
}

export function hasLotStateWithholding(lot: LotWithholding): boolean {
  return (lot.box16StateWithholdingCents ?? 0) > 0 || (lot.additionalStates ?? []).some((row) => row.withheldCents > 0);
}

export function hasLotWithholding(lot: LotWithholding): boolean {
  return (lot.box4FedWithheldCents ?? 0) > 0 || hasLotStateWithholding(lot);
}

export function lotFormName(lot: Pick<CapitalLot, "source">): "1099-B" | "1099-DA" {
  return lot.source === "crypto" ? "1099-DA" : "1099-B";
}

function withoutLotWithholding(lot: CapitalLot): CapitalLot {
  const { box4FedWithheldCents: _federal, state: _state, box16StateWithholdingCents: _stateCents, additionalStates: _rows, ...rest } = lot;
  return rest;
}

export function withholdingOnFirstPiece(lot: CapitalLot, pieceIndex: number): CapitalLot {
  return pieceIndex === 0 ? lot : withoutLotWithholding(lot);
}
