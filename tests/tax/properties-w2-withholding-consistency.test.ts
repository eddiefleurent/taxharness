import { describe, expect, it } from "vitest";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { runProperty, TAX_YEARS } from "../helpers/property-harness.js";

const CLEAN_W2 = {
  id: "w-1",
  owner: "primary" as const,
  employer: "Acme Corp",
  box1WagesCents: 8_000_000,
  box2FedWithheldCents: 1_000_000,
  box3SsWagesCents: 8_000_000,
  socialSecurityTaxWithheldCents: 496_000,
  box5MedicareWagesCents: 8_000_000,
  box6MedicareWithheldCents: 116_000,
};

const BASE_RETURN = {
  taxYear: 2025 as const,
  filingStatus: "single" as const,
  roundingMode: "wholeDollar" as const,
  state: "none" as const,
  federalDependentCredits: { dependents: [] },
  fedEstimatedPaymentsCents: 3_000_000,
};

describe("Group 3: W-2, withholding, Form 8606, IRA deferral, and federal-only state withholding consistency", () => {
  it("flags W-2 Medicare/SS/unit anomalies (06, 07, 18) as confirmable while keeping valid W-2s clean", () => {
    const box5ZeroWithBox3 = {
      ...BASE_RETURN,
      w2s: [
        {
          ...CLEAN_W2,
          box1WagesCents: 30_000_000,
          box2FedWithheldCents: 7_000_000,
          box3SsWagesCents: 17_610_000,
          socialSecurityTaxWithheldCents: 1_091_820,
          box5MedicareWagesCents: 0,
          box6MedicareWithheldCents: 0,
        },
      ],
    };
    const r1 = calculateReturn(box5ZeroWithBox3);
    expect(r1.warnings.map((w) => w.code)).toContain("W2_BOX_CONSISTENCY_REVIEW");
    expect(filingReadiness(box5ZeroWithBox3, r1).status).toBe("draft");
    expect(filingReadiness({ ...box5ZeroWithBox3, reviewedWarnings: ["W2_BOX_CONSISTENCY_REVIEW"] }, r1).status).toBe("ready");

    const box5AndBox3Zero = {
      ...BASE_RETURN,
      w2s: [
        { ...CLEAN_W2, box3SsWagesCents: 0, socialSecurityTaxWithheldCents: 0, box5MedicareWagesCents: 0, box6MedicareWithheldCents: 0 },
      ],
    };
    const rZero = calculateReturn(box5AndBox3Zero);
    expect(rZero.warnings.map((w) => w.code)).not.toContain("W2_BOX_CONSISTENCY_REVIEW");
    expect(filingReadiness(box5AndBox3Zero, rZero).status).toBe("ready");

    const box5BelowBox3Plus7 = {
      ...BASE_RETURN,
      w2s: [{ ...CLEAN_W2, box3SsWagesCents: 8_000_000, box7SocialSecurityTipsCents: 500_000, box5MedicareWagesCents: 8_000_000 }],
    };
    expect(calculateReturn(box5BelowBox3Plus7).warnings.map((w) => w.code)).toContain("W2_BOX_CONSISTENCY_REVIEW");

    const box6OverStatutory = { ...BASE_RETURN, w2s: [{ ...CLEAN_W2, box6MedicareWithheldCents: 300_000 }] };
    expect(calculateReturn(box6OverStatutory).warnings.map((w) => w.code)).toContain("W2_BOX_CONSISTENCY_REVIEW");

    const mixedUnits = {
      ...BASE_RETURN,
      w2s: [
        {
          ...CLEAN_W2,
          box1WagesCents: 85_000,
          box2FedWithheldCents: 12_000,
          box3SsWagesCents: 8_500_000,
          socialSecurityTaxWithheldCents: 527_000,
          box5MedicareWagesCents: 8_500_000,
          box6MedicareWithheldCents: 123_250,
        },
      ],
    };
    expect(calculateReturn(mixedUnits).warnings.map((w) => w.code)).toContain("W2_BOX_CONSISTENCY_REVIEW");

    const box3OverWageBase = {
      ...BASE_RETURN,
      w2s: [
        {
          ...CLEAN_W2,
          box1WagesCents: 20_000_000,
          box3SsWagesCents: 18_000_000,
          box5MedicareWagesCents: 20_000_000,
          box6MedicareWithheldCents: 290_000,
        },
      ],
    };
    expect(calculateReturn(box3OverWageBase).warnings.map((w) => w.code)).toContain("W2_BOX_CONSISTENCY_REVIEW");

    const box4Over62Pct = {
      ...BASE_RETURN,
      w2s: [
        {
          ...CLEAN_W2,
          box1WagesCents: 5_000_000,
          box3SsWagesCents: 5_000_000,
          socialSecurityTaxWithheldCents: 800_000,
          box5MedicareWagesCents: 5_000_000,
          box6MedicareWithheldCents: 72_500,
        },
      ],
    };
    expect(calculateReturn(box4Over62Pct).warnings.map((w) => w.code)).toContain("W2_BOX_CONSISTENCY_REVIEW");

    const box2WithZeroBox1 = {
      ...BASE_RETURN,
      w2s: [
        {
          ...CLEAN_W2,
          box1WagesCents: 0,
          box2FedWithheldCents: 500_000,
          box3SsWagesCents: 0,
          socialSecurityTaxWithheldCents: 0,
          box5MedicareWagesCents: 0,
          box6MedicareWithheldCents: 0,
        },
      ],
    };
    expect(calculateReturn(box2WithZeroBox1).warnings.map((w) => w.code)).toContain("W2_BOX_CONSISTENCY_REVIEW");

    const cleanRes = calculateReturn({ ...BASE_RETURN, w2s: [CLEAN_W2] });
    expect(cleanRes.warnings).toEqual([]);
    expect(filingReadiness({ ...BASE_RETURN, w2s: [CLEAN_W2] }, cleanRes).status).toBe("ready");
  });

  it("flags withholding above gross payment on 1099s, W-2G, capital lots, and W-2 Box 17 vs 16 as confirmable", () => {
    const swapped1099R = {
      ...BASE_RETURN,
      w2s: [CLEAN_W2],
      form1099Rs: [
        {
          id: "r1",
          payer: "Fidelity",
          box1GrossDistributionCents: 200_000,
          box2aTaxableAmountCents: 200_000,
          box4FedWithheldCents: 2_000_000,
          box7DistributionCode: "7",
        },
      ],
    };
    const r = calculateReturn(swapped1099R);
    expect(r.warnings.map((w) => w.code)).toContain("WITHHOLDING_EXCEEDS_GROSS_PAYMENT");
    expect(filingReadiness(swapped1099R, r).status).toBe("draft");
    expect(filingReadiness({ ...swapped1099R, reviewedWarnings: ["WITHHOLDING_EXCEEDS_GROSS_PAYMENT"] }, r).status).toBe("ready");

    const intWithBox3Covered = {
      ...BASE_RETURN,
      w2s: [CLEAN_W2],
      form1099Ints: [
        { id: "i1", payer: "Treasury", box1InterestCents: 10_000, box3UsTreasuryInterestCents: 90_000, box4FedWithheldCents: 24_000 },
      ],
    };
    expect(calculateReturn(intWithBox3Covered).warnings.map((w) => w.code)).not.toContain("WITHHOLDING_EXCEEDS_GROSS_PAYMENT");

    const intOverTotal = {
      ...BASE_RETURN,
      w2s: [CLEAN_W2],
      form1099Ints: [
        { id: "i1", payer: "Bank", box1InterestCents: 10_000, box3UsTreasuryInterestCents: 20_000, box4FedWithheldCents: 50_000 },
      ],
    };
    expect(calculateReturn(intOverTotal).warnings.map((w) => w.code)).toContain("WITHHOLDING_EXCEEDS_GROSS_PAYMENT");

    const w2Box17Over16 = {
      ...BASE_RETURN,
      state: "CA" as const,
      w2s: [{ ...CLEAN_W2, state: "CA", box16StateWagesCents: 500_000, box17StateWithheldCents: 800_000 }],
    };
    expect(calculateReturn(w2Box17Over16).warnings.map((w) => w.code)).toContain("WITHHOLDING_EXCEEDS_GROSS_PAYMENT");

    const ssaSkipped = {
      ...BASE_RETURN,
      w2s: [CLEAN_W2],
      ssa1099s: [{ box5NetBenefitsCents: 100_000, box6FederalTaxWithheldCents: 200_000 }],
    };
    expect(calculateReturn(ssaSkipped).warnings.map((w) => w.code)).not.toContain("WITHHOLDING_EXCEEDS_GROSS_PAYMENT");
  });

  it("flags Form 8606 Line 1 above the annual IRA limit as confirmable, never warning on priorBasisCents", () => {
    runProperty({
      name: "Form 8606 line 1 limit check",
      runs: 15,
      baseSeed: 0x0c09_0001,
      generate: (rng) => ({ taxYear: rng.pick(TAX_YEARS), age: rng.pick([35, 55]) }),
      check: ({ taxYear, age }) => {
        const capByYear: Record<number, number> = { 2022: 600_000, 2023: 650_000, 2024: 700_000, 2025: 700_000, 2026: 750_000 };
        const catchUpByYear: Record<number, number> = { 2022: 100_000, 2023: 100_000, 2024: 100_000, 2025: 100_000, 2026: 110_000 };
        const cap = capByYear[taxYear]! + (age >= 50 ? catchUpByYear[taxYear]! : 0);
        const over = {
          ...BASE_RETURN,
          taxYear,
          primaryAge: age,
          w2s: [CLEAN_W2],
          form8606: { nondeductibleBasisCents: cap + 100_000, priorBasisCents: 5_000_000 },
        };
        const atLimit = { ...over, form8606: { nondeductibleBasisCents: cap, priorBasisCents: 5_000_000 } };
        expect(calculateReturn(over).warnings.map((w) => w.code)).toContain("FORM_8606_LINE1_EXCEEDS_IRA_LIMIT");
        expect(calculateReturn(atLimit).warnings.map((w) => w.code)).not.toContain("FORM_8606_LINE1_EXCEEDS_IRA_LIMIT");
      },
    });
  });

  it("flags W-2 Box 12 retirement deferral with unchecked Box 13 only when traditional IRA deduction is claimed", () => {
    const baseW2 = {
      ...CLEAN_W2,
      box1WagesCents: 9_500_000,
      box3SsWagesCents: 11_500_000,
      socialSecurityTaxWithheldCents: 713_000,
      box5MedicareWagesCents: 11_500_000,
      box6MedicareWithheldCents: 166_750,
      box12: [{ code: "D", amountCents: 2_000_000 }],
      box13: { retirementPlan: false },
    };
    const withTradIra = { ...BASE_RETURN, w2s: [baseW2], iraDeduction: { primary: { traditionalContributionCents: 700_000 } } };
    const r = calculateReturn(withTradIra);
    expect(r.warnings.map((w) => w.code)).toContain("W2_DEFERRAL_WITHOUT_RETIREMENT_PLAN_BOX");
    expect(filingReadiness(withTradIra, r).status).toBe("draft");
    expect(filingReadiness({ ...withTradIra, reviewedWarnings: ["W2_DEFERRAL_WITHOUT_RETIREMENT_PLAN_BOX"] }, r).status).toBe("ready");

    const noIra = { ...BASE_RETURN, w2s: [baseW2] };
    expect(calculateReturn(noIra).warnings.map((w) => w.code)).not.toContain("W2_DEFERRAL_WITHOUT_RETIREMENT_PLAN_BOX");
    expect(filingReadiness(noIra, calculateReturn(noIra)).status).toBe("ready");

    const codeG457 = { ...withTradIra, w2s: [{ ...baseW2, box12: [{ code: "G", amountCents: 2_000_000 }] }] };
    expect(calculateReturn(codeG457).warnings.map((w) => w.code)).not.toContain("W2_DEFERRAL_WITHOUT_RETIREMENT_PLAN_BOX");
  });

  it("emits non-blocking advisory when state is none and W-2 or 1099 has state withholding", () => {
    const fedOnlyWithCaWh = {
      ...BASE_RETURN,
      state: "none" as const,
      w2s: [{ ...CLEAN_W2, state: "CA", box16StateWagesCents: 8_000_000, box17StateWithheldCents: 600_000 }],
    };
    const r = calculateReturn(fedOnlyWithCaWh);
    expect(r.warnings.map((w) => w.code)).toContain("STATE_WITHHOLDING_ON_FEDERAL_ONLY_RETURN");
    expect(filingReadiness(fedOnlyWithCaWh, r).status).toBe("ready");

    const withCaState = { ...fedOnlyWithCaWh, state: "CA" as const };
    expect(calculateReturn(withCaState).warnings.map((w) => w.code)).not.toContain("STATE_WITHHOLDING_ON_FEDERAL_ONLY_RETURN");
  });
});
