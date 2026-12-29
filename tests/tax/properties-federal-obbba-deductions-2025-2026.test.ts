import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { FORM_8995A_FIELDS, mapForm8995AFields } from "../../src/export/federal/f8995a-fields.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const d = (dollars: number) => Math.round(dollars * 100);
const wage = (box1WagesCents: number) => ({
  id: "w",
  employer: "Synthetic employer",
  owner: "primary" as const,
  box1WagesCents,
  box2FedWithheldCents: 0,
});
const run = (input: Parameters<typeof calculateReturn>[0]) => calculateReturn(input).federal;

describe("OBBBA Schedule 1-A tips and overtime phaseouts", () => {
  it("reduces tips by $100 per complete $1,000 of MAGI over $150,000 single / $300,000 MFJ", () => {
    const at = (wages: number, filingStatus: "single" | "mfj" | "mfs") =>
      run({ taxYear: 2025, filingStatus, state: "none", w2s: [wage(d(wages))], obbbDeductions: { qualifiedTipsCents: d(30_000) } });
    expect(at(150_000, "single").obbbDeductions?.tipsDeductionCents).toBe(d(25_000));
    expect(at(150_500, "single").obbbDeductions?.tipsDeductionCents).toBe(d(25_000));
    expect(at(151_000, "single").obbbDeductions?.tipsDeductionCents).toBe(d(24_900));
    expect(at(160_500, "single").obbbDeductions?.tipsDeductionCents).toBe(d(24_000));
    expect(at(300_000, "mfj").obbbDeductions?.tipsDeductionCents).toBe(d(25_000));
    expect(at(301_000, "mfj").obbbDeductions?.tipsDeductionCents).toBe(d(24_900));
    expect(at(50_000, "mfs").obbbDeductions?.tipsDeductionCents).toBe(0);
    expect(at(150_500, "single").agiCents).toBe(d(150_500));
  });

  it("caps overtime at $12,500 single / $25,000 MFJ and disallows MFS", () => {
    const at = (wages: number, filingStatus: "single" | "mfj" | "mfs") =>
      run({ taxYear: 2025, filingStatus, state: "none", w2s: [wage(d(wages))], obbbDeductions: { qualifiedOvertimeCents: d(30_000) } });
    expect(at(150_000, "single").obbbDeductions?.overtimeDeductionCents).toBe(d(12_500));
    expect(at(160_000, "single").obbbDeductions?.overtimeDeductionCents).toBe(d(11_500));
    expect(at(300_000, "mfj").obbbDeductions?.overtimeDeductionCents).toBe(d(25_000));
    expect(at(310_000, "mfj").obbbDeductions?.overtimeDeductionCents).toBe(d(24_000));
    expect(at(50_000, "mfs").obbbDeductions?.overtimeDeductionCents).toBe(0);
  });
});

describe("OBBBA senior deduction per-person 6% phaseout", () => {
  it("phases out $6,000 per qualifying individual over $75,000 / $150,000 MFJ and disallows MFS", () => {
    const single = (wages: number) =>
      run({ taxYear: 2025, filingStatus: "single", state: "none", w2s: [wage(d(wages))], primaryAge: 70 }).obbbDeductions
        ?.seniorDeductionCents;
    expect(single(75_000)).toBe(d(6_000));
    expect(single(125_000)).toBe(d(3_000));
    expect(single(175_000)).toBe(0);
    const mfj = (wages: number, spouseSenior: boolean) =>
      run({
        taxYear: 2026,
        filingStatus: "mfj",
        state: "none",
        w2s: [wage(d(wages))],
        primaryAge: 70,
        ...(spouseSenior ? { spouseAge: 68 } : {}),
      }).obbbDeductions?.seniorDeductionCents;
    expect(mfj(150_000, true)).toBe(d(12_000));
    expect(mfj(200_000, true)).toBe(d(6_000));
    expect(mfj(200_000, false)).toBe(d(3_000));
    expect(mfj(250_000, true)).toBe(0);
    expect(
      run({ taxYear: 2025, filingStatus: "hoh", state: "none", w2s: [wage(d(75_000))], primaryAge: 66 }).obbbDeductions
        ?.seniorDeductionCents,
    ).toBe(d(6_000));
    expect(
      run({ taxYear: 2025, filingStatus: "mfs", state: "none", w2s: [wage(d(50_000))], primaryAge: 70 }).obbbDeductions
        ?.seniorDeductionCents,
    ).toBe(0);
  });
});

