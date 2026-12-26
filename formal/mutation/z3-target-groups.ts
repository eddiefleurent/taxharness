export const LINE_AND_PARAMS = ["src/tax/core/line-math.ts", "src/tax/core/params.ts"] as const;

export const CREDIT_WATERFALL_TARGETS = [
  "src/tax/core/individual-adjustments.ts",
  "src/tax/federal-household-credits.ts",
  "src/tax/form-8396.ts",
  "src/tax/schedule-r.ts",
] as const;

export const BUSINESS_LOSS_QBI_TARGETS = [
  "src/tax/form-461.ts",
  "src/tax/qbi-shared-deductions.ts",
  "src/tax/schedule-8812-worksheet-b.ts",
] as const;

export const DEDUCTION_ELECTION_TARGETS = [
  "src/tax/capital-loss-special.ts",
  "src/tax/core/charitable-gifts.ts",
  "src/tax/core/elective-deferrals.ts",
  "src/tax/form-8824-section121.ts",
  "src/tax/irc-1341.ts",
  "src/tax/rental-safe-harbors.ts",
  "src/tax/schedule-c-breaks.ts",
  "src/tax/schedule-c-safe-harbors.ts",
  "src/tax/section-1045.ts",
  "src/tax/section-83i.ts",
  "src/tax/special-adjustments.ts",
  "src/tax/statutory-exclusions.ts",
  "src/tax/trader-mtm.ts",
] as const;

export const CORE_FEDERAL_SYNC_TARGETS = [
  "src/tax/core/charitable-gifts.ts",
  "src/tax/dependent-credits.ts",
  "src/tax/health-exclusions.ts",
  "src/tax/qcd.ts",
  "src/tax/state-tax-refund.ts",
  "src/tax/statutory-exclusions.ts",
] as const;

export const LINE_ITEM_FLOW_TARGETS = [
  "src/tax/dependent-credits-special.ts",
  "src/tax/form-4952.ts",
  "src/tax/form-8396.ts",
  "src/tax/k1-self-employment.ts",
  "src/tax/obbb-deductions.ts",
  "src/tax/pre-nol-deductions.ts",
  "src/tax/qbi-shared-deductions.ts",
] as const;

export const FILER_FACTS_TARGETS = [
  "src/tax/form-4952.ts",
  "src/tax/form-8582.ts",
  "src/tax/obbb-deductions.ts",
  "src/tax/schedule-k1-routing.ts",
  "src/tax/schedule-r.ts",
] as const;

export const CREDITS_FORMS_SYNC_TARGETS = [
  "src/tax/core/form-8962.ts",
  ...new Set([...LINE_ITEM_FLOW_TARGETS, ...FILER_FACTS_TARGETS]),
  "src/tax/form-1099q.ts",
  "src/tax/form-4137-8919.ts",
  "src/tax/form-8815.ts",
  "src/tax/form-8958.ts",
  "src/tax/irc-1341.ts",
  "src/tax/schedule-h.ts",
] as const;

export const CAPITAL_DEFERRAL_SYNC_TARGETS = [
  "src/tax/capital-loss-special.ts",
  "src/tax/form-6252.ts",
  "src/tax/form-8824.ts",
  "src/tax/involuntary-conversion.ts",
  "src/tax/section-1045.ts",
  "src/tax/section-83i.ts",
] as const;

export const FORM_1116_RESOLUTION_TARGETS = [
  "src/tax/form-1116-baskets.ts",
  "src/tax/form-1116-extended.ts",
  "src/tax/form-1116-warnings.ts",
] as const;

export const CREDIT_CARRYOVER_SYNC_TARGETS = [
  "src/tax/carryover-credits.ts",
  "src/tax/core/schedule-h-form-2210-params.ts",
  ...FORM_1116_RESOLUTION_TARGETS,
  "src/tax/foreign-tax-credit.ts",
  "src/tax/form-2555.ts",
  "src/tax/form-5695.ts",
] as const;

export const BUSINESS_DEDUCTIONS_SYNC_TARGETS = [
  "src/tax/form-8582-depreciation.ts",
  "src/tax/occupation-rules.ts",
  "src/tax/rental-safe-harbors.ts",
  "src/tax/schedule-c-breaks.ts",
  "src/tax/schedule-c-safe-harbors.ts",
  "src/tax/se-benefits.ts",
] as const;

export const CAPITAL_ASSETS_SYNC_TARGETS = [
  "src/tax/capital-lot-context.ts",
  "src/tax/crypto-1099da-lots.ts",
  "src/tax/form-1099-da-reconcile.ts",
  "src/tax/home-sale-exclusion.ts",
  "src/tax/opportunity-zones.ts",
  "src/tax/qsbs.ts",
  "src/tax/schedule-d.ts",
] as const;

export const BUSINESS_PROPERTY_SYNC_TARGETS = [
  "src/tax/farm-schedule.ts",
  "src/tax/form-4562-vehicles-costseg.ts",
  "src/tax/form-4562.ts",
  "src/tax/form-4684.ts",
  "src/tax/form-8829.ts",
  "src/tax/oil-gas-breaks.ts",
  "src/tax/oil-gas-fixed-point.ts",
] as const;

export const WASH_MATCHING_TARGETS = [
  "src/tax/wash-sale-ledger.ts",
  "src/tax/wash-sale-holdings.ts",
  "src/tax/wash-sale-chains.ts",
] as const;

