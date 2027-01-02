import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";

const dollars = (amount: number) => Math.round(amount * 100);

function wage(amount: number, owner: "primary" | "spouse", medicare = amount) {
  return {
    id: owner,
    employer: "Synthetic employer",
    owner,
    box1WagesCents: dollars(amount),
    box2FedWithheldCents: 0,
    box3SsWagesCents: dollars(amount),
    box5MedicareWagesCents: dollars(medicare),
  };
}

const single = (amount: number) => ({ w2s: [wage(amount, "primary")] });
const joint = (primary: number, spouse: number) =>
  ({ filingStatus: "mfj", w2s: [wage(primary, "primary"), wage(spouse, "spouse")] }) satisfies Partial<TaxReturnInputDraft>;

const tips = (amount: number) => ({ qualifiedTipsCents: dollars(amount) });
const overtime = (amount: number) => ({ qualifiedOvertimeCents: dollars(amount) });
const auto = (amount: number) => ({ qualifiedAutoLoanInterestCents: dollars(amount), qualifyingVehicleVin: "1FTFW1E50MFA00001" });
const salt = (incomeTax: number, propertyTax: number, mortgage = 0) => ({
  stateAndLocalTaxesCents: dollars(incomeTax),
  realEstateTaxesCents: dollars(propertyTax),
  mortgageInterestCents: dollars(mortgage),
  ...(mortgage ? { mortgageAverageBalanceCents: dollars(500_000) } : {}),
});

const dependents = (...ages: number[]): TaxReturnInputDraft["federalDependentCredits"] => ({
  primaryTin: "work_ssn",
  spouseTin: "work_ssn",
  specialSituations: false,
  dependents: ages.map((age) => ({ age, qualifyingChildUnder17: age < 17, meetsCitizenshipRequirement: true, tin: "work_ssn" })),
});

const interest = (amount: number) => ({ form1099Ints: [{ id: "interest", payer: "Synthetic bank", box1InterestCents: dollars(amount) }] });

const investing = (gain: number, dividend: number) => ({
  capitalLots: [
    {
      id: "long",
      source: "1099-b" as const,
      broker: "Synthetic broker",
      description: "Synthetic shares",
      term: "long" as const,
      proceedsCents: dollars(gain + 1_000),
      costBasisCents: dollars(1_000),
    },
  ],
  form1099Divs: [
    {
      id: "dividend",
      payer: "Synthetic fund",
      box1aOrdinaryDividendsCents: dollars(dividend),
      box1bQualifiedDividendsCents: dollars(dividend),
    },
  ],
});

const education = (creditType: "aotc" | "llc", expenses: number): TaxReturnInputDraft["form8863"] => ({
  students: [
    {
      id: "primary",
      creditType,
      qualifiedExpensesCents: dollars(expenses),
      details: { received1098T: true, ein: "12-3456789", halfTime: creditType === "aotc" },
    },
  ],
});

const marketplace = (benchmark: number, advance: number): TaxReturnInputDraft["form8962"] => ({
  familySize: 1,
  annual: { enrollmentPremiumsCents: dollars(11_500), slcspCents: dollars(benchmark), aptcCents: dollars(advance) },
});

const rentalLoss = (amount: number): Pick<TaxReturnInputDraft, "passiveActivities"> => ({
  passiveActivities: [
    { id: "rental", activityKind: "rental", currentIncomeOrLossCents: dollars(-amount), activeRentalParticipation: true },
  ],
});

