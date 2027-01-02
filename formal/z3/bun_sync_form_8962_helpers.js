import { applicableFigureBpsFor, repaymentCapCentsFor } from "../../src/tax/core/form-8962-helpers.ts";

export function evalForm8962HelpersRow(c) {
  if (c.kind === "applicableFigure") {
    return { bps: applicableFigureBpsFor(c.taxYear, c.fplPercent) };
  }
  if (c.kind === "repaymentCap") {
    return { capCents: repaymentCapCentsFor(c.taxYear, c.tier, c.fplPercent) };
  }
  return { unknownKind: c.kind };
}

if (import.meta.main) console.log(JSON.stringify((await Bun.stdin.json()).map(evalForm8962HelpersRow)));
