import { describe, expect, it } from "vitest";
import type { FilingStatus, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { runProperty, TAX_YEARS } from "../helpers/property-harness.js";

const d = (dollars: number): number => dollars * 100;
const YEAR_THRESHOLDS: Record<TaxYear, { base: number; second: number }> = {
  2022: { base: d(1_150), second: d(2_300) },
  2023: { base: d(1_250), second: d(2_500) },
  2024: { base: d(1_300), second: d(2_600) },
  2025: { base: d(1_350), second: d(2_700) },
  2026: { base: d(1_350), second: d(2_700) },
};

function childReturn(
  interestCents: number,
  form8615: Record<string, unknown> | null,
  extra: Partial<TaxReturnInputDraft> = {},
): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    primaryClaimable: true,
    roundingMode: "cents",
    state: "none",
    form1099Ints: [{ id: "int-1", payer: "Bank", box1InterestCents: interestCents }],
    ...(form8615 !== null && { form8615 }),
    ...extra,
  } as TaxReturnInputDraft;
}

const parent8615 = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  childSubjectToKiddieTax: true,
  parentFilingStatus: "mfj",
  parentTaxableIncomeCents: d(100_000),
  ...extra,
});

describe("Form 8615 kiddie tax", () => {
  it("2022-2026 Rev. Proc. thresholds: at the second threshold Form 8615 does not apply; one cent above it applies with line 5 of one cent", () => {
    for (const year of TAX_YEARS) {
      const { base, second } = YEAR_THRESHOLDS[year]!;
      const atThreshold = calculateReturn({ ...childReturn(second, parent8615()), taxYear: year });
      expect(atThreshold.federal.form8615?.baseAmountCents).toBe(base);
      expect(atThreshold.federal.form8615?.secondThresholdCents).toBe(second);
      expect(atThreshold.federal.form8615?.applies).toBe(false);
      const above = calculateReturn({ ...childReturn(second + 1, parent8615()), taxYear: year });
      expect(above.federal.form8615?.applies).toBe(true);
      expect(above.federal.form8615?.line5NetUnearnedIncomeCents).toBe(1);
      expect(above.federal.incomeTaxCents).toBe(above.federal.ordinaryTaxCents + above.federal.preferentialTaxCents);
    }
  });

  it("derives subject status from age, student, support and parent-alive facts when the explicit flag is absent", () => {
    const subject = (extra: Record<string, unknown>) =>
      calculateReturn(childReturn(d(20_000), parent8615({ childSubjectToKiddieTax: undefined, ...extra }))).federal.form8615
        ?.subjectToKiddieTax;
    expect(subject({ childAgeAtYearEnd: 16 })).toBe(true);
    expect(subject({ childAgeAtYearEnd: 30 })).toBe(false);
    expect(subject({ childAgeAtYearEnd: 18, childFullTimeStudent: false, earnedIncomeNotMoreThanHalfSupport: true })).toBe(true);
    expect(subject({ childAgeAtYearEnd: 18, earnedIncomeNotMoreThanHalfSupport: false })).toBe(false);
    expect(subject({ childAgeAtYearEnd: 18 })).toBe(false);
    expect(subject({ childAgeAtYearEnd: 20, childFullTimeStudent: true, earnedIncomeNotMoreThanHalfSupport: true })).toBe(true);
    expect(subject({ childAgeAtYearEnd: 20, childFullTimeStudent: false, earnedIncomeNotMoreThanHalfSupport: true })).toBe(false);
    expect(subject({ childAgeAtYearEnd: 20, childFullTimeStudent: true, earnedIncomeNotMoreThanHalfSupport: false })).toBe(false);
    expect(subject({ childAgeAtYearEnd: 24, childFullTimeStudent: true, earnedIncomeNotMoreThanHalfSupport: true })).toBe(false);
    expect(subject({ childAgeAtYearEnd: 16, atLeastOneParentAliveAtYearEnd: false })).toBe(false);
    expect(subject({})).toBe(false);
  });

  it("standard-deduction child: a nonzero itemizedDeductionsDirectlyConnectedCents is ignored entirely", () => {
    const withDirect = calculateReturn(childReturn(d(20_000), parent8615({ itemizedDeductionsDirectlyConnectedCents: d(2_000) })));
    const withoutDirect = calculateReturn(childReturn(d(20_000), parent8615()));
    expect(withDirect.federal.deductionUsed).toBe("standard");
    expect(withDirect.federal.form8615?.line2StandardOrItemizedBaseCents).toBe(d(2_700));
    expect(withDirect.federal.form8615?.line3ExcessUnearnedIncomeCents).toBe(d(17_300));
    expect(withDirect.federal.form8615).toEqual(withoutDirect.federal.form8615);
    expect(withDirect.federal.incomeTaxCents).toBe(withoutDirect.federal.incomeTaxCents);
  });

  it("itemized line 2 uses max(second threshold, base plus directly connected deductions)", () => {
    const itemized = (directCents: number) =>
      calculateReturn(
        childReturn(d(20_000), parent8615({ itemizedDeductionsDirectlyConnectedCents: directCents }), {
          scheduleA: { otherItemizedCents: d(2_000) },
        }),
      );
    expect(itemized(d(1_000)).federal.deductionUsed).toBe("itemized");
    expect(itemized(d(1_000)).federal.form8615?.line2StandardOrItemizedBaseCents).toBe(d(2_700));
    expect(itemized(d(2_000)).federal.form8615?.line2StandardOrItemizedBaseCents).toBe(d(3_350));
  });

  it("Worksheet #1 proration: $3,000 interest + $12,000 dividends ($9,000 QD) puts $7,380 of QD on line 5", () => {
    const input = childReturn(d(3_000), parent8615({ parentQualifiedDividendsAndLtcgCents: d(20_000) }), {
      form1099Divs: [{ id: "div-1", payer: "Broker", box1aOrdinaryDividendsCents: d(12_000), box1bQualifiedDividendsCents: d(9_000) }],
    });
    const result = calculateReturn(input);
    const f = result.federal.form8615!;
    expect(f.applies).toBe(true);
    expect(f.childQualifiedDividendsInNetUnearnedCents).toBe(d(7_380));
    expect(f.childPreferentialInNetUnearnedCents).toBe(d(7_380));
    expect(f.line9TaxOnLine8Cents).toBe(1_205_340);
    expect(f.line10ParentTaxOnLine6Cents).toBe(961_800);
    expect(f.line13AllocableParentalTaxCents).toBe(243_540);
    expect(f.line15TaxOnLine14Cents).toBe(0);
    expect(f.line18FinalTaxCents).toBe(243_540);
    expect(result.federal.incomeTaxCents).toBe(243_540);
    expect(result.federal.ordinaryTaxCents + result.federal.preferentialTaxCents).toBe(result.federal.incomeTaxCents);
    expect(result.invariants).toEqual([]);
  });

  it("Worksheet #2 proration: itemized directly-connected deductions and the $1,350 base are allocated QD-first", () => {
    const input = childReturn(d(4_000), parent8615({ itemizedDeductionsDirectlyConnectedCents: d(2_000) }), {
      form1099Divs: [
        {
          id: "div-1",
          payer: "Broker",
          box1aOrdinaryDividendsCents: d(12_000),
          box1bQualifiedDividendsCents: d(9_000),
          box2aCapitalGainDistCents: d(3_000),
        },
      ],
      scheduleA: { otherItemizedCents: d(2_000) },
    });
    const result = calculateReturn(input);
    const f = result.federal.form8615!;
    expect(result.federal.deductionUsed).toBe("itemized");
    expect(f.line1UnearnedIncomeCents).toBe(d(19_000));
    expect(f.line2StandardOrItemizedBaseCents).toBe(d(3_350));
    expect(f.line5NetUnearnedIncomeCents).toBe(d(15_650));
    expect(f.childQualifiedDividendsInNetUnearnedCents).toBe(686_053);
    expect(f.childNetCapitalGainInNetUnearnedCents).toBe(228_684);
    expect(f.childPreferentialInNetUnearnedCents).toBe(914_737);
    expect(result.federal.ordinaryTaxCents + result.federal.preferentialTaxCents).toBe(result.federal.incomeTaxCents);
    expect(result.invariants).toEqual([]);
  });

  it("Worksheet #3 proration: when line 5 is capped by taxable income below line 3", () => {
    const input = childReturn(d(10_000), parent8615(), {
      form1099Divs: [
        {
          id: "div-1",
          payer: "Broker",
          box1aOrdinaryDividendsCents: d(6_000),
          box1bQualifiedDividendsCents: d(6_000),
          box2aCapitalGainDistCents: d(4_000),
        },
      ],
      scheduleA: { otherItemizedCents: d(10_000) },
    });
    const result = calculateReturn(input);
    const f = result.federal.form8615!;
    expect(result.federal.deductionUsed).toBe("itemized");
    expect(f.line1UnearnedIncomeCents).toBe(d(20_000));
    expect(f.line3ExcessUnearnedIncomeCents).toBe(d(17_300));
    expect(f.line5NetUnearnedIncomeCents).toBe(d(10_000));
    expect(f.childQualifiedDividendsInNetUnearnedCents).toBe(d(3_000));
    expect(f.childNetCapitalGainInNetUnearnedCents).toBe(d(2_000));
    expect(f.childPreferentialInNetUnearnedCents).toBe(d(5_000));
    expect(f.line14ChildTaxAtChildRateBaseCents).toBe(0);
    expect(result.federal.ordinaryTaxCents + result.federal.preferentialTaxCents).toBe(result.federal.incomeTaxCents);
    expect(result.invariants).toEqual([]);
  });

  it("parent 28% rate gain and unrecaptured section 1250 gain use the Schedule D Tax Worksheet for lines 9 and 10", () => {
    const input = childReturn(
      d(20_000),
      parent8615({
        parentQualifiedDividendsAndLtcgCents: d(20_000),
        parentRate28GainCents: d(5_000),
        parentUnrecapturedSection1250GainCents: d(5_000),
      }),
    );
    const result = calculateReturn(input);
    const f = result.federal.form8615!;
    expect(f.applies).toBe(true);
    expect(f.rateGainReviewRequired).toBe(true);
    expect(f.line10ParentTaxOnLine6Cents).toBe(1_081_800);
    expect(f.line9TaxOnLine8Cents).toBe(1_493_400);
    expect(f.line18FinalTaxCents).toBe(425_100);
    expect(result.federal.incomeTaxCents).toBe(425_100);
    expect(result.federal.ordinaryTaxCents + result.federal.preferentialTaxCents).toBe(result.federal.incomeTaxCents);
    expect(result.warnings.some((w) => w.code === "FORM_8615_RATE_GAIN_REVIEW")).toBe(true);
    expect(result.invariants).toEqual([]);
    const readiness = filingReadiness(input, result);
    expect(readiness.status).toBe("draft");
    expect(readiness.reasons.some((r) => r.code === "FORM_8615_RATE_GAIN_REVIEW")).toBe(true);
  });

  it("below the unearned threshold the tax equals the regular tax and applies is false", () => {
    const with8615 = calculateReturn(childReturn(d(2_000), parent8615()));
    const without = calculateReturn(childReturn(d(2_000), null));
    expect(with8615.federal.form8615?.applies).toBe(false);
    expect(with8615.federal.incomeTaxCents).toBe(without.federal.incomeTaxCents);
    expect(with8615.federal.form8615?.line18FinalTaxCents).toBe(with8615.federal.form8615?.line17RegularTaxOnLine4Cents);
    expect(with8615.federal.ordinaryTaxCents + with8615.federal.preferentialTaxCents).toBe(with8615.federal.incomeTaxCents);
  });

  it("an MFJ child is exempt, but a qualifying surviving spouse child is not filing a joint return", () => {
    const mfj = calculateReturn(childReturn(d(20_000), parent8615(), { filingStatus: "mfj" as FilingStatus }));
    expect(mfj.federal.form8615?.subjectToKiddieTax).toBe(true);
    expect(mfj.federal.form8615?.applies).toBe(false);
    expect(mfj.federal.form8615?.line18FinalTaxCents).toBe(mfj.federal.form8615?.line17RegularTaxOnLine4Cents);
    const qss = calculateReturn(
      childReturn(d(20_000), parent8615(), { filingStatus: "mfj" as FilingStatus, qualifyingSurvivingSpouse: true }),
    );
    expect(qss.federal.form8615?.subjectToKiddieTax).toBe(true);
    expect(qss.federal.form8615?.applies).toBe(true);
    expect(qss.federal.form8615?.line1UnearnedIncomeCents).toBe(d(20_000));
    expect(qss.federal.ordinaryTaxCents + qss.federal.preferentialTaxCents).toBe(qss.federal.incomeTaxCents);
    expect(qss.invariants).toEqual([]);
  });

  it("subtracts the early withdrawal penalty from line 1 unearned income", () => {
    const input = childReturn(d(20_000), parent8615(), {
      form1099Ints: [{ id: "int-1", payer: "Bank", box1InterestCents: d(20_000), box2EarlyWithdrawalPenaltyCents: d(5_000) }],
    });
    const result = calculateReturn(input);
    expect(result.federal.earlyWithdrawalPenaltyCents).toBe(d(5_000));
    expect(result.federal.form8615?.line1UnearnedIncomeCents).toBe(d(15_000));
    expect(result.federal.form8615?.line3ExcessUnearnedIncomeCents).toBe(d(12_300));
  });

  it("missing parent info warns, keeps invariants empty, falls back to regular tax, and marks readiness draft", () => {
    const input = childReturn(d(20_000), { childSubjectToKiddieTax: true });
    const result = calculateReturn(input);
    expect(result.federal.form8615?.applies).toBe(true);
    expect(result.federal.form8615?.parentInfoMissing).toBe(true);
    expect(result.warnings.some((w) => w.code === "FORM_8615_PARENT_INFO_MISSING")).toBe(true);
    expect(result.invariants).toEqual([]);
    expect(result.federal.form8615?.line18FinalTaxCents).toBe(result.federal.form8615?.line17RegularTaxOnLine4Cents);
    expect(result.federal.ordinaryTaxCents + result.federal.preferentialTaxCents).toBe(result.federal.incomeTaxCents);
    const readiness = filingReadiness(input, result);
    expect(readiness.status).toBe("draft");
    expect(readiness.reasons.some((r) => r.code === "FORM_8615_PARENT_INFO_MISSING")).toBe(true);
  });

  it("other children's net unearned income fails closed with a sibling review warning and draft readiness", () => {
    const input = childReturn(d(20_000), parent8615({ otherChildrenNetUnearnedIncomeCents: d(12_300) }));
    const result = calculateReturn(input);
    expect(result.federal.form8615?.applies).toBe(true);
    expect(result.federal.form8615?.line7OtherChildrenNetUnearnedIncomeCents).toBe(d(12_300));
    expect(result.warnings.some((w) => w.code === "FORM_8615_SIBLING_PREFERENTIAL_REVIEW")).toBe(true);
    expect(result.invariants).toEqual([]);
    expect(result.federal.ordinaryTaxCents + result.federal.preferentialTaxCents).toBe(result.federal.incomeTaxCents);
    const readiness = filingReadiness(input, result);
    expect(readiness.status).toBe("draft");
    expect(readiness.reasons.some((r) => r.code === "FORM_8615_SIBLING_PREFERENTIAL_REVIEW")).toBe(true);
  });

  it("sibling allocations sum to the tentative parental tax within one cent", () => {
    const run = (interestCents: number, otherCents: number) =>
      calculateReturn(
        childReturn(interestCents, parent8615({ parentTaxableIncomeCents: d(120_000), otherChildrenNetUnearnedIncomeCents: otherCents })),
      ).federal.form8615!;
    const first = run(d(20_000), d(12_300));
    const second = run(d(15_000), d(17_300));
    expect(first.line5NetUnearnedIncomeCents).toBe(d(17_300));
    expect(second.line5NetUnearnedIncomeCents).toBe(d(12_300));
    expect(first.line11TentativeParentTaxCents).toBe(second.line11TentativeParentTaxCents);
    const sum = first.line13AllocableParentalTaxCents + second.line13AllocableParentalTaxCents;
    expect(Math.abs(sum - first.line11TentativeParentTaxCents)).toBeLessThanOrEqual(1);
  });

  it("whole-dollar mode: line 13 sibling allocation and income tax are whole-dollar amounts (Law 4d)", () => {
    const input = childReturn(
      d(20_000) + 49,
      parent8615({
        parentTaxableIncomeCents: d(120_000) + 37,
        otherChildrenNetUnearnedIncomeCents: d(12_300) + 37,
        parentQualifiedDividendsAndLtcgCents: d(20_000) + 49,
        parentRate28GainCents: d(5_000) + 49,
      }),
      { roundingMode: "wholeDollar" },
    );
    const result = calculateReturn(input);
    const f = result.federal.form8615!;
    expect(f.applies).toBe(true);
    expect(f.line13AllocableParentalTaxCents).toBe(380_600);
    expect(Math.abs(f.line13AllocableParentalTaxCents) % 100).toBe(0);
    expect(Math.abs(f.line18FinalTaxCents) % 100).toBe(0);
    expect(Math.abs(result.federal.incomeTaxCents) % 100).toBe(0);
    expect(Math.abs(result.federal.ordinaryTaxCents) % 100).toBe(0);
    expect(Math.abs(result.federal.preferentialTaxCents) % 100).toBe(0);
    expect(result.federal.ordinaryTaxCents + result.federal.preferentialTaxCents).toBe(result.federal.incomeTaxCents);
    expect(result.invariants).toEqual([]);
  });

  it("line 18 is monotone non-decreasing in parent taxable income", () => {
    const line18ForParent = (parentTaxableDollars: number) =>
      calculateReturn(childReturn(d(20_000), parent8615({ parentTaxableIncomeCents: d(parentTaxableDollars) }))).federal.form8615
        ?.line18FinalTaxCents ?? -1;
    const sequence = [0, 50_000, 100_000, 200_000, 300_000].map(line18ForParent);
    for (let i = 1; i < sequence.length; i++) {
      expect(sequence[i]!).toBeGreaterThanOrEqual(sequence[i - 1]!);
    }
    expect(sequence[0]).toBe(199_950);
  });

  it("algebraic invariants hold end-to-end: no violations, line 18 floors at regular tax, ordinary + preferential equals income tax", () => {
    runProperty({
      name: "form-8615-end-to-end-invariants",
      runs: 150,
      baseSeed: 0x8615_0003,
      generate: (rng) => ({
        interestCents: rng.cents(1_000, 60_000),
        parentTaxableCents: rng.cents(0, 300_000),
        parentStatus: rng.pick(["single", "mfj", "hoh"] as const),
        otherCents: rng.cents(0, 20_000),
        wholeDollar: rng.bool(0.3),
      }),
      check: (s) => {
        const input = childReturn(
          s.interestCents,
          parent8615({
            parentTaxableIncomeCents: s.parentTaxableCents,
            parentFilingStatus: s.parentStatus,
            otherChildrenNetUnearnedIncomeCents: s.otherCents,
          }),
          { roundingMode: s.wholeDollar ? "wholeDollar" : "cents" },
        );
        const result = calculateReturn(input);
        const f = result.federal.form8615!;
        expect(result.invariants).toEqual([]);
        expect(f.line18FinalTaxCents).toBeGreaterThanOrEqual(f.line17RegularTaxOnLine4Cents);
        expect(result.federal.incomeTaxCents).toBe(f.line18FinalTaxCents);
        expect(result.federal.ordinaryTaxCents + result.federal.preferentialTaxCents).toBe(result.federal.incomeTaxCents);
        expect(f.childPreferentialInNetUnearnedCents).toBeGreaterThanOrEqual(0);
        expect(f.childPreferentialInNetUnearnedCents).toBeLessThanOrEqual(f.line5NetUnearnedIncomeCents);
        if (s.wholeDollar) {
          expect(Math.abs(result.federal.incomeTaxCents) % 100).toBe(0);
          expect(Math.abs(f.line13AllocableParentalTaxCents) % 100).toBe(0);
        }
      },
    });
  });

  it("uses parent full preferential income on Line 9 even when it exceeds Line 6 parent taxable income", () => {
    const result = calculateReturn(
      childReturn(
        d(20_000),
        parent8615({ parentFilingStatus: "mfj", parentTaxableIncomeCents: 0, parentQualifiedDividendsAndLtcgCents: d(20_000) }),
      ),
    );
    const f = result.federal.form8615!;
    expect(f.line8ParentPlusChildrenTaxableIncomeCents).toBe(d(17_300));
    expect(f.line9TaxOnLine8Cents).toBe(0);
    expect(f.line10ParentTaxOnLine6Cents).toBe(0);
    expect(f.line11TentativeParentTaxCents).toBe(0);
    expect(f.line18FinalTaxCents).toBe(f.line17RegularTaxOnLine4Cents);
  });

  it("without a form8615 input the result has no form8615 field and the tax is unchanged", () => {
    const result = calculateReturn(childReturn(d(20_000), null));
    expect(result.federal.form8615).toBeUndefined();
  });
});
