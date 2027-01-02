export const GRADUATED_STATE_TARGETS: readonly { readonly rel: string; readonly slice: readonly string[] }[] = [
  { rel: "src/tax/states/part-year-methods.ts", slice: ["extraForms.statePartYearMethods"] },
  { rel: "src/tax/states/ostc-drafts.ts", slice: ["extraForms.stateOstcDrafts"] },
  { rel: "src/tax/states/ostc-eligibility.ts", slice: ["extraForms.stateOstcEligibility"] },
  { rel: "src/tax/states/ostc-income-share.ts", slice: ["extraForms.stateOstcShares", "extraForms.stateOstcCredits"] },
  { rel: "src/tax/states/other-state-tax-credit.ts", slice: ["extraForms.stateOstcCredits"] },
  { rel: "src/tax/states/apportionment-input-conflict.ts", slice: ["extraForms.stateApportionmentInputConflict"] },
  { rel: "src/tax/states/apportionment-ratio.ts", slice: ["extraForms.stateApportionmentRatio"] },
  { rel: "src/tax/states/apportionment-summary.ts", slice: ["extraForms.stateApportionmentSummary"] },
  { rel: "src/tax/states/apportionment.ts", slice: ["extraForms.stateApportionment"] },
  { rel: "src/tax/states/brackets.ts", slice: ["extraForms.stateBrackets"] },
  { rel: "src/tax/states/move-dates.ts", slice: ["extraForms.stateMoveDates"] },
  { rel: "src/tax/states/muni-interest.ts", slice: ["extraForms.stateMuniInterest"] },
  { rel: "src/tax/states/ptet-out-of-state.ts", slice: ["extraForms.statePtetOutOfState"] },
  { rel: "src/tax/states/ptet-settlement.ts", slice: ["extraForms.statePtetSettlement"] },
  { rel: "src/tax/states/casualty-loss.ts", slice: ["extraForms.stateCasualtyLoss"] },
  { rel: "src/tax/states/community-property.ts", slice: ["extraForms.stateCommunityProperty"] },
  { rel: "src/tax/states/dependent-care-benefits.ts", slice: ["extraForms.stateDependentCareBenefits"] },
  { rel: "src/tax/states/itemized-deductions.ts", slice: ["extraForms.stateItemizedDeductions"] },
  { rel: "src/tax/states/own-state-refund.ts", slice: ["extraForms.stateOwnRefund"] },
  { rel: "src/tax/states/treasury-dividends.ts", slice: ["extraForms.stateTreasuryDividends"] },
];

export const STATE_PENDING_ANCHORS: readonly string[] = [];
