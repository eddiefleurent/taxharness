import { type TaxReturnInput, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../tax/core/schemas.js";
import { buildReturnProvenance, type ReturnProvenance } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";

type ParsedReturnInput = ReturnType<typeof TaxReturnInputSchema.safeParse>;

const parsedInputCache = new WeakMap<TaxReturnInputDraft, ParsedReturnInput>();
const provenanceCache = new WeakMap<TaxReturnInput, WeakMap<TaxCalculationResult, ReturnProvenance>>();

export function parseTaxReturnInput(input: TaxReturnInputDraft): ParsedReturnInput {
  const cached = parsedInputCache.get(input);
  if (cached !== undefined) return cached;
  const parsed = TaxReturnInputSchema.safeParse(input);
  parsedInputCache.set(input, parsed);
  return parsed;
}

export function getCachedReturnProvenance(input: TaxReturnInput, result: TaxCalculationResult): ReturnProvenance {
  let byResult = provenanceCache.get(input);
  const cached = byResult?.get(result);
  if (cached !== undefined) return cached;
  const provenance = buildReturnProvenance(input, result);
  if (!byResult) {
    byResult = new WeakMap<TaxCalculationResult, ReturnProvenance>();
    provenanceCache.set(input, byResult);
  }
  byResult.set(result, provenance);
  return provenance;
}
