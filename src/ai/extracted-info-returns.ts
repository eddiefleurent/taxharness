import { z } from "zod";
import { sumSafeCents } from "../tax/core/money.js";
import type { Form1098E, Form1099G, Form1099K, Form1099Sa, FormSSA1099, FormW2G } from "../tax/core/schemas.js";
import { CentsSchema, NonNegativeCentsSchema } from "../tax/core/schemas.js";
import type { Form1099Q } from "../tax/core/schemas-forms.js";

const BoxCents = NonNegativeCentsSchema.nullable()
  .optional()
  .transform((v): number | null => (v === undefined ? null : v));
const SignedBoxCents = CentsSchema.nullable()
  .optional()
  .transform((v): number | null => (v === undefined ? null : v));
const EvidenceSchema = z.record(z.string(), z.string()).optional();
const OptText = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .nullable()
  .optional()
  .transform((v) => v ?? undefined);
const OptYear = z
  .number()
  .int()
  .min(1990)
  .max(2100)
  .nullable()
  .optional()
  .transform((v) => v ?? undefined);
const Owner = z.enum(["primary", "spouse"]).default("primary");
const StateText = z
  .string()
  .nullable()
  .optional()
  .transform((s): string | undefined => {
    const trimmed = (s ?? "").trim().toUpperCase();
    return trimmed || undefined;
  });

export const ExtractedForm1099GSchema = z.object({
  id: z.string().min(1),
  payerName: z.string().min(1).optional(),
  owner: Owner,
  box1UnemploymentCents: BoxCents,
  box2StateLocalRefundCents: BoxCents,
  box3RefundYear: OptYear,
  box4FederalWithholdingCents: BoxCents,
  box11StateWithholdingCents: BoxCents,
  state: StateText,
  evidence: EvidenceSchema,
});
export type ExtractedForm1099G = z.output<typeof ExtractedForm1099GSchema>;

export const ExtractedForm1099KSchema = z.object({
  id: z.string().min(1),
  payerName: z.string().min(1).optional(),
  owner: Owner,
  box1aGrossAmountCents: BoxCents,
  box4FederalWithholdingCents: BoxCents,
  box8StateWithholdingCents: BoxCents,
  state: StateText,
  isPersonalOrNonBusiness: z.boolean().default(false),
  evidence: EvidenceSchema,
});
export type ExtractedForm1099K = z.output<typeof ExtractedForm1099KSchema>;

export const ExtractedFormW2GSchema = z.object({
  id: z.string().min(1),
  payerName: z.string().min(1).optional(),
  owner: Owner,
  box1GrossWinningsCents: BoxCents,
  box2DateWon: OptText,
  box5Transaction: OptText,
  box4FederalWithholdingCents: BoxCents,
  box15StateWithholdingCents: BoxCents,
  state: StateText,
  evidence: EvidenceSchema,
});
export type ExtractedFormW2G = z.output<typeof ExtractedFormW2GSchema>;

export const ExtractedForm1098ESchema = z.object({
  id: z.string().min(1),
  lenderName: z.string().min(1).optional(),
  owner: Owner,
  box1StudentLoanInterestCents: BoxCents,
  evidence: EvidenceSchema,
});
export type ExtractedForm1098E = z.output<typeof ExtractedForm1098ESchema>;

const OptDistributionCode = z
  .enum(["1", "2", "3", "4", "5", "6"])
  .nullable()
  .optional()
  .transform((v) => v ?? undefined);
const OptAccountType = z
  .enum(["hsa", "archerMsa", "maMsa"])
  .nullable()
  .optional()
  .transform((v) => v ?? undefined);

export const ExtractedForm1099SaSchema = z.object({
  id: z.string().min(1),
  payerName: z.string().min(1).optional(),
  recipientName: z.string().min(1).optional(),
  owner: Owner,
  box1GrossDistributionCents: BoxCents,
  box2EarningsOnExcessCents: BoxCents,
  distributionCode: OptDistributionCode,
  box4FmvOnDateOfDeathCents: BoxCents,
  accountType: OptAccountType,
  evidence: EvidenceSchema,
});
export type ExtractedForm1099Sa = z.output<typeof ExtractedForm1099SaSchema>;

const Opt1099QAccountType = z
  .enum(["529", "coverdell", "rothRolled529"])
  .nullable()
  .optional()
  .transform((v) => v ?? undefined);

export const ExtractedForm1099QSchema = z.object({
  id: z.string().min(1),
  payerName: z.string().min(1).optional(),
  recipientName: z.string().min(1).optional(),
  owner: Owner,
  box1GrossDistributionCents: BoxCents,
  box2EarningsCents: SignedBoxCents,
  box3BasisCents: BoxCents,
  accountType: Opt1099QAccountType,
  evidence: EvidenceSchema,
});
export type ExtractedForm1099Q = z.output<typeof ExtractedForm1099QSchema>;

export const ExtractedFormSsa1099Schema = z.object({
  recipientName: z.string().min(1).optional(),
  recipient: Owner.optional(),
  box5NetBenefitsCents: SignedBoxCents,
  box6FederalTaxWithheldCents: BoxCents,
  evidence: EvidenceSchema,
});
export type ExtractedFormSsa1099 = z.output<typeof ExtractedFormSsa1099Schema>;

const blankAsZero = (v: number | null | undefined): number => v ?? 0;

