import type { EngineWarningCode } from "../core/engine-warning.js";
import type { FilingStateCode } from "./types.js";

export type MuniInterestTreatment = "out_of_state_taxable" | "all_muni_taxable" | "all_muni_exempt" | "reciprocal_taxable";

export const FEDERALLY_EXEMPT_TERRITORIES: ReadonlySet<string> = new Set(["PR", "GU", "VI", "AS", "MP"]);

export const UT_RECIPROCAL_EXEMPT_STATES: ReadonlySet<string> = new Set([
  "UT",
  "AK",
  "DC",
  "FL",
  "IN",
  "ND",
  "NH",
  "NV",
  "SD",
  "TN",
  "TX",
  "WA",
  "WY",
]);

type MuniWarningCode = Extract<
  EngineWarningCode,
  "STATE_MUNI_BOND_STATE_REVIEW" | "NJ_MUNI_BOND_STATE_REVIEW" | "PA_MUNI_BOND_STATE_REVIEW"
>;

export interface StateMuniInterestRule {
  readonly state: FilingStateCode;
  readonly treatment: MuniInterestTreatment;
  readonly useBondIssuerStateOnly?: boolean;
  readonly warningCode?: MuniWarningCode;
  readonly minFundAssetPercent?: number;
  readonly thresholdAppliesToTerritoryDivs?: boolean;
  readonly disallowsTerritoryFundPassthrough?: boolean;
}

const outOfStateTaxable = (
  state: FilingStateCode,
  options?: {
    readonly useBondIssuerStateOnly?: boolean;
    readonly warningCode?: MuniWarningCode;
    readonly minFundAssetPercent?: number;
    readonly thresholdAppliesToTerritoryDivs?: boolean;
  },
): StateMuniInterestRule => ({
  state,
  treatment: "out_of_state_taxable",
  ...(options?.useBondIssuerStateOnly ? { useBondIssuerStateOnly: true } : {}),
  ...(options?.warningCode ? { warningCode: options.warningCode } : {}),
  ...(options?.minFundAssetPercent !== undefined ? { minFundAssetPercent: options.minFundAssetPercent } : {}),
  ...(options?.thresholdAppliesToTerritoryDivs ? { thresholdAppliesToTerritoryDivs: true } : {}),
});

const allMuniTaxable = (
  state: FilingStateCode,
  options?: { readonly disallowsTerritoryFundPassthrough?: boolean },
): StateMuniInterestRule => ({
  state,
  treatment: "all_muni_taxable",
  ...(options?.disallowsTerritoryFundPassthrough ? { disallowsTerritoryFundPassthrough: true } : {}),
});

const allMuniExempt = (state: FilingStateCode): StateMuniInterestRule => ({ state, treatment: "all_muni_exempt" });

const reciprocalTaxable = (state: FilingStateCode): StateMuniInterestRule => ({ state, treatment: "reciprocal_taxable" });

export const MUNI_INTEREST_RULES: Partial<Record<FilingStateCode, StateMuniInterestRule>> = {
  AL: outOfStateTaxable("AL"),
  AR: outOfStateTaxable("AR"),
  AZ: outOfStateTaxable("AZ"),
  CA: outOfStateTaxable("CA", { minFundAssetPercent: 50, thresholdAppliesToTerritoryDivs: true }),
  CO: outOfStateTaxable("CO"),
  CT: outOfStateTaxable("CT"),
  DC: allMuniExempt("DC"),
  DE: outOfStateTaxable("DE"),
  GA: outOfStateTaxable("GA"),
  HI: outOfStateTaxable("HI"),
  IA: allMuniTaxable("IA"),
  ID: outOfStateTaxable("ID"),
  IL: allMuniTaxable("IL", { disallowsTerritoryFundPassthrough: true }),
  IN: allMuniExempt("IN"),
  KS: outOfStateTaxable("KS"),
  KY: outOfStateTaxable("KY"),
  LA: outOfStateTaxable("LA"),
  MA: outOfStateTaxable("MA"),
  MD: outOfStateTaxable("MD"),
  ME: outOfStateTaxable("ME"),
  MI: outOfStateTaxable("MI"),
  MN: outOfStateTaxable("MN", { minFundAssetPercent: 95 }),
  MO: outOfStateTaxable("MO"),
  MS: outOfStateTaxable("MS"),
  MT: outOfStateTaxable("MT"),
  NC: outOfStateTaxable("NC"),
  ND: allMuniExempt("ND"),
  NE: outOfStateTaxable("NE"),
  NJ: outOfStateTaxable("NJ", { warningCode: "NJ_MUNI_BOND_STATE_REVIEW", minFundAssetPercent: 80, thresholdAppliesToTerritoryDivs: true }),
  NM: outOfStateTaxable("NM"),
  NY: outOfStateTaxable("NY"),
  OH: outOfStateTaxable("OH"),
  OK: allMuniTaxable("OK"),
  OR: outOfStateTaxable("OR"),
  PA: outOfStateTaxable("PA", { useBondIssuerStateOnly: true, warningCode: "PA_MUNI_BOND_STATE_REVIEW" }),
  RI: outOfStateTaxable("RI"),
  SC: outOfStateTaxable("SC"),
  UT: reciprocalTaxable("UT"),
  VA: outOfStateTaxable("VA"),
  VT: outOfStateTaxable("VT"),
  WI: allMuniTaxable("WI"),
  WV: outOfStateTaxable("WV"),
};

export function muniInterestRuleFor(state: FilingStateCode): StateMuniInterestRule | undefined {
  return MUNI_INTEREST_RULES[state];
}