describe("OBBBA qualified passenger vehicle loan interest", () => {
  it("reduces by $200 per $1,000 or fraction over $100,000 / $200,000 MFJ, MFS allowed at $100,000", () => {
    const at = (wages: number, filingStatus: "single" | "mfj" | "mfs") =>
      run({
        taxYear: 2025,
        filingStatus,
        state: "none",
        w2s: [wage(d(wages))],
        obbbDeductions: { qualifiedAutoLoanInterestCents: d(12_000) },
      }).obbbDeductions?.autoLoanInterestDeductionCents;
    expect(at(100_000, "single")).toBe(d(10_000));
    expect(at(100_100, "single")).toBe(d(9_800));
    expect(at(110_000, "single")).toBe(d(8_000));
    expect(at(150_000, "single")).toBe(0);
    expect(at(200_000, "mfj")).toBe(d(10_000));
    expect(at(200_001, "mfj")).toBe(d(9_800));
    expect(at(250_000, "mfj")).toBe(0);
    expect(at(100_100, "mfs")).toBe(d(9_800));
  });
});

describe("SALT cap phase-down at 30% of MAGI excess", () => {
  const saltAt = (taxYear: 2025 | 2026, filingStatus: "single" | "mfj" | "mfs", wages: number) =>
    run({ taxYear, filingStatus, state: "none", w2s: [wage(d(wages))], scheduleA: { stateAndLocalTaxesCents: d(60_000) } }).scheduleA!;
  it("applies the $40,000 cap and $10,000 floor, halving worksheet line 9 last for MFS", () => {
    expect(saltAt(2025, "single", 500_000).saltLimitCents).toBe(d(40_000));
    expect(saltAt(2025, "single", 510_000).saltLimitCents).toBe(d(37_000));
    expect(saltAt(2025, "mfj", 600_000).saltLimitCents).toBe(d(10_000));
    expect(saltAt(2025, "mfs", 250_000).saltLimitCents).toBe(d(20_000));
    expect(saltAt(2025, "mfs", 260_000).saltLimitCents).toBe(d(18_500));
    expect(saltAt(2025, "mfs", 300_000).saltLimitCents).toBe(d(12_500));
    expect(saltAt(2025, "mfs", 350_000).saltLimitCents).toBe(d(5_000));
    expect(saltAt(2026, "single", 505_000).saltLimitCents).toBe(d(40_400));
    expect(saltAt(2026, "single", 505_100).saltLimitCents).toBe(d(40_370));
    expect(saltAt(2026, "mfj", 606_334).saltLimitCents).toBe(d(10_000));
    expect(saltAt(2026, "mfs", 252_500).saltLimitCents).toBe(d(20_200));
    expect(saltAt(2026, "mfs", 262_500).saltLimitCents).toBe(d(18_700));
    expect(saltAt(2026, "mfs", 310_000).saltLimitCents).toBe(d(11_575));
    expect(saltAt(2026, "mfs", 353_834).saltLimitCents).toBe(d(5_000));
  });
});

describe("standard deduction and age/blind add-ons", () => {
  it("uses the enacted 2025 and 2026 amounts per status with no MFJ-derived values", () => {
    const at = (taxYear: 2025 | 2026, filingStatus: "single" | "mfj" | "hoh" | "mfs", extra = {}) =>
      run({ taxYear, filingStatus, state: "none", w2s: [wage(d(40_000))], ...extra }).deductionCents;
    expect(at(2025, "single")).toBe(d(15_750));
    expect(at(2025, "mfj")).toBe(d(31_500));
    expect(at(2025, "hoh")).toBe(d(23_625));
    expect(at(2025, "mfs")).toBe(d(15_750));
    expect(at(2026, "single")).toBe(d(16_100));
    expect(at(2026, "mfj")).toBe(d(32_200));
    expect(at(2026, "hoh")).toBe(d(24_150));
    expect(at(2026, "mfs")).toBe(d(16_100));
    expect(at(2025, "single", { primaryAge: 70 })).toBe(d(17_750));
    expect(at(2026, "single", { primaryAge: 70 })).toBe(d(18_150));
    expect(at(2025, "mfj", { primaryAge: 70, spouseAge: 70 })).toBe(d(34_700));
    expect(at(2026, "mfj", { primaryAge: 70, spouseAge: 70 })).toBe(d(35_500));
    expect(at(2025, "mfj", { primaryBlind: true, spouseBlind: true })).toBe(d(34_700));
    expect(at(2026, "hoh", { primaryBlind: true })).toBe(d(26_200));
  });
});

