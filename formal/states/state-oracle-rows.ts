import type { calculateReturn } from "../../src/tax/engine.js";

export function requireFirstStateReturn(result: ReturnType<typeof calculateReturn>) {
  const row = result.stateReturns?.[0];
  if (row === undefined) throw new Error("Expected stateReturns[0] to be present");
  return row;
}
