import { describe, expect, it } from "vitest";
import { retirementLines } from "../../src/export/federal/f1040-fields.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import type { TaxYear } from "../../src/tax/core/tax-year.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runBox7Form5329PropertyTests } from "../helpers/box7-multi-code-property.js";
import { runForm5329DateGatePropertyTests } from "../helpers/form-5329-date-gate-property.js";
import { runProperty } from "../helpers/property-harness.js";

const TAX_YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];

function baseInput(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "cents",
    state: "none",
    primaryAge: 40,
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 90_000_00, box2FedWithheldCents: 12_000_00 }],
    ...overrides,
  };
}

describe("Form 5329 Part I IRC §72(t) exceptions and Part IX missed RMD engine", () => {
  it("computes IRC §72(t) exceptions accurately across plan types and caps", () => {
    const ruleOf55 = calculateReturn(
      baseInput({
        primaryAge: 56,
        form1099Rs: [
          {
            id: "r1",
            payer: "401k",
            box1GrossDistributionCents: 20_000_00,
            box2aTaxableAmountCents: 20_000_00,
            box7DistributionCode: "1",
            iraSepSimple: false,
            earlyDistributionExceptionCode: "01",
          },
        ],
      }),
    );
    expect(ruleOf55.invariants).toEqual([]);
    expect(ruleOf55.federal.earlyDistributionPenaltyCents).toBe(0);
    expect(ruleOf55.federal.form5329?.primary.partOne.line2ExceptionCode).toBe("01");
    expect(ruleOf55.federal.form5329?.primary.partOne.line2ExcludedAmountCents).toBe(20_000_00);

    const publicSafety = calculateReturn(
      baseInput({
        primaryAge: 49,
        form1099Rs: [
          {
            id: "r2",
            payer: "Police Pension",
            box1GrossDistributionCents: 15_000_00,
            box2aTaxableAmountCents: 15_000_00,
            box7DistributionCode: "1",
            iraSepSimple: false,
            earlyDistributionExceptionCode: "01",
            isPublicSafetyEmployee: true,
            publicSafetyYearsOfService: 25,
          },
        ],
      }),
    );
    expect(publicSafety.invariants).toEqual([]);
    expect(publicSafety.federal.earlyDistributionPenaltyCents).toBe(0);
    expect(publicSafety.federal.form5329?.primary.partOne.line2ExcludedAmountCents).toBe(15_000_00);

    const iraRuleOf55 = calculateReturn(
      baseInput({
        primaryAge: 56,
        form1099Rs: [
          {
            id: "r3",
            payer: "IRA",
            box1GrossDistributionCents: 10_000_00,
            box2aTaxableAmountCents: 10_000_00,
            box7DistributionCode: "1",
            iraSepSimple: true,
            earlyDistributionExceptionCode: "01",
          },
        ],
      }),
    );
    expect(iraRuleOf55.invariants).toEqual([]);
    expect(iraRuleOf55.federal.earlyDistributionPenaltyCents).toBe(1_000_00);
    expect(iraRuleOf55.warnings.some((w) => w.code === "FORM_5329_CODE_01_EMPLOYER_PLAN_ONLY")).toBe(true);

    for (const code of ["02", "06", "11", "20", "21"] as const) {
      const ira = code === "02" || code === "11" || code === "20" || code === "21";
      const res = calculateReturn(
        baseInput({
          form1099Rs: [
            {
              id: `r-${code}`,
              payer: `Plan-${code}`,
              box1GrossDistributionCents: 12_000_00,
              box2aTaxableAmountCents: 12_000_00,
              box7DistributionCode: "1",
              iraSepSimple: ira,
              earlyDistributionExceptionCode: code,
            },
          ],
        }),
      );
      expect(res.invariants).toEqual([]);
      expect(res.federal.earlyDistributionPenaltyCents).toBe(0);
      expect(res.federal.form5329?.primary.partOne.line2ExceptionCode).toBe(code);
    }

    const homebuyer = calculateReturn(
      baseInput({
        form1099Rs: [
          {
            id: "r-home",
            payer: "Vanguard IRA",
            box1GrossDistributionCents: 12_000_00,
            box2aTaxableAmountCents: 12_000_00,
            box7DistributionCode: "1",
            iraSepSimple: true,
            earlyDistributionExceptionCode: "09",
            priorHomebuyerExclusionUsedCents: 3_000_00,
          },
        ],
      }),
    );
    expect(homebuyer.invariants).toEqual([]);
    expect(homebuyer.federal.form5329?.primary.partOne.line2ExcludedAmountCents).toBe(7_000_00);
    expect(homebuyer.federal.form5329?.primary.partOne.line3SubjectToTaxCents).toBe(5_000_00);
    expect(homebuyer.federal.earlyDistributionPenaltyCents).toBe(500_00);

    const birth = calculateReturn(
      baseInput({
        form1099Rs: [
          {
            id: "r-birth",
            payer: "IRA",
            box1GrossDistributionCents: 12_000_00,
            box2aTaxableAmountCents: 12_000_00,
            box7DistributionCode: "1",
            iraSepSimple: true,
            earlyDistributionExceptionCode: "19",
            birthOrAdoptionChildCount: 2,
          },
        ],
      }),
    );
    expect(birth.invariants).toEqual([]);
    expect(birth.federal.form5329?.primary.partOne.line2ExcludedAmountCents).toBe(10_000_00);
    expect(birth.federal.earlyDistributionPenaltyCents).toBe(200_00);
  });

  it("applies domestic abuse, emergency personal expense, and qualified LTC caps and years", () => {
    const domestic2023 = calculateReturn(
      baseInput({
        taxYear: 2023,
        form1099Rs: [
          {
            id: "r-da23",
            payer: "IRA",
            box1GrossDistributionCents: 12_000_00,
            box2aTaxableAmountCents: 12_000_00,
            box7DistributionCode: "1",
            iraSepSimple: true,
            earlyDistributionExceptionCode: "22",
          },
        ],
      }),
    );
    expect(domestic2023.federal.form5329?.primary.partOne.line2ExcludedAmountCents).toBe(0);
    expect(domestic2023.federal.earlyDistributionPenaltyCents).toBe(1_200_00);
    expect(domestic2023.warnings.some((w) => w.code === "FORM_5329_CODE_22_YEAR_INELIGIBLE")).toBe(true);

    const domestic2025 = calculateReturn(
      baseInput({
        taxYear: 2025,
        form1099Rs: [
          {
            id: "r-da25",
            payer: "IRA",
            box1GrossDistributionCents: 15_000_00,
            box2aTaxableAmountCents: 15_000_00,
            box7DistributionCode: "1",
            iraSepSimple: true,
            earlyDistributionExceptionCode: "22",
            vestedPlanBalanceCents: 15_000_00,
          },
        ],
      }),
    );
    expect(domestic2025.federal.form5329?.primary.partOne.line2ExcludedAmountCents).toBe(7_500_00);
    expect(domestic2025.federal.earlyDistributionPenaltyCents).toBe(750_00);

    const domestic2026 = calculateReturn(
      baseInput({
        taxYear: 2026,
        form1099Rs: [
          {
            id: "r-da26",
            payer: "IRA",
            box1GrossDistributionCents: 15_000_00,
            box2aTaxableAmountCents: 15_000_00,
            box7DistributionCode: "1",
            iraSepSimple: true,
            earlyDistributionExceptionCode: "22",
          },
        ],
      }),
    );
    expect(domestic2026.federal.form5329?.primary.partOne.line2ExcludedAmountCents).toBe(10_500_00);
    expect(domestic2026.federal.earlyDistributionPenaltyCents).toBe(450_00);

    const emergency2023 = calculateReturn(
      baseInput({
        taxYear: 2023,
        form1099Rs: [
          {
            id: "r-em23",
            payer: "IRA",
            box1GrossDistributionCents: 2_000_00,
            box2aTaxableAmountCents: 2_000_00,
            box7DistributionCode: "1",
            iraSepSimple: true,
            earlyDistributionExceptionCode: "23",
          },
        ],
      }),
    );
    expect(emergency2023.federal.form5329?.primary.partOne.line2ExcludedAmountCents).toBe(0);
    expect(emergency2023.federal.earlyDistributionPenaltyCents).toBe(200_00);
    expect(emergency2023.warnings.some((w) => w.code === "FORM_5329_CODE_23_YEAR_INELIGIBLE")).toBe(true);

    const emergency2024 = calculateReturn(
      baseInput({
        taxYear: 2024,
        form1099Rs: [
          {
            id: "r-em24",
            payer: "IRA",
            box1GrossDistributionCents: 2_000_00,
            box2aTaxableAmountCents: 2_000_00,
            box7DistributionCode: "1",
            iraSepSimple: true,
            earlyDistributionExceptionCode: "23",
          },
        ],
      }),
    );
    expect(emergency2024.federal.form5329?.primary.partOne.line2ExcludedAmountCents).toBe(1_000_00);
    expect(emergency2024.federal.earlyDistributionPenaltyCents).toBe(100_00);

    const emergencyVested = calculateReturn(
      baseInput({
        taxYear: 2025,
        form1099Rs: [
          {
            id: "r-em-v",
            payer: "401k",
            box1GrossDistributionCents: 1_000_00,
            box2aTaxableAmountCents: 1_000_00,
            box7DistributionCode: "1",
            iraSepSimple: false,
            earlyDistributionExceptionCode: "23",
            vestedPlanBalanceCents: 1_500_00,
          },
        ],
      }),
    );
    expect(emergencyVested.federal.form5329?.primary.partOne.line2ExcludedAmountCents).toBe(500_00);
    expect(emergencyVested.federal.earlyDistributionPenaltyCents).toBe(50_00);

    const emergencyTwice = calculateReturn(
      baseInput({
        taxYear: 2025,
        form1099Rs: [
          {
            id: "r-em-1",
            payer: "IRA A",
            box1GrossDistributionCents: 400_00,
            box2aTaxableAmountCents: 400_00,
            box7DistributionCode: "1",
            iraSepSimple: true,
            earlyDistributionExceptionCode: "23",
          },
          {
            id: "r-em-2",
            payer: "IRA B",
            box1GrossDistributionCents: 600_00,
            box2aTaxableAmountCents: 600_00,
            box7DistributionCode: "1",
            iraSepSimple: true,
            earlyDistributionExceptionCode: "23",
          },
        ],
      }),
    );
    expect(emergencyTwice.federal.form5329?.primary.partOne.line2ExcludedAmountCents).toBe(400_00);
    expect(emergencyTwice.federal.earlyDistributionPenaltyCents).toBe(60_00);
    expect(emergencyTwice.warnings.some((w) => w.code === "FORM_5329_CODE_23_ONE_PER_YEAR")).toBe(true);

    const ltc2025 = calculateReturn(
      baseInput({
        taxYear: 2025,
        form1099Rs: [
          {
            id: "r-ltc25",
            payer: "401k",
            box1GrossDistributionCents: 3_000_00,
            box2aTaxableAmountCents: 3_000_00,
            box7DistributionCode: "1",
            iraSepSimple: false,
            earlyDistributionExceptionCode: "24",
            distributionDate: "2025-12-30",
            vestedPlanBalanceCents: 20_000_00,
          },
        ],
      }),
    );
    expect(ltc2025.federal.form5329?.primary.partOne.line2ExcludedAmountCents).toBe(2_000_00);
    expect(ltc2025.federal.earlyDistributionPenaltyCents).toBe(100_00);

    const ltc2026 = calculateReturn(
      baseInput({
        taxYear: 2026,
        form1099Rs: [
          {
            id: "r-ltc26",
            payer: "401k",
            box1GrossDistributionCents: 3_000_00,
            box2aTaxableAmountCents: 3_000_00,
            box7DistributionCode: "1",
            iraSepSimple: false,
            earlyDistributionExceptionCode: "24",
            vestedPlanBalanceCents: 100_000_00,
          },
        ],
      }),
    );
    expect(ltc2026.federal.form5329?.primary.partOne.line2ExcludedAmountCents).toBe(2_600_00);
    expect(ltc2026.federal.earlyDistributionPenaltyCents).toBe(40_00);

    const ltcIra = calculateReturn(
      baseInput({
        taxYear: 2026,
        form1099Rs: [
          {
            id: "r-ltc-ira",
            payer: "IRA",
            box1GrossDistributionCents: 3_000_00,
            box2aTaxableAmountCents: 3_000_00,
            box7DistributionCode: "1",
            iraSepSimple: true,
            earlyDistributionExceptionCode: "24",
          },
        ],
      }),
    );
    expect(ltcIra.federal.form5329?.primary.partOne.line2ExcludedAmountCents).toBe(0);
    expect(ltcIra.federal.earlyDistributionPenaltyCents).toBe(300_00);
    expect(ltcIra.warnings.some((w) => w.code === "FORM_5329_CODE_24_EMPLOYER_PLAN_ONLY")).toBe(true);
  });

  it("handles qualified disaster distributions with default 3-year spread, elect-out, and Form 5329 exclusion", () => {
    const spread = calculateReturn(
      baseInput({
        form1099Rs: [
          {
            id: "r-dis",
            payer: "Fidelity IRA",
            box1GrossDistributionCents: 24_000_00,
            box2aTaxableAmountCents: 24_000_00,
            box7DistributionCode: "1",
            iraSepSimple: true,
            qualifiedDisasterRecoveryDistribution: true,
          },
        ],
      }),
    );
    expect(spread.invariants).toEqual([]);
    expect(spread.federal.form5329?.primary.partOne.line1EarlyDistributionsCents).toBe(2_000_00);
    expect(spread.federal.form5329?.primary.partOne.line2ExcludedAmountCents).toBe(0);
    expect(spread.federal.earlyDistributionPenaltyCents).toBe(200_00);
    expect(spread.federal.form5329?.totalDisasterDeferredIncomeCents).toBe(14_666_67);
    expect(spread.federal.taxableIraAndPensionCents).toBe(9_333_33);
    expect(spread.federal.agiCents).toBe(90_000_00 + 9_333_33);
    expect(spread.warnings.some((w) => w.code === "FORM_5329_DISASTER_FORM_8915F")).toBe(true);

    const electOut = calculateReturn(
      baseInput({
        form1099Rs: [
          {
            id: "r-dis-out",
            payer: "Fidelity IRA",
            box1GrossDistributionCents: 24_000_00,
            box2aTaxableAmountCents: 24_000_00,
            box7DistributionCode: "1",
            iraSepSimple: true,
            qualifiedDisasterRecoveryDistribution: true,
            electOutOfThreeYearDisasterSpread: true,
          },
        ],
      }),
    );
    expect(electOut.federal.form5329?.totalDisasterDeferredIncomeCents).toBe(0);
    expect(electOut.federal.taxableIraAndPensionCents).toBe(24_000_00);
    expect(electOut.federal.earlyDistributionPenaltyCents).toBe(200_00);

    const employerSpread = calculateReturn(
      baseInput({
        form1099Rs: [
          {
            id: "r-dis-401k",
            payer: "Employer 401k",
            box1GrossDistributionCents: 21_000_00,
            box2aTaxableAmountCents: 21_000_00,
            box7DistributionCode: "1",
            iraSepSimple: false,
            qualifiedDisasterRecoveryDistribution: true,
          },
        ],
      }),
    );
    expect(employerSpread.federal.earlyDistributionPenaltyCents).toBe(0);
    expect(employerSpread.federal.taxableIraAndPensionCents).toBe(7_000_00);
    expect(employerSpread.federal.form5329?.primary.hasActivity).toBe(false);
    const employerLines = retirementLines(
      TaxReturnInputSchema.parse(
        baseInput({
          form1099Rs: [
            {
              id: "r-dis-401k",
              payer: "Employer 401k",
              box1GrossDistributionCents: 21_000_00,
              box2aTaxableAmountCents: 21_000_00,
              box7DistributionCode: "1",
              iraSepSimple: false,
              qualifiedDisasterRecoveryDistribution: true,
            },
          ],
        }),
      ),
      employerSpread.federal,
    );
    expect(employerLines.pensionTaxableCents).toBe(7_000_00);
    expect(employerLines.iraTaxableCents).toBe(0);

    const priorCapUsed = calculateReturn(
      baseInput({
        form1099Rs: [
          {
            id: "r-dis-prior",
            payer: "Fidelity IRA",
            box1GrossDistributionCents: 10_000_00,
            box2aTaxableAmountCents: 10_000_00,
            box7DistributionCode: "1",
            iraSepSimple: true,
            qualifiedDisasterRecoveryDistribution: true,
            priorDisasterExclusionUsedCents: 20_000_00,
          },
        ],
      }),
    );
    expect(priorCapUsed.federal.earlyDistributionPenaltyCents).toBe(800_00);
  });

  it("unifies mixed disaster elect-out flags per owner and keeps MFJ spouse elections independent", () => {
    const dis = (id: string, owner: "primary" | "spouse", cents: number, code: string, ira: boolean, electOut: boolean) => ({
      id,
      owner,
      payer: id,
      box1GrossDistributionCents: cents,
      box2aTaxableAmountCents: cents,
      box7DistributionCode: code,
      iraSepSimple: ira,
      qualifiedDisasterRecoveryDistribution: true,
      electOutOfThreeYearDisasterSpread: electOut,
    });
    const mfj = calculateReturn(
      baseInput({
        filingStatus: "mfj",
        spouseAge: 42,
        form1099Rs: [
          dis("r-p-401k", "primary", 12_000_00, "1", false, true),
          dis("r-p-roth", "primary", 9_000_00, "J", true, false),
          dis("r-s-ira", "spouse", 9_000_00, "1", true, false),
        ],
      }),
    );
    expect(mfj.invariants).toEqual([]);
    expect(mfj.federal.form5329?.primary.partOne.disasterDeferredIncomeCents).toBe(0);
    expect(mfj.federal.form5329?.primary.partOne.disasterDeferredIraIncomeCents).toBe(0);
    expect(mfj.federal.form5329?.spouse?.partOne.disasterDeferredIncomeCents).toBe(6_000_00);
    expect(mfj.federal.form5329?.spouse?.partOne.disasterDeferredIraIncomeCents).toBe(6_000_00);
    expect(mfj.warnings.filter((w) => w.code === "FORM_5329_DISASTER_MIXED_ELECT_OUT")).toHaveLength(1);
    expect(mfj.federal.taxableIraAndPensionCents).toBe(24_000_00);
  });

  it("uses exception code 99 when multiple codes apply, preserves legacy boolean, and separates MFJ owners", () => {
    const multi = calculateReturn(
      baseInput({
        filingStatus: "mfj",
        spouseAge: 42,
        form1099Rs: [
          {
            id: "r-m1",
            owner: "primary",
            payer: "IRA A",
            box1GrossDistributionCents: 5_000_00,
            box2aTaxableAmountCents: 5_000_00,
            box7DistributionCode: "1",
            iraSepSimple: true,
            earlyDistributionExceptionCode: "09",
          },
          {
            id: "r-m2",
            owner: "primary",
            payer: "IRA B",
            box1GrossDistributionCents: 3_000_00,
            box2aTaxableAmountCents: 3_000_00,
            box7DistributionCode: "1",
            iraSepSimple: true,
            earlyDistributionExceptionCode: "19",
          },
          {
            id: "r-m3",
            owner: "spouse",
            payer: "Spouse IRA",
            box1GrossDistributionCents: 4_000_00,
            box2aTaxableAmountCents: 4_000_00,
            box7DistributionCode: "1",
            iraSepSimple: true,
            earlyDistributionException: true,
          },
        ],
      }),
    );
    expect(multi.invariants).toEqual([]);
    expect(multi.federal.form5329?.primary.partOne.line2ExceptionCode).toBe("99");
    expect(multi.federal.form5329?.primary.partOne.hasUncodedException).toBe(false);
    expect(multi.federal.form5329?.spouse?.partOne.hasUncodedException).toBe(true);
    expect(multi.federal.form5329?.spouse?.partOne.line2ExceptionCode).toBeUndefined();
    expect(multi.federal.earlyDistributionPenaltyCents).toBe(0);
  });

  it("matches independent integer-cent oracle across randomized domestic abuse, emergency, and LTC caps", () => {
    const DOMESTIC: Record<TaxYear, number> = { 2022: 0, 2023: 0, 2024: 10_000_00, 2025: 10_300_00, 2026: 10_500_00 };
    const LTC: Record<TaxYear, number> = { 2022: 0, 2023: 0, 2024: 0, 2025: 2_500_00, 2026: 2_600_00 };
    runProperty({
      name: "form-5329-caps-independent-oracle",
      runs: 120,
      baseSeed: 53290,
      generate: (rng) => ({
        taxYear: TAX_YEARS[rng.int(0, TAX_YEARS.length - 1)]!,
        code: (["22", "23", "24"] as const)[rng.int(0, 2)]!,
        grossCents: rng.int(500, 20_000) * 100,
        vestedCents: rng.int(0, 50_000) * 100,
        premiumsCents: rng.int(0, 5_000) * 100,
      }),
      check: ({ taxYear, code, grossCents, vestedCents, premiumsCents }) => {
        const isIra = code === "24";
        const input = TaxReturnInputSchema.parse(
          baseInput({
            taxYear,
            form1099Rs: [
              {
                id: "r-cap-oracle",
                payer: "Cap Oracle",
                box1GrossDistributionCents: grossCents,
                box2aTaxableAmountCents: grossCents,
                box7DistributionCode: "1",
                iraSepSimple: isIra,
                earlyDistributionExceptionCode: code,
                vestedPlanBalanceCents: vestedCents,
                longTermCarePremiumsPaidCents: premiumsCents,
              },
            ],
          }),
        );
        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);
        let cap = 0;
        if (code === "22") cap = Math.min(DOMESTIC[taxYear], Math.floor(vestedCents / 2));
        if (code === "23" && taxYear >= 2024 && !isIra) cap = Math.min(1_000_00, Math.max(0, vestedCents - 1_000_00));
        if (code === "24" && (taxYear === 2025 || taxYear === 2026) && !isIra)
          cap = Math.min(LTC[taxYear], Math.floor(vestedCents / 10), premiumsCents);
        const expectedExcluded = Math.min(grossCents, Math.max(0, cap));
        const expectedTax = Math.floor((grossCents - expectedExcluded) / 10);
        expect(result.federal.form5329?.primary.partOne.line2ExcludedAmountCents).toBe(expectedExcluded);
        expect(result.federal.earlyDistributionPenaltyCents).toBe(expectedTax);
      },
    });
  });

  it("property: exempts Box 7 codes N, R, 8, P and two-character pairs from Form 5329 Part I penalties", () => {
    runBox7Form5329PropertyTests();
  });
  it("property: enforces SECURE 2.0 post-Dec 29 effective-date gates across 2022-2026", () => {
    runForm5329DateGatePropertyTests();
  });
});
