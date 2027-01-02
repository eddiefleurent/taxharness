import { z } from "zod";
import {
  additionalStates,
  falseBool,
  NonNegativeCentsSchema,
  nonEmpty,
  optText,
  ownerSchema,
  STATEMENT_LIFECYCLE_FIELDS,
  zeroCents,
} from "./schemas-forms.js";

export const normalizeBox12Code = (code: string): string => code.trim().toUpperCase();

export const Box12EntrySchema = z.object({ code: z.string().transform(normalizeBox12Code), amountCents: NonNegativeCentsSchema });
export type Box12Entry = z.output<typeof Box12EntrySchema>;

export const Box14EntrySchema = z.object({ code: z.string(), amountCents: NonNegativeCentsSchema });
export type Box14Entry = z.infer<typeof Box14EntrySchema>;

export const W2Schema = z.object({
  id: nonEmpty,
  owner: ownerSchema,
  ownerUncertain: z.boolean().optional(),
  ownerFallback: z.literal(true).optional(),
  employer: nonEmpty,
  box1WagesCents: NonNegativeCentsSchema.describe("W-2 Box 1 wages, tips, and other compensation in integer cents."),
  box2FedWithheldCents: NonNegativeCentsSchema.describe("W-2 Box 2 federal income tax withheld in integer cents."),
  box3SsWagesCents: zeroCents,
  box7SocialSecurityTipsCents: zeroCents,
  socialSecurityTaxWithheldCents: zeroCents,
  box5MedicareWagesCents: NonNegativeCentsSchema.optional(),
  box6MedicareWithheldCents: zeroCents,
  rrtaCompensationCents: NonNegativeCentsSchema.optional(),
  rrtaTier1TaxCents: NonNegativeCentsSchema.optional(),
  rrtaAdditionalMedicareWithheldCents: NonNegativeCentsSchema.optional(),
  dependentCareBenefitsIncludedInBox1Cents: NonNegativeCentsSchema.optional(),
  box10DependentCareBenefitsCents: NonNegativeCentsSchema.optional().describe(
    "W-2 Box 10 dependent care benefits in integer cents. Enter either on w2s[].box10DependentCareBenefitsCents or top-level employerDependentCareBenefitsCents, not both.",
  ),
  additionalStates,
  state: z.string().default(""),
  box16StateWagesCents: zeroCents,
  box17StateWithheldCents: zeroCents,
  localWithholdingRows: z
    .array(
      z.object({
        state: z.string(),
        locality: z.string().max(80),
        withheldCents: NonNegativeCentsSchema,
        wagesCents: NonNegativeCentsSchema.optional(),
      }),
    )
    .optional(),
  box18LocalWagesCents: NonNegativeCentsSchema.optional(),
  unallocatedLocalWithheldCents: NonNegativeCentsSchema.optional(),
  box19LocalWithheldCents: NonNegativeCentsSchema.optional(),
  box20LocalityName: z.string().trim().max(80).optional(),
  box19NycWithheldCents: NonNegativeCentsSchema.optional(),
  box19YonkersWithheldCents: NonNegativeCentsSchema.optional(),
  qualifiedOvertimeCents: NonNegativeCentsSchema.optional().describe(
    "Optional W-2 qualified overtime compensation memo in integer cents (used for state overtime exemptions such as Alabama; not automatically deducted on federal Schedule 1-A unless claimed in obbbDeductions).",
  ),
  box12: z.array(Box12EntrySchema).max(50).optional(),
  box13: z
    .object({
      statutoryEmployee: z.boolean().optional(),
      retirementPlan: z.boolean().optional(),
      thirdPartySickPay: z.boolean().optional(),
    })
    .optional(),
  box14NyPretaxCents: NonNegativeCentsSchema.optional(),
  box14Items: z.array(Box14EntrySchema).max(50).optional(),
  ...STATEMENT_LIFECYCLE_FIELDS,
});
export type W2 = z.infer<typeof W2Schema>;

