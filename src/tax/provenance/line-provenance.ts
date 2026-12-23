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
  return {
    taxYear: result.federal.taxYear,
    filingStatus: result.filingStatus,
    federal: buildFederalLines(input, result, chainedLots),
    states: buildStateLines(input, result),
  };
}
