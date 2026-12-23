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
