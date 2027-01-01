import { z } from "zod";
import { CentsSchema, falseBool, monthCount, NonNegativeCentsSchema, US_STATE_CODES, zeroCents } from "./schemas-forms.js";
import { InCountySchema, MdCountySchema } from "./state-counties.js";

export { IN_COUNTIES, type InCounty, InCountySchema, MD_COUNTIES, type MdCounty, MdCountySchema } from "./state-counties.js";

export const RATIO_ABOVE_ONE_STATES: ReadonlySet<string> = new Set(["CO", "NC", "NJ", "NY"]);

const MctmtZoneSchema = z.enum(["zone1", "zone2", "none"]);
export type MctmtZone = z.infer<typeof MctmtZoneSchema>;

const NyLocalResidencyInputSchema = z.object({
  nycFullYearResident: z.boolean().optional(),
  yonkersFullYearResident: z.boolean().optional(),
  nycPartYearResident: z.boolean().optional(),
  nycMonthsResident: monthCount
    .optional()
    .describe(
      "Full months lived in New York City during the tax year (0–12; count more than one-half month as 1 month and one-half month or less as 0 under Form IT-360.1). When 0, also provide nycPartYearTaxableIncomeCents, plus nycPartYearNyAgiCents if eligible for NYC EIC and nycPartYearFederalAgiCents if eligible for refundable NYC child and dependent care credit.",
    ),
  nycPartYearTaxableIncomeCents: NonNegativeCentsSchema.optional().describe(
    "New York City resident-period taxable income: Form IT-360.1 line 47.",
  ),
  nycPartYearFederalAgiCents: CentsSchema.optional().describe(
    "Federal AGI for the New York City resident period: Form IT-360.1 line 18, column B (used on Form IT-216 Worksheet 2 for refundable part-year NYC child and dependent care credit; required when nycMonthsResident is 0 and eligible).",
  ),
  nycPartYearNyAgiCents: CentsSchema.optional().describe(
    "New York AGI for the New York City resident period: Form IT-360.1 line 20, column B (used on Form IT-215 Worksheet C for part-year NYC earned income credit; required when nycMonthsResident is 0 and eligible).",
  ),
  yonkersPartYearResident: z.boolean().optional(),
  yonkersIncomePercentageBps: z
    .number()
    .int()
    .min(0)
    .max(10_000)
    .optional()
    .describe("Part-year Yonkers income percentage in integer basis points (0-10000; 1% = 100, 50% = 5000, 100% = 10000)."),
  yonkersMonthsResident: monthCount
    .optional()
    .describe(
      "Full months lived in Yonkers during the tax year (0–12; count more than one-half month as 1 month and one-half month or less as 0). When 0, also provide yonkersIncomePercentageBps or yonkersPartYearNetStateTaxCents.",
    ),
  yonkersPartYearNetStateTaxCents: NonNegativeCentsSchema.optional(),
  mctmtZone: MctmtZoneSchema.optional(),
  mctdNetEarningsCents: NonNegativeCentsSchema.optional(),
  spouseMctdNetEarningsCents: NonNegativeCentsSchema.optional(),
  useTaxCents: zeroCents,
  nycUnder4CareExpensesCents: NonNegativeCentsSchema.optional(),
});

const OrLocalResidencyInputSchema = z.object({ metroShsResident: z.boolean().optional(), multnomahPfaResident: z.boolean().optional() });

export const OtherStateCreditInputSchema = z.object({
  otherState: z.enum(US_STATE_CODES),
  doubleTaxedIncomeCents: NonNegativeCentsSchema.optional(),
  actualOtherStateTaxPaidCents: NonNegativeCentsSchema.optional(),
  entityLevelPtetPaidCents: NonNegativeCentsSchema.optional(),
});
export type OtherStateCreditInput = z.infer<typeof OtherStateCreditInputSchema>;