export function toEngine1099G(r: ExtractedForm1099G): Form1099G {
  return {
    id: r.id,
    payerName: r.payerName,
    owner: r.owner,
    box1UnemploymentCents: blankAsZero(r.box1UnemploymentCents),
    ...(r.box2StateLocalRefundCents != null ? { box2StateLocalRefundCents: r.box2StateLocalRefundCents } : {}),
    ...(r.box3RefundYear !== undefined ? { box3RefundYear: r.box3RefundYear } : {}),
    box4FederalWithholdingCents: blankAsZero(r.box4FederalWithholdingCents),
    box11StateWithholdingCents: blankAsZero(r.box11StateWithholdingCents),
    state: r.state,
  };
}

export function toEngine1099K(r: ExtractedForm1099K): Form1099K {
  return {
    id: r.id,
    payerName: r.payerName,
    owner: r.owner,
    box1aGrossAmountCents: blankAsZero(r.box1aGrossAmountCents),
    box4FederalWithholdingCents: blankAsZero(r.box4FederalWithholdingCents),
    box8StateWithholdingCents: blankAsZero(r.box8StateWithholdingCents),
    state: r.state,
    isPersonalOrNonBusiness: r.isPersonalOrNonBusiness,
  };
}

export function toEngineW2G(r: ExtractedFormW2G): FormW2G {
  return {
    id: r.id,
    payerName: r.payerName,
    owner: r.owner,
    box1GrossWinningsCents: blankAsZero(r.box1GrossWinningsCents),
    ...(r.box2DateWon !== undefined ? { box2DateWon: r.box2DateWon } : {}),
    ...(r.box5Transaction !== undefined ? { box5Transaction: r.box5Transaction } : {}),
    box4FederalWithholdingCents: blankAsZero(r.box4FederalWithholdingCents),
    box15StateWithholdingCents: blankAsZero(r.box15StateWithholdingCents),
    state: r.state,
  };
}

export function toEngine1099Sa(r: ExtractedForm1099Sa): Form1099Sa {
  const gross = blankAsZero(r.box1GrossDistributionCents);
  const earnings = blankAsZero(r.box2EarningsOnExcessCents);
  return {
    id: r.id,
    payerName: r.payerName,
    owner: r.owner,
    box1GrossDistributionCents: gross,
    qualifiedMedicalExpensesCents: 0,
    rolloverCents: 0,
    timelyExcessContributionWithdrawalCents: r.distributionCode === "2" ? Math.max(0, sumSafeCents([gross, -earnings])) : 0,
    box2EarningsOnExcessCents: earnings,
    additionalTaxException: r.distributionCode === "3" || r.distributionCode === "4" || r.distributionCode === "6",
    ...(r.distributionCode !== undefined ? { distributionCode: r.distributionCode } : {}),
    ...(r.box4FmvOnDateOfDeathCents != null ? { box4FmvOnDateOfDeathCents: r.box4FmvOnDateOfDeathCents } : {}),
    ...(r.accountType !== undefined ? { accountType: r.accountType } : {}),
  };
}

export const FORM_1099_Q_UNCONFIRMED_REVIEW_WARNING =
  "Form 1099-Q was imported with a distribution or earnings, but qualified education expenses, penalty exceptions, and rollovers were not confirmed. Review the account and enter qualifiedEducationExpensesCents (or a confirmed exception or rollover) before filing; otherwise the earnings may be taxable with an additional 10% tax.";

export function form1099QNeedsReview(
  record: Pick<
    Form1099Q,
    | "box1GrossDistributionCents"
    | "box2EarningsCents"
    | "qualifiedEducationExpensesCents"
    | "educationCreditClaimedExpensesCents"
    | "penaltyExceptionAmountCents"
    | "rothRolloverCents"
    | "priorRothRolloverCents"
  >,
): boolean {
  return (
    (record.box1GrossDistributionCents > 0 || record.box2EarningsCents > 0) &&
    record.qualifiedEducationExpensesCents === 0 &&
    record.educationCreditClaimedExpensesCents === 0 &&
    record.penaltyExceptionAmountCents === 0 &&
    record.rothRolloverCents === 0 &&
    record.priorRothRolloverCents === 0
  );
}

export function toEngine1099Q(r: ExtractedForm1099Q, warnings?: string[]): Form1099Q {
  const record: Form1099Q = {
    id: r.id,
    payerName: r.payerName,
    owner: r.owner,
    accountType: r.accountType ?? "529",
    box1GrossDistributionCents: blankAsZero(r.box1GrossDistributionCents),
    box2EarningsCents: blankAsZero(r.box2EarningsCents),
    box3BasisCents: blankAsZero(r.box3BasisCents),
    qualifiedEducationExpensesCents: 0,
    educationCreditClaimedExpensesCents: 0,
    penaltyExceptionAmountCents: 0,
    rothRolloverCents: 0,
    priorRothRolloverCents: 0,
  };
  if (warnings && form1099QNeedsReview(record)) warnings.push(FORM_1099_Q_UNCONFIRMED_REVIEW_WARNING);
  return record;
}

export function toEngineSsa1099(r: ExtractedFormSsa1099): FormSSA1099 {
  return {
    box5NetBenefitsCents: blankAsZero(r.box5NetBenefitsCents),
    box6FederalTaxWithheldCents: blankAsZero(r.box6FederalTaxWithheldCents),
    ...(r.recipient !== undefined ? { recipient: r.recipient } : {}),
  };
}

export function toEngine1098E(r: ExtractedForm1098E): Form1098E {
  return { id: r.id, lenderName: r.lenderName, owner: r.owner, box1StudentLoanInterestCents: blankAsZero(r.box1StudentLoanInterestCents) };
}
