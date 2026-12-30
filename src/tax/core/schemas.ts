import { z } from "zod";
import { CarryoverLedgerSchema } from "./continuity.js";
import { EarnedIncomeCreditInputSchema } from "./eic.js";
import { Form8863InputSchema } from "./form-8863.js";
import { Form8962InputSchema } from "./form-8962.js";
import { BUSINESS_INPUT_FIELDS } from "./schemas-business.js";
import { BUSINESS_INVESTOR_INPUT_FIELDS } from "./schemas-business-investor.js";
import { CapitalLotSchema } from "./schemas-capital-lot.js";
import { EQUITY_COMP_INPUT_FIELDS } from "./schemas-equity-comp.js";
import { FORM_5329_INPUT_FIELDS, Form1099RSchema } from "./schemas-form-5329.js";
import {
  AmtPreferencesInputSchema,
  additionalStates,
  CapitalAcquisitionSchema,
  CentsSchema,
  careMonths,
  FederalDependentCreditsSchema,
  FilingStatusSchema,
  Form1099QSchema,
  Form1099SaSchema,
  Form2210InputSchema,
  Form4137InputSchema,
  Form8582MagiAdjustmentsInputSchema,
  Form8606InputSchema,
  Form8615InputSchema,
  Form8919InputSchema,
  Form8958InputSchema,
  falseBool,
  HsaInputSchema,
  NonNegativeCentsSchema as N,
  NonNegativeCentsSchema,
  nonEmpty,
  ownerSchema as O,
  ObbbDeductionsInputSchema,
  ownerSchema,
  PassiveActivityInputSchema,
  PRIVATE_ACTIVITY_BOND_INPUT_FIELDS,
  QbiAggregationInputSchema,
  QbiTradeInputSchema,
  QualifyingChildCountSchema,
  ScheduleAInputSchema,
  ScheduleHInputSchema,
  STATEMENT_LIFECYCLE_FIELDS,
  StateCodeSchema,
  signedZeroCents,
  UnreadPageSchema,
  US_STATE_CODES,
  zeroCents,
} from "./schemas-forms.js";
import { Form2555ManualInputSchema, INDIVIDUAL_BREAKS_INPUT_FIELDS } from "./schemas-individual-breaks.js";
import { Form1099DivSchema, Form1099IntSchema, Form1099MiscSchema, INFO_RETURN_INPUT_FIELDS, W2Schema } from "./schemas-info-returns.js";
import { INTERNATIONAL_INPUT_FIELDS } from "./schemas-international.js";
import { SCHEDULE_K1_DETAIL_FIELDS } from "./schemas-k1.js";
import { PASS_THROUGH_BASIS_FIELDS } from "./schemas-pass-through.js";
import { ScheduleRInputSchema } from "./schemas-schedule-r.js";
import { SPECIAL_CASES_INPUT_FIELDS } from "./schemas-special-cases.js";
import { STATE_ADJUSTMENT_INPUT_FIELDS, StateResidencySchema } from "./schemas-state-inputs.js";
import { STATE_ESTIMATE_HINT, STATE_PAYMENT_INPUT_FIELDS } from "./schemas-state-payments.js";
import { PriorYearStateRefundWorksheetSchema } from "./schemas-state-refund.js";
import { validateVintages } from "./validate-vintages.js";
import { ReviewedWarningsSchema } from "./warning-readiness-policy.js";