export const StateResidencySchema = z
  .object({
    state: z.enum(US_STATE_CODES).describe("Two-letter US state postal code."),
    residency: z
      .enum(["full_year", "part_year", "nonresident"])
      .describe(
        'Residency status for this state: "full_year", "part_year", or "nonresident". Include a "full_year" entry here for the home state whenever partYearStates is used.',
      ),
    apportionmentRatio: z
      .number()
      .min(0)
      .optional()
      .describe("Fraction of income sourced to this state (0..1; >1 allowed only for CO, NC, NJ, NY). Omit or set 1 for full_year."),
    stateSourceIncomeCents: CentsSchema.optional().describe(
      "State-sourced income in integer cents for part-year or nonresident apportionment. For North and South Carolina enter gross income before federal adjustments, leaving out Social Security, state tax refunds and US Treasury interest.",
    ),
    stateSourceFederalAgiCents: CentsSchema.optional(),
    coSourceModifiedAmtiCents: CentsSchema.optional(),
    mdSourceNetCapitalGainCents: NonNegativeCentsSchema.optional(),
    stateSourceLongTermCapitalGainCents: NonNegativeCentsSchema.optional(),
    ohioApportionedBusinessIncomeCents: CentsSchema.optional().describe(
      "Ohio part-year and nonresident returns only: the business income included in Ohio-source income, in signed integer cents (Schedule IT NRC, Section II, line 22, column C, before the business income deduction).",
    ),
    doubleTaxedIncomeCents: NonNegativeCentsSchema.optional().describe(
      "Income taxed by both the home state and this state, as the home state's credit form asks for it, in integer cents. When omitted, the credit share is estimated from each state's share of total income.",
    ),
    actualOtherStateTaxPaidCents: NonNegativeCentsSchema.optional().describe(
      "Income tax liability shown on the other state's return, not the amount withheld, in integer cents.",
    ),
    otherStateCredits: z.array(OtherStateCreditInputSchema).max(60).optional(),
    residentDays: z.number().int().min(0).max(366).optional(),
    residentMonths: monthCount.optional(),
    startDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    endDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
  })
  .refine((entry) => entry.residency !== "full_year" || (entry.apportionmentRatio ?? 1) === 1, {
    path: ["apportionmentRatio"],
    message: "Full-year residency uses an apportionment ratio of 1",
  })
  .refine((entry) => RATIO_ABOVE_ONE_STATES.has(entry.state) || (entry.apportionmentRatio ?? 0) <= 1, {
    path: ["apportionmentRatio"],
    message: "Apportionment ratio must not exceed 1 outside Colorado, New Jersey, New York and North Carolina",
  });
export type StateResidency = z.infer<typeof StateResidencySchema>;

const NyRealPropertyTaxCreditInputSchema = z.object({
  tenure: z.enum(["renter", "homeowner"]),
  rentPaidCents: zeroCents,
  rentIncludesHeat: falseBool,
  rentIncludesGas: falseBool,
  rentIncludesElectricity: falseBool,
  rentIncludesFurnishings: falseBool,
  rentIncludesBoard: falseBool,
  monthsRentPaid: monthCount.optional(),
  propertyTaxesPaidCents: zeroCents,
  specialAssessmentsCents: zeroCents,
  householdMember65OrOlder: z.boolean().optional(),
  occupiedSixMonthsOrMore: z.boolean().default(true),
  ownedRealPropertyOver85k: falseBool,
  residenceExemptFromRealPropertyTax: falseBool,
});

const CaRentersCreditInputSchema = z.object({
  fullMonthsRented: monthCount.describe(
    "Full months you paid rent on your California principal residence while a California resident (0-12).",
  ),
  rentalExemptFromPropertyTax: falseBool,
  homeownersExemption: z
    .enum(["none", "taxpayer", "spouse", "both"])
    .default("none")
    .describe("Who received a California homeowner's property tax exemption at any time in the year."),
  spousesLivedApartAllYear: falseBool,
  livedWithPersonClaimingYou: falseBool,
  claimsBothSpousesShare: falseBool.describe(
    "Married filing separately only: true when the other spouse claims none of the credit, so this return takes the full $120 (R&TC 17053.5(a)(2)).",
  ),
});

const Ga529ContributionEntrySchema = z.object({
  beneficiaryName: z.string().trim().min(1).max(80).optional(),
  amountCents: NonNegativeCentsSchema,
});

