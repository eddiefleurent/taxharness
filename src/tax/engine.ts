import { mulRateHalfUp, roundToWholeDollarsCents, sumSafeCents } from "./core/money.js";
import type { TaxReturnInputDraft } from "./core/schemas.js";
import { calculateReturnWithState } from "./core-engine.js";
import type { TaxCalculationResult } from "./results.js";
import { registerSyncStateModuleResolver } from "./states/client.js";
import { resolveSyncStateModule } from "./states/index.js";

registerSyncStateModuleResolver(resolveSyncStateModule);

export { computeBracketTax, taxTableMidpointCents } from "./brackets.js";
export type { Form2441Result } from "./core/form-2441.js";
export type { ApportionedStateReturn, StateReturnResult } from "./core/state-types.js";
export type { Form1116PassiveResult } from "./credits.js";
export type { Form2210Result } from "./form-2210.js";
export type { Form4684Result } from "./form-4684.js";
export type { Form4952Result } from "./form-4952.js";
export type { Form5695PartIIResult, Form5695PartIResult, Form5695Result } from "./form-5695.js";
export type { Form6251Result } from "./form-6251.js";
export type { Form6252Result } from "./form-6252.js";
export type { Form8396Result } from "./form-8396.js";
export type { Form8582Result, PassiveActivityResult } from "./form-8582.js";
export type { Form8606Result } from "./form-8606.js";
export type { Form8824Result } from "./form-8824.js";
export type { Form8958LineResult, Form8958Result } from "./form-8958.js";
export type { QbiTradeResult } from "./form-8995a.js";
export type { HomeSaleExclusionResult } from "./home-sale-exclusion.js";
export { verifyInvariants } from "./invariants.js";
export type { InvoluntaryConversionResult } from "./involuntary-conversion.js";
export type { ObbbDeductionsResult } from "./obbb-deductions.js";
export type { QsbsLotResult, QsbsSummaryResult } from "./qsbs.js";
export type {
  Federal1040Result,
  InvariantViolation,
  NcD400Result,
  ScheduleDSummary,
  TaxCalculationResult,
} from "./results.js";
export { mulRateHalfUp, roundToWholeDollarsCents, sumSafeCents };

export function calculateReturn(rawInput: TaxReturnInputDraft): TaxCalculationResult {
  return calculateReturnWithState(rawInput, resolveSyncStateModule);
}
export type {
  LineProvenance,
  ProvenanceAssumption,
  ProvenanceFact,
  ProvenanceStep,
  ReturnProvenance,
  TaxReturnResult,
} from "./provenance/line-provenance.js";
export { buildReturnProvenance } from "./provenance/line-provenance.js";