const INTAKE_TARGETS = [
  "src/ai/native-pdf/native-pdf-crossfoot.ts",
  "src/ai/native-pdf/native-pdf-statement.ts",
  "src/pipeline/crossfoot.ts",
  "src/pipeline/dedupe-info-returns.ts",
  "src/pipeline/dedupe-lots.ts",
  "src/pipeline/dedupe.ts",
] as const;

export const INDIVIDUAL_RETURN_SYNC_TARGETS = [
  ...INTAKE_TARGETS,
  "src/tax/core-engine.ts",
  ...WASH_MATCHING_TARGETS,
  "src/tax/equity-comp-reconciler.ts",
  "src/tax/core/elective-deferrals.ts",
  "src/tax/ira-deduction.ts",
  "src/tax/core/individual-breaks-params.ts",
  "src/tax/federal-income-sources.ts",
  "src/tax/core/params-years-builders.ts",
  "src/tax/deduction-selection.ts",
  "src/tax/filed-values.ts",
  "src/tax/form-2210.ts",
  "src/tax/form-8606.ts",
  "src/tax/form-8615.ts",
  "src/tax/special-adjustments.ts",
  "src/tax/brackets.ts",
  "src/tax/core/money.ts",
  "src/tax/core/params.ts",
  "src/tax/core/eic-params.ts",
  "src/tax/core/individual-adjustments.ts",
  "src/tax/core/social-security.ts",
  "src/tax/federal-other-taxes.ts",
  "src/tax/form-1040x.ts",
  "src/tax/form-8863-merge.ts",
  "src/tax/individual-credits.ts",
  "src/tax/schedule-a.ts",
  "src/tax/trader-mtm.ts",
] as const;

export const FORM_5329_TARGETS = [
  "src/tax/form-5329-ira-excess.ts",
  "src/tax/form-5329-part1.ts",
  "src/tax/form-5329-part9.ts",
  "src/tax/form-5329.ts",
] as const;

export const QBI_TARGETS = ["src/tax/core/money.ts", "src/tax/form-8995a.ts", "src/tax/qbi-shared-deductions.ts"] as const;

export const K1_TARGETS = [
  "src/tax/k1-qbi.ts",
  "src/tax/k1-self-employment.ts",
  "src/tax/schedule-k1-routing.ts",
  "src/tax/schedule-k1.ts",
] as const;

export const LOSS_AMENDMENT_TARGETS = [
  "src/tax/core/individual-adjustments.ts",
  "src/tax/form-1040x.ts",
  ...FORM_5329_TARGETS,
  "src/tax/form-6781.ts",
  "src/tax/form-8615-worksheet.ts",
  "src/tax/form-982.ts",
  "src/tax/ira-deduction.ts",
  "src/tax/nol-carryforward.ts",
  "src/tax/pre-nol-deductions.ts",
  "src/tax/se-benefits-businesses.ts",
  "src/tax/se-benefits.ts",
  "src/tax/section-1244.ts",
] as const;

export const RECONCILER_TARGETS = [
  ...INTAKE_TARGETS,
  ...WASH_MATCHING_TARGETS,
  "src/tax/equity-comp-reconciler.ts",
  "src/tax/disability-retirement.ts",
  "src/tax/foreign-assets.ts",
  "src/tax/form-2555.ts",
  "src/tax/form-6198.ts",
  "src/tax/form-7203.ts",
  "src/tax/form-8582-depreciation.ts",
  "src/tax/form-8801.ts",
  "src/tax/form-8863-merge.ts",
  "src/tax/form-8949-allocation.ts",
  "src/tax/form-8949-boxes.ts",
  ...K1_TARGETS,
  "src/tax/non-joint-spouse-guards.ts",
  "src/tax/pass-through-gains.ts",
  "src/tax/prior-packet-rollover.ts",
  "src/tax/section-904j.ts",
  "src/tax/wash-sale-rollover.ts",
] as const;

export const SCHEDULE_A_TARGETS = [
  "src/tax/core/line-math.ts",
  "src/tax/core/money.ts",
  "src/tax/core/salt-limit.ts",
  "src/tax/core/tapers.ts",
  "src/tax/schedule-a.ts",
] as const;

export const AST_CHECKS_2_TARGETS = [
  ...LINE_AND_PARAMS,
  "src/tax/core/self-employment.ts",
  "src/tax/form-6251.ts",
] as const;

export const FEDERAL_WORKSHEET_TARGETS = [
  ...LINE_AND_PARAMS,
  "src/tax/form-4562.ts",
  "src/tax/form-4952.ts",
  "src/tax/form-6252.ts",
  "src/tax/form-8824.ts",
  "src/tax/form-8615.ts",
  "src/tax/form-8829.ts",
  "src/tax/schedule-h.ts",
] as const;

export const FEDERAL_GAPS_SWEEP_TARGETS = [
  ...LINE_AND_PARAMS,
  "src/tax/form-6251.ts",
  "src/tax/form-8582.ts",
  "src/tax/form-8995a.ts",
  "src/tax/schedule-a.ts",
] as const;

export const FEDERAL_WORKSHEET_GAPS_TARGETS = [
  ...LINE_AND_PARAMS,
  "src/tax/form-1116-vintages.ts",
  "src/tax/form-6251.ts",
  "src/tax/form-8582.ts",
  "src/tax/form-8995a.ts",
] as const;
