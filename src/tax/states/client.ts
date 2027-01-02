import type { LineMath } from "../core/line-math.js";
import { sumSafeCents } from "../core/money.js";
import { ScheduleAInputSchema, type TaxReturnInput } from "../core/schemas.js";
import type { StateFederalContext, StateModuleResolver } from "../core/state-types.js";
import { calculateApportionedStateReturns } from "./apportionment.js";
import { calculateSingleStateWithPtet } from "./ptet-settlement.js";

export {
  calculateApportionedStateReturns,
  roundRatioToFourDecimals,
  summarizeMultiStateReturns,
} from "./apportionment.js";
export {
  bracketTable,
  computeBracketTaxCents,
  computeFlatTaxCents,
  federalBasicStandardDeductionCents,
  federalSaltCapCents,
  positiveNetLongTermGainCents,
  reconcileStateCommunityWithholding,
  stateItemizedDeductionCents,
} from "./brackets.js";
export { reconcileStateCommunityEstimatedPayments } from "./community-property.js";
export {
  appliesPriorYearAndExtensionPayments,
  combinedExtraStatePaymentsCents,
  enteredStateEstimatedPaymentEntries,
  enteredStateEstimatedPayments,
  stateScopeWarnings,
  unusedStateEstimatedPaymentWarnings,
} from "./estimated-payments.js";
export { azDeductionOutcome } from "./jurisdictions/az-deductions.js";
export { caStatedWagesCents } from "./jurisdictions/ca-nr-credits.js";
export { CA_YEARS } from "./jurisdictions/ca-parameters.js";
export { gaItemizes } from "./jurisdictions/ga-itemizing.js";
export { MD_LARGE_SCHEDULE, mdExemptionBreakdown } from "./jurisdictions/md-exemptions.js";
export { isMdDependentTaxpayer } from "./jurisdictions/md-local-credits.js";
export { mdLocalTaxRateDigits } from "./jurisdictions/md-local-rates.js";
export { moFederalTaxDeductionLines } from "./jurisdictions/mo.js";
export { njW2WagesCents } from "./jurisdictions/nj-wages.js";
export { assessNyLocalDuration } from "./jurisdictions/ny-local-duration.js";
export { type OhBusinessIncome, ohBusinessIncome } from "./jurisdictions/oh-business-income.js";
export { orRegularExemptions } from "./jurisdictions/or-exemptions.js";
export { orFederalTaxSubtractionCents } from "./jurisdictions/or-federal-subtraction.js";
export {
  getLoadedStateModule,
  hasStateModuleLoader,
  loadStateModule,
  registerSyncStateModuleResolver,
  resolveRegisteredStateModule,
} from "./loader.js";
export {
  computeMoveDateProration,
  dayOfYear,
  daysInTaxYear,
  isoDateFromDayOfYear,
  summarizePartYearAllocation,
  validatePartYearMoveDates,
} from "./move-dates.js";
export {
  isPriorityOfficialStateCode,
  type PriorityOfficialStateCode,
  type StatePdfExportTier,
  statePdfExportLabel,
  statePdfExportTier,
  statePdfFormLabel,
} from "./pdf-tier.js";
export {
  PROVISIONAL_2026_PARAMS,
  type Provisional2026WarningCode,
  type ProvisionalParamEntry,
  type ProvisionalParamStatus,
  unconfirmedProvisionalParamsFor,
} from "./provisional-params.js";
export {
  isPtetActiveInYear,
  PTET_RULES,
  type PtetAddbackTreatment,
  type PtetCreditRefundability,
  type PtetOstcCreditability,
  type PtetOutOfStateAddbackTreatment,
  ptetOstcCreditabilityFor,
  ptetOutOfStateAddbackTreatmentFor,
  ptetRuleFor,
  type StatePtetRule,
} from "./ptet-rules.js";
export {
  applyPtetCreditSettlement,
  calculateSingleStateWithPtet,
  computeStatePtetSummary,
  inStatePtetAddbackForStateCents,
  k1PtetPaidForStateCents,
  k1PtetScopeWarnings,
  outOfStatePtetAddbackForStateCents,
  ptetAddbackForStateCents,
  ptetExclusionForStateCents,
  resolveOutOfStatePtetForOstc,
  type StatePtetSummary,
} from "./ptet-settlement.js";
export {
  ALL_FILING_STATES,
  CALCULATED_STATES,
  NO_INCOME_TAX_STATES,
  STATE_NAMES,
  type StateSupport,
  stateName,
  stateSupport,
} from "./registry.js";
export { enumerateStateWithholding } from "./state-withholding.js";
export { uncalculatedStateResult } from "./tier-zero.js";
export type {
  ApportionedStateReturn,
  FilingStateCode,
  MultiStateSummary,
  OtherStateTaxCreditItem,
  StateFederalContext,
  StateModule,
  StateModuleOutput,
  StateReturnLine,
  StateReturnResult,
} from "./types.js";
export {
  hasFiledStateGolden,
  isStateFilingStatusFiledGolden,
  isStateFilingStatusVerified,
  STATE_VERIFICATION,
  type StateVerificationFilingStatus,
  type StateVerificationRecord,
  type StateVerificationTier,
  stateVerification,
  stateVerificationTier,
} from "./verification.js";

export function evaluateStateReturns(
  input: TaxReturnInput,
  unmergedCharitableCashCents: number,
  federal: StateFederalContext,
  math: LineMath,
  resolveStateModule: StateModuleResolver,
) {
  const evaluate = (stateInput: TaxReturnInput) => {
    const apportioned = input.partYearStates
      ? calculateApportionedStateReturns(stateInput, input.partYearStates, federal, math, resolveStateModule)
      : undefined;
    const stateOutput = apportioned ?? calculateSingleStateWithPtet(stateInput, federal, math, resolveStateModule);
    const totalTaxCents = sumSafeCents((apportioned?.stateReturns ?? [stateOutput.state]).map((r) => r.totalTaxCents));
    return { apportioned, stateOutput, totalTaxCents };
  };
  const withoutGift = evaluate(input);
  if (unmergedCharitableCashCents <= 0) return withoutGift;
  const scheduleA = ScheduleAInputSchema.parse({ charitableCashCents: unmergedCharitableCashCents });
  const withGift = evaluate({ ...input, scheduleA });
  return withGift.totalTaxCents < withoutGift.totalTaxCents ? withGift : withoutGift;
}
