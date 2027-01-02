import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { warningReadinessPolicy } from "../../src/tax/core/warning-readiness-policy.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { runProperty } from "../helpers/property-harness.js";

function baseMccDraft(extra: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    roundingMode: "wholeDollar",
    w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 12_000_000, box2FedWithheldCents: 2_500_000 }],
    federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
    ...extra,
  };
}

describe("Form 8396 missing Schedule A mortgage interest advisory", () => {
  it("emits an advisory warning without auto-adding mortgage interest when Form 8396 has interest paid and Schedule A has other items but $0 mortgage interest", () => {
    runProperty({
      name: "Form 8396 paid interest + other Schedule A entries without mortgage interest emits advisory and leaves deductions unchanged",
      runs: 25,
      baseSeed: 0x2025_0006,
      generate: (rng) => ({
        paidDollars: rng.int(4_000, 25_000),
        ratePct: rng.pick([15, 20, 25, 30] as const),
        charityDollars: rng.int(1_000, 15_000),
      }),
      check: ({ paidDollars, ratePct, charityDollars }) => {
        const input = baseMccDraft({
          form8396: { mortgageInterestPaidCents: paidDollars * 100, certificateCreditRatePercent: ratePct },
          scheduleA: { charitableCashCents: charityDollars * 100, realEstateTaxesCents: 600_000 },
        });
        const result = calculateReturn(input);
        const warning = result.warnings.find((w) => w.code === "FORM_8396_SCHEDULE_A_MORTGAGE_INTEREST_MISSING");
        expect(warning?.code).toBe("FORM_8396_SCHEDULE_A_MORTGAGE_INTEREST_MISSING");
        expect(warning?.message ?? "").toContain("scheduleA.mortgageInterestCents");
        expect(warning?.message ?? "").toContain("Form 8396");
        expect(result.federal.scheduleA?.mortgageInterestCents ?? 0).toBe(0);
        expect(result.invariants).toEqual([]);
        expect(warningReadinessPolicy("FORM_8396_SCHEDULE_A_MORTGAGE_INTEREST_MISSING")?.disposition).toBe("confirmable");
        const readiness = filingReadiness(input, result);
        expect(readiness.status).toBe("draft");
        expect(readiness.reasons.some((r) => r.code === "FORM_8396_SCHEDULE_A_MORTGAGE_INTEREST_MISSING" && r.confirmable === true)).toBe(
          true,
        );
        expect(filingReadiness({ ...input, reviewedWarnings: ["FORM_8396_SCHEDULE_A_MORTGAGE_INTEREST_MISSING"] }, result).status).toBe(
          "ready",
        );
      },
    });
  });

  it("includes California Schedule CA line 8 guidance when California is active and stays silent when mortgage interest is entered or Schedule A is empty", () => {
    const caInput = baseMccDraft({
      state: "CA",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Co",
          box1WagesCents: 12_000_000,
          box2FedWithheldCents: 2_500_000,
          state: "CA",
          box16StateWagesCents: 12_000_000,
          box17StateWithheldCents: 900_000,
        },
      ],
      form8396: { mortgageInterestPaidCents: 1_500_000, certificateCreditRatePercent: 20 },
      scheduleA: { realEstateTaxesCents: 800_000, charitableCashCents: 500_000 },
    });
    const caResult = calculateReturn(caInput);
    const caWarning = caResult.warnings.find((w) => w.code === "FORM_8396_SCHEDULE_A_MORTGAGE_INTEREST_MISSING");
    expect(caWarning?.message ?? "").toContain("Schedule CA");

    const withMortgage = calculateReturn({
      ...caInput,
      scheduleA: { realEstateTaxesCents: 800_000, charitableCashCents: 500_000, mortgageInterestCents: 1_500_000 },
    });
    expect(withMortgage.warnings.some((w) => w.code === "FORM_8396_SCHEDULE_A_MORTGAGE_INTEREST_MISSING")).toBe(false);
    expect(withMortgage.federal.scheduleA?.mortgageInterestCents).toBe(1_200_000);

    const noScheduleA = calculateReturn(
      baseMccDraft({ form8396: { mortgageInterestPaidCents: 1_500_000, certificateCreditRatePercent: 20 } }),
    );
    expect(noScheduleA.warnings.some((w) => w.code === "FORM_8396_SCHEDULE_A_MORTGAGE_INTEREST_MISSING")).toBe(false);

    const carryforwardOnly = calculateReturn(
      baseMccDraft({
        form8396: { mortgageInterestPaidCents: 0, certificateCreditRatePercent: 20, carryforwardFromOneYearAgoCents: 50_000 },
        scheduleA: { realEstateTaxesCents: 800_000 },
      }),
    );
    expect(carryforwardOnly.warnings.some((w) => w.code === "FORM_8396_SCHEDULE_A_MORTGAGE_INTEREST_MISSING")).toBe(false);
  });
});
