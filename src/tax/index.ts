export { ATTACHED_IRS_FORMS } from "./attached-irs-forms.js";
export { computePreferentialBracketTax, computeScheduleBracketTax } from "./brackets.js";
export { soleBusinessNecReceipts, standaloneOilGasRoyaltiesFor } from "./business-investor-breaks.js";
export {
  type CapitalLossSpecialEvaluation,
  type CapitalLossSpecialResult,
  calculateCapitalLossSpecial,
  type NonbusinessBadDebtResult,
  type WorthlessSecurityResult,
} from "./capital-loss-special.js";
export { capitalDateWarnings, washSaleChainComplexityWarning } from "./capital-warnings.js";
export { hydrateCarryovers } from "./carryover-hydration.js";
export { GIFT_ANNUITY_LOT_PATTERN } from "./core/charitable-gifts.js";
export {
  type EngineWarningCode,
  effectiveHsaMonths,
  effectiveWashSaleCents,
  FILING_STATUS_LABELS,
  type FilingStateCode,
  type Form1040LineLabels,
  type Form2555MagiContext,
  form1040LineLabels,
  form8949AdjustmentCents,
  form8949AdjustmentCode,
  form8949GainLossCents,
  type HsaDeductionResult,
  IN_COUNTIES,
  type InCounty,
  isBlockingWarningCode,
  type MctmtZone,
  MD_COUNTIES,
  type MdCounty,
  makeLineMath,
  type ObbbStepPhaseoutCap,
  type ReturnTaxParams,
  resolveForm2555MagiContext,
  resolveForm2555NiitMagi,
  type Schedule2LineLabels,
  schedule2LineLabels,
  TAX_PARAMS,
  type TaxBracket,
  taxParamsFor,
  WARNING_READINESS_POLICY,
  type WarningReadinessDisposition,
  type WarningReadinessPolicy,
  warningReadinessPolicy,
} from "./core/index.js";
export { individualBreaksParamsFor } from "./core/individual-breaks-params.js";
export { BUSINESS_INVESTOR_PARAMS, businessInvestorParamsFor } from "./core/params.js";
export { federalStandardDeductionForReturn } from "./core/standard-deduction.js";
export { calculateReturnWithState } from "./core-engine.js";
export {
  claimedForm8863Students,
  type Form8962ReadinessIssue,
  form8962ReadinessIssue,
  isForm8863Complete,
  isForm8863StudentComplete,
  isScheduleEicComplete,
} from "./credit-readiness.js";
export type { Form1116PassiveResult } from "./credits.js";
export {
  buildSanitizedCrossCheckReport,
  CROSS_CHECK_STATUS_LABELS,
  type CrossCheckReport,
  type CrossCheckStatus,
  compareAgainstFiled1040,
  type Filed1040LineKey,
  type Filed1040Lines,
  form1040CrossCheckLineSpecs,
  type TaxReturnResult,
} from "./cross-check-1040.js";
export {
  assignWalletBasis,
  isMissingBasisDisposal,
  type WalletBasisAssignment,
  type WalletBasisResult,
  type WalletLotMethod,
  type WalletLotOptions,
  type WalletShortfall,
  walletKey,
} from "./crypto-1099da-lots.js";
export type { Schedule8812 } from "./dependent-credits.js";
export {
  applyEquityCompFixes,
  type EquityCompReconciliation,
  type EquityLotReconciliation,
  equityCompWarnings,
  fixedEquityLot,
  reconcileEquityComp,
} from "./equity-comp-reconciler.js";
export {
  type AttachedIrsForm,
  type AttachedIrsForms,
  type FamilyFilingItem,
  familyFilingReadiness,
  form1040Line16Box3,
  form1040Line32OtherPaymentsCents,
  form1040ManualSteps,
  SCHEDULE_8812_IDENTITY,
  SCHEDULE_8812_TEMPLATE_MISSING,
  scheduleDRateGainReviewNeeded,
  scheduleOneAdditionalIncomeCents,
  scheduleThreeCreditsCents,
  scheduleThreePaymentsCents,
  scheduleTwoPartTwoTaxCents,
} from "./family-filing-readiness.js";
export { calculateScheduleF, calculateScheduleJ, type ScheduleFResult, type ScheduleJResult } from "./farm-schedule.js";
export { calculateNetInvestmentIncomeTax } from "./federal-other-taxes.js";
export { parseFiled1040Amount, parseFiled1040LinesFromText } from "./filed-1040-text.js";
export {
  type CarryoverCitation,
  type CarryoverCitationField,
  confirmedPacketLines,
  DeferredWashLotExtractSchema,
  type FiledLineEvidence,
  FiledLineEvidenceSchema,
  type FiledPacketDraft,
  FiledPacketDraftSchema,
  type PriorYearCarryoverExtract,
  PriorYearCarryoverExtractSchema,
} from "./filed-packet-evidence.js";
export { type FiledValues, FiledValuesSchema, freezeValues } from "./filed-values.js";
export {
  type FilingReadiness,
  type FilingReadinessOptions,
  type FilingReadinessReason,
  filingReadiness,
  hasUnresolvedW2Owners,
  isTemplateOutageOnlyReadiness,
  isTemplateOutageReason,
  isW2Jurisdiction,
  markUnresolvedW2Owners,
} from "./filing-readiness.js";
export {
  calculateForm461,
  type Form461Evaluation,
  type Form461Result,
  type Form461SourceAmounts,
  mergeExcessBusinessLossIntoNolCarryforward,
} from "./form-461.js";
export { calculateForm982, type Form982Result } from "./form-982.js";
export {
  type Form1040BalanceLines,
  form1040BalanceLines,
  form1040Line1aCents,
  form1040Line38PenaltyCents,
  form1040NetBalanceCents,
} from "./form-1040-balance.js";
export {
  type AmendmentDependentLine30Flags,
  type AmendmentDependentRow,
  type AmendmentDependents,
  type AmendmentRefundableCredits,
  type AmendmentReport,
  type AmendmentRow,
  AmendmentSchema,
  amendmentInputs,
  calculateAmendment,
  hasSchedule1ADeductions,
  type StateAmendmentReport,
  type StateAmendmentRow,
  type StateAmendmentSettlement,
} from "./form-1040x.js";
export { statesMissingPaymentHistory } from "./form-1040x-state-payments.js";
export * from "./form-1095a-coverage.js";
export * from "./form-2210.js";
export { form2555PersonResult } from "./form-2555.js";
export { applyScheduleEDepreciation, calculateForm4562, type Form4562AssetResult, type Form4562Result } from "./form-4562.js";
export { classifyVehicleCategory, expandCostSegregationAssets } from "./form-4562-vehicles-costseg.js";
export { calculateForm4684, type Form4684Result } from "./form-4684.js";
export { calculateForm4952, type Form4952Result, investmentCapitalGains } from "./form-4952.js";
export {
  applyForm5329IraExcessParts,
  calculateForm5329,
  calculateRetirementWithForm5329,
  type Form5329CalculationOutput,
} from "./form-5329.js";
export {
  FORM_5329_EXCEPTION_OPTIONS,
  type Form5329ExceptionOption,
  type Form5329FormBreakdown,
  type Form5329OwnerResult,
  type Form5329PartFourOwnerResult,
  type Form5329PartNineOwnerResult,
  type Form5329PartOneOwnerResult,
  type Form5329PartThreeOwnerResult,
  type Form5329Result,
} from "./form-5329-types.js";
export {
  calculateForm5695PartI,
  calculateForm5695PartII,
  combineForm5695,
  type Form5695PartIIResult,
  type Form5695PartIResult,
  type Form5695Result,
} from "./form-5695.js";
export { calculateForm6251Line7Tax, calculateForm6251PartThree } from "./form-6251.js";
export { calculateForm6252, type Form6252Result } from "./form-6252.js";
export { calculateForm6781, type Form6781Result } from "./form-6781.js";
export { computeForm8582MagiCents, form8582AddsBackHalfSeTax, form8582ExclusionAddBackCents } from "./form-8582.js";
export {
  type Form8606Result,
  isCoveredTraditionalDistribution,
  isEarlyDistribution,
  isIraDistribution,
  isSubjectToEarlyDistributionPenalty,
  taxableAmountFor1099R,
} from "./form-8606.js";
export { calculateForm8815, type Form8815Result } from "./form-8815.js";
export { calculateForm8824, type Form8824Result } from "./form-8824.js";
export { applyRevProc200514Coordination } from "./form-8824-section121.js";
export { FORM_8829_SIMPLIFIED_MAX_DEDUCTION_CENTS } from "./form-8829.js";
export { type Form8863Input, type Form8863Student, mergeForm8863, mergeForm8863WithStats } from "./form-8863-merge.js";
export * from "./form-8949-allocation.js";
export {
  form8949Box,
  LONG_TERM_LINE_BOXES,
  lotsInBoxes,
  type ReportingBox,
  SHORT_TERM_LINE_BOXES,
} from "./form-8949-boxes.js";
export {
  calculateForm8958,
  evaluateForm8958,
  type Form8958LineKey,
  type Form8958LineResult,
  type Form8958NamedLineKey,
  type Form8958ReportedSummary,
  type Form8958Result,
} from "./form-8958.js";
export { type Form8962DraftInput, mergeForm8962 } from "./form-8962-merge.js";
export { expandFormCollections } from "./form-collection-expansion.js";
export type { EngineWarning } from "./guards.js";
export * from "./holding-period.js";
export { calculateHomeSaleExclusion, type HomeSaleExclusionResult } from "./home-sale-exclusion.js";
export { individualBreakAmounts } from "./individual-breaks.js";
export { internationalTransferLines } from "./international-transfer-lines.js";
export { interviewChecklist, resultLabels } from "./interview/checklist.js";
export {
  documentKey,
  documentLabels,
  type ExpectedDocument,
  type Inventory,
  InventorySchema,
  mergeInventory,
  openingInventory,
  reconcileInventory,
} from "./interview/inventory.js";
export { type Answers, type PriorHints, planInterview } from "./interview/plan.js";
export {
  AnswersSchema,
  EXPECTED_CATEGORIES,
  type ExpectedCategory,
  InterviewArgs,
  MAX_PRIOR_1040_TEXT_CHARS,
} from "./interview/schema.js";
export {
  applyEquityCompFixesForReturn,
  buildWalletBasisDiffRows,
  type EquityCompReturnReconciliation,
  excludesSpouseForInput,
  filterEquityReconciliation,
  groupWashSaleLinksBySecurity,
  inspectWashSaleRows,
  type LotDiffRow,
  previewWalletBasisForReturn,
  reconcileEquityCompForReturn,
  type WalletBasisPreviewData,
} from "./investor-workflows.js";
export {
  calculateInvoluntaryConversion,
  type InvoluntaryConversionResult,
  replacementPeriodYearsFor,
} from "./involuntary-conversion.js";
export { evaluateIrc1341, IRC_1341_THRESHOLD_CENTS, type Irc1341Result } from "./irc-1341.js";
export { k1PtpIncomeCents } from "./k1-qbi.js";
export { k1SeEarnings } from "./k1-self-employment.js";
export { calculateNolCarryforward, type NolCarryforwardResult } from "./nol-carryforward.js";
export { form1040DeductionLines, nonItemizerCharitableDeductionCents, scheduleOneADeductionsCents } from "./obbb-deductions.js";
export {
  type ClergyTaxResult,
  calculatePublicSafety402l,
  evaluateClergyTax,
  IRC_402L_ANNUAL_CAP_CENTS,
  type PublicSafety402lResult,
} from "./occupation-rules.js";
export {
  calculateOilGasBreaks,
  type OilGasBreaksEvaluation,
  type OilGasBreaksResult,
  type OilGasPropertyResult,
} from "./oil-gas-breaks.js";
export {
  applyOpportunityZones,
  type OpportunityZoneEvaluation,
  type OpportunityZoneResult,
  type OpportunityZoneRowResult,
  QOF_DESC_PATTERN,
} from "./opportunity-zones.js";
export { passThroughProvenanceLines, passThroughTransferLines } from "./pass-through-transfer-lines.js";
export { type PacketSafeHarbor, rollForwardFromFiledPacket } from "./prior-packet-rollover.js";
export {
  applyPriorReturnSummaryToInput,
  isPriorYear1040Text,
  normalizePriorSummary,
  type PriorSummaryInput,
  PriorSummaryInputSchema,
  type PriorYearReturnSummary,
  PriorYearReturnSummarySchema,
  parsePriorYear1040Text,
  priorSummaryFromFiledPacket,
  priorSummaryToDiffContext,
  priorSummaryToHints,
} from "./prior-return-summary.js";
export {
  buildReturnProvenance,
  type LineProvenance,
  type ProvenanceAssumption,
  type ProvenanceFact,
  type ProvenanceStep,
  type ReturnProvenance,
} from "./provenance/line-provenance.js";
export { schedule2AdditionalMedicareCents } from "./provenance/line-provenance-business.js";
export { extractQbiWagesAndUbia, resolveTradeW2AndUbia } from "./qbi-inputs.js";
export { applyQsbsToLots, type QsbsLotResult, type QsbsSummaryResult } from "./qsbs.js";
export { analyzeReturnGaps, type PriorReturnDiffContext } from "./quick-check.js";
export { evaluateHsaEligibility, evaluateIraEligibility } from "./quick-check-eligibility.js";
export { buildCalculationReceipts, type CalculationReceipt } from "./receipts.js";
export {
  evaluateRentalSafeHarbors,
  evaluateSmallLandlordSafeHarbor,
  isShortTermRentalActivity,
  isShortTermRentalNonPassive,
} from "./rental-safe-harbors.js";
export { hasEnteredScheduleAEntries } from "./schedule-a.js";
export * from "./schedule-a-seed.js";
export {
  calculateSection195StartupCosts,
  effectiveScheduleCCarAndTruckCents,
  effectiveScheduleCMealsCents,
  resolveScheduleCBusinessForYear,
  type ScheduleCBreaksSummary,
  type ScheduleCBusinessBreakResult,
  type Section195StartupResult,
  summarizeScheduleCBreaks,
} from "./schedule-c-breaks.js";
export {
  calculateScheduleCAugustaRule,
  calculateScheduleCBusinessTravel,
  calculateScheduleCDeMinimis,
  calculateScheduleCPhoneInternet,
  calculateScheduleCWorkClothes,
  evaluateScheduleCSafeHarbors,
} from "./schedule-c-safe-harbors.js";
export { expandScheduleK1s } from "./schedule-k1-routing.js";
export { hasCommunityPropertyState, isCommunityPropertyMfsReturn, scopeFences } from "./scope-fences.js";
export { appliedPtcCoordination, form7206DeductionCents, ownerSep, seHealthMedicalExpenseReductionCents } from "./se-benefits.js";
export {
  AuditInputSchema,
  comparablePacketLines,
  type FiledPacket,
  FiledPacketSchema,
  PACKET_FORMS,
  type PacketLine,
  packetKey,
  type SecondOpinionReport,
  type SecondOpinionRow,
  type SecondOpinionStatus,
  secondOpinion,
} from "./second-opinion.js";
export { section83iW2Warnings } from "./section-83i.js";
export {
  applySection1045ToLots,
  type Section1045Evaluation,
  type Section1045LotResult,
  type Section1045SummaryResult,
} from "./section-1045.js";
export { calculateSection1244, type Section1244Result } from "./section-1244.js";
export {
  calculateEducatorExcessItemizedCents,
  calculateForm2106,
  calculateForm3903,
  calculateLegalFeeAdjustments,
  type Form2106Result,
  type Form3903Result,
  type LegalFeeAdjustmentsResult,
} from "./special-adjustments.js";
export { hasConfirmedPriorYearStateRefundWorksheet, taxableStateTaxRefundCentsForTotal } from "./state-tax-refund.js";
export { evaluateStatutoryExclusions, type StatutoryExclusionsResult } from "./statutory-exclusions.js";
export { SUPPORTING_FORMS, type SupportingFormDefinition, unmappedRequiredSupportingForms } from "./supporting-forms.js";
export { evaluateTraderMtm, type TraderMtmEntryResult, type TraderMtmEvaluation, type TraderMtmResult } from "./trader-mtm.js";
export {
  applyWashSaleChains,
  carriedWashBasis,
  chainedCapitalLots,
  type WashSaleChainLink,
  type WashSaleChainResult,
  withoutLossLots,
} from "./wash-sale-chains.js";
export { shareUnits } from "./wash-sale-ledger.js";
