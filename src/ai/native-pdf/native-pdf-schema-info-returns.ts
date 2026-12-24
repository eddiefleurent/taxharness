import { z } from "zod";

const Money = z.string().trim().min(1).max(32).nullish();
const Text = (max: number) => z.string().trim().min(1).max(max).nullish();
const Flag = z.boolean().nullish();
const OwnerHint = z.enum(["primary", "spouse", "joint", "unknown"]);

const StateCode = z
  .string()
  .trim()
  .transform((s) => s.toUpperCase())
  .pipe(z.string().regex(/^[A-Z]{2}$/))
  .nullish();

export const RecordIdentityShape = {
  payerOrEmployerName: Text(160),
  recipientName: Text(120),
  accountLast4: z
    .string()
    .trim()
    .regex(/^(?:[*Xx• -]*)([A-Za-z0-9]{1,4})$/)
    .transform((v) => (/^([*• -]*)[Xx][A-WY-Za-wy-z0-9][A-Za-z0-9]{2}$/.test(v) ? v.slice(-4) : v.replace(/^[*Xx• -]+/, "")))
    .nullish(),
  copyLabel: Text(32),
  ownerHint: OwnerHint.nullish(),
  corrected: Flag,
  voided: Flag,
} as const;

export const StateRow = z.object({ state: StateCode, stateIdLast4: Text(64), stateIncome: Money, stateTaxWithheld: Money });

export const Form1099KExtract = z.object({
  ...RecordIdentityShape,
  box1aGrossAmount: Money,
  box4FedWithheld: Money,
  box8StateWithheld: Money,
  state: StateCode,
  isPersonalOrNonBusiness: Flag,
  states: z.array(StateRow).max(4).optional(),
});

export const FormW2GExtract = z.object({
  ...RecordIdentityShape,
  box1GrossWinnings: Money,
  box2DateWon: Text(32),
  box5Transaction: Text(32),
  box4FedWithheld: Money,
  box15StateWithheld: Money,
  state: StateCode,
  states: z.array(StateRow).max(4).optional(),
});

export const Form1098EExtract = z.object({ ...RecordIdentityShape, box1StudentLoanInterest: Money });

export const Form1099SaExtract = z.object({
  ...RecordIdentityShape,
  box1GrossDistribution: Money,
  box2EarningsOnExcess: Money,
  box3DistributionCode: z
    .string()
    .trim()
    .regex(/^[1-6]$/)
    .nullish(),
  box4FmvOnDateOfDeath: Money,
  box5AccountType: z.enum(["hsa", "archerMsa", "maMsa"]).nullish(),
});

export const Form1099QExtract = z.object({
  ...RecordIdentityShape,
  box1GrossDistribution: Money,
  box2Earnings: Money,
  box3Basis: Money,
  box5AccountType: z.enum(["529", "coverdell", "rothRolled529"]).nullish(),
});

const Form1095AMonth = z.object({ month: z.number().int().min(1).max(12), enrollmentPremium: Money, slcsp: Money, aptc: Money });

export const Form1095AExtract = z.object({
  ...RecordIdentityShape,
  marketplaceIdentifier: Text(40),
  policyNumber: Text(40),
  coverageStartDate: Text(32),
  coverageEndDate: Text(32),
  months: z.array(Form1095AMonth).max(12).optional(),
  annualEnrollmentPremium: Money,
  annualSlcsp: Money,
  annualAptc: Money,
});

export const FormSsa1099Extract = z.object({ ...RecordIdentityShape, box5NetBenefits: Money, box6VoluntaryTaxWithheld: Money });

export const Form1099LtcExtract = z.object({
  ...RecordIdentityShape,
  box1GrossLtcBenefits: Money,
  box2AcceleratedDeathBenefits: Money,
  box3PerDiem: Flag,
  box3ReimbursedAmount: Flag,
  box4QualifiedContract: Flag,
  box5ChronicallyIll: Flag,
  box5TerminallyIll: Flag,
  dateCertified: Text(32),
});

export const Form1099CExtract = z.object({
  ...RecordIdentityShape,
  box1DateOfIdentifiableEvent: Text(32),
  box2AmountOfDebtDischarged: Money,
  box3InterestIncluded: Money,
  box4DebtDescription: Text(160),
  box5PersonallyLiable: Flag,
  box6IdentifiableEventCode: z
    .string()
    .trim()
    .transform((s) => s.toUpperCase())
    .pipe(z.string().regex(/^[A-I]$/))
    .nullish(),
  box7FairMarketValueOfProperty: Money,
});

export const Form1099MiscExtract = z.object({
  ...RecordIdentityShape,
  box1Rents: Money,
  box2Royalties: Money,
  box3OtherIncome: Money,
  box4FedWithheld: Money,
  box5FishingBoatProceeds: Money,
  box6MedicalHealthCarePayments: Money,
  box8SubstitutePayments: Money,
  box9CropInsuranceProceeds: Money,
  box10GrossProceedsPaidToAttorney: Money,
  box11FishPurchasedForResale: Money,
  box12Section409aDeferrals: Money,
  box14ExcessGoldenParachutePayments: Money,
  box14OvertimeCompensation: Money,
  box15NonqualifiedDeferredCompensation: Money,
  states: z.array(StateRow).max(4).optional(),
});
