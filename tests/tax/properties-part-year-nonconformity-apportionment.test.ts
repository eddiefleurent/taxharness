import { expect, it } from "vitest";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { partYear, wage } from "../helpers/properties-multistate-apportionment-helpers.js";
import { runProperty } from "../helpers/property-harness.js";

function move(ca: number, or: number, excess: number) {
  const input = {
    taxYear: 2025 as const,
    roundingMode: "wholeDollar" as const,
    federalDependentCredits: { dependents: [] },
    form2210: { letIrsCalculatePenalty: true },
    orLocalResidency: { metroShsResident: false, multnomahPfaResident: false },
    filingStatus: "single" as const,
    state: "OR" as const,
    hsa: { coverage: "family" as const, eligibleMonths: 12, directContributionsCents: 530_000 },
    w2s: [wage("first", "CA", ca), { ...wage("second", "OR", or), box16StateWagesCents: or + excess }],
    partYearStates: [
      { ...partYear("CA"), stateSourceIncomeCents: ca },
      { ...partYear("OR"), stateSourceIncomeCents: or + excess },
    ],
  };
  const result = calculateReturn(input);
  return {
    totalWarning: result.warnings.some(({ code }) => code === "STATE_APPORTIONMENT_RATIO_TOTAL"),
    credit: result.stateReturns?.find(({ code }) => code === "OR")?.otherStateTaxCreditCents,
    status: filingReadiness(input, result).status,
  };
}

it("reconciles disjoint CA and OR wages despite different HSA treatment and blocks excess sourcing", () => {
  const ready = { totalWarning: false, credit: 0, status: "ready" };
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
