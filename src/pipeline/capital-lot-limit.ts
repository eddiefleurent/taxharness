import { isRecord } from "../tax/core/guards.js";
import { MAX_CAPITAL_LOTS } from "../tax/core/schemas.js";

const LOT_LIMIT_LABEL = MAX_CAPITAL_LOTS.toLocaleString("en-US");

export const CAPITAL_LOT_LIMIT_MESSAGE = `This upload has more than ${LOT_LIMIT_LABEL} capital lots, the most one return can hold. Upload a smaller export or a broker summary with fewer lots, then retry.`;

export class CapitalLotLimitError extends Error {
  override name = "CapitalLotLimitError";
  constructor() {
    super(CAPITAL_LOT_LIMIT_MESSAGE);
  }
}

export function assertCapitalLotLimit(lots: readonly unknown[]): void {
  if (lots.length > MAX_CAPITAL_LOTS) throw new CapitalLotLimitError();
}

export function assertPreReconcileCapitalLotLimit(lots: readonly unknown[]): void {
  if (lots.length <= MAX_CAPITAL_LOTS) return;
  if (lots.length > 2 * MAX_CAPITAL_LOTS) throw new CapitalLotLimitError();
  let correctedCount = 0;
  for (const lot of lots) {
    if (isRecord(lot) && lot.corrected === true) {
      correctedCount += 1;
      if (correctedCount > MAX_CAPITAL_LOTS) throw new CapitalLotLimitError();
    }
  }
  if (correctedCount === 0) throw new CapitalLotLimitError();
}
