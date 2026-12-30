export const GRADUATED_STATE_TARGETS: readonly { readonly rel: string; readonly slice: readonly string[] }[] = [
  { rel: "src/tax/states/part-year-methods.ts", slice: ["extraForms.statePartYearMethods"] },
  { rel: "src/tax/states/ostc-drafts.ts", slice: ["extraForms.stateOstcDrafts"] },
  { rel: "src/tax/states/ostc-eligibility.ts", slice: ["extraForms.stateOstcEligibility"] },
  { rel: "src/tax/states/ostc-income-share.ts", slice: ["extraForms.stateOstcShares", "extraForms.stateOstcCredits"] },
  { rel: "src/tax/states/other-state-tax-credit.ts", slice: ["extraForms.stateOstcCredits"] },
  { rel: "src/tax/states/apportionment-ratio.ts", slice: ["extraForms.stateApportionmentRatio"] },
  { rel: "src/tax/states/brackets.ts", slice: ["extraForms.stateBrackets"] },
  { rel: "src/tax/states/move-dates.ts", slice: ["extraForms.stateMoveDates"] },
  { rel: "src/tax/states/muni-interest.ts", slice: ["extraForms.stateMuniInterest"] },
  { rel: "src/tax/states/ptet-out-of-state.ts", slice: ["extraForms.statePtetOutOfState"] },
  { rel: "src/tax/states/ptet-settlement.ts", slice: ["extraForms.statePtetSettlement"] },
];

export const STATE_PENDING_ANCHORS: readonly string[] = [
  "src/tax/states/casualty-loss.ts",
  "src/tax/states/community-property.ts",
  "src/tax/states/dependent-care-benefits.ts",
  "src/tax/states/itemized-deductions.ts",
  "src/tax/states/own-state-refund.ts",
  "src/tax/states/treasury-dividends.ts",
];