export const Form1099IntSchema = z.object({
  id: nonEmpty,
  payer: nonEmpty,
  owner: z.enum(["primary", "spouse", "joint"]).optional(),
  box1InterestCents: NonNegativeCentsSchema.describe(
    "Box 1 taxable interest in integer cents, EXCLUDING Box 3 U.S. Treasury interest (TaxHarness adds box3UsTreasuryInterestCents separately to Schedule B line 1; do not include Box 3 in Box 1).",
  ),
  box2EarlyWithdrawalPenaltyCents: NonNegativeCentsSchema.optional(),
  box3UsTreasuryInterestCents: zeroCents.describe(
    "Box 3 U.S. Treasury interest in integer cents, EXCLUDED from Box 1; TaxHarness adds it to federal interest and subtracts it on applicable state returns.",
  ),
  box4FedWithheldCents: zeroCents,
  box6ForeignTaxPaidCents: NonNegativeCentsSchema.optional(),
  box8TaxExemptInterestCents: zeroCents,
  bondIssuerState: z.string().trim().length(2).optional(),
  box9PrivateActivityBondInterestCents: NonNegativeCentsSchema.optional(),
  box17StateWithholdingCents: NonNegativeCentsSchema.optional(),
  additionalStates,
  state: z.string().optional(),
  ...STATEMENT_LIFECYCLE_FIELDS,
});
export type Form1099Int = z.infer<typeof Form1099IntSchema>;

export const Form1099DivSchema = z.object({
  id: nonEmpty,
  payer: nonEmpty,
  owner: z.enum(["primary", "spouse", "joint"]).optional(),
  box1aOrdinaryDividendsCents: NonNegativeCentsSchema,
  box1bQualifiedDividendsCents: zeroCents,
  box2aCapitalGainDistCents: zeroCents,
  box2bUnrecap1250GainCents: NonNegativeCentsSchema.optional(),
  box2dCollectiblesGainCents: NonNegativeCentsSchema.optional(),
  box3NondividendDistributionsCents: NonNegativeCentsSchema.optional(),
  box4FedWithheldCents: zeroCents,
  section199aDividendsCents: zeroCents,
  box7ForeignTaxPaidCents: zeroCents,
  exemptInterestDividendsCents: zeroCents,
  inStateExemptInterestDividendsCents: NonNegativeCentsSchema.optional().describe(
    "Optional portion of Box 12 exempt-interest dividends derived from home-state municipal obligations in integer cents, excluded in out-of-state-taxing states without splitting the 1099-DIV.",
  ),
  usTerritoryExemptInterestDividendsCents: NonNegativeCentsSchema.optional().describe(
    "Optional portion of Box 12 exempt-interest dividends derived from U.S. territory obligations (PR, GU, VI, AS, MP) under 48 U.S.C. § 745 et seq. in integer cents, excluded where permitted by state law (Illinois Pub 101 disallows indirect mutual fund pass-through; California R&TC § 17145 requires the fund to meet the 50% asset threshold).",
  ),
  inStateMuniAssetPercent: z
    .number()
    .min(0)
    .max(100)
    .optional()
    .describe(
      "Optional percentage (0 to 100) of municipal bond mutual fund assets (or Minnesota exempt-interest dividends) held in qualifying state-exempt obligations at each quarter-end, used to enforce statutory state fund thresholds (50% in CA under R&TC § 17145, 95% in MN under Minn. Stat. § 290.0131 subd. 2).",
    ),
  box13SpecifiedPrivateActivityBondInterestCents: zeroCents,
  usTreasuryDividendCents: zeroCents.describe(
    "Portion of Box 1a ordinary dividends from U.S. Treasury or money-market funds in integer cents, used for state subtraction.",
  ),
  usTreasuryFundAssetPercent: z
    .number()
    .min(0)
    .max(100)
    .optional()
    .describe(
      "Optional percentage (0 to 100) of mutual fund assets held in qualifying U.S. government obligations at each quarter-end, used to enforce statutory 50% state fund thresholds (CA R&TC § 17145, CT CGS § 12-718 / § 12-701(a)(20), NY Tax Law § 612(c)(1)).",
    ),
  foreignPassiveIncomeCents: NonNegativeCentsSchema.optional().describe(
    "Foreign-source passive income (Form 1116) in cents. Enter either here OR top-level foreignPassiveIncomeCents, not both (values are summed).",
  ),
  foreignQualifiedDividendsAndLtcgCents: NonNegativeCentsSchema.optional().describe(
    "Foreign-source qualified dividends/LTCG (Form 1116) in cents. Enter either here OR top-level foreignQualifiedDividendsAndLtcgCents, not both (values are summed).",
  ),
  box16StateWithholdingCents: NonNegativeCentsSchema.optional(),
  additionalStates,
  state: z.string().optional(),
  ...STATEMENT_LIFECYCLE_FIELDS,
});
export type Form1099Div = z.infer<typeof Form1099DivSchema>;