const profiles = {
  tips_cap: { ...single(89_775), obbbDeductions: tips(30_000) },
  tips_magi_steps: { ...single(155_525), obbbDeductions: tips(15_000) },
  tips_mfs_excluded: { ...single(104_500), filingStatus: "mfs", obbbDeductions: tips(8_000) },
  overtime_cap: { ...single(128_800), obbbDeductions: overtime(14_000) },
  overtime_joint_steps: {
    ...joint(190_000, 114_525),
    obbbDeductions: { primaryQualifiedOvertimeCents: dollars(17_000), spouseQualifiedOvertimeCents: dollars(11_000) },
  },
  overtime_mfs_excluded: { ...single(119_500), filingStatus: "mfs", obbbDeductions: overtime(8_000) },
  auto_cap: { ...single(95_775), obbbDeductions: auto(11_000) },
  auto_magi_partial_increment: { ...single(103_525), obbbDeductions: auto(6_500) },
  auto_joint_phased_out: { ...joint(170_000, 55_525), obbbDeductions: auto(4_500) },
  senior_full: { ...single(74_775), primaryAge: 65 },
  senior_magi_phaseout: { ...single(125_525), primaryAge: 66 },
  senior_joint_two: { ...joint(111_000, 91_525), primaryAge: 65, spouseAge: 70 },
  senior_joint_one: { ...joint(111_000, 91_525), primaryAge: 64, spouseAge: 70 },
  senior_mfs_excluded: { ...single(118_500), filingStatus: "mfs", primaryAge: 65 },
  salt_cap: { ...single(135_000), scheduleA: salt(34_000, 15_000) },
  salt_magi_phaseout: { ...joint(285_000, 245_000), scheduleA: salt(34_000, 15_000, 21_000) },
  salt_floor: { ...joint(325_000, 305_000), scheduleA: salt(42_000, 15_000, 24_000) },
  salt_mfs_phaseout: { ...single(270_000), filingStatus: "mfs", scheduleA: salt(19_000, 8_500, 9_000) },
  qbi_schedule_c: { ...single(93_000), scheduleCNetProfitCents: dollars(48_000) },
  qbi_small_active_business: { ...single(105_000), scheduleCNetProfitCents: dollars(1_200) },
  qbi_wage_limit_phase_in: { ...single(155_000), scheduleCNetProfitCents: dollars(90_000), qbiW2WagesCents: dollars(10_000) },
  ctc_odc_full: { ...joint(94_000, 68_500), federalDependentCredits: dependents(10, 17) },
  ctc_odc_phaseout: { ...joint(229_000, 188_500), federalDependentCredits: dependents(10, 17) },
  ctc_refundable: { ...joint(10_025, 0), federalDependentCredits: dependents(8), earnedIncomeCredit: { qualifyingChildrenCount: 1 } },
  eitc_childless: { ...single(12_025), earnedIncomeCredit: { qualifyingChildrenCount: 0 } },
  eitc_phaseout: { ...joint(35_025, 0), federalDependentCredits: dependents(7, 15), earnedIncomeCredit: { qualifyingChildrenCount: 2 } },
  eitc_investment_limit: {
    ...joint(22_025, 0),
    ...interest(12_500),
    federalDependentCredits: dependents(7),
    earnedIncomeCredit: { qualifyingChildrenCount: 1 },
  },
  niit_limited_by_magi: { ...single(191_000), ...interest(16_000) },
  niit_limited_by_investment: { ...single(225_000), ...investing(8_000, 1_200) },
  medicare_w2_box_5: { w2s: [wage(192_000, "primary", 212_000)] },
  medicare_joint_wages: joint(172_000, 101_000),
  medicare_wages_and_se: { ...single(195_000), scheduleCNetProfitCents: dollars(26_000) },
  gains_zero_and_fifteen: { ...single(58_025), ...investing(20_000, 5_000) },
  gains_fifteen_and_twenty: { ...single(540_000), ...investing(45_000, 14_000) },
  amt_salt_addback: { ...single(235_000), filingStatus: "hoh", federalDependentCredits: dependents(10), scheduleA: salt(34_000, 12_000) },
  amt_iso_exercise: { ...single(140_000), isoBargainElementCents: dollars(120_000) },
  amt_exemption_phaseout: { ...single(500_000), isoBargainElementCents: dollars(155_000) },
  amt_qualified_dividends_and_gains: { ...single(195_000), ...investing(65_000, 15_000), isoBargainElementCents: dollars(90_000) },
  itemized_charitable_floor: { ...single(180_000), scheduleA: { ...salt(10_000, 5_000, 12_000), charitableCashCents: dollars(8_000) } },
  itemized_top_bracket_cap: { ...single(815_000), scheduleA: { ...salt(22_000, 9_000, 24_000), charitableCashCents: dollars(48_000) } },
  cdcc_two_children: {
    ...joint(52_000, 42_000),
    federalDependentCredits: dependents(5, 9),
    dependentCareQualifyingPersons: 2,
    dependentCareExpensesCents: dollars(7_800),
  },
  education_aotc: { ...single(59_000), form8863: education("aotc", 4_200) },
  education_llc_phaseout: { ...single(85_000), form8863: education("llc", 9_000) },
  savers_credit: { ...single(25_300), saversCredit: { primary: { contributionsCents: dollars(2_100) } } },
  marketplace_ptc_cliff: { ...single(64_000), form8962: marketplace(12_000, 0) },
  marketplace_aptc_repayment: { ...single(45_000), form8962: marketplace(10_000, 11_500) },
  social_security_senior_partial: { ...single(24_000), primaryAge: 68, ssa1099s: [{ box5NetBenefitsCents: dollars(24_000) }] },
  social_security_senior_phaseout: { ...single(61_000), primaryAge: 68, ssa1099s: [{ box5NetBenefitsCents: dollars(28_000) }] },
  rental_loss_allowance_full: { ...single(90_000), ...rentalLoss(28_000) },
  rental_loss_allowance_phaseout: { ...single(125_000), ...rentalLoss(22_000) },
  rental_loss_suspended_with_niit: { ...single(205_000), ...interest(15_000), ...rentalLoss(22_000) },
} satisfies Record<string, Partial<TaxReturnInputDraft>>;

export type ObbbProfile = keyof typeof profiles;

export interface ObbbVector {
  taxsimid: number;
  profile: ObbbProfile;
  draft: TaxReturnInputDraft;
}

export function generateObbbVectors(): ObbbVector[] {
  const names = Object.keys(profiles).filter((name): name is ObbbProfile => Object.hasOwn(profiles, name));
  return ([2025, 2026] as const).flatMap((taxYear, yearIndex) =>
    names.map((profile, index) => ({
      taxsimid: 1 + index + yearIndex * names.length,
      profile,
      draft: { taxYear, state: "none", filingStatus: "single", ...profiles[profile] },
    })),
  );
}
