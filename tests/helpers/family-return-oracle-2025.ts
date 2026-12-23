import type { FilingStatus, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";

const d = (dollars: number): number => Math.round(dollars * 100);

export const CTC_PER_CHILD_CENTS = d(2_200);
export const ODC_PER_DEPENDENT_CENTS = d(500);
export const ACTC_PER_CHILD_CENTS = d(1_700);
export const ACTC_EARNED_INCOME_FLOOR_CENTS = d(2_500);
export const CTC_PHASEOUT_STEP_CENTS = d(1_000);
export const ACTC_PART_IIB_THRESHOLD_CENTS = d(5_100);

export const FAMILY_RETURN_SOURCES = {
  retrieved: "2026-12-03",
  cashTrainingPage: "https://cashmd.org/volunteer-resources/training-materials/",
  cashScenarioPdf: "https://cashmd.org/wp-content/uploads/Betty-Baltimore-TY25-Basic.pdf",
  cashScenarioSha256: "638da03364389f3d5f8108f9d7875769fbad779e8dd9591aa3f547704990d902",
  cashAnswerKeyPdf: "https://cashmd.org/wp-content/uploads/Betty-Baltimore-Answer-Key-TY25.pdf",
  cashAnswerKeySha256: "d48d2a1faf38a3bfc9716ba11c3a13a86058ca9ae95d0410e1e9a1d2ea6a62e9",
  schedule8812InstructionsPdf: "https://www.irs.gov/pub/irs-pdf/i1040s8.pdf",
  schedule8812InstructionsSha256: "bb9788cdf068f9d3a666b2fc351b6bd963e1e848f295d0d01df63848628e1794",
  schedule8812FormPdf: "https://www.irs.gov/pub/irs-prior/f1040s8--2025.pdf",
  schedule8812FormSha256: "6936462d67e2309d14a795aa0b88ef613cc6d79617431cfda3a2edf44aea52db",
  publication1040Pdf: "https://www.irs.gov/pub/irs-prior/p1040--2025.pdf",
  publication1040Sha256: "8ae019bd3b28b07b37e46e18597d8e899222a2224ce7482c015b130033403532",
  form8880Pdf: "https://www.irs.gov/pub/irs-prior/f8880--2025.pdf",
  form8880Sha256: "ba2b28770bc82d318ab0b884e56a572771030ce1a3ec80d85bafd2eea3a2778e",
  ncdorAnswerBooklet: "https://www.ncdor.gov/2025-vita-answers/open",
} as const;

export interface Schedule8812Input {
  filingStatus: FilingStatus;
  agiCents: number;
  qualifyingChildrenUnder17: number;
  otherDependents: number;
  taxBeforeCreditsCents: number;
  schedule3CreditsBeforeCtcCents: number;
  earnedIncomeCents: number;
}

export interface Schedule8812Lines {
  line5Cents: number;
  line7Cents: number;
  line8Cents: number;
  line10Cents: number;
  line11Cents: number;
  line12Cents: number;
  line13Cents: number;
  line14Cents: number;
  line16aCents: number;
  line16bCents: number;
  line17Cents: number;
  line19Cents: number;
  line20Cents: number;
  line27Cents: number;
  taxAfterCreditsCents: number;
}

export function schedule8812(input: Schedule8812Input): Schedule8812Lines {
  const line5Cents = input.qualifyingChildrenUnder17 * CTC_PER_CHILD_CENTS;
  const line7Cents = input.otherDependents * ODC_PER_DEPENDENT_CENTS;
  const line8Cents = line5Cents + line7Cents;
  const thresholdCents = input.filingStatus === "mfj" ? d(400_000) : d(200_000);
  const excessCents = input.agiCents - thresholdCents;
  const line10Cents =
    excessCents <= 0
      ? 0
      : excessCents % CTC_PHASEOUT_STEP_CENTS === 0
        ? excessCents
        : excessCents + (CTC_PHASEOUT_STEP_CENTS - (excessCents % CTC_PHASEOUT_STEP_CENTS));
  if (line10Cents % 20 !== 0) throw new Error("CTC phase-out reduction is not whole cents");
  const line11Cents = line10Cents / 20;
  const line12Cents = Math.max(0, line8Cents - line11Cents);
  const line13Cents = Math.max(0, input.taxBeforeCreditsCents - input.schedule3CreditsBeforeCtcCents);
  const line14Cents = Math.min(line12Cents, line13Cents);
  const line16aCents = line12Cents - line14Cents;
  const line16bCents = input.qualifyingChildrenUnder17 * ACTC_PER_CHILD_CENTS;
  const line17Cents = Math.min(line16aCents, line16bCents);
  const line19Cents = Math.max(0, input.earnedIncomeCents - ACTC_EARNED_INCOME_FLOOR_CENTS);
  if (line19Cents % 100 !== 0) throw new Error("ACTC earned income must be whole dollars");
  const line20Cents = (line19Cents / 100) * 15;
  if (line16bCents >= ACTC_PART_IIB_THRESHOLD_CENTS && line20Cents < line17Cents && line17Cents > 0) {
    throw new Error("Schedule 8812 Part II-B is outside this oracle");
  }
  const line27Cents = Math.min(line17Cents, line20Cents);
  return {
    line5Cents,
    line7Cents,
    line8Cents,
    line10Cents,
    line11Cents,
    line12Cents,
    line13Cents,
    line14Cents,
    line16aCents,
    line16bCents,
    line17Cents,
    line19Cents,
    line20Cents,
    line27Cents,
    taxAfterCreditsCents: line13Cents - line14Cents,
  };
}

export interface OfficialCashBasic2025 {
  provenance: "official-answer-key";
  filingStatus: "hoh";
  childAgeAtYearEnd: 14;
  qualifyingChildrenUnder17: 1;
  otherDependents: 0;
  unclaimedAdultRelativeIncomeCents: number;
  wagesCents: number;
  socialSecurityWagesCents: number;
  socialSecurityTaxWithheldCents: number;
  medicareWagesCents: number;
  medicareTaxWithheldCents: number;
  electiveDeferralCents: number;
  employerHealthCoverageCents: number;
  taxableInterestCents: number;
  unemploymentCents: number;
  juryDutyCents: number;
  educatorExpenseCents: number;
  studentLoanInterestCents: number;
  w2FederalWithholdingCents: number;
  form1099FederalWithholdingCents: number;
  agiCents: number;
  standardDeductionCents: number;
  taxableIncomeCents: number;
  taxCents: number;
  saversCreditCents: number;
  nonrefundableCtcCents: number;
  eicFromEarnedIncomeCents: number;
  eicFromAgiCents: number;
  eicCents: number;
  actcCents: number;
  totalPaymentsCents: number;
  refundCents: number;
}

export const OFFICIAL_CASH_BASIC_2025: OfficialCashBasic2025 = {
  provenance: "official-answer-key",
  filingStatus: "hoh",
  childAgeAtYearEnd: 14,
  qualifyingChildrenUnder17: 1,
  otherDependents: 0,
  unclaimedAdultRelativeIncomeCents: d(8_500),
  wagesCents: d(22_000),
  socialSecurityWagesCents: d(24_000),
  socialSecurityTaxWithheldCents: d(1_488),
  medicareWagesCents: d(24_000),
  medicareTaxWithheldCents: d(348),
  electiveDeferralCents: d(2_000),
  employerHealthCoverageCents: d(1_500),
  taxableInterestCents: d(18),
  unemploymentCents: d(8_000),
  juryDutyCents: d(90),
  educatorExpenseCents: d(300),
  studentLoanInterestCents: d(280),
  w2FederalWithholdingCents: d(2_000),
  form1099FederalWithholdingCents: d(800),
  agiCents: d(29_528),
  standardDeductionCents: d(23_625),
  taxableIncomeCents: d(5_903),
  taxCents: d(593),
  saversCreditCents: d(593),
  nonrefundableCtcCents: 0,
  eicFromEarnedIncomeCents: d(4_328),
  eicFromAgiCents: d(3_341),
  eicCents: d(3_341),
  actcCents: d(1_700),
  totalPaymentsCents: d(7_841),
  refundCents: d(7_841),
};

export interface SyntheticFamilyCase {
  id: string;
  provenance: "independent-worksheet";
  role: "browser-primary" | "age" | "phaseout" | "actc-refund" | "balance-due" | "in-scope-slice";
  qualifyingChildrenUnder17: number;
  otherDependents: number;
  ncQualifyingChildCount: number;
  earnedIncomeCents: number;
  schedule3CreditsBeforeCtcCents: number;
  irsIncomeTaxCents: number;
  draft: TaxReturnInputDraft;
}

const ncDraft = (
  filingStatus: FilingStatus,
  w2s: TaxReturnInputDraft["w2s"],
  interestCents: number,
  ncQualifyingChildCount: number,
): TaxReturnInputDraft => ({
  taxYear: 2025,
  filingStatus,
  state: "NC",
  roundingMode: "wholeDollar",
  ncQualifyingChildCount,
  w2s,
  form1099Ints: interestCents === 0 ? [] : [{ id: "int-oracle", payer: "Practice bank", box1InterestCents: interestCents }],
});

export const SYNTHETIC_FAMILY_CASES: readonly SyntheticFamilyCase[] = [
  {
    id: "browser-mfj-two-children-refund",
    provenance: "independent-worksheet",
    role: "browser-primary",
    qualifyingChildrenUnder17: 2,
    otherDependents: 0,
    ncQualifyingChildCount: 2,
    earnedIncomeCents: d(80_000),
    schedule3CreditsBeforeCtcCents: 0,
    irsIncomeTaxCents: d(5_346),
    draft: ncDraft(
      "mfj",
      [
        {
          id: "w2-primary",
          owner: "primary",
          employer: "Practice employer",
          box1WagesCents: d(55_000),
          box2FedWithheldCents: d(4_000),
          box5MedicareWagesCents: d(55_000),
          state: "NC",
          box16StateWagesCents: d(55_000),
          box17StateWithheldCents: d(1_200),
        },
        {
          id: "w2-spouse",
          owner: "spouse",
          employer: "Practice spouse employer",
          box1WagesCents: d(25_000),
          box2FedWithheldCents: d(2_000),
          box5MedicareWagesCents: d(25_000),
          state: "NC",
          box16StateWagesCents: d(25_000),
          box17StateWithheldCents: d(1_000),
        },
      ],
      0,
      2,
    ),
  },
  {
    id: "age-one-child-under-17-and-one-age-17",
    provenance: "independent-worksheet",
    role: "age",
    qualifyingChildrenUnder17: 1,
    otherDependents: 1,
    ncQualifyingChildCount: 1,
    earnedIncomeCents: d(80_000),
    schedule3CreditsBeforeCtcCents: 0,
    irsIncomeTaxCents: d(5_346),
    draft: ncDraft(
      "mfj",
      [
        {
          id: "w2-primary",
          owner: "primary",
          employer: "Practice employer",
          box1WagesCents: d(55_000),
          box2FedWithheldCents: d(4_000),
          box5MedicareWagesCents: d(55_000),
          state: "NC",
          box16StateWagesCents: d(55_000),
          box17StateWithheldCents: d(1_200),
        },
        {
          id: "w2-spouse",
          owner: "spouse",
          employer: "Practice spouse employer",
          box1WagesCents: d(25_000),
          box2FedWithheldCents: d(2_000),
          box5MedicareWagesCents: d(25_000),
          state: "NC",
          box16StateWagesCents: d(25_000),
          box17StateWithheldCents: d(1_000),
        },
      ],
      0,
      1,
    ),
  },
  {
    id: "age-17-other-dependent-only",
    provenance: "independent-worksheet",
    role: "age",
    qualifyingChildrenUnder17: 0,
    otherDependents: 1,
    ncQualifyingChildCount: 0,
    earnedIncomeCents: d(50_000),
    schedule3CreditsBeforeCtcCents: 0,
    irsIncomeTaxCents: d(2_825),
    draft: ncDraft(
      "hoh",
      [
        {
          id: "w2-primary",
          owner: "primary",
          employer: "Practice employer",
          box1WagesCents: d(50_000),
          box2FedWithheldCents: d(3_000),
          box5MedicareWagesCents: d(50_000),
          state: "NC",
          box16StateWagesCents: d(50_000),
          box17StateWithheldCents: d(1_500),
        },
      ],
      0,
      0,
    ),
  },
  {
    id: "actc-refund",
    provenance: "independent-worksheet",
    role: "actc-refund",
    qualifyingChildrenUnder17: 1,
    otherDependents: 0,
    ncQualifyingChildCount: 1,
    earnedIncomeCents: d(30_000),
    schedule3CreditsBeforeCtcCents: 0,
    irsIncomeTaxCents: d(638),
    draft: ncDraft(
      "hoh",
      [
        {
          id: "w2-primary",
          owner: "primary",
          employer: "Practice employer",
          box1WagesCents: d(30_000),
          box2FedWithheldCents: d(500),
          box5MedicareWagesCents: d(30_000),
          state: "NC",
          box16StateWagesCents: d(30_000),
          box17StateWithheldCents: d(400),
        },
      ],
      0,
      1,
    ),
  },
  {
    id: "balance-due-after-ctc",
    provenance: "independent-worksheet",
    role: "balance-due",
    qualifyingChildrenUnder17: 2,
    otherDependents: 0,
    ncQualifyingChildCount: 2,
    earnedIncomeCents: d(80_000),
    schedule3CreditsBeforeCtcCents: 0,
    irsIncomeTaxCents: d(5_346),
    draft: ncDraft(
      "mfj",
      [
        {
          id: "w2-primary",
          owner: "primary",
          employer: "Practice employer",
          box1WagesCents: d(55_000),
          box2FedWithheldCents: d(200),
          box5MedicareWagesCents: d(55_000),
          state: "NC",
          box17StateWithheldCents: d(1_200),
        },
        {
          id: "w2-spouse",
          owner: "spouse",
          employer: "Practice spouse employer",
          box1WagesCents: d(25_000),
          box2FedWithheldCents: d(200),
          box5MedicareWagesCents: d(25_000),
          state: "NC",
          box17StateWithheldCents: d(1_000),
        },
      ],
      0,
      2,
    ),
  },
  {
    id: "phaseout-partial",
    provenance: "independent-worksheet",
    role: "phaseout",
    qualifyingChildrenUnder17: 1,
    otherDependents: 0,
    ncQualifyingChildCount: 1,
    earnedIncomeCents: d(200_400),
    schedule3CreditsBeforeCtcCents: 0,
    irsIncomeTaxCents: d(33_534),
    draft: ncDraft(
      "hoh",
      [
        {
          id: "w2-primary",
          owner: "primary",
          employer: "Practice employer",
          box1WagesCents: d(200_400),
          box2FedWithheldCents: d(32_000),
          box5MedicareWagesCents: d(200_400),
          state: "NC",
          box17StateWithheldCents: d(8_000),
        },
      ],
      0,
      1,
    ),
  },
  {
    id: "phaseout-to-zero",
    provenance: "independent-worksheet",
    role: "phaseout",
    qualifyingChildrenUnder17: 1,
    otherDependents: 0,
    ncQualifyingChildCount: 1,
    earnedIncomeCents: d(244_000),
    schedule3CreditsBeforeCtcCents: 0,
    irsIncomeTaxCents: d(45_844),
    draft: ncDraft(
      "hoh",
      [
        {
          id: "w2-primary",
          owner: "primary",
          employer: "Practice employer",
          box1WagesCents: d(244_000),
          box2FedWithheldCents: d(40_000),
          box5MedicareWagesCents: d(244_000),
          state: "NC",
          box17StateWithheldCents: d(8_000),
        },
      ],
      0,
      1,
    ),
  },
  {
    id: "in-scope-slice-of-public-household",
    provenance: "independent-worksheet",
    role: "in-scope-slice",
    qualifyingChildrenUnder17: 1,
    otherDependents: 0,
    ncQualifyingChildCount: 1,
    earnedIncomeCents: d(22_000),
    schedule3CreditsBeforeCtcCents: 0,
    irsIncomeTaxCents: 0,
    draft: ncDraft(
      "hoh",
      [
        {
          id: "w2-primary",
          owner: "primary",
          employer: "Practice employer",
          box1WagesCents: d(22_000),
          box2FedWithheldCents: d(2_000),
          box5MedicareWagesCents: d(24_000),
          state: "NC",
          box16StateWagesCents: d(22_000),
          box17StateWithheldCents: 0,
        },
      ],
      d(18),
      1,
    ),
  },
];

export function syntheticCaseById(id: string): SyntheticFamilyCase {
  const found = SYNTHETIC_FAMILY_CASES.find((item) => item.id === id);
  if (!found) throw new Error(`Missing family-return case ${id}`);
  return found;
}
