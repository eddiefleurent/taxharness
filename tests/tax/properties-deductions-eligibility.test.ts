import { expect, it } from "vitest";
import { FORM_1040_FIELDS, mapForm1040Fields } from "../../src/export/federal/irs-field-maps.js";
import { d } from "../../src/tax/core/params-years.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const w2 = (wagesDollars: number, extra: Record<string, unknown> = {}) => ({
  id: "w",
  owner: "primary",
  employer: "Synthetic",
  box1WagesCents: d(wagesDollars),
  box2FedWithheldCents: 0,
  ...extra,
});

it("adds blind boxes and limits claimable dependents to earned income plus the statutory addon", () => {
  runProperty({
    name: "Blind additional standard deduction",
    runs: 8,
    baseSeed: 4101,
    generate: (rng) => rng.bool(),
    check: (blind) => {
      const single = calculateReturn(
        TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", state: "none", w2s: [w2(30000)], primaryBlind: blind }),
      );
      expect(single.federal.deductionCents).toBe(blind ? d(17750) : d(15750));
      expect(single.invariants).toEqual([]);
    },
  });
  for (const [blind, expected] of [
    [false, 31500],
    [true, 34700],
  ] as const) {
    const mfj = calculateReturn(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "mfj",
        state: "none",
        w2s: [w2(30000)],
        primaryBlind: blind,
        spouseBlind: blind,
      }),
    );
    expect(mfj.federal.deductionCents).toBe(d(expected));
  }
  const unearned = calculateReturn(
    TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: d(3000) }],
      primaryClaimable: true,
    }),
  );
  expect(unearned.federal.deductionCents).toBe(d(1350));
  const earned = calculateReturn(
    TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      w2s: [w2(5000)],
      form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: d(3000) }],
      primaryClaimable: true,
    }),
  );
  expect(earned.federal.deductionCents).toBe(d(5450));
  const capped = calculateReturn(
    TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", state: "none", w2s: [w2(20000)], primaryClaimable: true }),
  );
  expect(capped.federal.deductionCents).toBe(d(15750));
});

it("does not inflate the NY refund with NYC or Yonkers withholding while local tax is omitted", () => {
  runProperty({
    name: "NY local withholding is informational only",
    runs: 12,
    baseSeed: 4202,
    generate: (rng) => rng.int(0, 3500),
    check: (nycDollars) => {
      const result = calculateReturn(
        TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "single",
          state: "NY",
          w2s: [w2(5000, { state: "NY", box17StateWithheldCents: d(60), box19NycWithheldCents: d(nycDollars) })],
        }),
      );
      expect(result.state.refundCents).toBe(d(60));
      expect(result.state.amountOwedCents).toBe(0);
      expect(result.state.lines.find((row) => row.line === "73")?.amountCents).toBe(d(nycDollars));
      expect(result.invariants).toEqual([]);
    },
  });
});

it("applies the Form 4952 election only when itemizing", () => {
  const base = {
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    w2s: [w2(80000)],
    form1099Divs: [{ id: "d", payer: "Broker", box1aOrdinaryDividendsCents: d(20000), box1bQualifiedDividendsCents: d(20000) }],
    scheduleA: { investmentInterest: { expensesCents: d(5000), electionCents: d(20000) } },
  };
  const standard = calculateReturn(TaxReturnInputSchema.parse(base));
  expect(standard.federal.deductionUsed).toBe("standard");
  expect(standard.federal.preferentialTaxCents).toBe(d(3000));
  const itemized = calculateReturn(TaxReturnInputSchema.parse({ ...base, electItemized: true }));
  expect(itemized.federal.deductionUsed).toBe("itemized");
  expect(itemized.federal.preferentialTaxCents).toBe(0);
  expect(standard.invariants).toEqual([]);
  expect(itemized.invariants).toEqual([]);
});

it("keeps California itemization independent of the federal election and limits claimable dependents", () => {
  const ca = (extra: Record<string, unknown>) =>
    calculateReturn(TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", state: "CA", w2s: [w2(30000)], ...extra }));
  const elected = ca({ electItemized: true, scheduleA: { otherItemizedCents: d(4000) } });
  expect(elected.state.lines.find((row) => row.line === "18")?.amountCents).toBe(d(5706));
  const dependent = calculateReturn(
    TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "CA",
      form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: d(3000) }],
      primaryClaimable: true,
    }),
  );
  expect(dependent.state.lines.find((row) => row.line === "18")?.amountCents).toBe(d(1350));
  expect(elected.invariants).toEqual([]);
  expect(dependent.invariants).toEqual([]);
});

