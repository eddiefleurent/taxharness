import type { ScannerCategory } from "./ast-mutants.ts";
import { GRADUATED_STATE_TARGETS } from "./state-mutation-roster.ts";

export interface MutationTarget {
  rel: string;
  slice: readonly string[];
  excludeFunctions?: Readonly<Record<string, string>>;
  excludeConstants?: Readonly<Record<string, string>>;
  disabledCategories?: readonly ScannerCategory[];
}

const NON_COMPUTATIONAL_WARNINGS = "non-computational advisory/warning formatter";
const RUNTIME_GUARD = "runtime input/invariant assertion helper";
const EMPTY_RECORD = "static zero-valued result object factory";
const ZOD_SCHEMA = "Zod input validation schema definition (no tax math)";

export const MUTATION_TARGETS: readonly MutationTarget[] = [
  { rel: "src/ai/native-pdf/native-pdf-crossfoot.ts", slice: ["extraForms.saleIntervals", "extraForms.pipelineCrossfoot"] },
  { rel: "src/ai/native-pdf/native-pdf-statement.ts", slice: ["extraForms.brokerStatement"] },
  { rel: "src/pipeline/crossfoot.ts", slice: ["extraForms.boxReview", "extraForms.pipelineCrossfoot"] },
  { rel: "src/pipeline/dedupe-info-returns.ts", slice: ["extraForms.recordCopies", "extraForms.pipelineDedupe"] },
  { rel: "src/pipeline/dedupe-lots.ts", slice: ["extraForms.lotCopies", "extraForms.pipelineDedupeLots"] },
  { rel: "src/pipeline/dedupe.ts", slice: ["extraForms.recordCopies", "extraForms.pipelineDedupe"] },
  { rel: "src/tax/core-engine.ts", slice: ["extraForms.returnLedger", "extraForms.form8960"] },
  {
    rel: "src/tax/core/schemas-info-returns.ts",
    slice: ["extraForms.form8959", "extraForms.statementBoxes"],
    excludeConstants: {
      W2Schema: ZOD_SCHEMA,
      Form1099IntSchema: ZOD_SCHEMA,
      Form1099DivSchema: ZOD_SCHEMA,
      Form1099GSchema: ZOD_SCHEMA,
      Form1099KSchema: ZOD_SCHEMA,
      FormW2GSchema: ZOD_SCHEMA,
      Form1098ESchema: ZOD_SCHEMA,
      Form1098Schema: ZOD_SCHEMA,
      INFO_RETURN_INPUT_FIELDS: ZOD_SCHEMA,
      Form1099MiscSchema: ZOD_SCHEMA,
    },
  },
  {
    rel: "src/tax/core/tapers.ts",
    slice: ["tapers", "worksheets.scheduleA"],
    excludeFunctions: {
      assertSafeInteger: RUNTIME_GUARD,
      assertBounds: RUNTIME_GUARD,
      toSafeCents: RUNTIME_GUARD,
    },
  },
  { rel: "src/tax/core/salt-limit.ts", slice: ["worksheets.scheduleA"] },
  {
    rel: "src/tax/core/printed-tariff.ts",
    slice: ["printedTariffs"],
    excludeFunctions: {
      assertSafeInteger: RUNTIME_GUARD,
      toSafeCents: RUNTIME_GUARD,
      validateBandConfig: RUNTIME_GUARD,
      validateBrackets: RUNTIME_GUARD,
      validateCeilingMonotonicity: RUNTIME_GUARD,
    },
  },
  { rel: "src/tax/form-8995a.ts", slice: ["qbi", "extraForms.qbiMulti"] },
  { rel: "src/tax/qbi-shared-deductions.ts", slice: ["extraForms.lineItemFlows", "extraForms.qbiMulti"] },
  { rel: "src/tax/core/social-security.ts", slice: ["extraForms.individualLimits", "extraForms.socialSecurity"] },
  { rel: "src/tax/brackets.ts", slice: ["extraForms.taxBrackets", "qdcg", "scheduleDWorksheet"] },
  {
    rel: "src/tax/core/self-employment.ts",
    slice: ["worksheets.se", "extraForms.seIncomeByOwner"],
    excludeFunctions: {
      w2Box3MissingSeWarnings: NON_COMPUTATIONAL_WARNINGS,
    },
  },
  {
    rel: "src/tax/core/eic.ts",
    slice: ["extraForms.eic"],
    excludeConstants: {
      EarnedIncomeCreditInputSchema: ZOD_SCHEMA,
    },
  },
  {
    rel: "src/tax/core/form-8863.ts",
    slice: ["extraForms.form8863"],
    excludeFunctions: {
      form8863Warnings: NON_COMPUTATIONAL_WARNINGS,
    },
    excludeConstants: {
      Form8863StudentSchema: ZOD_SCHEMA,
      Form8863InputSchema: ZOD_SCHEMA,
    },
  },
  {
    rel: "src/tax/core/form-8889.ts",
    slice: ["worksheets.hsa"],
    excludeFunctions: {
      form1099SaWarnings: NON_COMPUTATIONAL_WARNINGS,
    },
  },
  {
    rel: "src/tax/form-6251.ts",
    slice: ["extraForms.form6251", "extraForms.amtWorksheets"],
    excludeFunctions: {
      exposeForm6251: "UI/result visibility projection helper (no tax math)",
    },
  },
  { rel: "src/tax/form-8582.ts", slice: ["extraForms.filerFacts", "worksheets.form8582", "extraForms.form8582Activities"] },
  {
    rel: "src/tax/federal-household-credits.ts",
    slice: ["extraForms.creditWaterfall"],
    excludeFunctions: {
      coloradoCreditBase: "Colorado state-specific credit helper outside federal creditWaterfall Z3 scope",
      schedule3aAdvisory: NON_COMPUTATIONAL_WARNINGS,
    },
    excludeConstants: {
      SCHEDULE_3A_FIRST_TAX_YEAR: "used exclusively by excluded schedule3aAdvisory warning formatter",
    },
  },
  { rel: "src/tax/form-982.ts", slice: ["extraForms.form982"] },
  {
    rel: "src/tax/form-5329.ts",
    slice: ["extraForms.retirementExcise", "extraForms.form5329"],
    excludeFunctions: {
      emptyPartOne: EMPTY_RECORD,
    },
  },
  {
    rel: "src/tax/form-5329-ira-excess.ts",
    slice: ["extraForms.retirementExcise"],
    excludeFunctions: {
      emptyPartThree: EMPTY_RECORD,
      emptyPartFour: EMPTY_RECORD,
    },
  },
  { rel: "src/tax/form-5329-part1.ts", slice: ["extraForms.form5329Part1", "extraForms.form5329", "extraForms.retirementExcise"] },
  {
    rel: "src/tax/form-5329-part9.ts",
    slice: ["extraForms.form5329"],
    excludeFunctions: {
      emptyPartNine: EMPTY_RECORD,
    },
  },
  {
    rel: "src/tax/form-1040x.ts",
    slice: ["extraForms.amendedReturn", "extraForms.form1040x"],
    excludeFunctions: {
      indexStateLines: "state-line diffing metadata helper outside federal Form 1040-X Z3 scope",
      diffStateLines: "state-line diffing metadata helper outside federal Form 1040-X Z3 scope",
      computeTaxMethod: "non-computational tax-method display label formatter",
      amendmentInputs: "Zod schema input parser/validator wrapper",
    },
    excludeConstants: {
      cash: ZOD_SCHEMA,
      StatePaymentSchema: ZOD_SCHEMA,
      AmendmentSchema: ZOD_SCHEMA,
    },
  },
  { rel: "src/tax/form-6781.ts", slice: ["extraForms.form6781"] },
  { rel: "src/tax/section-1244.ts", slice: ["extraForms.section1244"] },
  {
    rel: "src/tax/wash-sale-rollover.ts",
    slice: ["extraForms.washSaleRollover", "extraForms.washRollover"],
    excludeFunctions: {
      washSaleRolloverWarnings: NON_COMPUTATIONAL_WARNINGS,
    },
  },
  {
    rel: "src/tax/prior-packet-rollover.ts",
    slice: ["extraForms.priorPacketRollover"],
    excludeFunctions: {
      citedRow: "evidence citation metadata projection helper",
      rollForwardFromFiledPacket: "Zod draft schema validator and packet rollover wrapper",
    },
  },
  { rel: "src/tax/form-7203.ts", slice: ["extraForms.form7203"] },
  { rel: "src/tax/form-6198.ts", slice: ["extraForms.form6198"] },
  { rel: "src/tax/form-8801.ts", slice: ["extraForms.form8801", "extraForms.amtWorksheets"] },
  {
    rel: "src/tax/schedule-k1.ts",
    slice: ["extraForms.scheduleK1"],
    excludeFunctions: {
      routingForK1Index: "Form 4562 K-1 expansion index lookup outside scheduleK1 Z3 scope",
      detailForK1Index: "Form 4562 K-1 expansion index lookup outside scheduleK1 Z3 scope",
      k1Form4562Inputs: "Form 4562 depreciation integration outside scheduleK1 Z3 scope",
      applyForm4562ToK1s: "Form 4562 depreciation integration outside scheduleK1 Z3 scope",
    },
  },
  { rel: "src/tax/k1-self-employment.ts", slice: ["extraForms.lineItemFlows", "extraForms.scheduleK1", "extraForms.k1SelfEmployment"] },
  { rel: "src/tax/k1-qbi.ts", slice: ["extraForms.scheduleK1", "extraForms.k1Qbi"] },
  { rel: "src/tax/pass-through-gains.ts", slice: ["extraForms.passThroughGains"] },
  {
    rel: "src/tax/foreign-assets.ts",
    slice: ["extraForms.foreignAssets"],
    excludeFunctions: {
      foreignAssetWarnings: NON_COMPUTATIONAL_WARNINGS,
      internationalOutcome: "orchestrator wrapper composing form2555, foreignAssetReporting, and warnings",
    },
  },
  {
    rel: "src/tax/form-2555.ts",
    slice: ["extraForms.form2555", "extraForms.foreignIncomeReturn"],
    excludeFunctions: {
      form2555Warnings: NON_COMPUTATIONAL_WARNINGS,
    },
  },
  { rel: "src/tax/section-904j.ts", slice: ["extraForms.section904j"] },
  {
    rel: "src/tax/schedule-k1-routing.ts",
    slice: ["extraForms.filerFacts", "extraForms.scheduleK1"],
    excludeFunctions: {
      unmergedCharityWarnings: NON_COMPUTATIONAL_WARNINGS,
      scheduleK1Waterfall: "UI/display waterfall summary builder (no tax math)",
      withScheduleK1Waterfall: "UI/display waterfall summary wrapper (no tax math)",
    },
  },
  { rel: "src/tax/pre-nol-deductions.ts", slice: ["extraForms.lineItemFlows", "extraForms.nolCarryforward"] },
  { rel: "src/tax/nol-carryforward.ts", slice: ["extraForms.nolCarryforward"] },
  { rel: "src/tax/form-8615-worksheet.ts", slice: ["extraForms.form8615Worksheet"] },
  {
    rel: "src/tax/obbb-deductions.ts",
    slice: ["extraForms.filerFacts", "extraForms.lineItemFlows", "extraForms.obbb"],
    excludeFunctions: {
      form1040DeductionLines: "static Form 1040 line label formatter",
    },
  },
  {
    rel: "src/tax/schedule-a.ts",
    slice: ["extraForms.itemizedLimits", "worksheets.scheduleA"],
    excludeFunctions: {
      hasEnteredScheduleAEntries: "UI/form entry presence predicate (no tax math)",
      scheduleAWarnings: NON_COMPUTATIONAL_WARNINGS,
    },
  },
  { rel: "src/tax/additional-medicare.ts", slice: ["extraForms.form8959"] },
  { rel: "src/tax/federal-other-taxes.ts", slice: ["extraForms.surtaxLines", "extraForms.form8960"] },
  { rel: "src/tax/individual-credits.ts", slice: ["extraForms.individualLimits", "extraForms.form8880", "extraForms.form8839"] },
  {
    rel: "src/tax/core/form-8962.ts",
    slice: ["extraForms.premiumCreditMonths", "extraForms.form8962"],
    excludeConstants: {
      Form8962MonthSchema: ZOD_SCHEMA,
      Form8962InputSchema: ZOD_SCHEMA,
    },
  },
  { rel: "src/tax/core/capital-adjustments.ts", slice: ["extraForms.form8949"] },
  { rel: "src/tax/schedule-d.ts", slice: ["carry", "extraForms.scheduleDNetting"] },
  { rel: "src/tax/core/line-math.ts", slice: ["tapers", "worksheets.scheduleA"] },
  {
    rel: "src/tax/core/money.ts",
    slice: ["extraForms.centArithmetic", "tapers", "worksheets.scheduleA", "extraForms.qbiMulti"],
    excludeConstants: {
      USD_FORMATTER: "Intl.NumberFormat display currency formatter (no tax math)",
    },
  },
  {
    rel: "src/tax/core/params.ts",
    slice: ["extraForms.statutoryParams", "worksheets.hsa", "worksheets.dependent", "worksheets.se", "extraForms.form1116Baskets", "extraForms.socialSecurity"],
  },
  { rel: "src/tax/core/individual-adjustments.ts", slice: ["extraForms.individualLimits", "extraForms.creditWaterfall"] },
  { rel: "src/tax/core/form-2441.ts", slice: ["extraForms.dependentCareFacts", "extraForms.form2441"] },
  { rel: "src/tax/dependent-credits-special.ts", slice: ["extraForms.lineItemFlows", "worksheets.dependent"] },
  { rel: "src/tax/form-4952.ts", slice: ["extraForms.filerFacts", "extraForms.lineItemFlows", "extraForms.form8960"] },
  { rel: "src/tax/form-8396.ts", slice: ["extraForms.lineItemFlows", "extraForms.creditWaterfall"] },
  { rel: "src/tax/schedule-r.ts", slice: ["extraForms.filerFacts", "extraForms.creditWaterfall"] },
  { rel: "src/tax/form-8863-merge.ts", slice: ["extraForms.studentRecords", "extraForms.form8863Merge"] },
  { rel: "src/tax/disability-retirement.ts", slice: ["extraForms.disabilityRetirement"] },
  { rel: "src/tax/form-8949-allocation.ts", slice: ["extraForms.form8949Allocation"] },
  { rel: "src/tax/form-8949-boxes.ts", slice: ["extraForms.statementBoxes", "extraForms.form8949Allocation"] },
  { rel: "src/tax/non-joint-spouse-guards.ts", slice: ["extraForms.nonJointSpouse"] },
  { rel: "src/tax/form-1116-vintages.ts", slice: ["extraForms.foreignTaxVintages", "extraForms.form1116Baskets"] },
  { rel: "src/tax/form-461.ts", slice: ["extraForms.form461"] },
  { rel: "src/tax/form-8824-section121.ts", slice: [] },
  { rel: "src/tax/trader-mtm.ts", slice: ["extraForms.traderElection"] },
  { rel: "src/tax/core/eic-params.ts", slice: ["extraForms.eicYearTables", "extraForms.eic"] },
  { rel: "src/tax/schedule-8812-worksheet-b.ts", slice: ["extraForms.schedule8812WorksheetB"] },
  {
    rel: "src/tax/se-benefits-businesses.ts",
    slice: ["extraForms.seBenefitsBusinesses"],
    excludeFunctions: {
      seBusinessWarnings: NON_COMPUTATIONAL_WARNINGS,
    },
  },
  { rel: "src/tax/foreign-tax-credit.ts", slice: ["extraForms.form1116", "extraForms.foreignCreditInputs", "extraForms.form1116Baskets"] },
  { rel: "src/tax/form-1116-interest.ts", slice: ["extraForms.form1116", "extraForms.form1116Baskets"] },
  { rel: "src/tax/form-4562.ts", slice: ["extraForms.macrsSection179"] },
  {
    rel: "src/tax/ira-deduction.ts",
    slice: ["extraForms.iraContributions", "extraForms.magiAddBacks"],
    excludeFunctions: {
      formatIraExcessWarningMessage: NON_COMPUTATIONAL_WARNINGS,
    },
  },
  { rel: "src/tax/core/elective-deferrals.ts", slice: ["extraForms.workplaceDeferrals"] },
  { rel: "src/tax/special-adjustments.ts", slice: ["extraForms.specialAdjustments", "extraForms.creditWaterfall"] },
  { rel: "src/tax/form-1095a-coverage.ts", slice: ["extraForms.formCollectionExpansion"] },
  { rel: "src/tax/form-collection-expansion.ts", slice: ["extraForms.formCollectionExpansion"] },
  { rel: "src/tax/federal-state-allocations.ts", slice: ["extraForms.federalStateAllocations"] },
  { rel: "src/tax/core/charitable-gifts.ts", slice: ["extraForms.charitableGifts"] },
  { rel: "src/tax/health-exclusions.ts", slice: ["extraForms.healthExclusions"] },
  { rel: "src/tax/qcd.ts", slice: ["extraForms.qcd"] },
  { rel: "src/tax/state-tax-refund.ts", slice: ["extraForms.stateTaxRefund"] },
  { rel: "src/tax/statutory-exclusions.ts", slice: ["extraForms.statutoryExclusions"] },
  { rel: "src/tax/dependent-credits.ts", slice: ["worksheets.dependent", "extraForms.dependentCredits"] },
  { rel: "src/tax/core/standard-deduction.ts", slice: ["extraForms.standardDeduction"] },
  { rel: "src/tax/core/form-2555-magi.ts", slice: ["extraForms.form2555Magi"] },
  { rel: "src/tax/credits.ts", slice: ["extraForms.excessSocialSecurity"] },
  { rel: "src/tax/federal-adjusted-income-fixed-point.ts", slice: ["extraForms.incomeFixedPoint"] },
  { rel: "src/tax/form-1116-gross-income.ts", slice: ["extraForms.form1116GrossIncome"] },
  { rel: "src/tax/federal-deductions.ts", slice: ["extraForms.federalDeductions"] },
  { rel: "src/tax/se-health-ptc-iteration.ts", slice: ["extraForms.premiumDeduction"] },
  { rel: "src/tax/form-1099q.ts", slice: ["extraForms.form1099q"], excludeFunctions: { formatCapCents: NON_COMPUTATIONAL_WARNINGS } },
  { rel: "src/tax/form-4137-8919.ts", slice: ["extraForms.form4137_8919"] },
  { rel: "src/tax/form-8815.ts", slice: ["extraForms.form8815"] },
  { rel: "src/tax/form-8958.ts", slice: ["extraForms.form8958"] },
  { rel: "src/tax/irc-1341.ts", slice: ["extraForms.irc1341"] },
  { rel: "src/tax/schedule-h.ts", slice: ["extraForms.scheduleH"] },
  { rel: "src/tax/capital-loss-special.ts", slice: ["extraForms.capitalLossSpecial"] },
  { rel: "src/tax/form-6252.ts", slice: ["extraForms.form6252"] },
  { rel: "src/tax/form-8824.ts", slice: ["extraForms.form8824"] },
  { rel: "src/tax/involuntary-conversion.ts", slice: ["extraForms.involuntaryConversion"] },
  { rel: "src/tax/section-1045.ts", slice: ["extraForms.section1045"] },
  { rel: "src/tax/section-83i.ts", slice: ["extraForms.section83i"] },
  { rel: "src/tax/carryover-credits.ts", slice: ["extraForms.carryoverCredits"] },
  { rel: "src/tax/core/schedule-h-form-2210-params.ts", slice: ["extraForms.scheduleH", "extraForms.householdEstimateParams"] },
  { rel: "src/tax/form-1116-baskets.ts", slice: ["extraForms.form1116Baskets", "extraForms.form1116Resolution"] },
  { rel: "src/tax/form-1116-extended.ts", slice: ["extraForms.form1116Baskets", "extraForms.form1116Resolution"] },
  { rel: "src/tax/form-1116-warnings.ts", slice: ["extraForms.form1116Baskets", "extraForms.form1116Resolution"] },
  { rel: "src/tax/form-5695.ts", slice: ["extraForms.form5695Credits"] },
  { rel: "src/tax/occupation-rules.ts", slice: ["extraForms.occupationRules"] },
  { rel: "src/tax/rental-safe-harbors.ts", slice: ["extraForms.rentalSafeHarbors"] },
  { rel: "src/tax/form-8582-depreciation.ts", slice: ["extraForms.form8582Depreciation", "extraForms.form8582DepreciationFull"] },
  { rel: "src/tax/se-benefits.ts", slice: ["extraForms.seBenefits"] },
  { rel: "src/tax/schedule-c-safe-harbors.ts", slice: ["extraForms.scheduleCSafeHarbors"] },
  { rel: "src/tax/schedule-c-breaks.ts", slice: ["extraForms.scheduleCBreaks"] },
  { rel: "src/tax/qsbs.ts", slice: ["extraForms.qsbsExclusion"] },
  { rel: "src/tax/home-sale-exclusion.ts", slice: ["extraForms.homeSaleExclusion"] },
  { rel: "src/tax/opportunity-zones.ts", slice: ["extraForms.opportunityZones"] },
  { rel: "src/tax/form-1099-da-reconcile.ts", slice: ["extraForms.form1099DaReconcile"] },
  { rel: "src/tax/capital-lot-context.ts", slice: ["extraForms.capitalLotContext"] },
  { rel: "src/tax/crypto-1099da-lots.ts", slice: ["extraForms.walletBasis"] },
  { rel: "src/tax/farm-schedule.ts", slice: ["extraForms.farmSchedule"] },
  { rel: "src/tax/form-4562-vehicles-costseg.ts", slice: ["extraForms.vehicleCostSegregation"] },
  { rel: "src/tax/form-4684.ts", slice: ["extraForms.casualtyLoss"] },
  { rel: "src/tax/form-8829.ts", slice: ["extraForms.homeOffice"] },
  { rel: "src/tax/oil-gas-breaks.ts", slice: ["extraForms.oilGasProperties"] },
  { rel: "src/tax/oil-gas-fixed-point.ts", slice: ["extraForms.oilGasIncomeLimit"] },
  { rel: "src/tax/core/params-years-builders.ts", slice: ["extraForms.yearTableBuilders"] },
  { rel: "src/tax/deduction-selection.ts", slice: ["extraForms.itemizeOrStandard"] },
  { rel: "src/tax/filed-values.ts", slice: ["extraForms.filedReturnLines"] },
  { rel: "src/tax/form-2210.ts", slice: ["extraForms.estimatedTaxPenalty"] },
  { rel: "src/tax/form-2210-schedule-ai.ts", slice: ["extraForms.estimatedTaxPenalty"] },
  { rel: "src/tax/form-8606.ts", slice: ["extraForms.retirementIncome"] },
  { rel: "src/tax/core/individual-breaks-params.ts", slice: ["extraForms.breakTables"] },
  { rel: "src/tax/federal-income-sources.ts", slice: ["extraForms.incomeRouting"] },
  { rel: "src/tax/equity-comp-reconciler.ts", slice: ["extraForms.equityReview", "extraForms.equityCompReconciler"] },
  { rel: "src/tax/wash-sale-chains.ts", slice: ["extraForms.washMatching", "extraForms.washSaleChains"] },
  { rel: "src/tax/wash-sale-revisions.ts", slice: ["extraForms.washMatching", "extraForms.washSaleChains"] },
  { rel: "src/tax/wash-sale-holdings.ts", slice: ["extraForms.washIndex"] },
  { rel: "src/tax/wash-sale-ledger.ts", slice: ["extraForms.washIndex", "extraForms.washMatching"] },
  { rel: "src/tax/form-8615.ts", slice: ["extraForms.kiddieTax"] },
  { rel: "src/tax/core/safe-harbor-calculators.ts", slice: ["extraForms.safeHarborCalculators"] },
  { rel: "src/tax/core/section-501c18d.ts", slice: ["extraForms.section501c18d"] },
  { rel: "src/tax/core/form-1099r-helpers.ts", slice: ["extraForms.form1099rHelpers"] },
  ...GRADUATED_STATE_TARGETS,
];