export const Form1099GSchema = z.object({
  id: nonEmpty,
  payerName: optText,
  owner: ownerSchema.default("primary"),
  box1UnemploymentCents: zeroCents,
  box2StateLocalRefundCents: NonNegativeCentsSchema.optional(),
  box3RefundYear: z.number().int().min(1990).max(2100).optional(),
  box4FederalWithholdingCents: zeroCents,
  box11StateWithholdingCents: zeroCents,
  additionalStates,
  state: z.string().optional(),
  ...STATEMENT_LIFECYCLE_FIELDS,
});
export type Form1099G = z.infer<typeof Form1099GSchema>;

export const Form1099KSchema = z.object({
  id: nonEmpty,
  payerName: optText,
  owner: ownerSchema.default("primary"),
  box1aGrossAmountCents: zeroCents,
  box4FederalWithholdingCents: zeroCents,
  box8StateWithholdingCents: zeroCents,
  additionalStates,
  state: z.string().optional(),
  isPersonalOrNonBusiness: falseBool,
  ...STATEMENT_LIFECYCLE_FIELDS,
});
export type Form1099K = z.infer<typeof Form1099KSchema>;

export const FormW2GSchema = z.object({
  id: nonEmpty,
  payerName: optText,
  owner: ownerSchema.default("primary"),
  box1GrossWinningsCents: zeroCents,
  box2DateWon: optText,
  box5Transaction: optText,
  box4FederalWithholdingCents: zeroCents,
  box15StateWithholdingCents: zeroCents,
  additionalStates,
  state: z.string().optional(),
  ...STATEMENT_LIFECYCLE_FIELDS,
});
export type FormW2G = z.infer<typeof FormW2GSchema>;

export const Form1098ESchema = z.object({
  id: nonEmpty,
  lenderName: optText,
  owner: ownerSchema.default("primary"),
  box1StudentLoanInterestCents: zeroCents,
  ...STATEMENT_LIFECYCLE_FIELDS,
});
export type Form1098E = z.infer<typeof Form1098ESchema>;

export const Form1098Schema = z.object({
  id: nonEmpty,
  lender: nonEmpty,
  box1MortgageInterestCents: NonNegativeCentsSchema,
  box2OutstandingPrincipalCents: NonNegativeCentsSchema.optional(),
  box5MortgageInsurancePremiumsCents: NonNegativeCentsSchema.optional(),
  box6PointsPaidCents: NonNegativeCentsSchema,
  box10PropertyTaxesCents: NonNegativeCentsSchema,
  ...STATEMENT_LIFECYCLE_FIELDS,
});
export type Form1098 = z.infer<typeof Form1098Schema>;

const Form1095ACoverageRowSchema = z.object({
  enrollmentPremiumsCents: NonNegativeCentsSchema,
  slcspCents: NonNegativeCentsSchema,
  aptcCents: NonNegativeCentsSchema,
});

const Form1095AMonthSchema = Form1095ACoverageRowSchema.extend({ month: z.number().int().min(1).max(12) });

