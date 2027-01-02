import type { NcD400Result } from "../core/index.js";
import type { LineMath } from "../core/line-math.js";
import type { TaxReturnInput } from "../core/schemas.js";
import { calculateSingleStateWithPtet } from "./client.js";
import { AL_STATE_MODULE } from "./jurisdictions/al.js";
import { AR_STATE_MODULE } from "./jurisdictions/ar.js";
import { AZ_STATE_MODULE } from "./jurisdictions/az.js";
import { CA_STATE_MODULE } from "./jurisdictions/ca.js";
import { CO_STATE_MODULE } from "./jurisdictions/co.js";
import { CT_STATE_MODULE } from "./jurisdictions/ct.js";
import { DC_STATE_MODULE } from "./jurisdictions/dc.js";
import { DE_STATE_MODULE } from "./jurisdictions/de.js";
import { GA_STATE_MODULE } from "./jurisdictions/ga.js";
import { HI_STATE_MODULE } from "./jurisdictions/hi.js";
import { IA_STATE_MODULE } from "./jurisdictions/ia.js";
import { ID_STATE_MODULE } from "./jurisdictions/id.js";
import { IL_STATE_MODULE } from "./jurisdictions/il.js";
import { IN_STATE_MODULE } from "./jurisdictions/in.js";
import { KS_STATE_MODULE } from "./jurisdictions/ks.js";
import { KY_STATE_MODULE } from "./jurisdictions/ky.js";
import { LA_STATE_MODULE } from "./jurisdictions/la.js";
import { MA_STATE_MODULE } from "./jurisdictions/ma.js";
import { MD_STATE_MODULE } from "./jurisdictions/md.js";
import { ME_STATE_MODULE } from "./jurisdictions/me.js";
import { MI_STATE_MODULE } from "./jurisdictions/mi.js";
import { MN_STATE_MODULE } from "./jurisdictions/mn.js";
import { MO_STATE_MODULE } from "./jurisdictions/mo.js";
import { MS_STATE_MODULE } from "./jurisdictions/ms.js";
import { MT_STATE_MODULE } from "./jurisdictions/mt.js";
import { NC_STATE_MODULE } from "./jurisdictions/nc.js";
import { ND_STATE_MODULE } from "./jurisdictions/nd.js";
import { NE_STATE_MODULE } from "./jurisdictions/ne.js";
import { NH_STATE_MODULE } from "./jurisdictions/nh-interest-dividends.js";
import { NJ_STATE_MODULE } from "./jurisdictions/nj.js";
import { NM_STATE_MODULE } from "./jurisdictions/nm.js";
import { NY_STATE_MODULE } from "./jurisdictions/ny.js";
import { OH_STATE_MODULE } from "./jurisdictions/oh.js";
import { OK_STATE_MODULE } from "./jurisdictions/ok.js";
import { OR_STATE_MODULE } from "./jurisdictions/or.js";
import { PA_STATE_MODULE } from "./jurisdictions/pa.js";
import { RI_STATE_MODULE } from "./jurisdictions/ri.js";
import { SC_STATE_MODULE } from "./jurisdictions/sc.js";
import { UT_STATE_MODULE } from "./jurisdictions/ut.js";
import { VA_STATE_MODULE } from "./jurisdictions/va.js";
import { VT_STATE_MODULE } from "./jurisdictions/vt.js";
import { WA_STATE_MODULE } from "./jurisdictions/wa-capgains.js";
import { WI_STATE_MODULE } from "./jurisdictions/wi.js";
import { WV_STATE_MODULE } from "./jurisdictions/wv.js";
import type { FilingStateCode, StateFederalContext, StateModule, StateModuleOutput } from "./types.js";

