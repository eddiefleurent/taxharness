import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn, roundToWholeDollarsCents } from "../../src/tax/engine.js";

const d = (dollars: number): number => Math.round(dollars * 100);

interface DirectFileAnswerKey {
  agiCents: number;
  standardDeductionCents: number;
  taxableIncomeCents: number;
  tentativeTaxCents: number;
  nonRefundableCreditsCents: number;
  totalTaxCents: number;
  earnedIncomeCreditCents: number;
  totalWithholdingCents: number;
  estimatedPaymentsCents: number;
  totalPaymentsCents: number;
  refundOrOwedCents: number;
}

interface DirectFileScenario {
  id: string;
  sourcePath: string;
  taxYear: 2022 | 2023;
  draft: TaxReturnInputDraft;
  key: DirectFileAnswerKey;
  expectedStateStatus: "federal_only" | "calculated" | "no_income_tax";
  taxTableDeltaCents: number;
}

const DIRECT_FILE_ACCEPTED_SCENARIOS: readonly DirectFileScenario[] = [
  {
    id: "allFacts_accepted_singleChrisValues",
    sourcePath: "direct-file/backend/src/test/resources/facts/allFacts_accepted_singleChrisValues.json",
    taxYear: 2022,
    draft: {
      taxYear: 2022,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      w2s: [
        { id: "w2-single-chris", owner: "primary", employer: "Test Company", box1WagesCents: d(70_000), box2FedWithheldCents: d(10_000) },
      ],
    },
    key: {
      agiCents: d(70_000),
      standardDeductionCents: d(12_950),
      taxableIncomeCents: d(57_050),
      tentativeTaxCents: d(8_168),
      nonRefundableCreditsCents: 0,
      totalTaxCents: d(8_168),
      earnedIncomeCreditCents: 0,
      totalWithholdingCents: d(10_000),
      estimatedPaymentsCents: 0,
      totalPaymentsCents: d(10_000),
      refundOrOwedCents: d(1_832),
    },
    expectedStateStatus: "federal_only",
    taxTableDeltaCents: d(6),
  },
  {
    id: "allFacts_accepted_marriedChrisValues",
    sourcePath: "direct-file/backend/src/test/resources/facts/allFacts_accepted_marriedChrisValues.json",
    taxYear: 2022,
    draft: {
      taxYear: 2022,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      w2s: [
        { id: "w2-married-chris", owner: "primary", employer: "Test Company", box1WagesCents: d(70_000), box2FedWithheldCents: d(10_000) },
      ],
    },
    key: {
      agiCents: d(70_000),
      standardDeductionCents: d(12_950),
      taxableIncomeCents: d(57_050),
      tentativeTaxCents: d(8_168),
      nonRefundableCreditsCents: 0,
      totalTaxCents: d(8_168),
      earnedIncomeCreditCents: 0,
      totalWithholdingCents: d(10_000),
      estimatedPaymentsCents: 0,
      totalPaymentsCents: d(10_000),
      refundOrOwedCents: d(1_832),
    },
    expectedStateStatus: "federal_only",
    taxTableDeltaCents: d(6),
  },
  {
    id: "allFacts_accepted_singleTwoW2s",
    sourcePath: "direct-file/backend/src/test/resources/facts/allFacts_accepted_singleTwoW2s.json",
    taxYear: 2022,
    draft: {
      taxYear: 2022,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      w2s: [
        { id: "w2-first-company", owner: "primary", employer: "First Company", box1WagesCents: d(70_000), box2FedWithheldCents: d(10_000) },
        {
          id: "w2-second-company",
          owner: "primary",
          employer: "Second Company",
          box1WagesCents: d(40_000),
          box2FedWithheldCents: d(6_000),
        },
      ],
    },
    key: {
      agiCents: d(110_000),
      standardDeductionCents: d(12_950),
      taxableIncomeCents: d(97_050),
      tentativeTaxCents: d(17_128),
      nonRefundableCreditsCents: 0,
      totalTaxCents: d(17_128),
      earnedIncomeCreditCents: 0,
      totalWithholdingCents: d(16_000),
      estimatedPaymentsCents: 0,
      totalPaymentsCents: d(16_000),
      refundOrOwedCents: d(-1_128),
    },
    expectedStateStatus: "federal_only",
    taxTableDeltaCents: d(6),
  },
  {
    id: "ats-1",
    sourcePath: "direct-file/backend/src/test/resources/facts/scenarios/ats-1.json",
    taxYear: 2023,
    draft: {
      taxYear: 2023,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "MA",
      w2s: [
        {
          id: "w2-ats1-1",
          owner: "primary",
          employer: "Massachusetts Employer 1",
          box1WagesCents: d(15_205),
          box2FedWithheldCents: d(1_405),
          state: "MA",
          box16StateWagesCents: d(15_205),
          box17StateWithheldCents: d(507),
        },
        {
          id: "w2-ats1-2",
          owner: "primary",
          employer: "Massachusetts Employer 2",
          box1WagesCents: d(24_469),
          box2FedWithheldCents: d(5_869),
          state: "MA",
          box16StateWagesCents: d(24_469),
          box17StateWithheldCents: d(900),
        },
      ],
    },
    key: {
      agiCents: d(39_674),
      standardDeductionCents: d(13_850),
      taxableIncomeCents: d(25_824),
      tentativeTaxCents: d(2_879),
      nonRefundableCreditsCents: 0,
      totalTaxCents: d(2_879),
      earnedIncomeCreditCents: 0,
      totalWithholdingCents: d(7_274),
      estimatedPaymentsCents: 0,
      totalPaymentsCents: d(7_274),
      refundOrOwedCents: d(4_395),
    },
    expectedStateStatus: "calculated",
    taxTableDeltaCents: 0,
  },
  {
    id: "ats-2",
    sourcePath: "direct-file/backend/src/test/resources/facts/scenarios/ats-2.json",
    taxYear: 2023,
    draft: {
      taxYear: 2023,
      filingStatus: "mfj",
      roundingMode: "wholeDollar",
      state: "FL",
      w2s: [
        {
          id: "w2-ats2-primary",
          owner: "primary",
          employer: "Florida Employer 1",
          box1WagesCents: d(28_921),
          box2FedWithheldCents: d(1_100),
          state: "FL",
          box16StateWagesCents: d(28_921),
          box17StateWithheldCents: d(873),
        },
        {
          id: "w2-ats2-spouse",
          owner: "spouse",
          employer: "Florida Employer 2",
          box1WagesCents: d(8_772),
          box2FedWithheldCents: d(175),
          state: "FL",
          box16StateWagesCents: d(8_772),
          box17StateWithheldCents: d(102),
        },
      ],
      fedEstimatedPaymentsCents: d(425),
      earnedIncomeCredit: { qualifyingChildrenCount: 1 },
      federalDependentCredits: {
        primaryTin: "work_ssn",
        spouseTin: "work_ssn",
        specialSituations: false,
        dependents: [{ qualifyingChildUnder17: false, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
      },
    },
    key: {
      agiCents: d(37_693),
      standardDeductionCents: d(27_700),
      taxableIncomeCents: d(9_993),
      tentativeTaxCents: d(998),
      nonRefundableCreditsCents: d(500),
      totalTaxCents: d(498),
      earnedIncomeCreditCents: d(2_468),
      totalWithholdingCents: d(1_275),
      estimatedPaymentsCents: d(425),
      totalPaymentsCents: d(4_168),
      refundOrOwedCents: d(3_670),
    },
    expectedStateStatus: "no_income_tax",
    taxTableDeltaCents: 0,
  },
  {
    id: "npe-dependent-detail-generator-5109",
    sourcePath: "direct-file/backend/src/test/resources/facts/scenarios/npe-dependent-detail-generator-5109.json",
    taxYear: 2023,
    draft: {
      taxYear: 2023,
      filingStatus: "mfj",
      roundingMode: "wholeDollar",
      state: "NY",
      w2s: [
        {
          id: "w2-5109-primary",
          owner: "primary",
          employer: "New York Employer",
          box1WagesCents: d(59_024),
          box2FedWithheldCents: d(500),
          state: "NY",
          box16StateWagesCents: d(59_204),
          box17StateWithheldCents: d(941),
        },
      ],
      earnedIncomeCredit: { qualifyingChildrenCount: 3 },
      federalDependentCredits: {
        primaryTin: "work_ssn",
        spouseTin: "work_ssn",
        specialSituations: false,
        dependents: [
          { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" },
          { qualifyingChildUnder17: false, meetsCitizenshipRequirement: true, tin: "work_ssn" },
          { qualifyingChildUnder17: false, meetsCitizenshipRequirement: true, tin: "work_ssn" },
        ],
      },
    },
    key: {
      agiCents: d(59_024),
      standardDeductionCents: d(27_700),
      taxableIncomeCents: d(31_324),
      tentativeTaxCents: d(3_319),
      nonRefundableCreditsCents: d(3_000),
      totalTaxCents: d(319),
      earnedIncomeCreditCents: d(921),
      totalWithholdingCents: d(500),
      estimatedPaymentsCents: 0,
      totalPaymentsCents: d(1_421),
      refundOrOwedCents: d(1_102),
    },
    expectedStateStatus: "calculated",
    taxTableDeltaCents: 0,
  },
  {
    id: "third-party-designee-5545",
    sourcePath: "direct-file/backend/src/test/resources/facts/scenarios/third-party-designee-5545.json",
    taxYear: 2023,
    draft: {
      taxYear: 2023,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "CA",
      w2s: [
        {
          id: "w2-5545",
          owner: "primary",
          employer: "California Employer",
          box1WagesCents: d(41_770),
          box2FedWithheldCents: d(1_802),
          state: "CA",
          box16StateWagesCents: d(41_770),
          box17StateWithheldCents: d(488),
        },
      ],
    },
    key: {
      agiCents: d(41_770),
      standardDeductionCents: d(13_850),
      taxableIncomeCents: d(27_920),
      tentativeTaxCents: d(3_131),
      nonRefundableCreditsCents: 0,
      totalTaxCents: d(3_131),
      earnedIncomeCreditCents: 0,
      totalWithholdingCents: d(1_802),
      estimatedPaymentsCents: 0,
      totalPaymentsCents: d(1_802),
      refundOrOwedCents: d(-1_329),
    },
    expectedStateStatus: "calculated",
    taxTableDeltaCents: 0,
  },
];

const REJECTED_14700_SCENARIO: DirectFileScenario = {
  id: "allFacts_rejected_14700stdDeduction",
  sourcePath: "direct-file/backend/src/test/resources/facts/allFacts_rejected_14700stdDeduction.json",
  taxYear: 2022,
  draft: {
    taxYear: 2022,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: "none",
    obbbDeductions: { primaryAge65OrOlder: true },
    w2s: [
      { id: "w2-rejected-14700", owner: "primary", employer: "Test Company", box1WagesCents: d(80_000), box2FedWithheldCents: d(15_000) },
    ],
  },
  key: {
    agiCents: d(80_000),
    standardDeductionCents: d(14_700),
    taxableIncomeCents: d(65_300),
    tentativeTaxCents: d(9_983),
    nonRefundableCreditsCents: 0,
    totalTaxCents: d(9_983),
    earnedIncomeCreditCents: 0,
    totalWithholdingCents: d(15_000),
    estimatedPaymentsCents: 0,
    totalPaymentsCents: d(15_000),
    refundOrOwedCents: d(5_017),
  },
  expectedStateStatus: "federal_only",
  taxTableDeltaCents: d(6),
};

function assertDirectFileScenario(scenario: DirectFileScenario): void {
  const result = calculateReturn(scenario.draft);
  const f = result.federal;
  const k = scenario.key;

  expect(result.invariants).toEqual([]);
  expect(result.state.status).toBe(scenario.expectedStateStatus);
  expect(f.taxYear).toBe(scenario.taxYear);
  expect(f.deductionUsed).toBe("standard");
  expect(f.agiCents).toBe(k.agiCents);
  expect(f.deductionCents).toBe(k.standardDeductionCents);
  expect(f.taxableIncomeCents).toBe(k.taxableIncomeCents);
  expect(f.incomeTaxCents).toBe(k.tentativeTaxCents + scenario.taxTableDeltaCents);
  expect(f.earnedIncomeCreditCents).toBe(k.earnedIncomeCreditCents);
  expect(f.totalWithheldCents).toBe(k.totalWithholdingCents);
  expect(f.estimatedPaymentsCents).toBe(k.estimatedPaymentsCents);
  expect(f.totalPaymentsCents).toBe(k.totalPaymentsCents);

  if (k.nonRefundableCreditsCents > 0) {
    expect(f.dependentCredits.finding).toBeUndefined();
    expect(f.childTaxCreditAndOdcCents).toBe(k.nonRefundableCreditsCents);
    expect(f.totalTaxCents).toBe(k.totalTaxCents + scenario.taxTableDeltaCents);
    expect(f.refundOrOwedCents).toBe(k.refundOrOwedCents - scenario.taxTableDeltaCents);
  } else {
    expect(f.childTaxCreditAndOdcCents).toBe(0);
    expect(f.totalTaxCents).toBe(k.totalTaxCents + scenario.taxTableDeltaCents);
    expect(f.refundOrOwedCents).toBe(k.refundOrOwedCents - scenario.taxTableDeltaCents);
  }

  if (scenario.taxYear === 2022) {
    const centsResult = calculateReturn({ ...scenario.draft, roundingMode: "cents" });
    expect(centsResult.invariants).toEqual([]);
    expect(centsResult.federal.agiCents).toBe(k.agiCents);
    expect(centsResult.federal.deductionCents).toBe(k.standardDeductionCents);
    expect(centsResult.federal.taxableIncomeCents).toBe(k.taxableIncomeCents);
    expect(roundToWholeDollarsCents(centsResult.federal.totalTaxCents)).toBe(k.totalTaxCents);
    expect(centsResult.federal.totalPaymentsCents).toBe(k.totalPaymentsCents);
    expect(roundToWholeDollarsCents(centsResult.federal.refundOrOwedCents)).toBe(k.refundOrOwedCents);
  }
}

describe("IRS Direct File CC0 TY2022-2023 Form 1040 golden oracles", () => {
  it.each(DIRECT_FILE_ACCEPTED_SCENARIOS)("matches IRS Direct File answer key for $id (TY$taxYear)", (scenario) => {
    assertDirectFileScenario(scenario);
  });

  it("matches the TY2022 age-65+ additional standard deduction arithmetic from allFacts_rejected_14700stdDeduction", () => {
    assertDirectFileScenario(REJECTED_14700_SCENARIO);
  });
});
