import { expect, it } from "vitest";
import { formatUsd } from "../../src/tax/core/index.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { buildReturnProvenance, calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const wages = (dollars: number) => [
  { id: "w", owner: "primary" as const, employer: "Employer", box1WagesCents: dollars * 100, box2FedWithheldCents: 0 },
];

const dependent = {
  primaryTin: "work_ssn" as const,
  specialSituations: false,
  dependents: [{ age: 3, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const }],
};

it("allows NY and NYC MFS child care only with the dependent care MFS exception", () => {
  runProperty({
    name: "NY and NYC MFS IT-216 eligibility",
    runs: 24,
    baseSeed: 0x213216,
    generate: (rng) => ({ taxYear: rng.pick([2025, 2026] as const), hundreds: rng.int(1, 30) }),
    check: ({ taxYear, hundreds }) => {
      const draft: TaxReturnInputDraft = {
        taxYear,
        filingStatus: "mfs",
        state: "NY",
        w2s: wages(15_000),
        federalDependentCredits: dependent,
        dependentCareQualifyingPersons: 1,
        dependentCareExpensesCents: hundreds * 10_000,
      };
      const credit = (extra: Partial<TaxReturnInputDraft>) =>
        calculateReturn({ ...draft, ...extra }).state.lines.find((line) => line.line === "64")?.amountCents ?? 0;
      const nycResidency = { nycFullYearResident: true };
      const nyExpected = hundreds * (taxYear === 2025 ? 3_850 : 5_500);
      const nycExpected = Math.floor((nyExpected * 3 + 2) / 4);
      expect(credit({})).toBe(0);
      expect(credit({ mfsLivedApartAllYear: true, dependentCareMfsException: false })).toBe(0);
      expect(credit({ nyLocalResidency: nycResidency, mfsLivedApartAllYear: true, dependentCareMfsException: false })).toBe(0);
      expect(credit({ dependentCareMfsException: true, mfsLivedApartAllYear: false })).toBe(nyExpected);
      expect(credit({ nyLocalResidency: nycResidency, dependentCareMfsException: true, mfsLivedApartAllYear: false })).toBe(
        nyExpected + nycExpected,
      );
      expect(
        credit({
          nyLocalResidency: nycResidency,
          dependentCareMfsException: true,
          mfsLivedApartAllYear: false,
          dependentCareExpensesCents: 0,
        }),
      ).toBe(0);
    },
  });
});

it("does not refund 2025 Maryland care credit already covered by tax before EITC", () => {
  runProperty({
    name: "MD Worksheet 21B lines 2–4",
    runs: 24,
    baseSeed: 0x50221b,
    generate: (rng) => rng.int(0, 30),
    check: (hundreds) => {
      const { state } = calculateReturn({
        taxYear: 2025,
        filingStatus: "single",
        state: "MD",
        w2s: wages(18_000),
        federalDependentCredits: dependent,
        earnedIncomeCredit: { qualifyingChildrenCount: 1, meetsAgeAndResidencyRules: true, allRequiredSsnsValidForEmployment: true },
        dependentCareQualifyingPersons: 1,
        dependentCareExpensesCents: hundreds * 10_000,
      });
      const wagesDollars = 18_000;
      const mdTaxableDollars = Math.max(0, wagesDollars - hundreds * 100 - 3_350 - 6_400);
      const mdMidpointDollars = mdTaxableDollars - (mdTaxableDollars % 50) + 25;
      const expectedBracketTaxCents = Math.floor((90 * 400 + (mdMidpointDollars - 3_000) * 19 + 200) / 400) * 100;
      const bracketTax = state.lines.find((line) => line.line === "21")?.amountCents ?? 0;
      const eitcRefund = Math.max(0, 194_760 - expectedBracketTaxCents);
      expect(expectedBracketTaxCents).toBeGreaterThan(7_200);
      expect(bracketTax).toBe(expectedBracketTaxCents);
      expect(state.refundableCreditsCents).toBe(eitcRefund + 35_000);
    },
  });
});