it("denies CalEITC to a qualifying child of another regardless of primary claimable status", () => {
  runProperty({
    name: "CalEITC qualifying child of another exclusion",
    runs: 4,
    baseSeed: 0xca1_3514,
    generate: (rng) => rng.int(8_000, 20_000),
    check: (wagesDollars) => {
      const build = (isQualifyingChildOfAnother: boolean) =>
        calculateReturn(
          TaxReturnInputSchema.parse({
            taxYear: 2025,
            filingStatus: "single",
            state: "CA",
            primaryAge: 20,
            primaryClaimable: false,
            w2s: [w2(wagesDollars)],
            earnedIncomeCredit: { qualifyingChildrenCount: 0, meetsAgeAndResidencyRules: true, isQualifyingChildOfAnother },
          }),
        );
      const excluded = build(true);
      expect(excluded.state.lines.find((row) => row.line === "75")).toBeUndefined();
      expect(excluded.state.refundableCreditsCents ?? 0).toBe(0);
      expect(excluded.invariants).toEqual([]);
      const included = build(false);
      expect(included.state.lines.find((row) => row.line === "75")?.amountCents).toBeGreaterThan(0);
      expect(included.invariants).toEqual([]);
    },
  });
});

it("caps gambling losses at winnings and at ninety percent of losses from 2026", () => {
  runProperty({
    name: "Gambling losses cap at winnings",
    runs: 12,
    baseSeed: 4303,
    generate: (rng) => rng.int(3001, 20000),
    check: (lossDollars) => {
      const result = calculateReturn(
        TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          w2s: [w2(100000)],
          gamblingWinningsCents: d(3000),
          scheduleA: { charitableCashCents: d(20000), gamblingLossesCents: d(lossDollars) },
        }),
      );
      expect(result.federal.scheduleA?.gamblingLossesCents).toBe(d(3000));
      expect(result.federal.deductionCents).toBe(d(23000));
      expect(result.invariants).toEqual([]);
    },
  });
  const from2026 = calculateReturn(
    TaxReturnInputSchema.parse({
      taxYear: 2026,
      filingStatus: "single",
      state: "none",
      w2s: [w2(100000)],
      gamblingWinningsCents: d(10000),
      scheduleA: { charitableCashCents: d(20000), gamblingLossesCents: d(10000) },
    }),
  );
  expect(from2026.federal.scheduleA?.gamblingLossesCents).toBe(d(9000));
});

it("does not limit a claimable spouse on a married filing separately standard deduction", () => {
  runProperty({
    name: "MFS claimable spouse standard deduction",
    runs: 8,
    baseSeed: 4404,
    generate: (rng) => rng.int(20000, 60000),
    check: (interestDollars) => {
      const result = calculateReturn(
        TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "mfs",
          state: "CA",
          form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: d(interestDollars) }],
          spouseClaimable: true,
        }),
      );
      expect(result.federal.deductionCents).toBe(d(15750));
      expect(result.state.lines.find((row) => row.line === "18")?.amountCents).toBe(d(5706));
      expect(result.invariants).toEqual([]);
    },
  });
});

it("limits a claimable dependent standard deduction to Schedule C profit less half SE tax plus the addon", () => {
  runProperty({
    name: "Dependent standard deduction SE earned income",
    runs: 8,
    baseSeed: 4505,
    generate: (rng) => rng.int(4000, 9000),
    check: (necDollars) => {
      const result = calculateReturn(
        TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          form1099Necs: [{ id: "n", payer: "Client", owner: "primary", box1NonemployeeCompensationCents: d(necDollars) }],
          primaryClaimable: true,
        }),
      );
      expect(result.federal.scheduleCNetProfitCents).toBe(d(necDollars));
      expect(result.federal.deductionCents).toBe(d(necDollars) - result.federal.deductibleHalfSeTaxCents + d(450));
      expect(result.invariants).toEqual([]);
    },
  });
  const fiveThousand = calculateReturn(
    TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      form1099Necs: [{ id: "n", payer: "Client", owner: "primary", box1NonemployeeCompensationCents: d(5000) }],
      primaryClaimable: true,
    }),
  );
  expect(fiveThousand.federal.deductionCents).toBe(d(5000) - fiveThousand.federal.deductibleHalfSeTaxCents + d(450));
});

