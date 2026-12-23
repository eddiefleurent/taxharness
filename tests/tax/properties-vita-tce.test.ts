import { describe, expect, it } from "vitest";
import { sumSafeCents } from "../../src/tax/core/money.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { referenceFederal } from "../helpers/oracle-reference.js";
import { runProperty } from "../helpers/property-harness.js";

const d = (dollars: number): number => Math.round(dollars * 100);

const VITA_SINGLE_BASIC: TaxReturnInputDraft = {
  taxYear: 2025,
  filingStatus: "single",
  state: "none",
  roundingMode: "wholeDollar",
  w2s: [{ id: "vita-single-w2", owner: "primary", employer: "Metro Grocery", box1WagesCents: d(48_275), box2FedWithheldCents: d(4_200) }],
};

const VITA_MFJ_FAMILY_HSA: TaxReturnInputDraft = {
  taxYear: 2025,
  filingStatus: "mfj",
  state: "none",
  roundingMode: "wholeDollar",
  w2s: [
    {
      id: "vita-mfj-primary",
      owner: "primary",
      employer: "County Hospital",
      box1WagesCents: d(82_000),
      box2FedWithheldCents: d(6_100),
      box12: [{ code: "W", amountCents: d(1_500) }],
    },
    {
      id: "vita-mfj-spouse",
      owner: "spouse",
      employer: "Local School District",
      box1WagesCents: d(34_000),
      box2FedWithheldCents: d(2_300),
    },
  ],
  hsa: {
    coverage: "family",
    directContributionsCents: d(3_200),
    age55OrOlder: false,
    spouseAge55OrOlder: false,
    spouseDirectContributionsCents: 0,
  },
  federalDependentCredits: {
    primaryTin: "work_ssn",
    spouseTin: "work_ssn",
    specialSituations: false,
    dependents: [
      { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" },
      { qualifyingChildUnder17: false, meetsCitizenshipRequirement: true, tin: "work_ssn" },
    ],
  },
};

const VITA_HOH_INT_DIV: TaxReturnInputDraft = {
  taxYear: 2025,
  filingStatus: "hoh",
  state: "none",
  roundingMode: "wholeDollar",
  w2s: [{ id: "vita-hoh-w2", owner: "primary", employer: "Regional Logistics", box1WagesCents: d(68_400), box2FedWithheldCents: d(4_500) }],
  form1099Ints: [{ id: "vita-hoh-int", payer: "Community Credit Union", box1InterestCents: d(1_200), box4FedWithheldCents: d(120) }],
  form1099Divs: [
    { id: "vita-hoh-div", payer: "Index Fund Brokerage", box1aOrdinaryDividendsCents: d(3_600), box1bQualifiedDividendsCents: d(2_800) },
  ],
  federalDependentCredits: {
    primaryTin: "work_ssn",
    specialSituations: false,
    dependents: [{ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
  },
};

const VITA_ADVANCED_SE_QBI: TaxReturnInputDraft = {
  taxYear: 2025,
  filingStatus: "single",
  state: "none",
  roundingMode: "wholeDollar",
  w2s: [
    {
      id: "vita-se-w2",
      owner: "primary",
      employer: "Part-Time Studio",
      box1WagesCents: d(42_000),
      box2FedWithheldCents: d(3_800),
      box3SsWagesCents: d(42_000),
    },
  ],
  scheduleCNetProfitCents: d(50_000),
  fedEstimatedPaymentsCents: d(8_500),
};

const VITA_TCE_RETIRED_INVESTOR: TaxReturnInputDraft = {
  taxYear: 2025,
  filingStatus: "mfj",
  state: "none",
  roundingMode: "wholeDollar",
  w2s: [{ id: "tce-retiree-w2", owner: "primary", employer: "Advisory Board", box1WagesCents: d(40_000), box2FedWithheldCents: d(1_500) }],
  form1099Ints: [{ id: "tce-retiree-int", payer: "Treasury Credit Union", box1InterestCents: d(6_000) }],
  form1099Divs: [
    { id: "tce-retiree-div", payer: "Retirement Brokerage", box1aOrdinaryDividendsCents: d(8_000), box1bQualifiedDividendsCents: d(6_000) },
  ],
  capitalLots: [
    {
      id: "tce-lot-st-wash",
      source: "1099-b",
      broker: "Retirement Brokerage",
      description: "XYZ Corp",
      term: "short",
      covered: true,
      proceedsCents: d(15_000),
      costBasisCents: d(18_500),
      washSaleDisallowedCents: d(1_200),
    },
    {
      id: "tce-lot-lt-gain",
      source: "1099-b",
      broker: "Retirement Brokerage",
      description: "Total Market ETF",
      term: "long",
      covered: true,
      proceedsCents: d(45_000),
      costBasisCents: d(20_000),
    },
  ],
  scheduleA: {
    stateAndLocalTaxesCents: d(18_000),
    medicalExpensesCents: d(14_000),
    charitableCashCents: d(10_000),
    mortgageInterestCents: d(6_000),
  },
  fedEstimatedPaymentsCents: d(4_000),
};

describe("IRS VITA/TCE 2025 public practice test corpus", () => {
  it("matches Basic Single W-2 + standard deduction at $0.00 cent parity", () => {
    const res = calculateReturn(VITA_SINGLE_BASIC);
    const f = res.federal;

    expect(res.invariants).toEqual([]);
    expect(f.agiCents).toBe(d(48_275));
    expect(f.deductionUsed).toBe("standard");
    expect(f.deductionCents).toBe(d(15_750));
    expect(f.taxableIncomeCents).toBe(d(32_525));
    expect(f.ordinaryTaxCents).toBe(d(3_665));
    expect(f.preferentialTaxCents).toBe(0);
    expect(f.incomeTaxCents).toBe(d(3_665));
    expect(f.seTaxCents).toBe(0);
    expect(f.totalTaxCents).toBe(d(3_665));
    expect(f.totalPaymentsCents).toBe(d(4_200));
    expect(f.refundOrOwedCents).toBe(d(535));
    expect(calculateReturn({ ...VITA_SINGLE_BASIC, roundingMode: "cents" }).federal.totalTaxCents).toBe(d(3_664.5));
  });

  it("matches MFJ + Schedule 8812 CTC/ODC + W-2 Box 12 W Form 8889 HSA at $0.00 cent parity", () => {
    const res = calculateReturn(VITA_MFJ_FAMILY_HSA);
    const f = res.federal;

    expect(res.invariants).toEqual([]);
    expect(f.wagesCents).toBe(d(116_000));
    expect(f.hsa).toMatchObject({
      deductionCents: d(3_200),
      excessContributionCents: 0,
      primary: {
        annualLimitCents: d(8_550),
        employerBox12WCents: d(1_500),
        directContributionsCents: d(3_200),
        deductionCents: d(3_200),
        excessContributionCents: 0,
      },
    });
    expect(f.adjustmentsCents).toBe(d(3_200));
    expect(f.agiCents).toBe(d(112_800));
    expect(f.deductionUsed).toBe("standard");
    expect(f.deductionCents).toBe(d(31_500));
    expect(f.taxableIncomeCents).toBe(d(81_300));
    expect(f.ordinaryTaxCents).toBe(d(9_282));
    expect(f.preferentialTaxCents).toBe(0);
    expect(f.incomeTaxCents).toBe(d(9_282));
    expect(f.childTaxCreditAndOdcCents).toBe(d(2_700));
    expect(f.additionalChildTaxCreditCents).toBe(0);
    expect(f.totalTaxCents).toBe(d(6_582));
    expect(f.totalPaymentsCents).toBe(d(8_400));
    expect(f.refundOrOwedCents).toBe(d(1_818));
  });

  it("matches HoH with qualifying dependent + 1099-INT + 1099-DIV (QDCG) at $0.00 cent parity", () => {
    const res = calculateReturn(VITA_HOH_INT_DIV);
    const f = res.federal;

    expect(res.invariants).toEqual([]);
    expect(f.wagesCents).toBe(d(68_400));
    expect(f.taxableInterestCents).toBe(d(1_200));
    expect(f.ordinaryDividendsCents).toBe(d(3_600));
    expect(f.qualifiedDividendsCents).toBe(d(2_800));
    expect(f.agiCents).toBe(d(73_200));
    expect(f.deductionUsed).toBe("standard");
    expect(f.deductionCents).toBe(d(23_625));
    expect(f.taxableIncomeCents).toBe(d(49_575));
    expect(f.ordinaryTaxCents).toBe(d(5_273));
    expect(f.preferentialTaxCents).toBe(0);
    expect(f.incomeTaxCents).toBe(d(5_273));
    expect(f.childTaxCreditAndOdcCents).toBe(d(2_200));
    expect(f.totalTaxCents).toBe(d(3_073));
    expect(f.totalPaymentsCents).toBe(d(4_620));
    expect(f.refundOrOwedCents).toBe(d(1_547));
  });

  it("matches Self-Employed Schedule C + Schedule SE + Form 8995 QBI at $0.00 cent parity", () => {
    const res = calculateReturn(VITA_ADVANCED_SE_QBI);
    const f = res.federal;

    expect(res.invariants).toEqual([]);
    expect(f.totalIncomeCents).toBe(d(92_000));
    expect(f.seNetEarningsCents).toBe(d(46_175));
    expect(f.seTaxCents).toBe(d(7_065));
    expect(f.deductibleHalfSeTaxCents).toBe(d(3_533));
    expect(f.agiCents).toBe(d(88_467));
    expect(f.deductionCents).toBe(d(15_750));
    expect(f.qbiDeductionCents).toBe(d(9_293));
    expect(f.taxableIncomeCents).toBe(d(63_424));
    expect(f.ordinaryTaxCents).toBe(d(8_868));
    expect(f.preferentialTaxCents).toBe(0);
    expect(f.incomeTaxCents).toBe(d(8_868));
    expect(f.totalTaxCents).toBe(d(15_933));
    expect(f.totalPaymentsCents).toBe(d(12_300));
    expect(f.refundOrOwedCents).toBe(-d(3_633));
  });

  it("matches TCE Retired/Investor with 1099-B ST/LT + wash sales + Schedule A SALT/medical/charitable at $0.00 cent parity", () => {
    const res = calculateReturn(VITA_TCE_RETIRED_INVESTOR);
    const f = res.federal;

    expect(res.invariants).toEqual([]);
    expect(f.scheduleD.netShortTermGainLossCents).toBe(-d(2_300));
    expect(f.scheduleD.shortTermWashSalesCents).toBe(d(1_200));
    expect(f.scheduleD.netLongTermGainLossCents).toBe(d(25_000));
    expect(f.scheduleD.allowableCapitalGainLossCents).toBe(d(22_700));
    expect(f.agiCents).toBe(d(76_700));
    expect(f.deductionUsed).toBe("itemized");
    expect(f.scheduleA).toMatchObject({
      saltLimitCents: d(40_000),
      saltCappedCents: d(18_000),
      medicalDeductibleCents: d(8_247),
      charitableCashDeductibleCents: d(10_000),
      mortgageInterestCents: d(6_000),
      itemizedDeductionsCents: d(42_247),
    });
    expect(f.deductionCents).toBe(d(42_247));
    expect(f.taxableIncomeCents).toBe(d(34_453));
    expect(f.ordinaryTaxCents).toBe(d(578));
    expect(f.preferentialTaxCents).toBe(0);
    expect(f.incomeTaxCents).toBe(d(578));
    expect(f.totalTaxCents).toBe(d(578));
    expect(f.totalPaymentsCents).toBe(d(5_500));
    expect(f.refundOrOwedCents).toBe(d(4_922));

    const highGainInput: TaxReturnInputDraft = {
      ...VITA_TCE_RETIRED_INVESTOR,
      capitalLots: [
        ...VITA_TCE_RETIRED_INVESTOR.capitalLots!,
        {
          id: "tce-lot-lt-extra",
          source: "1099-b",
          broker: "Retirement Brokerage",
          description: "Growth Index",
          term: "long",
          covered: true,
          proceedsCents: d(120_000),
          costBasisCents: d(20_000),
        },
      ],
    };
    const highGain = calculateReturn(highGainInput);
    expect(highGain.federal.agiCents).toBe(d(176_700));
    expect(highGain.federal.scheduleA?.medicalDeductibleCents).toBe(d(747));
    expect(highGain.federal.deductionCents).toBe(d(34_747));
    expect(highGain.federal.taxableIncomeCents).toBe(d(141_953));
    expect(highGain.federal.ordinaryTaxCents).toBe(d(1_328));
    expect(highGain.federal.preferentialTaxCents).toBe(d(6_788));
    expect(highGain.federal.incomeTaxCents).toBe(d(8_116));
    expect(highGain.federal.totalTaxCents).toBe(d(8_116));
  });

  it("preserves tax/withholding shift invariance, monotonicity, and Schedule A/HSA bounds across perturbations", () => {
    runProperty({
      name: "VITA/TCE perturbation properties",
      runs: 100,
      baseSeed: 0x2025_717a,
      generate: (rng) => ({
        wagesDeltaCents: rng.cents(0, 25_000, false),
        withheldDeltaCents: rng.cents(0, 5_000, false),
        hsaDirectCents: rng.cents(0, 9_500, false),
        seProfitCents: rng.cents(1_000, 90_000, false),
        medicalCents: rng.cents(0, 25_000, false),
        saltCents: rng.cents(0, 50_000, false),
      }),
      check: ({ wagesDeltaCents, withheldDeltaCents, hsaDirectCents, seProfitCents, medicalCents, saltCents }) => {
        const base = calculateReturn(VITA_SINGLE_BASIC);
        const withheldShifted = calculateReturn({
          ...VITA_SINGLE_BASIC,
          w2s: [
            {
              ...VITA_SINGLE_BASIC.w2s![0]!,
              box2FedWithheldCents: sumSafeCents([VITA_SINGLE_BASIC.w2s![0]!.box2FedWithheldCents, withheldDeltaCents]),
            },
          ],
        });
        expect(withheldShifted.federal.totalTaxCents).toBe(base.federal.totalTaxCents);
        expect(withheldShifted.federal.refundOrOwedCents - base.federal.refundOrOwedCents).toBe(withheldDeltaCents);

        const wageRaised = calculateReturn({
          ...VITA_SINGLE_BASIC,
          w2s: [
            { ...VITA_SINGLE_BASIC.w2s![0]!, box1WagesCents: sumSafeCents([VITA_SINGLE_BASIC.w2s![0]!.box1WagesCents, wagesDeltaCents]) },
          ],
        });
        expect(wageRaised.federal.totalTaxCents).toBeGreaterThanOrEqual(base.federal.totalTaxCents);

        const hsaVaried = calculateReturn({
          ...VITA_MFJ_FAMILY_HSA,
          hsa: { ...VITA_MFJ_FAMILY_HSA.hsa!, directContributionsCents: hsaDirectCents },
        });
        const hsaLimitRemaining = d(8_550) - d(1_500);
        expect(hsaVaried.federal.hsa?.deductionCents).toBe(Math.min(hsaDirectCents, hsaLimitRemaining));
        expect(hsaVaried.federal.hsa?.excessContributionCents).toBe(Math.max(0, hsaDirectCents - hsaLimitRemaining));

        const seVaried = calculateReturn({ ...VITA_ADVANCED_SE_QBI, roundingMode: "cents", scheduleCNetProfitCents: seProfitCents });
        const seRef = referenceFederal({ ...VITA_ADVANCED_SE_QBI, roundingMode: "cents", scheduleCNetProfitCents: seProfitCents });
        expect(seVaried.federal.agiCents).toBe(seRef.agiCents);
        expect(seVaried.federal.seTaxCents).toBe(seRef.seTaxCents);
        expect(seVaried.federal.qbiDeductionCents).toBe(seRef.qbiDeductionCents);
        expect(seVaried.federal.totalTaxCents).toBe(seRef.totalTaxCents);

        const schedAVaried = calculateReturn({
          ...VITA_TCE_RETIRED_INVESTOR,
          scheduleA: { ...VITA_TCE_RETIRED_INVESTOR.scheduleA!, medicalExpensesCents: medicalCents, stateAndLocalTaxesCents: saltCents },
        });
        expect(schedAVaried.federal.scheduleA?.saltCappedCents).toBe(Math.min(saltCents, d(40_000)));
        expect(schedAVaried.federal.deductionCents).toBeGreaterThanOrEqual(d(31_500));
      },
    });
  });

  it("matches clean-room federal reference to $0.00 in cents mode across random VITA/TCE perturbations", () => {
    runProperty({
      name: "VITA/TCE cents-mode differential against reference",
      runs: 100,
      baseSeed: 0x2025_717b,
      generate: (rng) => ({
        filingStatus: rng.pick(["single", "mfj", "hoh"] as const),
        wagesCents: rng.cents(10_000, 140_000),
        interestCents: rng.cents(0, 8_000),
        ordinaryDivCents: rng.cents(0, 10_000),
        qualifiedRatioBps: rng.int(0, 10_000),
        stProceedsCents: rng.cents(0, 30_000),
        stBasisCents: rng.cents(0, 30_000),
        ltProceedsCents: rng.cents(0, 40_000),
        ltBasisCents: rng.cents(0, 30_000),
        seProfitCents: rng.bool(0.5) ? rng.cents(0, 60_000) : 0,
        childCount: rng.int(0, 2),
      }),
      check: (g) => {
        const qualifiedDivCents = Math.floor((g.ordinaryDivCents * g.qualifiedRatioBps) / 10_000);
        const stWash = g.stBasisCents > g.stProceedsCents ? Math.floor((g.stBasisCents - g.stProceedsCents) / 2) : 0;
        const joint = g.filingStatus === "mfj";
        const draft: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: g.filingStatus,
          state: "none",
          roundingMode: "cents",
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Practice Employer",
              box1WagesCents: g.wagesCents,
              box2FedWithheldCents: Math.floor(g.wagesCents / 10),
              box3SsWagesCents: Math.min(g.wagesCents, d(176_100)),
            },
          ],
          form1099Ints: [{ id: "i1", payer: "Practice Bank", box1InterestCents: g.interestCents }],
          form1099Divs: [
            {
              id: "d1",
              payer: "Practice Broker",
              box1aOrdinaryDividendsCents: g.ordinaryDivCents,
              box1bQualifiedDividendsCents: qualifiedDivCents,
            },
          ],
          capitalLots: [
            {
              id: "l1",
              source: "1099-b",
              broker: "Practice Broker",
              description: "ST Lot",
              term: "short",
              proceedsCents: g.stProceedsCents,
              costBasisCents: g.stBasisCents,
              washSaleDisallowedCents: stWash,
            },
            {
              id: "l2",
              source: "1099-b",
              broker: "Practice Broker",
              description: "LT Lot",
              term: "long",
              proceedsCents: g.ltProceedsCents,
              costBasisCents: g.ltBasisCents,
            },
          ],
          scheduleCNetProfitCents: g.seProfitCents,
          federalDependentCredits: {
            primaryTin: "work_ssn",
            spouseTin: joint ? "work_ssn" : undefined,
            specialSituations: false,
            dependents: Array.from({ length: g.childCount }, () => ({
              qualifyingChildUnder17: true,
              meetsCitizenshipRequirement: true,
              tin: "work_ssn" as const,
            })),
          },
        };
        const res = calculateReturn(draft);
        const ref = referenceFederal(draft);
        expect(res.invariants).toEqual([]);
        expect(res.federal.agiCents).toBe(ref.agiCents);
        expect(res.federal.taxableIncomeCents).toBe(ref.taxableIncomeCents);
        expect(res.federal.incomeTaxCents).toBe(ref.incomeTaxCents);
        expect(res.federal.seTaxCents).toBe(ref.seTaxCents);
        expect(res.federal.qbiDeductionCents).toBe(ref.qbiDeductionCents);
        expect(res.federal.childTaxCreditAndOdcCents).toBe(ref.childTaxCreditAndOdcCents);
        expect(res.federal.additionalChildTaxCreditCents).toBe(ref.additionalChildTaxCreditCents);
        expect(res.federal.totalTaxCents).toBe(ref.totalTaxCents);
        expect(res.federal.refundOrOwedCents).toBe(ref.refundOrOwedCents);
      },
    });
  });
});