it("allows Massachusetts 2026 charitable gifts without the federal floor", () => {
  runProperty({
    name: "MA TIR 26-4 section 70425 nonconformity",
    runs: 24,
    baseSeed: 0x2670425,
    generate: (rng) => ({ income: rng.int(45_000, 150_000), gift: rng.int(0, 5_000) }),
    check: ({ income, gift }) => {
      const draft: TaxReturnInputDraft = {
        taxYear: 2026,
        filingStatus: "single",
        state: "MA",
        w2s: wages(income),
        scheduleA: { mortgageInterestCents: 2_000_000, charitableCashCents: gift * 100 },
      };
      const parsed = TaxReturnInputSchema.parse(draft);
      const result = calculateReturn(parsed);
      const { state } = result;
      const baseline = calculateReturn({ ...draft, scheduleA: { ...draft.scheduleA, charitableCashCents: 0 } }).state;
      expect(state.maCharitableDeductionAllowedCents ?? 0).toBe(gift * 100);
      expect(baseline.totalTaxCents - state.totalTaxCents).toBe(gift * 5);
      const maLines = buildReturnProvenance(parsed, result).states.MA ?? [];
      const charityLine = maLines.find((line) => line.line === "charitable-deduction");
      if (gift > 0) {
        expect(charityLine?.amountCents).toBe(gift * 100);
        expect(maLines.find((line) => line.line === "2")?.steps[0]?.statement).toContain(
          `− ${formatUsd(gift * 100)} Massachusetts charitable deduction`,
        );
      } else {
        expect(charityLine).toBeUndefined();
      }
    },
  });
});

it("explains a 2026 Massachusetts Schedule A gift below the federal 0.5% floor", () => {
  const input = TaxReturnInputSchema.parse({
    taxYear: 2026,
    filingStatus: "single",
    state: "MA",
    w2s: wages(100_000),
    scheduleA: { mortgageInterestCents: 2_000_000, charitableCashCents: 20_000 },
  });
  const result = calculateReturn(input);
  expect(result.federal.scheduleA?.charitableCashDeductibleCents).toBe(0);
  expect(result.state.maCharitableDeductionAllowedCents).toBe(20_000);
  const maLines = buildReturnProvenance(input, result).states.MA ?? [];
  expect(maLines.find((line) => line.line === "charitable-deduction")?.amountCents).toBe(20_000);
  expect(maLines.find((line) => line.line === "1")?.steps[0]?.statement).toContain("$200.00 Massachusetts charitable deduction");
  expect(maLines.find((line) => line.line === "2")?.steps[0]?.statement).toContain("− $200.00 Massachusetts charitable deduction");
});

it("does not deduct excluded IRA QCDs again as 2026 Massachusetts Schedule A cash gifts", () => {
  runProperty({
    name: "MA 2026 Schedule A QCD exclusion",
    runs: 24,
    baseSeed: 0x26408,
    generate: (rng) => ({ qcd: rng.int(1, 15_000) * 100, gift: rng.int(1, 5_000) * 100 }),
    check: ({ qcd, gift }) => {
      const draft: TaxReturnInputDraft = {
        taxYear: 2026,
        filingStatus: "single",
        state: "MA",
        primaryAge: 75,
        w2s: wages(75_000),
        form1099Rs: [
          {
            id: "ira",
            payer: "Custodian",
            owner: "primary",
            box1GrossDistributionCents: 2_000_000,
            box2aTaxableAmountCents: 2_000_000,
            box4FedWithheldCents: 0,
            box7DistributionCode: "7",
            iraSepSimple: true,
          },
        ],
        qcd: { primary: { distributionCents: qcd } },
      };
      const combined = calculateReturn({ ...draft, scheduleA: { charitableCashCents: qcd + gift } });
      expect(combined.federal.individualBreaks?.qcd?.excludedQcdCents).toBe(qcd);
      expect(combined.state.maCharitableDeductionAllowedCents).toBe(gift);
      const separate = calculateReturn({
        ...draft,
        qcd: { ...draft.qcd, charitableCashIncludesQcd: false },
        scheduleA: { charitableCashCents: gift },
      });
      expect(separate.state.maCharitableDeductionAllowedCents).toBe(gift);
      expect(separate.state.totalTaxCents).toBe(combined.state.totalTaxCents);
      const onlyQcd = calculateReturn({ ...draft, scheduleA: { charitableCashCents: qcd } });
      expect(onlyQcd.state.maCharitableDeductionAllowedCents ?? 0).toBe(0);
      expect(onlyQcd.state.totalTaxCents - combined.state.totalTaxCents).toBe(gift / 20);
    },
  });
});
