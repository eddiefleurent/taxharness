import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { warningAnchor } from "../../src/ui/shared/review-targets.js";

const dollars = (value: number): number => value * 100;

describe("federal draft-blocker elections", () => {
  it("routes non-combat-pay dependent special situations to the dependent credits section", () => {
    const w2 = { id: "w1", owner: "primary" as const, employer: "Acme", box1WagesCents: dollars(5_000), box2FedWithheldCents: 0 };
    const initial: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      w2s: [w2],
      federalDependentCredits: {
        dependents: [{ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
        primaryTin: "work_ssn",
        spouseTin: "work_ssn",
      },
    };
    expect(filingReadiness(initial, calculateReturn(initial)).reasons.map((reason) => reason.code)).toContain(
      "DEPENDENT_CREDIT_SPECIAL_SITUATIONS",
    );
    expect(warningAnchor("DEPENDENT_CREDIT_SPECIAL_SITUATIONS", initial)).toBe("review-section-dependents");

    const withCombatPay: TaxReturnInputDraft = {
      ...initial,
      includeCombatPayInEarnedIncome: true,
      w2s: [{ ...w2, box12: [{ code: "Q", amountCents: dollars(1_000) }] }],
    };
    expect(warningAnchor("DEPENDENT_CREDIT_SPECIAL_SITUATIONS", withCombatPay)).toBe("review-section-dependents");
  });
});