describe("2026 charitable floor and non-itemizer deduction", () => {
  it("allows itemized charitable gifts only above 0.5% of AGI, noncash absorbing the floor first", () => {
    const itemized = (taxYear: 2025 | 2026, cash: number, noncash: number) =>
      run({
        taxYear,
        filingStatus: "single",
        state: "none",
        w2s: [wage(d(100_000))],
        electItemized: true,
        scheduleA: { charitableCashCents: d(cash), charitableNonCashCents: d(noncash) },
      }).scheduleA!;
    expect(itemized(2025, 2_000, 0).charitableCashDeductibleCents).toBe(d(2_000));
    expect(itemized(2026, 2_000, 0).charitableCashDeductibleCents).toBe(d(1_500));
    const mixed = itemized(2026, 2_000, 2_000);
    expect(mixed.charitableCashDeductibleCents).toBe(d(2_000));
    expect(mixed.charitableNonCashDeductibleCents).toBe(d(1_500));
    expect(itemized(2026, 400, 0).charitableCashDeductibleCents).toBe(0);
  });

  it("grants $1,000 / $2,000 to standard-deduction filers in 2026 only, never to itemizers", () => {
    const standard2026 = run({
      taxYear: 2026,
      filingStatus: "single",
      state: "none",
      w2s: [wage(d(50_000))],
      obbbDeductions: { nonItemizerCharitableCashCents: d(1_500) },
    });
    expect(standard2026.obbbDeductions?.nonItemizerCharitableDeductionCents).toBe(d(1_000));
    expect(standard2026.deductionUsed).toBe("standard");
    const mfj2026 = run({
      taxYear: 2026,
      filingStatus: "mfj",
      state: "none",
      w2s: [wage(d(50_000))],
      obbbDeductions: { nonItemizerCharitableCashCents: d(2_500) },
    });
    expect(mfj2026.obbbDeductions?.nonItemizerCharitableDeductionCents).toBe(d(2_000));
    const in2025 = run({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      w2s: [wage(d(50_000))],
      obbbDeductions: { nonItemizerCharitableCashCents: d(1_500) },
    });
    expect(in2025.obbbDeductions?.nonItemizerCharitableDeductionCents ?? 0).toBe(0);
    const itemizer = run({
      taxYear: 2026,
      filingStatus: "single",
      state: "none",
      w2s: [wage(d(50_000))],
      electItemized: true,
      obbbDeductions: { nonItemizerCharitableCashCents: d(1_500) },
      scheduleA: { charitableCashCents: d(30_000) },
    });
    expect(itemizer.deductionUsed).toBe("itemized");
    expect(itemizer.obbbDeductions?.nonItemizerCharitableDeductionCents).toBe(0);
    const viaScheduleA = run({
      taxYear: 2026,
      filingStatus: "single",
      state: "none",
      w2s: [wage(d(50_000))],
      scheduleA: { charitableCashCents: d(1_500) },
    });
    expect(viaScheduleA.obbbDeductions?.nonItemizerCharitableDeductionCents).toBe(d(1_000));
  });

  it("caps the section 170(p) deduction at 60 percent of AGI even below the dollar cap", () => {
    const lowSingle = run({
      taxYear: 2026,
      filingStatus: "single",
      state: "none",
      w2s: [wage(d(1_000))],
      obbbDeductions: { nonItemizerCharitableCashCents: d(1_000) },
    });
    expect(lowSingle.agiCents).toBe(d(1_000));
    expect(lowSingle.obbbDeductions?.nonItemizerCharitableDeductionCents).toBe(d(600));
    const lowMfj = run({
      taxYear: 2026,
      filingStatus: "mfj",
      state: "none",
      w2s: [wage(d(2_000))],
      obbbDeductions: { nonItemizerCharitableCashCents: d(2_000) },
    });
    expect(lowMfj.obbbDeductions?.nonItemizerCharitableDeductionCents).toBe(d(1_200));
    const oddCents = run({
      taxYear: 2026,
      filingStatus: "single",
      state: "none",
      w2s: [wage(100_001)],
      obbbDeductions: { nonItemizerCharitableCashCents: d(1_000) },
    });
    expect(oddCents.obbbDeductions?.nonItemizerCharitableDeductionCents).toBe(60_001);
  });

  it("preserves section 170(p) for MFS spouse-itemizes filers with no entered Schedule A or itemized deductions", () => {
    const noEntries = run({
      taxYear: 2026,
      filingStatus: "mfs",
      state: "none",
      w2s: [wage(d(50_000))],
      spouseItemizes: true,
      obbbDeductions: { nonItemizerCharitableCashCents: d(1_500) },
    });
    expect(noEntries.obbbDeductions?.nonItemizerCharitableDeductionCents).toBe(d(1_000));
    expect(noEntries.deductionCents).toBe(0);
    expect(noEntries.taxableIncomeCents).toBe(d(50_000) - d(1_000));
    const enteredItemized = run({
      taxYear: 2026,
      filingStatus: "mfs",
      state: "none",
      w2s: [wage(d(50_000))],
      spouseItemizes: true,
      itemizedDeductionsCents: d(1_000),
      obbbDeductions: { nonItemizerCharitableCashCents: d(1_500) },
    });
    expect(enteredItemized.deductionUsed).toBe("itemized");
    expect(enteredItemized.deductionCents).toBe(d(1_000));
    expect(enteredItemized.obbbDeductions?.nonItemizerCharitableDeductionCents).toBe(0);
    const withScheduleA = run({
      taxYear: 2026,
      filingStatus: "mfs",
      state: "none",
      w2s: [wage(d(50_000))],
      spouseItemizes: true,
      scheduleA: { otherItemizedCents: d(1_000) },
      obbbDeductions: { nonItemizerCharitableCashCents: d(1_500) },
    });
    expect(withScheduleA.deductionUsed).toBe("itemized");
    expect(withScheduleA.obbbDeductions?.nonItemizerCharitableDeductionCents).toBe(0);
  });

  it("denies section 170(p) when AGI is negative from a business or capital loss", () => {
    const businessLoss = run({
      taxYear: 2026,
      filingStatus: "single",
      state: "none",
      w2s: [wage(0)],
      scheduleCNetProfitCents: -d(10_000),
      obbbDeductions: { nonItemizerCharitableCashCents: d(1_000) },
    });
    expect(businessLoss.agiCents).toBeLessThan(0);
    expect(businessLoss.obbbDeductions?.nonItemizerCharitableDeductionCents).toBe(0);
    const capitalLoss = run({
      taxYear: 2026,
      filingStatus: "single",
      state: "none",
      w2s: [wage(d(1_000))],
      capitalLots: [
        {
          id: "l1",
          owner: "primary",
          source: "1099-b",
          broker: "Broker",
          description: "Stock",
          proceedsCents: 0,
          costBasisCents: d(20_000),
          term: "short",
          dateAcquired: "2025-01-01",
          dateSold: "2026-01-01",
        },
      ],
      obbbDeductions: { nonItemizerCharitableCashCents: d(1_000) },
    });
    expect(capitalLoss.agiCents).toBeLessThan(0);
    expect(capitalLoss.obbbDeductions?.nonItemizerCharitableDeductionCents).toBe(0);
  });

  it("preserves section 170(p) only for MFS spouse-forced returns with no entered itemizing, including an empty Schedule A", () => {
    const base = {
      taxYear: 2026 as const,
      filingStatus: "mfs" as const,
      state: "none" as const,
      w2s: [wage(d(50_000))],
      spouseItemizes: true,
      obbbDeductions: { nonItemizerCharitableCashCents: d(1_500) },
    };
    const emptyScheduleA = run({ ...base, scheduleA: {} });
    expect(emptyScheduleA.deductionUsed).toBe("itemized");
    expect(emptyScheduleA.deductionCents).toBe(0);
    expect(emptyScheduleA.obbbDeductions?.nonItemizerCharitableDeductionCents).toBe(d(1_000));
    const electItemized = run({
      taxYear: 2026,
      filingStatus: "mfs",
      state: "none",
      w2s: [wage(d(50_000))],
      electItemized: true,
      obbbDeductions: { nonItemizerCharitableCashCents: d(1_500) },
    });
    expect(electItemized.deductionUsed).toBe("itemized");
    expect(electItemized.obbbDeductions?.nonItemizerCharitableDeductionCents).toBe(0);
    const disaster = run({ ...base, qualifiedDisasterLossCents: d(5_000) });
    expect(disaster.deductionCents).toBe(d(5_000));
    expect(disaster.obbbDeductions?.nonItemizerCharitableDeductionCents).toBe(0);
    const investmentInterest = run({
      ...base,
      investmentInterestExpenseCents: d(2_000),
      form1099Ints: [{ id: "i1", payer: "Bank", owner: "primary", box1InterestCents: d(10_000) }],
    });
    expect(investmentInterest.deductionCents).toBe(d(2_000));
    expect(investmentInterest.obbbDeductions?.nonItemizerCharitableDeductionCents).toBe(0);
  });
});

