import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { discoverEligibleTaxBreaksCore, type EligibleTaxBreak } from "./tax-break-discovery-core.js";
import { deriveTaxBreakPatchHint } from "./tax-break-shapes.js";

export type { EligibleTaxBreak } from "./tax-break-discovery-core.js";

export function discoverEligibleTaxBreaks(input: TaxReturnInput, result: TaxCalculationResult): EligibleTaxBreak[] {
  return discoverEligibleTaxBreaksCore(input, result, { derivePatchHint: deriveTaxBreakPatchHint });
}