export { type EquityCompFact, EquityCompFactSchema, type EquityCompPlan, Form3921ExerciseSchema } from "./schemas-equity-comp.js";
export * from "./schemas-form-5329.js";
export {
  type AmtPreferencesInput,
  AmtPreferencesInputSchema,
  type CapitalAcquisition,
  CapitalAcquisitionSchema,
  CentsSchema,
  EXTRACTION_FAILURE_REASONS,
  type ExtractionFailureReason,
  ExtractionFailureReasonSchema,
  type FederalDependent,
  type FederalDependentCreditsInput,
  FederalDependentCreditsSchema,
  FederalDependentSchema,
  FILING_STATUSES,
  type FilingStatus,
  FilingStatusSchema,
  type Form1099Sa,
  Form1099SaSchema,
  type Form2210Input,
  Form2210InputSchema,
  type Form4137Input,
  Form4137InputSchema,
  type Form8582MagiAdjustmentsInput,
  Form8582MagiAdjustmentsInputSchema,
  type Form8606Input,
  Form8606InputSchema,
  type Form8919Input,
  Form8919InputSchema,
  type Form8958AllocationRow,
  Form8958AllocationRowSchema,
  type Form8958Input,
  Form8958InputSchema,
  type Form8958OtherItem,
  Form8958OtherItemSchema,
  type Form8958StateWithholdingAllocation,
  Form8958StateWithholdingAllocationSchema,
  type Form8958StateWithholdingOwnershipItem,
  Form8958StateWithholdingOwnershipItemSchema,
  HsaInputSchema,
  NonNegativeCentsSchema,
  type ObbbDeductionsInput,
  ObbbDeductionsInputSchema,
  type PassiveActivityInput,
  PassiveActivityInputSchema,
  type QbiAggregationInput,
  QbiAggregationInputSchema,
  type QbiTradeInput,
  QbiTradeInputSchema,
  QualifyingChildCountSchema,
  type ScheduleAInput,
  ScheduleAInputSchema,
  STATE_CODES,
  type StateCode,
  StateCodeSchema,
  type TimelyTin,
  TimelyTinSchema,
  type UnreadPage,
  UnreadPageSchema,
  US_STATE_CODES,
  W2_STATE_POSTAL_CODES,
} from "./schemas-forms.js";
export {
  IN_COUNTIES,
  type InCounty,
  type MctmtZone,
  MD_COUNTIES,
  type MdCounty,
} from "./schemas-state-inputs.js";

import { type RoundingMode, RoundingModeSchema, TAX_YEARS, type TaxYear, TaxYearSchema } from "./tax-year.js";

export * from "./schemas-business.js";
export * from "./schemas-business-investor.js";
export { CapitalAdjustmentCodeSchema, type CapitalLot, CapitalLotSchema } from "./schemas-capital-lot.js";
export {
  type Box12Entry,
  Box12EntrySchema,
  type Box14Entry,
  Box14EntrySchema,
  type Form1095A,
  Form1095ASchema,
  type Form1098,
  type Form1098E,
  Form1098ESchema,
  Form1098Schema,
  type Form1099Div,
  Form1099DivSchema,
  type Form1099G,
  Form1099GSchema,
  type Form1099Int,
  Form1099IntSchema,
  type Form1099K,
  Form1099KSchema,
  type Form1099Misc,
  Form1099MiscSchema,
  type FormW2G,
  FormW2GSchema,
  INFO_RETURN_INPUT_FIELDS,
  medicareWagesForW2,
  normalizeBox12Code,
  type W2,
  W2Schema,
} from "./schemas-info-returns.js";
export * from "./schemas-ptet.js";
export * from "./schemas-safe-harbors.js";
export * from "./schemas-special-cases.js";
export {
  type OtherStateCreditInput,
  OtherStateCreditInputSchema,
  RATIO_ABOVE_ONE_STATES,
  type StateResidency,
  StateResidencySchema,
} from "./schemas-state-inputs.js";
export { type PriorYearStateRefundWorksheet, PriorYearStateRefundWorksheetSchema } from "./schemas-state-refund.js";
export { type RoundingMode, RoundingModeSchema, TAX_YEARS, type TaxYear, TaxYearSchema };
export const FormSSA1099Schema = z.object({
  box5NetBenefitsCents: CentsSchema,
  box6FederalTaxWithheldCents: N.default(0),
  recipient: O.optional(),
  ...STATEMENT_LIFECYCLE_FIELDS,
});
export type FormSSA1099 = z.infer<typeof FormSSA1099Schema>;
export const Form1099NecSchema = z.object({
  id: nonEmpty,
  payer: nonEmpty,
  owner: ownerSchema.default("primary"),
  box1NonemployeeCompensationCents: NonNegativeCentsSchema,
  box4FedWithheldCents: zeroCents,
  additionalStates,
  state: z.string().optional(),
  stateWithheldCents: NonNegativeCentsSchema.optional(),
  ...STATEMENT_LIFECYCLE_FIELDS,
});
export type Form1099Nec = z.infer<typeof Form1099NecSchema>;
export const MAX_CAPITAL_LOTS = 5_000,
  MAX_TAX_FORM_RECORDS = 200;
