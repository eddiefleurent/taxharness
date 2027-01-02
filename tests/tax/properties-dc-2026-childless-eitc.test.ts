import { describe, expect, it } from "vitest";
import { evaluateExportGate } from "../../src/export/export-gate.js";
import { d } from "../../src/tax/core/index.js";
import type { TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { PROVISIONAL_2026_PARAMS } from "../../src/tax/states/provisional-params.js";

function dcChildlessDraft(
  wagesDollars: number,
  options: { taxYear?: TaxYear; primaryAge?: number; extra?: Partial<TaxReturnInputDraft> } = {},
): TaxReturnInputDraft {
  const taxYear = options.taxYear ?? 2026;
  return {
    state: "DC",
    taxYear,
    filingStatus: "single",
    roundingMode: "cents",
    primaryAge: options.primaryAge ?? 35,
    w2s: [{ id: "w1", employer: "Example Co", owner: "primary", state: "DC", box1WagesCents: d(wagesDollars), box2FedWithheldCents: 0 }],
    earnedIncomeCredit: { qualifyingChildrenCount: 0, meetsAgeAndResidencyRules: true },
    ...options.extra,
  };
}

function dcEitcLineCents(result: ReturnType<typeof calculateReturn>): number {
  return result.state.lines.find((line) => line.line === "27")?.amountCents ?? 0;
}

function warningCodes(result: ReturnType<typeof calculateReturn>): string[] {
  return result.state.warnings.map((warning) => warning.code);
}

describe("DC 2026 carried-over childless EITC worksheet", () => {
  it("registers DC_CHILDLESS_EITC_2026_ESTIMATE as carried_over in PROVISIONAL_2026_PARAMS", () => {
    const entry = PROVISIONAL_2026_PARAMS.DC_CHILDLESS_EITC_2026_ESTIMATE;
    expect(entry.state).toBe("DC");
    expect(entry.taxYear).toBe(2026);
    expect(entry.status).toBe("carried_over");
  });

  it.each([
    [15_000, 64_900],
    [20_000, 64_900],
    [25_000, 50_382],
    [30_941, 3],
  ] as const)(
    "matches carried-over 2025 worksheet anchor at $%i wages with provisional warning and no invariants",
    (wages, expectedCents) => {
      const draft = dcChildlessDraft(wages);
      const result = calculateReturn(draft);
      expect(result.invariants).toEqual([]);
      expect(dcEitcLineCents(result)).toBe(expectedCents);
      expect(warningCodes(result)).toContain("DC_CHILDLESS_EITC_2026_ESTIMATE");
      expect(filingReadiness(draft, result).reasons.map((reason) => reason.code)).toContain("DC_CHILDLESS_EITC_2026_ESTIMATE");
      expect(evaluateExportGate(draft, result).ok).toBe(false);
    },
  );

  it("is monotonically non-increasing across the 2026 phaseout range", () => {
    const wagesLadder = [23_288, 24_000, 25_000, 27_000, 28_000, 29_500, 30_941];
    const credits = wagesLadder.map((wages) => dcEitcLineCents(calculateReturn(dcChildlessDraft(wages))));
    expect(credits[0]).toBe(64_900);
    expect(credits[credits.length - 1]).toBe(3);
    for (let i = 1; i < credits.length; i++) {
      expect(credits[i]).toBeLessThanOrEqual(credits[i - 1]!);
    }
  });

  it("enforces age 25-64 eligibility for childless workers without emitting warnings when age-ineligible", () => {
    for (const ineligibleAge of [24, 65]) {
      const result = calculateReturn(dcChildlessDraft(20_000, { primaryAge: ineligibleAge }));
      expect(dcEitcLineCents(result)).toBe(0);
      expect(warningCodes(result)).not.toContain("DC_CHILDLESS_EITC_2026_ESTIMATE");
    }
    for (const eligibleAge of [25, 64]) {
      const result = calculateReturn(dcChildlessDraft(20_000, { primaryAge: eligibleAge }));
      expect(dcEitcLineCents(result)).toBe(64_900);
      expect(warningCodes(result)).toContain("DC_CHILDLESS_EITC_2026_ESTIMATE");
    }
  });

  it("returns $0 and no warning for claimable dependents or filers with disqualified investment income", () => {
    const claimableDependent = calculateReturn(
      dcChildlessDraft(20_000, {
        extra: { earnedIncomeCredit: { qualifyingChildrenCount: 0, meetsAgeAndResidencyRules: true, canBeClaimedAsDependent: true } },
      }),
    );
    expect(dcEitcLineCents(claimableDependent)).toBe(0);
    expect(warningCodes(claimableDependent)).not.toContain("DC_CHILDLESS_EITC_2026_ESTIMATE");

    const excessInvestment = calculateReturn(
      dcChildlessDraft(20_000, { extra: { form1099Ints: [{ id: "int-1", payer: "Example Bank", box1InterestCents: d(15_000) }] } }),
    );
    expect(dcEitcLineCents(excessInvestment)).toBe(0);
    expect(warningCodes(excessInvestment)).not.toContain("DC_CHILDLESS_EITC_2026_ESTIMATE");
  });

  it("scopes DC_CHILDLESS_EITC_2026_ESTIMATE to 2026 childless filers within 5% above the carried-over limit", () => {
    for (const nearLimitWages of [31_500, 32_488]) {
      const result = calculateReturn(dcChildlessDraft(nearLimitWages));
      expect(dcEitcLineCents(result)).toBe(0);
      expect(warningCodes(result)).toContain("DC_CHILDLESS_EITC_2026_ESTIMATE");
    }

    const wellAboveLimit = calculateReturn(dcChildlessDraft(33_000));
    expect(dcEitcLineCents(wellAboveLimit)).toBe(0);
    expect(warningCodes(wellAboveLimit)).not.toContain("DC_CHILDLESS_EITC_2026_ESTIMATE");

    const priorYear = calculateReturn(dcChildlessDraft(20_000, { taxYear: 2025 }));
    expect(dcEitcLineCents(priorYear)).toBe(64_900);
    expect(warningCodes(priorYear)).not.toContain("DC_CHILDLESS_EITC_2026_ESTIMATE");

    const withChild2026 = calculateReturn(
      dcChildlessDraft(20_000, { extra: { earnedIncomeCredit: { qualifyingChildrenCount: 1, meetsAgeAndResidencyRules: true } } }),
    );
    const federalEicCents = withChild2026.federal.earnedIncomeCredit?.creditCents ?? 0;
    expect(federalEicCents).toBeGreaterThan(0);
    expect(dcEitcLineCents(withChild2026)).toBe(Math.round((federalEicCents * 85) / 100));
    expect(warningCodes(withChild2026)).not.toContain("DC_CHILDLESS_EITC_2026_ESTIMATE");
  });
});