it("property: claimable dependent standard deduction uses whole-dollar rounded W-2 wages", () => {
  runProperty({
    name: "Dependent standard deduction whole-dollar wage rounding",
    runs: 12,
    baseSeed: 4507,
    generate: (rng) =>
      rng.pick([
        { wagesCents: 500_049, agiCents: 1_500_000, deductionCents: d(5450) },
        { wagesCents: 500_050, agiCents: 1_500_100, deductionCents: d(5451) },
      ]),
    check: ({ wagesCents, agiCents, deductionCents }) => {
      const parsed = TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        state: "none",
        roundingMode: "wholeDollar",
        primaryClaimable: true,
        w2s: [{ id: "w", owner: "primary", employer: "Synthetic", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
        form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: d(10000) }],
      });
      const result = calculateReturn(parsed);
      expect(result.invariants).toEqual([]);
      expect(result.federal.agiCents).toBe(agiCents);
      expect(result.federal.deductionCents).toBe(deductionCents);
      expect(result.federal.taxableIncomeCents).toBe(d(9550));
      expect(mapForm1040Fields(parsed, result).text[FORM_1040_FIELDS.line12eDeduction]).toContain(
        deductionCents === d(5450) ? "5,450" : "5,451",
      );
    },
  });
});

it("reduces dependent earned income by a signed Schedule C loss (Pub 501 example)", () => {
  runProperty({
    name: "Dependent standard deduction signed Schedule C loss",
    runs: 12,
    baseSeed: 4606,
    generate: (rng) => rng.int(0, 10000),
    check: (lossDollars) => {
      const lossCents = d(lossDollars);
      const result = calculateReturn(
        TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          w2s: [w2(7000)],
          form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: d(500) }],
          scheduleCNetProfitCents: -lossCents,
          primaryClaimable: true,
        }),
      );
      const earnedCents = Math.max(0, d(7000) - lossCents);
      expect(result.federal.deductionCents).toBe(Math.max(d(1350), earnedCents + d(450)));
      expect(result.invariants).toEqual([]);
    },
  });
  const pub501 = calculateReturn(
    TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      w2s: [w2(7000)],
      form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: d(500) }],
      scheduleCNetProfitCents: -d(3000),
      primaryClaimable: true,
    }),
  );
  expect(pub501.federal.deductionCents).toBe(d(4450));
});

it("bars EITC for a claimable dependent with no qualifying child and for a qualifying child of another, but not for a claimable qualifying relative with a child", () => {
  runProperty({
    name: "EIC claimable dependent versus qualifying child of another",
    runs: 12,
    baseSeed: 4707,
    generate: (rng) => rng.int(8000, 30000),
    check: (wagesDollars) => {
      const base = {
        taxYear: 2025,
        filingStatus: "single",
        state: "none",
        primaryAge: 30,
        primaryClaimable: true,
        w2s: [w2(wagesDollars)],
      } as const;
      const childless = calculateReturn(
        TaxReturnInputSchema.parse({ ...base, earnedIncomeCredit: { qualifyingChildrenCount: 0, meetsAgeAndResidencyRules: true } }),
      );
      expect(childless.federal.earnedIncomeCreditCents).toBe(0);
      expect(childless.federal.earnedIncomeCredit?.disqualifiedReason).toBe("claimable_dependent");
      expect(childless.invariants).toEqual([]);
      const withChild = {
        ...base,
        federalDependentCredits: {
          primaryTin: "work_ssn",
          specialSituations: false,
          dependents: [{ age: 3, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
        },
      } as const;
      const qualifyingRelative = calculateReturn(
        TaxReturnInputSchema.parse({ ...withChild, earnedIncomeCredit: { qualifyingChildrenCount: 1, meetsAgeAndResidencyRules: true } }),
      );
      expect(qualifyingRelative.federal.earnedIncomeCreditCents).toBeGreaterThan(0);
      expect(qualifyingRelative.federal.earnedIncomeCredit?.disqualifiedReason).toBeUndefined();
      expect(qualifyingRelative.invariants).toEqual([]);
      const qualifyingChild = calculateReturn(
        TaxReturnInputSchema.parse({
          ...withChild,
          earnedIncomeCredit: { qualifyingChildrenCount: 1, meetsAgeAndResidencyRules: true, isQualifyingChildOfAnother: true },
        }),
      );
      expect(qualifyingChild.federal.earnedIncomeCreditCents).toBe(0);
      expect(qualifyingChild.federal.earnedIncomeCredit?.disqualifiedReason).toBe("qualifying_child_of_another");
      const qualifyingChildNotClaimable = calculateReturn(
        TaxReturnInputSchema.parse({
          ...withChild,
          primaryClaimable: false,
          earnedIncomeCredit: { qualifyingChildrenCount: 1, meetsAgeAndResidencyRules: true, isQualifyingChildOfAnother: true },
        }),
      );
      expect(qualifyingChildNotClaimable.federal.earnedIncomeCreditCents).toBe(0);
      expect(qualifyingChildNotClaimable.federal.earnedIncomeCredit?.disqualifiedReason).toBe("qualifying_child_of_another");
      expect(qualifyingChildNotClaimable.invariants).toEqual([]);
    },
  });
});