export const Form1095ASchema = z.object({
  id: nonEmpty,
  marketplaceIdentifier: optText,
  policyNumber: optText,
  months: z.array(Form1095AMonthSchema).max(12).default([]),
  annual: Form1095ACoverageRowSchema.optional(),
  ...STATEMENT_LIFECYCLE_FIELDS,
});
export type Form1095A = z.infer<typeof Form1095ASchema>;

export const INFO_RETURN_INPUT_FIELDS = {
  form1099Gs: z.array(Form1099GSchema).max(200).default([]),
  form1099Ks: z.array(Form1099KSchema).max(200).default([]),
  formW2Gs: z.array(FormW2GSchema).max(200).default([]),
  form1098Es: z
    .array(Form1098ESchema)
    .max(200)
    .default([])
    .describe(
      "Form 1098-E student loan interest statements (box1 amounts are summed). Enter either form1098Es[] or studentLoanInterest.interestPaidCents, not both.",
    ),
  form1098s: z.array(Form1098Schema).max(200).optional(),
  form1095As: z.array(Form1095ASchema).max(200).optional(),
} as const;

export function medicareWagesForW2(w: W2): number {
  return w.box5MedicareWagesCents ?? ((w.rrtaCompensationCents ?? 0) > 0 ? 0 : w.box1WagesCents);
}

export function isRrtaOnlyW2(w: W2): boolean {
  return medicareWagesForW2(w) === 0 && (w.rrtaCompensationCents ?? 0) > 0;
}

export function medicareTaxWithheldForW2(w: W2): number {
  return isRrtaOnlyW2(w) ? 0 : w.box6MedicareWithheldCents;
}

export const Form1099MiscSchema = z.object({
  id: nonEmpty,
  payer: nonEmpty,
  box1RentsCents: zeroCents,
  box2RoyaltiesCents: zeroCents,
  box3OtherIncomeCents: zeroCents,
  box4FedWithheldCents: zeroCents,
  box5FishingBoatProceedsCents: zeroCents.describe(
    "Box 5 fishing boat proceeds in integer cents; reported on Schedule C and subject to Schedule SE tax.",
  ),
  box6MedicalHealthCarePaymentsCents: zeroCents.describe(
    "Box 6 medical and health care payments in integer cents; reported on Schedule C for individuals unless box6SubjectToSeTax is false.",
  ),
  box6SubjectToSeTax: z
    .boolean()
    .optional()
    .describe(
      "Whether Box 6 medical and health care payments are self-employment income on Schedule C and Schedule SE. Omitting it defaults to Schedule C/SE with a review warning; set true to confirm SE tax or false to report on Schedule 1 line 8z without SE tax.",
    ),
  box8SubstitutePaymentsCents: zeroCents,
  subjectToSeTax: falseBool,
  owner: ownerSchema.optional(),
  additionalStates,
  state: z.string().optional(),
  stateWithheldCents: NonNegativeCentsSchema.optional(),
  ...STATEMENT_LIFECYCLE_FIELDS,
});
export type Form1099Misc = z.infer<typeof Form1099MiscSchema>;

export const Form1099NecSchema = z.object({
  id: nonEmpty,
  payer: nonEmpty,
  owner: ownerSchema.default("primary"),
  box1NonemployeeCompensationCents: NonNegativeCentsSchema,
  box4FedWithheldCents: zeroCents,
  scheduleCBusinessId: optText.describe(
    "Optional id or exact businessName of the scheduleCBusinesses entry (same owner) that earned this 1099-NEC. Box 1 then counts in that business's gross receipts, so leave it out of grossReceiptsCents and enter only the remaining receipts there.",
  ),
  additionalStates,
  state: z.string().optional(),
  stateWithheldCents: NonNegativeCentsSchema.optional(),
  ...STATEMENT_LIFECYCLE_FIELDS,
});
export type Form1099Nec = z.infer<typeof Form1099NecSchema>;