export { form1099StateWithholdingCents } from "./brackets.js";
export {
  ALL_FILING_STATES,
  type ApportionedStateReturn,
  applyPtetCreditSettlement,
  CALCULATED_STATES,
  calculateApportionedStateReturns,
  computeStatePtetSummary,
  type FilingStateCode,
  inStatePtetAddbackForStateCents,
  isPtetActiveInYear,
  k1PtetPaidForStateCents,
  k1PtetScopeWarnings,
  type MultiStateSummary,
  NO_INCOME_TAX_STATES,
  type OtherStateTaxCreditItem,
  outOfStatePtetAddbackForStateCents,
  PTET_RULES,
  type PtetAddbackTreatment,
  type PtetCreditRefundability,
  type PtetOstcCreditability,
  type PtetOutOfStateAddbackTreatment,
  ptetAddbackForStateCents,
  ptetExclusionForStateCents,
  ptetOstcCreditabilityFor,
  ptetOutOfStateAddbackTreatmentFor,
  ptetRuleFor,
  resolveOutOfStatePtetForOstc,
  roundRatioToFourDecimals,
  STATE_NAMES,
  type StateFederalContext,
  type StateModule,
  type StateModuleOutput,
  type StatePtetRule,
  type StatePtetSummary,
  type StateReturnLine,
  type StateReturnResult,
  type StateSupport,
  stateName,
  stateScopeWarnings,
  stateSupport,
  summarizeMultiStateReturns,
  uncalculatedStateResult,
  unusedStateEstimatedPaymentWarnings,
} from "./client.js";
export { gaAppliedCredits } from "./jurisdictions/ga.js";
export { maFloorlessCharitableDeductionCents } from "./jurisdictions/ma.js";
export { mdDependentCareQualifyingPersons } from "./jurisdictions/md-local-credits.js";
export {
  calculateNcD400,
  NC_PARAMS,
  type NcChildDeductionBracket,
  type NcYearParams,
  ncChildDeductionPerChildCents,
  ncWithheldCents,
} from "./jurisdictions/nc.js";

export const STATE_MODULES: Partial<{ [C in FilingStateCode]: StateModule<C> }> = {
  AL: AL_STATE_MODULE,
  AR: AR_STATE_MODULE,
  AZ: AZ_STATE_MODULE,
  CA: CA_STATE_MODULE,
  CO: CO_STATE_MODULE,
  CT: CT_STATE_MODULE,
  DC: DC_STATE_MODULE,
  DE: DE_STATE_MODULE,
  GA: GA_STATE_MODULE,
  HI: HI_STATE_MODULE,
  IA: IA_STATE_MODULE,
  ID: ID_STATE_MODULE,
  IL: IL_STATE_MODULE,
  IN: IN_STATE_MODULE,
  KS: KS_STATE_MODULE,
  KY: KY_STATE_MODULE,
  LA: LA_STATE_MODULE,
  MA: MA_STATE_MODULE,
  MD: MD_STATE_MODULE,
  ME: ME_STATE_MODULE,
  MI: MI_STATE_MODULE,
  MN: MN_STATE_MODULE,
  MO: MO_STATE_MODULE,
  MS: MS_STATE_MODULE,
  MT: MT_STATE_MODULE,
  NC: NC_STATE_MODULE,
  ND: ND_STATE_MODULE,
  NE: NE_STATE_MODULE,
  NJ: NJ_STATE_MODULE,
  NM: NM_STATE_MODULE,
  NY: NY_STATE_MODULE,
  OH: OH_STATE_MODULE,
  OK: OK_STATE_MODULE,
  OR: OR_STATE_MODULE,
  PA: PA_STATE_MODULE,
  RI: RI_STATE_MODULE,
  SC: SC_STATE_MODULE,
  UT: UT_STATE_MODULE,
  VA: VA_STATE_MODULE,
  VT: VT_STATE_MODULE,
  WI: WI_STATE_MODULE,
  WV: WV_STATE_MODULE,
};

const SPECIAL_RULE_STATE_MODULES: Partial<{ [C in FilingStateCode]: StateModule<C> }> = { NH: NH_STATE_MODULE, WA: WA_STATE_MODULE };

export function resolveSyncStateModule(code: FilingStateCode): StateModule | undefined {
  return STATE_MODULES[code] ?? SPECIAL_RULE_STATE_MODULES[code];
}

export {
  inStateExemptInterestCents,
  muniInterestWarnings,
  outOfStateMuniInterestCents,
  type StateMuniInterestSummary,
  stateMuniInterestSummary,
} from "./muni-interest.js";
export {
  FEDERALLY_EXEMPT_TERRITORIES,
  MUNI_INTEREST_RULES,
  type MuniInterestTreatment,
  muniInterestRuleFor,
  type StateMuniInterestRule,
  UT_RECIPROCAL_EXEMPT_STATES,
} from "./muni-interest-rules.js";
export type { OutOfStatePtetOstcResolution } from "./ptet-settlement.js";

export function calculateStateReturn(
  input: TaxReturnInput,
  federal: StateFederalContext,
  math: LineMath,
): { state: StateModuleOutput["state"]; nc: NcD400Result } {
  return calculateSingleStateWithPtet(input, federal, math, resolveSyncStateModule);
}
