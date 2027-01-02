import {
  hasLotStateWithholding,
  hasLotWithholding,
  lotFederalWithheldCents,
  lotFormName,
  lotStateWithheldCents,
  withholdingOnFirstPiece,
} from "../../src/tax/core/capital-lot-withholding.js";

export function evalCapitalLotWithholdingRow({ lots, lot, pieceIndex }) {
  return {
    federalCents: lotFederalWithheldCents(lots),
    stateCents: lotStateWithheldCents(lots),
    hasState: hasLotStateWithholding(lot),
    hasAny: hasLotWithholding(lot),
    formName: lotFormName(lot),
    piece: withholdingOnFirstPiece(lot, pieceIndex),
  };
}

if (import.meta.main) console.log(JSON.stringify(JSON.parse(await Bun.stdin.text()).map(evalCapitalLotWithholdingRow)));