export const STATE_ADJUSTMENT_INPUT_FIELDS = {
  ga529ContributionCents: NonNegativeCentsSchema.optional().describe(
    "Total Georgia Path2College 529 plan contributions for a single beneficiary in integer cents (Form 500 Schedule 1 Line 9; capped at $8,000 MFJ or $4,000 single/HoH/MFS/QSS per beneficiary under O.C.G.A. § 48-7-27(a)(11.1)). Use ga529Contributions when contributing for multiple beneficiaries.",
  ),
  ga529Contributions: z
    .array(Ga529ContributionEntrySchema)
    .max(20)
    .optional()
    .describe(
      "Per-beneficiary Georgia Path2College 529 plan contributions (Form 500 Schedule 1 Line 9; each beneficiary is capped at $8,000 MFJ or $4,000 single/HoH/MFS/QSS under O.C.G.A. § 48-7-27(a)(11.1)). Overrides ga529ContributionCents when non-empty.",
    ),
  caScheduleCaAdditionsCents: zeroCents,
  caScheduleCaSubtractionsCents: zeroCents,
  caUseTaxCents: zeroCents,
  caRentersCredit: CaRentersCreditInputSchema.optional().describe(
    "California nonrefundable renter's credit qualification answers (Form 540 line 46, Form 540NR line 61; R&TC 17053.5).",
  ),
  nyLocalResidency: NyLocalResidencyInputSchema.optional().describe(
    "New York City / Yonkers residency and MCTMT zone (zone1 | zone2 | none).",
  ),
  mctmtZone: MctmtZoneSchema.optional().describe("Optional explicit NY MCTMT zone (zone1 | zone2 | none) for self-employed filers."),
  nyPretaxBenefitsAdditionCents: zeroCents,
  nyAlimonyPaidSubtractionCents: zeroCents,
  nyRealPropertyTaxCredit: NyRealPropertyTaxCreditInputSchema.optional(),
  nyStarCreditCents: zeroCents,
  ilEducationExpensesCents: zeroCents,
  ilScheduleMOtherAdditionsCents: zeroCents,
  ncScheduleSAdditionsCents: zeroCents.describe(
    "Form D-400 Schedule S Part A additions not already on the return, such as 85% of federal bonus depreciation (line 3), in integer cents. Out-of-state municipal interest is added automatically.",
  ),
  ncScheduleSDeductionsCents: zeroCents.describe(
    "Form D-400 Schedule S Part B deductions not already on the return, such as 20% a year of bonus depreciation added back in the five prior years (line 23), in integer cents. State tax refunds, US obligation interest, Social Security, and Bailey or uniformed services retirement marked on the 1099-R are deducted automatically.",
  ),
  ncUseTaxCents: zeroCents,
  ncApplyToEstimatedTaxCents: zeroCents,
  ncVoluntaryContributionsCents: zeroCents,
  scOtherAdditionsCents: zeroCents.describe(
    "SC1040 additions not already on the return, in integer cents: a resident's loss from out-of-state rental, real property or business (line b), or the bonus depreciation difference (line e). The state tax addback, the QBI deduction and 2025 federal deductions South Carolina has not adopted are added automatically. On Schedule NR enter only the South Carolina part.",
  ),
  scOtherSubtractionsCents: zeroCents.describe(
    "SC1040 subtractions not already on the return, in integer cents: a resident's net income from out-of-state rental, real property or business (line h), South Carolina 529 contributions, or extra depreciation in years after a bonus depreciation addition. On Schedule NR enter only the South Carolina part.",
  ),
  maRentPaidCents: NonNegativeCentsSchema.optional().describe(
    "Total qualified rent paid during the tax year for a principal residence in Massachusetts, in integer cents (Form 1 Line 14a / Form 1-NR/PY Line 18a; 50% deduction capped at $4,000 / $2,000 MFS for 2023+ and $3,000 / $1,500 MFS for 2022 under M.G.L. c. 62, § 3(B)(a)(9)).",
  ),
  mdCounty: MdCountySchema.optional().describe(
    "Maryland county of residence or Baltimore City for Form 502 local income tax. Clears MD_LOCAL_INCOME_TAX_NOT_INCLUDED.",
  ),
  mdLocalTaxRateOverride: z
    .number()
    .positive()
    .max(0.05)
    .optional()
    .describe("Optional Maryland local income tax rate override as a decimal (e.g. 0.032 for 3.20%)."),
  mdExemptCapitalGainsCents: NonNegativeCentsSchema.optional().describe(
    "Maryland Form 502CG exempt capital gains excluded from the 2% capital gains surtax, in integer cents.",
  ),
  mdSourceNetCapitalGainCents: NonNegativeCentsSchema.optional().describe(
    "Maryland-sourced net capital gain for Form 505 or part-year Form 502CG 2% surtax before exclusions, in integer cents.",
  ),
  inCounty: InCountySchema.optional().describe(
    "Indiana county of residence on January 1 for Form IT-40 Schedule CT-40 county income tax. Clears IN_COUNTY_INCOME_TAX_NOT_INCLUDED.",
  ),
  inNonresidentWorkCounty: InCountySchema.optional().describe(
    "Indiana county of principal employment on January 1 for Form IT-40PNR nonresident county income tax.",
  ),
  inRentPaidCents: NonNegativeCentsSchema.optional().describe(
    "Indiana principal residence rent paid in integer cents for Form IT-40 Schedule 2 Line 1 renter's deduction (up to $3,000; $1,500 if MFS; Ind. Code § 6-3-2-6).",
  ),
  mnRentPaidCents: NonNegativeCentsSchema.optional().describe(
    "Total qualified rent paid during the tax year for a principal residence in Minnesota from Certificate(s) of Rent Paid (CRP) line 3, in integer cents (Schedule M1RENT Line 11 -> Schedule M1REF Line 4 -> Form M1 Line 22; 17% rent constituting property taxes for TY2024-TY2026 under Minn. Stat. § 290.0693).",
  ),
  wiMarriedHeadOfHousehold: z
    .boolean()
    .optional()
    .describe(
      "Wisconsin head of household filers only: true when still married (Form 1 box Head of household, married), which limits the school property tax credit to $150 instead of $300.",
    ),
  wiRentPaidCents: NonNegativeCentsSchema.optional().describe(
    "Total qualified rent paid during the tax year for a principal residence in Wisconsin, in integer cents (Form 1 Line 16a Renter's School Property Tax Credit; 20% with heat included or 25% without heat, capped at $300 / $150 MFS or married HoH under Wis. Stat. § 71.07(9)).",
  ),
  wiRentHeatIncluded: z
    .boolean()
    .optional()
    .describe(
      "Wisconsin renter's school property tax credit only: true when heat was included in rent (Column 1, 20% of rent); false or omitted when heat was not included (Column 2, 25% of rent).",
    ),
  iaSchoolDistrictCode: z
    .string()
    .trim()
    .min(1)
    .max(20)
    .optional()
    .describe("Optional Iowa school district number or name for IA 1040 line 19 surtax."),
  iaSchoolDistrictSurtaxRate: z
    .number()
    .min(0)
    .max(0.2)
    .optional()
    .describe(
      "Iowa school district surtax rate as a decimal (e.g. 0.05 for 5%, or 0 if no surtax applies). Clears IA_LOCAL_SURTAX_NOT_INCLUDED.",
    ),
  iaEmsSurtaxRate: z
    .number()
    .min(0)
    .max(0.01)
    .optional()
    .describe("Optional Iowa Emergency Medical Services (EMS) surtax rate as a decimal (e.g. 0.01 for 1%)."),
  scheduleDRateGainConfirmed: z
    .boolean()
    .optional()
    .describe(
      "Confirm $0 of 28% collectibles gain (Schedule D line 18) and $0 of 25% unrecaptured section 1250 gain (line 19). Clears SCHEDULE_D_RATE_GAIN_REVIEW.",
    ),
  or2024TaxLiabilityCents: NonNegativeCentsSchema.optional().describe(
    "2025 Oregon kicker worksheet Part A line 3 for a filed 2024 return (OR-40 line 24, OR-40-P line 49 or OR-40-N line 50 less credits 802/815). Use only when Part A determines the claim.",
  ),
  orLocalResidency: OrLocalResidencyInputSchema.optional().describe(
    "Oregon Portland Metro Supportive Housing Services and Multnomah County Preschool for All residency. Clears OR_LOCAL_TAX_NOT_INCLUDED when specified.",
  ),
  waExemptCapitalGainsCents: NonNegativeCentsSchema.optional().describe(
    "Washington capital gains exempt from RCW 82.87 excise tax (real estate, retirement accounts), in integer cents.",
  ),
  waPost2021LossCarryforwardCents: NonNegativeCentsSchema.optional().describe(
    "Washington-allowable post-2021 (2022+) long-term capital loss carryforward, in integer cents.",
  ),
  waExemptLossOffsetCents: NonNegativeCentsSchema.optional().describe(
    "Long-term capital losses from exempt Washington transactions added back under RCW 82.87, in integer cents.",
  ),
  waOtherDeductionsCents: NonNegativeCentsSchema.optional().describe(
    "Other statutory Washington capital gains deductions (qualified family-owned small business, charitable), in integer cents.",
  ),
  waMfsStandardDeductionCents: NonNegativeCentsSchema.optional().describe(
    "Taxpayer's allocated share of the couple's combined Washington capital gains standard deduction under RCW 82.87.060(1) when filing MFS, in integer cents. Clamped to the annual combined deduction cap; defaults to 50% when omitted.",
  ),
  waCapitalGainsConfirmed: z
    .boolean()
    .optional()
    .describe(
      "Confirm Washington capital-gains exemption review is complete. Clears WA_CAPITAL_GAINS_EXCISE_TAX and includes computed excise tax.",
    ),
  nhExemptMunicipalInterestCents: NonNegativeCentsSchema.optional().describe(
    "New Hampshire-exempt municipal bond interest and exempt-interest dividends (NH issuers), in integer cents. Clears NH_INTEREST_DIVIDENDS_TAX.",
  ),
  ptetNotElectedConfirmed: z
    .boolean()
    .optional()
    .describe("Confirm no pass-through entity elected state PTET for this tax year. Clears STATE_PTET_REVIEW."),
} as const;