const MAX_PART_YEAR_STATES = 60;
const FOREIGN_PASSIVE_HINT = "Form 1116 passive income in cents; use either here OR form1099Divs[], not both (values are summed).";
const FOREIGN_QDCG_HINT = "Form 1116 qualified dividends/LTCG in cents; use either here OR form1099Divs[], not both (values are summed).";
const optBool = z.boolean().optional();
const formArray = <T extends z.ZodTypeAny>(item: T) => z.array(item).max(MAX_TAX_FORM_RECORDS).default([]);
const returnSchema = z.object({
  carryoverLedger: CarryoverLedgerSchema.optional(),
  reviewedWarnings: ReviewedWarningsSchema.optional(),
  taxYear: TaxYearSchema.describe("Tax year: 2022-2026."),
  filingStatus: FilingStatusSchema.default("mfj").describe(
    'single | mfj | hoh | mfs (defaults to mfj). For Qualifying Surviving Spouse (QSS), use "mfj" with qualifyingSurvivingSpouse: true.',
  ),
  primaryBlind: optBool,
  spouseBlind: optBool,
  primaryClaimable: optBool,
  spouseClaimable: optBool,
  qualifyingSurvivingSpouse: optBool.describe(
    'Only pair true with filingStatus: "mfj" for Qualifying Surviving Spouse (IRC 2(a)); other statuses block filing.',
  ),
  nyModifications: z
    .object({ welfareSurchargeCents: zeroCents, businessTaxAddbackCents: zeroCents, helpInterestCents: zeroCents })
    .optional(),
  ilCredits: z
    .object({
      propertyTaxCents: zeroCents,
      primaryEducatorCents: zeroCents,
      spouseEducatorCents: zeroCents,
      useTaxCents: zeroCents,
      childlessAgeException: falseBool,
    })
    .optional(),
  primaryAge: z.number().int().min(0).max(130).optional(),
  spouseAge: z.number().int().min(0).max(130).optional(),
  roundingMode: RoundingModeSchema.default("cents").describe(
    "wholeDollar uses the IRS tax table and is required for a filing-ready return; cents is an estimate that blocks filing readiness (CENTS_ESTIMATE). Defaults to cents.",
  ),
  state: StateCodeSchema.default("none").describe(
    "Single full-year home state postal code, or none for no state return. Defaults to none when omitted. Ignored when partYearStates is set; list every state to calculate (including any full_year home state) inside partYearStates.",
  ),
  partYearStates: z
    .array(StateResidencySchema)
    .describe(
      "Multi-state, part-year, or nonresident residency entries (one per state). When set, partYearStates replaces full-year state — every state to calculate must be listed here (including any full_year home state). Omit for a single full-year state.",
    )
    .min(1)
    .max(MAX_PART_YEAR_STATES)
    .refine(
      (entries) => new Set(entries.map((entry) => entry.state)).size === entries.length,
      "State residency entries must be unique by state",
    )
    .optional(),
  w2s: formArray(W2Schema).describe("W-2 records. Every amount is integer cents (e.g. $85,000 = 8500000)."),
  form1099Ints: formArray(Form1099IntSchema).describe("1099-INT records. Every amount is integer cents."),
  form1099Divs: formArray(Form1099DivSchema).describe("1099-DIV records. Every amount is integer cents."),
  form1099Rs: formArray(Form1099RSchema),
  ssa1099s: formArray(FormSSA1099Schema),
  mfsLivedApartAllYear: optBool,
  form1099Necs: formArray(Form1099NecSchema).describe(
    "1099-NEC nonemployee compensation records; drives Schedule C and Schedule SE. Every amount is integer cents.",
  ),
  form1099Miscs: z
    .array(Form1099MiscSchema)
    .max(MAX_TAX_FORM_RECORDS)
    .default([])
    .describe(
      "1099-MISC records (integer cents). Box 5 fishing boat proceeds flow to Schedule C/SE; Box 6 medical and health care payments default to Schedule C/SE with a review warning unless box6SubjectToSeTax is set (true for Schedule C/SE, false for Schedule 1 line 8z). Boxes 1/2/3/8 follow subjectToSeTax. Avoid duplicating Box 5/6 amounts already entered in scheduleCBusinesses or scheduleCNetProfitCents.",
    ),
  ...INFO_RETURN_INPUT_FIELDS,
  capitalLots: z
    .array(CapitalLotSchema)
    .max(MAX_CAPITAL_LOTS)
    .default([])
    .describe("1099-B and crypto disposal lots for Form 8949 and Schedule D. Proceeds and basis are integer cents."),
  capitalAcquisitions: z.array(CapitalAcquisitionSchema).max(MAX_CAPITAL_LOTS).default([]),
  ...EQUITY_COMP_INPUT_FIELDS,
  isoBargainElementCents: zeroCents.describe(
    "Total Incentive Stock Option (ISO) AMT bargain element in integer cents for Form 6251 line 2i: (FMV at exercise - exercise price) * shares held past year-end (exclude same-year disqualifying dispositions). Auto-summed from isoExercises when 0.",
  ),
  privateActivityBondInterestCents: zeroCents,
  ...PRIVATE_ACTIVITY_BOND_INPUT_FIELDS,
  priorYearAmtCreditCents: zeroCents,
  amtPreferences: AmtPreferencesInputSchema.optional(),
  foreignTaxCreditVintages: z
    .array(z.object({ taxYear: z.int().min(1980), amountCents: N, basket: z.enum(["passive", "general", "foreign_branch"]) }))
    .max(32)
    .optional(),
  priorForeignTaxCreditCarryforwardCents: zeroCents,
  foreignPassiveIncomeCents: NonNegativeCentsSchema.optional().describe(FOREIGN_PASSIVE_HINT),
  foreignQualifiedDividendsAndLtcgCents: NonNegativeCentsSchema.optional().describe(FOREIGN_QDCG_HINT),
  foreignGeneralIncomeCents: NonNegativeCentsSchema.optional(),
  foreignGeneralTaxPaidCents: zeroCents,
  priorForeignGeneralTaxCreditCarryforwardCents: zeroCents,
  foreignBranchIncomeCents: NonNegativeCentsSchema.optional(),
  foreignBranchTaxPaidCents: zeroCents,
  priorForeignBranchTaxCreditCarryforwardCents: zeroCents,
  foreignSection951aIncomeCents: NonNegativeCentsSchema.optional(),
  foreignSection951aTaxPaidCents: zeroCents,
  foreignGeneralCarryback: z
    .strictObject({
      priorTaxYear: z.number().int().min(2021).max(2025),
      eligible: z.boolean(),
      priorExcessLimitationCents: NonNegativeCentsSchema,
    })
    .optional(),
  form8606: Form8606InputSchema.optional(),
  form8615: Form8615InputSchema.optional(),
  spouseForm8606: Form8606InputSchema.optional(),
  form2210: Form2210InputSchema.optional(),
  priorShortTermLossCarryforwardCents: zeroCents,
  priorLongTermLossCarryforwardCents: zeroCents,
  scheduleR: ScheduleRInputSchema.optional(),
  form2555: Form2555ManualInputSchema.optional(),
  niitAdditionalModificationsCents: zeroCents,
  scheduleCNetProfitCents: signedZeroCents.describe(
    "Schedule C net profit in integer cents; negative for a loss. Added to any 1099-NEC income entered separately.",
  ),
  scheduleCOwner: ownerSchema.default("primary"),
  scheduleCExpensesCents: zeroCents,
  spouseScheduleCNetProfitCents: signedZeroCents,
  priorQbiLossCarryforwardCents: zeroCents,
  priorQbiSstbLossCarryforwardCents: zeroCents,
  qbiW2WagesCents: zeroCents,
  qbiUbiaCents: zeroCents,
  qbiIsSstb: falseBool,
  qbiMaterialParticipation: z.boolean().default(true),
  qbiTrades: z.array(QbiTradeInputSchema).max(MAX_TAX_FORM_RECORDS).optional(),
  qbiAggregations: z.array(QbiAggregationInputSchema).max(MAX_TAX_FORM_RECORDS).optional(),
  scheduleEOrdinaryIncomeCents: signedZeroCents,
  ohioScheduleEBusinessCents: CentsSchema.optional(),
  priorYearSuspendedPassiveLossCents: zeroCents,
  priorYearNonActivePassiveLossCents: zeroCents,
  priorYearActiveRentalParticipation: z.boolean().default(true),
  disposedAllPassiveActivities: falseBool,
  scheduleEActiveRentalParticipation: z.boolean().default(true),
  scheduleEMfsLivedApartAllYear: falseBool,
  passiveActivities: z.array(PassiveActivityInputSchema).max(MAX_TAX_FORM_RECORDS).optional(),
  form8582MagiAdjustments: Form8582MagiAdjustmentsInputSchema.optional(),
  realEstateProfessional: z.boolean().optional(),
  form4797Section1231GainCents: signedZeroCents,
  priorNonrecapturedSection1231LossCents: zeroCents,
  k1ShortTermCapitalGainCents: signedZeroCents,
  k1LongTermCapitalGainCents: signedZeroCents,
  gamblingWinningsCents: NonNegativeCentsSchema.optional(),
  qualifiedDisasterLossCents: NonNegativeCentsSchema.optional(),
  alaskaPermanentFundDividendsCents: NonNegativeCentsSchema.optional(),
  additionalIncomeCents: zeroCents,
  adjustmentsToIncomeCents: zeroCents,
  itemizedDeductionsCents: zeroCents,
  electItemized: z.boolean().optional(),
  spouseItemizes: z.boolean().optional(),
  scheduleA: ScheduleAInputSchema.optional(),
  hsa: HsaInputSchema.optional().describe("HSA contributions and coverage (Form 8889), integer cents."),
  form1099SAs: z.array(Form1099SaSchema).max(MAX_TAX_FORM_RECORDS).default([]),
  form1099Qs: z.array(Form1099QSchema).max(MAX_TAX_FORM_RECORDS).default([]),
  scheduleH: ScheduleHInputSchema.optional(),
  obbbDeductions: ObbbDeductionsInputSchema.optional(),
  dependentCareExpensesCents: zeroCents,
  dependentCareQualifyingPersons: QualifyingChildCountSchema.optional(),
  employerDependentCareBenefitsCents: zeroCents.describe("Use either top-level field or w2s[].box10DependentCareBenefitsCents, not both."),
  dependentCareMfsException: falseBool,
  dependentCarePrimaryStudentOrDisabledMonths: careMonths,
  dependentCareSpouseStudentOrDisabledMonths: careMonths,
  spouseIncapableOfSelfCare: z.boolean().optional(),
  fedEstimatedPaymentsCents: zeroCents,
  ncEstimatedPaymentsCents: zeroCents,
  stateEstimatedPaymentsCents: z.partialRecord(z.enum(US_STATE_CODES), NonNegativeCentsSchema).optional().describe(STATE_ESTIMATE_HINT),
  federalDependentCredits: FederalDependentCreditsSchema.optional().describe(
    "Dependent roster for CTC/ODC. Use { dependents: [] } to confirm there are none; omitting it blocks filing readiness (DEPENDENT_CREDIT_DEPENDENT_ROSTER).",
  ),
  includeMedicaidWaiverInEarnedIncome: z.boolean().optional(),
  includeCombatPayInEarnedIncome: z.boolean().optional(),
  priorYearItemizedDeductions: z.boolean().optional(),
  priorYearSaltPaidCents: NonNegativeCentsSchema.optional(),
  priorYearSaltCapCents: NonNegativeCentsSchema.optional(),
  priorYearItemizedExcessOverStandardCents: NonNegativeCentsSchema.optional(),
  priorYearStateRefundWorksheet: PriorYearStateRefundWorksheetSchema.optional(),
  form8863: Form8863InputSchema.optional(),
  form8958: Form8958InputSchema.optional(),
  form4137: Form4137InputSchema.optional(),
  form8919: Form8919InputSchema.optional(),
  form8962: Form8962InputSchema.optional(),
  earnedIncomeCredit: EarnedIncomeCreditInputSchema.optional().describe(
    "Set to compute or explicitly rule out the Earned Income Credit (Form 1040 line 27a); dependent eicDetails.qualifyingForEic alone does not compute EIC.",
  ),
  ...BUSINESS_INPUT_FIELDS,
  ...PASS_THROUGH_BASIS_FIELDS,
  ...SCHEDULE_K1_DETAIL_FIELDS,
  ...INTERNATIONAL_INPUT_FIELDS,
  ...BUSINESS_INVESTOR_INPUT_FIELDS,
  ...STATE_PAYMENT_INPUT_FIELDS,
  ...INDIVIDUAL_BREAKS_INPUT_FIELDS,
  ...SPECIAL_CASES_INPUT_FIELDS,
  ...FORM_5329_INPUT_FIELDS,
  ...STATE_ADJUSTMENT_INPUT_FIELDS,
  ncQualifyingChildCount: QualifyingChildCountSchema.optional(),
  unreadPages: z.array(UnreadPageSchema).max(500).optional(),
});
export const TaxReturnInputSchema = returnSchema.superRefine(validateVintages);
export type TaxReturnInput = z.infer<typeof TaxReturnInputSchema>;
export type TaxReturnInputDraft = z.input<typeof TaxReturnInputSchema>;
