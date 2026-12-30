import { expect, it } from "vitest";
import { Form1099SaSchema, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { hasInvestmentOrPassiveIncome } from "../../src/tax/states/other-state-tax-credit.js";
import { partYear, wage } from "../helpers/properties-multistate-apportionment-helpers.js";
import { runProperty } from "../helpers/property-harness.js";

function move(ca: number, or: number, excess: number, form1099SAs: Array<Record<string, unknown>> = []) {
  const input = {
    taxYear: 2025 as const,
    roundingMode: "wholeDollar" as const,
    federalDependentCredits: { dependents: [] },
    form2210: { letIrsCalculatePenalty: true },
    orLocalResidency: { metroShsResident: false, multnomahPfaResident: false },
    filingStatus: "single" as const,
    state: "OR" as const,
    hsa: { coverage: "family" as const, eligibleMonths: 12, directContributionsCents: 530_000 },
    form1099SAs: form1099SAs.map((form) => Form1099SaSchema.parse(form)),
    w2s: [wage("first", "CA", ca), { ...wage("second", "OR", or), box16StateWagesCents: or + excess }],
    partYearStates: [
      { ...partYear("CA"), stateSourceIncomeCents: ca },
      { ...partYear("OR"), stateSourceIncomeCents: or + excess },
    ],
  };
  const result = calculateReturn(input);
  return {
    wageOnlyBlocked: hasInvestmentOrPassiveIncome(TaxReturnInputSchema.parse(input)),
    totalWarning: result.warnings.some(({ code }) => code === "STATE_APPORTIONMENT_RATIO_TOTAL"),
    credit: result.stateReturns?.find(({ code }) => code === "OR")?.otherStateTaxCreditCents,
    status: filingReadiness(input, result).status,
  };
}

it("reconciles disjoint CA and OR wages despite different HSA treatment and blocks excess sourcing", () => {
  const ready = { wageOnlyBlocked: false, totalWarning: false, credit: 0, status: "ready" };
  expect(move(6_800_000, 7_400_000, 0)).toEqual(ready);
  runProperty({
    name: "CA and OR wage allocation",
    runs: 24,
    baseSeed: 5300,
    generate: (rng) => ({ ca: rng.int(60000, 80000) * 100, or: rng.int(60000, 80000) * 100 }),
    check: ({ ca, or }) => {
      expect(move(ca, or, 0)).toEqual(ready);
      expect(move(ca, or, 1_000_000)).toMatchObject({ totalWarning: true, status: "draft" });
    },
  });
});

it("accepts exact fractional-dollar CA and OR W-2 wages in whole-dollar mode", () => {
  const clean = { totalWarning: false, credit: 0 };
  expect(move(40_025, 60_025, 0)).toMatchObject(clean);
  runProperty({
    name: "fractional-dollar CA and OR wage allocation",
    runs: 48,
    baseSeed: 5301,
    generate: (rng) => ({ ca: rng.int(400, 80000) * 100 + rng.int(1, 99), or: rng.int(400, 80000) * 100 + rng.int(1, 99) }),
    check: ({ ca, or }) => {
      expect(move(ca, or, 0)).toMatchObject(clean);
      expect(move(ca, or, ca + or)).toMatchObject({ totalWarning: true, status: "draft" });
    },
  });
});

it("keeps wage allocation when HSA distributions are fully qualified or rolled over", () => {
  const ready = { wageOnlyBlocked: false, totalWarning: false, credit: 0, status: "ready" };
  const paid = { box1GrossDistributionCents: 60_000, qualifiedMedicalExpensesCents: 60_000 };
  expect(move(6_800_000, 7_400_000, 0, [paid])).toEqual(ready);
  runProperty({
    name: "nontaxable HSA distribution CA and OR wage allocation",
    runs: 24,
    baseSeed: 5302,
    generate: (rng) => ({
      ca: rng.int(60000, 80000) * 100,
      or: rng.int(60000, 80000) * 100,
      gross: rng.int(1, 3000) * 100,
      rolled: rng.int(0, 100),
    }),
    check: ({ ca, or, gross, rolled }) => {
      const rolloverCents = Math.floor((gross / 100) * (rolled / 100)) * 100;
      const form = { box1GrossDistributionCents: gross, rolloverCents, qualifiedMedicalExpensesCents: gross - rolloverCents };
      expect(move(ca, or, 0, [form])).toEqual(ready);
    },
  });
});

it("treats taxable or unworksheeted 1099-SA distributions as non-wage income", () => {
  const partly = { box1GrossDistributionCents: 60_000, qualifiedMedicalExpensesCents: 20_000 };
  expect(move(6_800_000, 7_400_000, 0, [partly])).toMatchObject({ wageOnlyBlocked: true, totalWarning: true, status: "draft" });
  const paid = { box1GrossDistributionCents: 60_000, qualifiedMedicalExpensesCents: 60_000 };
  for (const form of [
    { ...paid, distributionCode: "5" },
    { ...paid, distributionCode: "6" },
    { ...paid, accountType: "archerMsa" },
    { ...paid, box2EarningsOnExcessCents: 5_000 },
  ]) {
    expect(move(6_800_000, 7_400_000, 0, [form]).wageOnlyBlocked).toBe(true);
  }
  runProperty({
    name: "partly unqualified HSA distribution stays non-wage",
    runs: 24,
    baseSeed: 5303,
    generate: (rng) => ({ qualified: rng.int(0, 2999) * 100, shortfall: rng.int(1, 3000) * 100 }),
    check: ({ qualified, shortfall }) => {
      const form = { box1GrossDistributionCents: qualified + shortfall, qualifiedMedicalExpensesCents: qualified };
      expect(move(6_800_000, 7_400_000, 0, [paid, form]).wageOnlyBlocked).toBe(true);
    },
  });
});
