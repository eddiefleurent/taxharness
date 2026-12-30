import type { CapitalLot, TaxReturnInput } from "../core/schemas.js";
import type { TaxCalculationResult } from "../results.js";
import { buildFederalLines } from "./line-provenance-federal.js";
import { buildStateLines } from "./line-provenance-state.js";
import type { ReturnProvenance } from "./line-provenance-types.js";

export type { LineProvenance, ProvenanceAssumption, ProvenanceFact, ProvenanceStep, ReturnProvenance } from "./line-provenance-types.js";
export type TaxReturnResult = TaxCalculationResult;

export function buildReturnProvenance(
  input: TaxReturnInput,
  result: TaxReturnResult,
  chainedLots?: readonly CapitalLot[],
): ReturnProvenance {
  const federal = buildFederalLines(input, result, chainedLots);
  const federalFinals = new Map<string, string>();
  for (const line of federal) {
    const last = line.steps.at(-1);
    if (line.form === "Form 1040" && last) federalFinals.set(line.line, last.id);
    if (["Schedule 3", "Schedule C", "Schedule SE"].includes(line.form) && last) federalFinals.set(`${line.form}::${line.line}`, last.id);
  }
  return {
    taxYear: result.federal.taxYear,
    filingStatus: result.filingStatus,
    federal,
    states: buildStateLines(input, result, federalFinals),
  };
}
