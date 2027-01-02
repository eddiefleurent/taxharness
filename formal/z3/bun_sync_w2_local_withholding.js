import {
  resolveW2NyLocalWithholding,
  w2LocalWithholdingAmounts,
  w2TotalLocalWithheldCents,
} from "../../src/tax/core/w2-local-withholding.ts";

export function evalW2LocalWithholdingRow(c) {
  if (c.kind === "resolve") {
    return resolveW2NyLocalWithholding(c.w2);
  }
  if (c.kind === "amounts") {
    return {
      amounts: w2LocalWithholdingAmounts(c.w2),
      totalCents: w2TotalLocalWithheldCents(c.w2),
    };
  }
  return { unknownKind: c.kind };
}

if (import.meta.main) console.log(JSON.stringify((await Bun.stdin.json()).map(evalW2LocalWithholdingRow)));