describe("2026 section 68 2/37 itemized limitation", () => {
  const at = (taxYear: 2025 | 2026, filingStatus: "single" | "mfj", wages: number, itemized: number) =>
    run({
      taxYear,
      filingStatus,
      state: "none",
      w2s: [wage(d(wages))],
      electItemized: true,
      scheduleA: { mortgageInterestCents: d(itemized) },
    });
  it("reduces by 2/37 of the lesser of itemized deductions or income over the 37% threshold", () => {
    expect(at(2026, "single", 700_000, 100_000).scheduleA?.section68ReductionCents).toBe(321_081);
    expect(at(2026, "single", 700_000, 100_000).deductionCents).toBe(d(100_000) - 321_081);
    expect(at(2026, "mfj", 900_000, 100_000).scheduleA?.section68ReductionCents).toBe(540_541);
    expect(at(2026, "single", 640_600, 100_000).scheduleA?.section68ReductionCents).toBe(0);
    expect(at(2026, "single", 600_000, 100_000).scheduleA?.section68ReductionCents).toBe(0);
    expect(at(2025, "single", 700_000, 100_000).scheduleA?.section68ReductionCents).toBe(0);
  });

  it("leaves post-section-68 taxable income equal to AGI minus the reduced deduction by independent integer arithmetic", () => {
    const f = at(2026, "single", 700_000, 100_000);
    const expectedTaxableCents = 70_000_000 - (10_000_000 - 321_081);
    expect(expectedTaxableCents).toBe(60_321_081);
    expect(f.taxableIncomeCents).toBe(expectedTaxableCents);
    expect(f.taxableIncomeCents).toBe(f.agiCents - f.deductionCents - (f.obbbDeductionsCents ?? 0) - f.qbiDeductionCents);
  });
});

