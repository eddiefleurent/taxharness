import type { StateCode, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import { calculateReturnWithState } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { type FilingStateCode, getLoadedStateModule, hasStateModuleLoader, loadStateModule } from "../../tax/states/client.js";

function requiredCalculatedStates(input: TaxReturnInputDraft): FilingStateCode[] {
  const codes = new Set<FilingStateCode>();
  const primary: StateCode = input.state ?? "none";
  if (primary !== "none" && hasStateModuleLoader(primary)) {
    codes.add(primary);
  }
  for (const entry of input.partYearStates ?? []) {
    if (hasStateModuleLoader(entry.state)) {
      codes.add(entry.state);
    }
  }
  return [...codes];
}

export function initialResultFor(sample: TaxReturnInputDraft | null): TaxCalculationResult | null {
  if (!sample) return null;
  const needed = requiredCalculatedStates(sample);
  if (needed.every((code) => getLoadedStateModule(code) !== undefined)) {
    return calculateReturnWithState(sample, getLoadedStateModule);
  }
  return null;
}

export function needsColdCalculation(sample: TaxReturnInputDraft | null, result: TaxCalculationResult | null): boolean {
  return sample !== null && result === null;
}

export async function calculateReturnAsync(input: TaxReturnInputDraft): Promise<TaxCalculationResult> {
  const needed = requiredCalculatedStates(input).filter((code) => !getLoadedStateModule(code));
  if (needed.length > 0) {
    await Promise.all(needed.map((code) => loadStateModule(code)));
  }
  return calculateReturnWithState(input, getLoadedStateModule);
}
