import { describe, expect, it } from "vitest";
import { d } from "../../src/tax/core/index.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

function vaSingle(wagesDollars: number, extra: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "VA",
    roundingMode: "wholeDollar",
    w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: d(wagesDollars), box2FedWithheldCents: 0 }],
    ...extra,
  };
}

function vaMfj(primaryDollars: number, spouseDollars: number, extra: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "mfj",
    state: "VA",
    roundingMode: "wholeDollar",
    w2s: [
      { id: "w1", owner: "primary", employer: "E", box1WagesCents: d(primaryDollars), box2FedWithheldCents: 0 },
      ...(spouseDollars > 0
        ? [{ id: "w2", owner: "spouse" as const, employer: "E2", box1WagesCents: d(spouseDollars), box2FedWithheldCents: 0 }]
        : []),
    ],
    ...extra,
  };
}

function lineCents(result: ReturnType<typeof calculateReturn>, line: string): number {
  return result.state.lines.find((row) => row.line === line)?.amountCents ?? -1;
}

describe("Virginia statutory engine (Form 760, Schedule A, Schedule ADJ)", () => {
  it("computes Line 16 from the 2025 Virginia Tax Table, not the rate schedule", () => {
    const anchors: readonly (readonly [number, number])[] = [
      [44_060, 2_275],
      [34_771, 1_741],
      [17_000, 721],
      [16_999, 719],
      [98_355, 5_397],
      [98_356, 5_398],
      [3_000, 60],
    ];
    for (const [taxableDollars, taxDollars] of anchors) {
      const result = calculateReturn(vaSingle(taxableDollars + 8_750 + 930));
      expect(result.state.taxableIncomeCents).toBe(d(taxableDollars));
      expect(lineCents(result, "16")).toBe(d(taxDollars));
    }
  });

  it("keeps Tax Table tax monotone with adjacent-dollar steps of at most $2 inside the table", () => {
    runProperty({
      name: "VA Tax Table adjacent step bound",
      runs: 60,
      baseSeed: 0x5711_0001,
      generate: (rng) => rng.int(12_000, 98_000),
      check: (taxableDollars) => {
        const taxAt = (dollars: number) => lineCents(calculateReturn(vaSingle(dollars + 8_750 + 930)), "16");
        const step = taxAt(taxableDollars + 1) - taxAt(taxableDollars);
        expect(step).toBeGreaterThanOrEqual(0);
        expect(step).toBeLessThanOrEqual(200);
      },
    });
  });

  it("imposes $0 tax on Lines 16 and 18 when VAGI is below the filing threshold but still applies credits", () => {
    expect(lineCents(calculateReturn(vaSingle(11_949)), "16")).toBe(0);
    expect(lineCents(calculateReturn(vaSingle(11_949)), "18")).toBe(0);
    expect(calculateReturn(vaSingle(11_949)).state.totalTaxCents).toBe(0);
    expect(lineCents(calculateReturn(vaSingle(11_950)), "16")).toBe(d(45));
    expect(lineCents(calculateReturn(vaMfj(23_899, 0)), "16")).toBe(0);
    expect(lineCents(calculateReturn(vaMfj(23_900, 0)), "16")).toBeGreaterThan(0);
    runProperty({
      name: "VA zero tax below threshold, positive at threshold",
      runs: 40,
      baseSeed: 0x5711_0002,
      generate: (rng) => rng.int(0, 11_949),
      check: (wagesDollars) => {
        const result = calculateReturn(vaSingle(wagesDollars));
        expect(result.state.totalTaxCents).toBe(0);
        expect(result.invariants).toEqual([]);
      },
    });
  });

  it("grants the refundable Virginia EITC on a below-threshold MFJ return with a federal EIC", () => {
    const result = calculateReturn(
      vaMfj(791, 0, {
        earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
        federalDependentCredits: {
          primaryTin: "work_ssn",
          specialSituations: false,
          dependents: [{ age: 6, qualifyingChildUnder17: true }],
        },
      }),
    );
    expect(result.federal.earnedIncomeCreditCents).toBeGreaterThan(0);
    expect(lineCents(result, "9")).toBe(d(791));
    expect(lineCents(result, "16")).toBe(0);
    expect(lineCents(result, "23")).toBeGreaterThan(0);
    expect(Math.abs(lineCents(result, "23") - Math.round((result.federal.earnedIncomeCreditCents * 20) / 100))).toBeLessThanOrEqual(100);
    expect(result.state.refundableCreditsCents).toBe(lineCents(result, "23"));
    expect(result.invariants).toEqual([]);
  });

  it("computes the Spouse Tax Adjustment from the official worksheet with the $259 cap", () => {
    const capped = calculateReturn(vaMfj(60_000, 40_000));
    expect(lineCents(capped, "17")).toBe(d(259));
    expect(lineCents(capped, "18")).toBe(lineCents(capped, "16") - d(259));
    const mid = calculateReturn(vaMfj(30_000, 20_000));
    expect(lineCents(mid, "17")).toBe(d(231));
    expect(lineCents(calculateReturn(vaMfj(100_000, 0)), "17")).toBe(0);
    expect(lineCents(calculateReturn(vaSingle(50_000)), "17")).toBe(0);
    const spousePension = calculateReturn(
      vaMfj(50_000, 0, {
        form1099Rs: [
          { id: "r-s", payer: "Pension", owner: "spouse", box1GrossDistributionCents: d(20_000), box2aTaxableAmountCents: d(20_000) },
        ],
      }),
    );
    expect(lineCents(spousePension, "17")).toBeGreaterThan(0);
    runProperty({
      name: "VA STA never exceeds $259 and never negative",
      runs: 40,
      baseSeed: 0x5711_0003,
      generate: (rng) => ({ primary: rng.int(5_000, 120_000), spouse: rng.int(5_000, 120_000) }),
      check: ({ primary, spouse }) => {
        const sta = lineCents(calculateReturn(vaMfj(primary, spouse)), "17");
        expect(sta).toBeGreaterThanOrEqual(0);
        expect(sta).toBeLessThanOrEqual(d(259));
      },
    });
  });

  it("excludes taxable Social Security from each spouse's VAGI in the Spouse Tax Adjustment", () => {
    const build = (ssGrossDollars: number): TaxReturnInputDraft => ({
      taxYear: 2025,
      filingStatus: "mfj",
      state: "VA",
      roundingMode: "wholeDollar",
      primaryAge: 70,
      spouseAge: 66,
      w2s: [{ id: "w2", owner: "spouse", employer: "E2", box1WagesCents: d(61_509), box2FedWithheldCents: 0 }],
      form1099Rs: [
        { id: "r-p", payer: "Pension", owner: "primary", box1GrossDistributionCents: d(23_491), box2aTaxableAmountCents: d(23_491) },
      ],
      form1099Ints: [{ id: "int-j", payer: "Bank", owner: "joint", box1InterestCents: d(614) }],
      ssa1099s: [{ box5NetBenefitsCents: d(ssGrossDollars), box6FederalTaxWithheldCents: 0, recipient: "primary" }],
    });
    const result = calculateReturn(build(55_555));
    expect(result.invariants).toEqual([]);
    expect(lineCents(result, "9")).toBe(d(72_228));
    expect(lineCents(result, "15")).toBe(d(51_268));
    expect(lineCents(result, "17")).toBe(d(245));
    runProperty({
      name: "VA STA invariant to gross Social Security benefits when taxable benefits are fully subtracted",
      runs: 40,
      baseSeed: 0x5711_0005,
      generate: (rng) => rng.int(40_000, 70_000),
      check: (ssGrossDollars) => {
        const varied = calculateReturn(build(ssGrossDollars));
        expect(lineCents(varied, "9")).toBe(d(72_228));
        expect(lineCents(varied, "15")).toBe(d(51_268));
        expect(lineCents(varied, "17")).toBe(d(245));
        expect(varied.invariants).toEqual([]);
      },
    });
  });

  it("computes Virginia Schedule A with the 7.5% medical floor, combined SALT cap, and gambling losses", () => {
    const scheduleA = {
      stateAndLocalTaxesCents: d(8_000),
      realEstateTaxesCents: d(20_000),
      personalPropertyTaxesCents: d(3_000),
      mortgageInterestCents: d(10_000),
      charitableCashCents: d(5_000),
      medicalExpensesCents: d(20_000),
      gamblingLossesCents: d(4_000),
    };
    const result = calculateReturn(vaSingle(80_000, { scheduleA, gamblingWinningsCents: d(10_000) }));
    expect(result.federal.deductionUsed).toBe("itemized");
    expect(lineCents(result, "11")).toBe(d(55_250));
    const cappedGambling = calculateReturn(vaSingle(80_000, { scheduleA, gamblingWinningsCents: d(2_000) }));
    expect(lineCents(cappedGambling, "11")).toBe(d(53_850));
    runProperty({
      name: "VA Schedule A never exceeds the sum of its statutory components",
      runs: 30,
      baseSeed: 0x5711_0004,
      generate: (rng) => rng.int(40_000, 120_000),
      check: (wagesDollars) => {
        const result = calculateReturn(vaSingle(wagesDollars, { scheduleA, gamblingWinningsCents: d(10_000) }));
        expect(lineCents(result, "11")).toBeGreaterThanOrEqual(0);
        expect(result.invariants).toEqual([]);
      },
    });
  });

  it("applies the Virginia limited itemized deduction worksheet above the MFS threshold", () => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "mfs",
      state: "VA",
      roundingMode: "wholeDollar",
      spouseItemizes: true,
      gamblingWinningsCents: d(802),
      w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: d(451_200), box2FedWithheldCents: 0 }],
      scheduleA: {
        stateAndLocalGeneralSalesTaxCents: d(4_500),
        realEstateTaxesCents: d(4_006),
        personalPropertyTaxesCents: d(1_012),
        mortgageInterestCents: d(3_908),
        gamblingLossesCents: d(320),
        medicalExpensesCents: d(40_997),
      },
    });
    expect(lineCents(result, "9")).toBe(d(452_002));
    expect(lineCents(result, "11")).toBe(d(9_199));
  });

  it("applies the per-year limited itemized thresholds to a $320,000 single AGI", () => {
    const build = (taxYear: 2022 | 2025): TaxReturnInputDraft => ({
      taxYear,
      filingStatus: "single",
      state: "VA",
      roundingMode: "wholeDollar",
      w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: d(320_000), box2FedWithheldCents: 0 }],
      scheduleA: {
        stateAndLocalTaxesCents: d(1_000),
        stateAndLocalGeneralSalesTaxCents: d(6_000),
        mortgageInterestCents: d(50_000),
        charitableCashCents: d(10_000),
      },
    });
    expect(lineCents(calculateReturn(build(2025)), "11")).toBe(d(66_000));
    expect(lineCents(calculateReturn(build(2022)), "11")).toBe(d(66_000) - d(1_002));
  });

  it("caps combined Lines 5a through 5c at the federal SALT cap for a 2024 MFS return", () => {
    const base = {
      taxYear: 2024 as const,
      filingStatus: "mfs" as const,
      state: "VA" as const,
      roundingMode: "wholeDollar" as const,
      spouseItemizes: true,
      w2s: [{ id: "w1", owner: "primary" as const, employer: "E", box1WagesCents: d(60_000), box2FedWithheldCents: 0 }],
    };
    const result = calculateReturn({
      ...base,
      scheduleA: { stateAndLocalTaxesCents: 0, stateAndLocalGeneralSalesTaxCents: d(8_000), mortgageInterestCents: d(20_000) },
    });
    expect(result.federal.deductionUsed).toBe("itemized");
    expect(lineCents(result, "11")).toBe(d(25_000));
    const withPropertyTaxes = calculateReturn({
      ...base,
      scheduleA: {
        stateAndLocalTaxesCents: 0,
        stateAndLocalGeneralSalesTaxCents: d(8_000),
        realEstateTaxesCents: d(12_000),
        personalPropertyTaxesCents: d(3_000),
        mortgageInterestCents: d(20_000),
      },
    });
    expect(lineCents(withPropertyTaxes, "11")).toBe(d(25_000));
  });

  it("limits Virginia charitable contributions to the federal AGI-limited amount", () => {
    const result = calculateReturn(
      vaSingle(100_000, {
        scheduleA: {
          charitableCashCents: d(90_000),
          medicalExpensesCents: 0,
          mortgageInterestCents: 0,
          stateAndLocalTaxesCents: 0,
          otherItemizedCents: 0,
        },
      }),
    );
    expect(result.federal.deductionUsed).toBe("itemized");
    expect(lineCents(result, "11")).toBe(d(60_000));
  });

  it("imposes $0 tax on Form 763 and Form 760PY when resident VAGI is below the zero-tax threshold", () => {
    const nonresident = calculateReturn(
      vaSingle(11_000, { partYearStates: [{ state: "VA", residency: "nonresident", stateSourceIncomeCents: d(11_000) }] }),
    ).stateReturns![0]!;
    expect(nonresident.formName).toBe("Form 763");
    expect(nonresident.taxableIncomeCents).toBeGreaterThan(0);
    expect(nonresident.totalTaxCents).toBe(0);
    const nonresidentMfj = calculateReturn(
      vaMfj(20_000, 0, { partYearStates: [{ state: "VA", residency: "nonresident", stateSourceIncomeCents: d(20_000) }] }),
    ).stateReturns![0]!;
    expect(nonresidentMfj.taxableIncomeCents).toBeGreaterThan(0);
    expect(nonresidentMfj.totalTaxCents).toBe(0);
    const partYear = calculateReturn(
      vaSingle(11_000, { partYearStates: [{ state: "VA", residency: "part_year", residentDays: 365, stateSourceIncomeCents: d(11_000) }] }),
    ).stateReturns![0]!;
    expect(partYear.formName).toBe("Form 760PY");
    expect(partYear.taxableIncomeCents).toBeGreaterThan(0);
    expect(partYear.totalTaxCents).toBe(0);
    const partYearMfj = calculateReturn(
      vaMfj(20_000, 0, { partYearStates: [{ state: "VA", residency: "part_year", residentDays: 365, stateSourceIncomeCents: d(20_000) }] }),
    ).stateReturns![0]!;
    expect(partYearMfj.taxableIncomeCents).toBeGreaterThan(0);
    expect(partYearMfj.totalTaxCents).toBe(0);
    const partYearLowSourced = calculateReturn(
      vaSingle(60_000, { partYearStates: [{ state: "VA", residency: "part_year", residentDays: 61, stateSourceIncomeCents: d(10_000) }] }),
    ).stateReturns![0]!;
    expect(partYearLowSourced.formName).toBe("Form 760PY");
    expect(partYearLowSourced.taxableIncomeCents).toBeGreaterThan(0);
    expect(partYearLowSourced.totalTaxCents).toBeGreaterThan(0);
    const partYearSenior = calculateReturn(
      vaSingle(18_000, {
        primaryAge: 68,
        partYearStates: [{ state: "VA", residency: "part_year", residentDays: 365, stateSourceIncomeCents: d(18_000) }],
      }),
    ).stateReturns![0]!;
    expect(partYearSenior.formName).toBe("Form 760PY");
    expect(partYearSenior.totalTaxCents).toBe(0);
  });

  it("includes separately owned spouse taxable interest in the Spouse Tax Adjustment", () => {
    const result = calculateReturn(
      vaMfj(60_000, 0, { form1099Ints: [{ id: "int-sp", payer: "Bank", owner: "spouse", box1InterestCents: d(40_000) }] }),
    );
    expect(lineCents(result, "17")).toBe(d(259));
  });

  it("does not double-subtract separate 1099-INT Box 3 Treasury interest and splits joint 1099-INT 50/50 in STA", () => {
    const withTreasury = calculateReturn(
      vaMfj(50_000, 15_000, {
        form1099Ints: [{ id: "int-t", payer: "Treasury", owner: "spouse", box1InterestCents: 0, box3UsTreasuryInterestCents: d(20_000) }],
      }),
    );
    const withoutTreasury = calculateReturn(vaMfj(50_000, 15_000));
    expect(lineCents(withTreasury, "17")).toBe(lineCents(withoutTreasury, "17"));
    expect(lineCents(withTreasury, "17")).toBeGreaterThan(0);

    const jointInt = calculateReturn(
      vaMfj(60_000, 0, { form1099Ints: [{ id: "int-j", payer: "Bank", owner: "joint", box1InterestCents: d(40_000) }] }),
    );
    expect(lineCents(jointInt, "17")).toBe(d(259));
  });

  it("forfeits the $800 age/blind exemptions and the age deduction when the low-income credit option is chosen", () => {
    const result = calculateReturn(
      vaSingle(18_000, {
        filingStatus: "hoh",
        primaryAge: 66,
        earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
        federalDependentCredits: {
          primaryTin: "work_ssn",
          specialSituations: false,
          dependents: [{ age: 6, qualifyingChildUnder17: true }],
        },
      }),
    );
    expect(lineCents(result, "23")).toBeGreaterThan(0);
    expect(lineCents(result, "4")).toBe(0);
    expect(lineCents(result, "12")).toBe(d(2 * 930));
  });

  it("attributes owned capital lots and capital gain distributions to each spouse in the Spouse Tax Adjustment", () => {
    const lot = (owner: "primary" | "spouse" | "joint" | undefined, proceedsDollars: number, basisDollars: number) => ({
      id: "lot-1",
      source: "1099-b" as const,
      broker: "B",
      description: "Shares",
      term: "long" as const,
      covered: true,
      proceedsCents: d(proceedsDollars),
      costBasisCents: d(basisDollars),
      owner,
    });
    const spouseLoss = calculateReturn(vaMfj(60_000, 10_000, { capitalLots: [lot("spouse", 0, 10_000)] }));
    const primaryLoss = calculateReturn(vaMfj(60_000, 10_000, { capitalLots: [lot("primary", 0, 10_000)] }));
    const jointLoss = calculateReturn(vaMfj(60_000, 10_000, { capitalLots: [lot("joint", 0, 10_000)] }));
    const unownedLoss = calculateReturn(vaMfj(60_000, 10_000, { capitalLots: [lot(undefined, 0, 10_000)] }));
    expect(lineCents(spouseLoss, "17")).toBe(d(175));
    expect(lineCents(jointLoss, "17")).toBe(d(185));
    expect(lineCents(primaryLoss, "17")).toBe(d(197));
    expect(lineCents(unownedLoss, "17")).toBe(lineCents(jointLoss, "17"));
    for (const result of [spouseLoss, primaryLoss, jointLoss, unownedLoss]) {
      expect(result.federal.scheduleD.allowableCapitalGainLossCents).toBe(d(-3_000));
      expect(result.invariants).toEqual([]);
    }
    const spouseGain = calculateReturn(vaMfj(60_000, 10_000, { capitalLots: [lot("spouse", 10_000, 0)] }));
    const primaryGain = calculateReturn(vaMfj(60_000, 10_000, { capitalLots: [lot("primary", 10_000, 0)] }));
    const jointGain = calculateReturn(vaMfj(60_000, 10_000, { capitalLots: [lot("joint", 10_000, 0)] }));
    expect(lineCents(primaryGain, "17")).toBe(d(199));
    expect(lineCents(jointGain, "17")).toBe(d(235));
    expect(lineCents(spouseGain, "17")).toBe(d(259));
    const divGain = (owner: "primary" | "spouse" | "joint") =>
      calculateReturn(
        vaMfj(60_000, 10_000, {
          form1099Divs: [{ id: "div-1", payer: "Fund", owner, box1aOrdinaryDividendsCents: 0, box2aCapitalGainDistCents: d(8_000) }],
        }),
      );
    expect(lineCents(divGain("primary"), "17")).toBe(d(199));
    expect(lineCents(divGain("joint"), "17")).toBe(d(229));
    expect(lineCents(divGain("spouse"), "17")).toBe(d(259));
    runProperty({
      name: "VA STA owned capital loss ordering follows the owning spouse",
      runs: 40,
      baseSeed: 0x5711_0006,
      generate: (rng) => ({ primary: rng.int(50_000, 90_000), spouse: rng.int(9_000, 20_000), basis: rng.int(4_000, 20_000) }),
      check: ({ primary, spouse, basis }) => {
        const staFor = (owner: "primary" | "spouse" | "joint") =>
          lineCents(calculateReturn(vaMfj(primary, spouse, { capitalLots: [lot(owner, 0, basis)] })), "17");
        expect(staFor("spouse")).toBeLessThanOrEqual(staFor("joint"));
        expect(staFor("joint")).toBeLessThanOrEqual(staFor("primary"));
      },
    });
  });

  it("attributes the student loan interest deduction to the spouse who paid it in the Spouse Tax Adjustment", () => {
    const by1098E = (owner: "primary" | "spouse") =>
      calculateReturn(vaMfj(60_000, 10_000, { form1098Es: [{ id: "e-1", owner, box1StudentLoanInterestCents: d(10_000) }] }));
    expect(lineCents(by1098E("primary"), "17")).toBe(d(199));
    expect(lineCents(by1098E("spouse"), "17")).toBe(d(179));
    const manualSpouse = calculateReturn(
      vaMfj(60_000, 10_000, { studentLoanInterest: { interestPaidCents: 0, spouseInterestPaidCents: d(10_000) } }),
    );
    const manualPrimary = calculateReturn(vaMfj(60_000, 10_000, { studentLoanInterest: { interestPaidCents: d(10_000) } }));
    expect(lineCents(manualSpouse, "17")).toBe(lineCents(by1098E("spouse"), "17"));
    expect(lineCents(manualPrimary, "17")).toBe(lineCents(by1098E("primary"), "17"));
    expect(by1098E("spouse").federal.individualBreaks?.studentLoanInterest?.deductionCents).toBe(d(2_500));
    runProperty({
      name: "VA STA student loan attribution follows the paying spouse",
      runs: 40,
      baseSeed: 0x5711_0007,
      generate: (rng) => ({ primary: rng.int(50_000, 80_000), spouse: rng.int(9_000, 20_000), paid: rng.int(2_500, 12_000) }),
      check: ({ primary, spouse, paid }) => {
        const staFor = (owner: "primary" | "spouse") =>
          lineCents(
            calculateReturn(vaMfj(primary, spouse, { form1098Es: [{ id: "e-1", owner, box1StudentLoanInterestCents: d(paid) }] })),
            "17",
          );
        expect(staFor("spouse")).toBeLessThanOrEqual(staFor("primary"));
      },
    });
  });

  it("excludes spouse-owned capital lots and spouse student loan interest on nonjoint returns", () => {
    const lot = (owner: "primary" | "spouse", proceedsDollars: number) => ({
      id: `lot-${owner}`,
      source: "1099-b" as const,
      broker: "B",
      description: "Shares",
      term: "long" as const,
      covered: true,
      proceedsCents: d(proceedsDollars),
      costBasisCents: 0,
      owner,
    });
    const deductionOf = (result: ReturnType<typeof calculateReturn>) =>
      result.federal.individualBreaks?.studentLoanInterest?.deductionCents ?? 0;
    for (const filingStatus of ["single", "hoh", "mfs"] as const) {
      const build = (extra: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft =>
        vaSingle(50_000, { filingStatus, ...(filingStatus === "mfs" ? { spouseItemizes: true } : {}), ...extra });
      const withSpouseGain = calculateReturn(build({ capitalLots: [lot("primary", 5_000), lot("spouse", 10_000)] }));
      expect(withSpouseGain.federal.scheduleD.combinedCapitalGainLossCents).toBe(d(5_000));
      expect(withSpouseGain.invariants).toEqual([]);
      const baseline = calculateReturn(build({}));
      const spousePaid = calculateReturn(build({ studentLoanInterest: { interestPaidCents: 0, spouseInterestPaidCents: d(2_500) } }));
      const spouseOwned = calculateReturn(build({ studentLoanInterest: { owner: "spouse", interestPaidCents: d(2_500) } }));
      expect(deductionOf(spousePaid)).toBe(deductionOf(baseline));
      expect(deductionOf(spouseOwned)).toBe(deductionOf(baseline));
      expect(spousePaid.federal.agiCents).toBe(baseline.federal.agiCents);
      expect(spouseOwned.federal.agiCents).toBe(baseline.federal.agiCents);
      if (filingStatus !== "mfs") {
        const primaryPaid = calculateReturn(build({ studentLoanInterest: { interestPaidCents: d(2_500) } }));
        expect(deductionOf(primaryPaid)).toBeGreaterThan(0);
      }
    }
    runProperty({
      name: "nonjoint returns exclude spouse capital gains at any amount",
      runs: 40,
      baseSeed: 0x5711_0008,
      generate: (rng) => ({ primary: rng.int(1_000, 20_000), spouse: rng.int(1_000, 20_000) }),
      check: ({ primary, spouse }) => {
        const result = calculateReturn(vaSingle(50_000, { capitalLots: [lot("primary", primary), lot("spouse", spouse)] }));
        expect(result.federal.scheduleD.combinedCapitalGainLossCents).toBe(d(primary));
      },
    });
  });

  it("preserves the gain owner's gain in mixed-sign capital attribution under the loss cap", () => {
    const gainLoss = (gainDollars: number, lossDollars: number) =>
      calculateReturn(
        vaMfj(60_000, 10_000, {
          capitalLots: [
            {
              id: "lot-gain",
              source: "1099-b",
              broker: "B",
              description: "Shares",
              term: "long",
              covered: true,
              proceedsCents: d(gainDollars),
              costBasisCents: 0,
              owner: "primary",
            },
            {
              id: "lot-loss",
              source: "1099-b",
              broker: "B",
              description: "Shares",
              term: "long",
              covered: true,
              proceedsCents: 0,
              costBasisCents: d(lossDollars),
              owner: "spouse",
            },
          ],
        }),
      );
    const mixed = gainLoss(10_000, 20_000);
    const equivalent = gainLoss(10_000, 13_000);
    expect(mixed.federal.scheduleD.combinedCapitalGainLossCents).toBe(d(-10_000));
    expect(mixed.federal.scheduleD.allowableCapitalGainLossCents).toBe(d(-3_000));
    expect(equivalent.federal.scheduleD.combinedCapitalGainLossCents).toBe(d(-3_000));
    expect(lineCents(mixed, "17")).toBe(lineCents(equivalent, "17"));
    expect(mixed.invariants).toEqual([]);
    runProperty({
      name: "mixed-sign capped attribution equals the uncapped equivalent loss",
      runs: 40,
      baseSeed: 0x5711_0009,
      generate: (rng) => ({ gain: rng.int(4_000, 15_000), extraLoss: rng.int(4_000, 20_000) }),
      check: ({ gain, extraLoss }) => {
        const capped = gainLoss(gain, gain + extraLoss);
        const uncapped = gainLoss(gain, gain + 3_000);
        expect(lineCents(capped, "17")).toBe(lineCents(uncapped, "17"));
        expect(capped.invariants).toEqual([]);
      },
    });
  });

  it("caps combined SALT lines 5a-5c across 2022-2026 with property-taxes-first Line 18 ordering and 7.5% medical floor", () => {
    const saltCases: readonly (readonly [2022 | 2023 | 2024 | 2025 | 2026, "single" | "mfs", number, number, number, number, number])[] = [
      [2022, "single", 8_000, 7_000, 2_000, 0, 29_000],
      [2023, "single", 12_000, 18_000, 0, 0, 30_000],
      [2024, "single", 12_000, 18_000, 0, 0, 30_000],
      [2024, "single", 0, 18_000, 0, 0, 30_000],
      [2024, "mfs", 6_000, 3_000, 1_000, 0, 24_000],
      [2025, "single", 15_000, 30_000, 5_000, 0, 55_000],
      [2025, "mfs", 10_000, 15_000, 2_000, 0, 37_000],
      [2026, "single", 10_000, 45_000, 0, 0, 60_400],
      [2026, "mfs", 10_000, 25_000, 0, 0, 40_200],
      [2024, "single", 2_000, 4_000, 2_000, 9_000, 30_000],
    ];
    for (const [taxYear, filingStatus, stateTax, realEstate, personalProp, salesTax, expectedLine11] of saltCases) {
      const res = calculateReturn(
        vaSingle(100_000, {
          taxYear,
          filingStatus,
          ...(filingStatus === "mfs" ? { spouseItemizes: true } : {}),
          scheduleA: {
            stateAndLocalTaxesCents: d(stateTax),
            stateAndLocalGeneralSalesTaxCents: d(salesTax),
            realEstateTaxesCents: d(realEstate),
            personalPropertyTaxesCents: d(personalProp),
            mortgageInterestCents: d(20_000),
          },
        }),
      );
      expect(res.federal.deductionUsed).toBe("itemized");
      expect(lineCents(res, "11")).toBe(d(expectedLine11));
      expect(res.invariants).toEqual([]);
    }
    const medicalRes = calculateReturn(
      vaSingle(100_000, { taxYear: 2024, scheduleA: { medicalExpensesCents: d(12_000), mortgageInterestCents: d(20_000) } }),
    );
    expect(lineCents(medicalRes, "11")).toBe(d(24_500));
    const peaseRes = calculateReturn(
      vaSingle(423_650, {
        taxYear: 2024,
        scheduleA: {
          stateAndLocalTaxesCents: d(8_000),
          realEstateTaxesCents: d(6_000),
          personalPropertyTaxesCents: d(1_000),
          mortgageInterestCents: d(20_000),
          medicalExpensesCents: d(41_774),
        },
      }),
    );
    expect(lineCents(peaseRes, "11")).toBe(d(34_300));
  });
});