describe("Schedule A floors and MFS forced itemizing", () => {
  it("applies the 7.5% AGI medical floor", () => {
    const f = run({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      w2s: [wage(d(100_000))],
      scheduleA: { medicalExpensesCents: d(10_000) },
    });
    expect(f.scheduleA?.medicalDeductibleCents).toBe(d(2_500));
  });

  it("forces itemizing for MFS when the spouse itemizes", () => {
    const f = run({
      taxYear: 2025,
      filingStatus: "mfs",
      state: "none",
      w2s: [wage(d(50_000))],
      spouseItemizes: true,
      scheduleA: { otherItemizedCents: d(1_000) },
    });
    expect(f.deductionUsed).toBe("itemized");
    expect(f.deductionCents).toBe(d(1_000));
  });

  it("computes 2026 QBI from post-section-68 deductions and matches Form 8995-A", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2026,
      filingStatus: "single",
      state: "none",
      scheduleEOrdinaryIncomeCents: d(1_000_000),
      qbiTrades: [{ name: "Active Trade", qbiCents: d(1_000_000), w2WagesCents: d(500_000), ubiaCents: 0, isSstb: false }],
      scheduleA: { otherItemizedCents: d(100_000) },
    });
    const result = calculateReturn(input);
    const f = result.federal;
    expect(f.agiCents).toBe(d(1_000_000));
    expect(f.qbiDeductionCents).toBe(18_108_108);
    expect(f.scheduleA?.section68ReductionCents).toBe(540_541);
    expect(f.deductionCents).toBe(d(100_000) - 540_541);
    const f8995a = mapForm8995AFields(input, result);
    expect(f8995a.divergence).toBeUndefined();
    expect(f8995a.text[FORM_8995A_FIELDS.line39TotalQbiDeduction]).toBe("181,081.08");
  });

  it("satisfies post-section-68 QBI cap and Form 8995-A parity across 2026 section 68 itemizers", () => {
    const roundHalfUp = (num: bigint, den: bigint) => Number((2n * num + den) / (2n * den));
    const topBracketStart = { single: 64_060_000, mfj: 76_870_000 } as const;
    const qbiThreshold = { single: 20_175_000, mfj: 40_350_000 } as const;
    fc.assert(
      fc.property(
        fc.constantFrom("single" as const, "mfj" as const),
        fc.integer({ min: 950_000, max: 2_500_000 }),
        fc.integer({ min: 50_000, max: 250_000 }),
        (filingStatus, qbiDollars, itemizedDollars) => {
          const agiCents = d(qbiDollars);
          const itemizedBeforeCents = d(itemizedDollars);
          const input = TaxReturnInputSchema.parse({
            taxYear: 2026,
            filingStatus,
            state: "none",
            scheduleEOrdinaryIncomeCents: agiCents,
            qbiTrades: [{ name: "Active Trade", qbiCents: agiCents, w2WagesCents: Math.floor(agiCents / 2), ubiaCents: 0, isSstb: false }],
            scheduleA: { otherItemizedCents: itemizedBeforeCents },
          });
          const result = calculateReturn(input);
          const f = result.federal;
          const topStart = topBracketStart[filingStatus];
          const prelimBase = Math.min(itemizedBeforeCents, Math.max(0, agiCents - topStart));
          const prelimReduction = roundHalfUp(BigInt(prelimBase) * 2n, 37n);
          const prelimQbi = prelimReduction > 0 ? roundHalfUp(BigInt(Math.max(0, agiCents - itemizedBeforeCents)), 5n) : 0;
          const sec68Base = prelimReduction > 0 ? Math.min(itemizedBeforeCents, Math.max(0, agiCents - prelimQbi - topStart)) : 0;
          const expectedReduction = prelimReduction > 0 ? roundHalfUp(BigInt(sec68Base) * 2n, 37n) : 0;
          const expectedDeduction = itemizedBeforeCents - expectedReduction;
          const expectedTaxableBeforeQbi = Math.max(0, agiCents - expectedDeduction);
          const expectedQbi = roundHalfUp(BigInt(expectedTaxableBeforeQbi), 5n);
          expect(f.scheduleA?.section68ReductionCents).toBe(expectedReduction);
          expect(f.deductionCents).toBe(expectedDeduction);
          expect(f.qbiDeductionCents).toBe(expectedQbi);
          expect(f.qbiAboveThreshold).toBe(expectedTaxableBeforeQbi > qbiThreshold[filingStatus]);
          expect(mapForm8995AFields(input, result).divergence).toBeUndefined();
        },
      ),
      { numRuns: 40 },
    );
  });

  it("evaluates qbiAboveThreshold from post-section-68 deductionCents when section 68 crosses the QBI threshold", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2026,
      filingStatus: "single",
      state: "none",
      w2s: [wage(d(690_000))],
      scheduleEOrdinaryIncomeCents: d(10_000),
      qbiTrades: [{ name: "Consulting", qbiCents: d(10_000), w2WagesCents: d(5_000), ubiaCents: 0, isSstb: false }],
      scheduleA: { otherItemizedCents: d(500_000) },
    });
    const result = calculateReturn(input);
    const f = result.federal;
    expect(f.scheduleA?.section68ReductionCents).toBe(310_270);
    expect(f.deductionCents).toBe(d(500_000) - 310_270);
    expect(f.qbiAboveThreshold).toBe(true);
    expect(mapForm8995AFields(input, result).divergence).toBeUndefined();
  });
});
