import { describe, expect, it } from "vitest";
import type { TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const YEARS: readonly TaxYear[] = [2024, 2025, 2026];

function w2(id: string, owner: "primary" | "spouse", wagesCents: number) {
  return {
    id,
    owner,
    employer: "Acme Corp",
    box1WagesCents: wagesCents,
    box2FedWithheldCents: 0,
    box3SsWagesCents: 0,
    box16StateWagesCents: wagesCents,
    box17StateWithheldCents: 0,
    state: "NC",
  };
}

describe("property: MFJ spousal IRA compensation cap (IRC 219(c)(1))", () => {
  it("caps equal-pay primary at own $5,000.00 compensation and allows $7,000 only when primary earns strictly less", () => {
    const equalPay = calculateReturn({
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "cents",
      state: "none",
      w2s: [w2("w1", "primary", 500_000), w2("w2", "spouse", 500_000)],
      iraDeduction: { primary: { traditionalContributionCents: 700_000 }, spouse: { traditionalContributionCents: 0 } },
    });
    expect(equalPay.invariants).toEqual([]);
    const equalIra = equalPay.federal.individualBreaks?.iraDeduction;
    expect(equalIra === undefined).toBe(false);
    expect(equalIra!.deductionCents).toBe(500_000);
    expect(equalIra!.excessContributionCents).toBe(200_000);

    const lowerPay = calculateReturn({
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "cents",
      state: "none",
      w2s: [w2("w1", "primary", 499_999), w2("w2", "spouse", 500_000)],
      iraDeduction: { primary: { traditionalContributionCents: 700_000 }, spouse: { traditionalContributionCents: 0 } },
    });
    expect(lowerPay.invariants).toEqual([]);
    const lowerIra = lowerPay.federal.individualBreaks?.iraDeduction;
    expect(lowerIra === undefined).toBe(false);
    expect(lowerIra!.deductionCents).toBe(700_000);
    expect(lowerIra!.excessContributionCents).toBe(0);
  });

  it("matches independent statutory fixtures for unequal spousal compensation", () => {
    const fixture = (primaryComp: number, spouseComp: number, primaryContrib: number, spouseContrib: number) =>
      calculateReturn({
        taxYear: 2025,
        filingStatus: "mfj",
        roundingMode: "cents",
        state: "none",
        w2s: [w2("w1", "primary", primaryComp), w2("w2", "spouse", spouseComp)],
        iraDeduction: {
          primary: { traditionalContributionCents: primaryContrib },
          spouse: { traditionalContributionCents: spouseContrib },
        },
      });
    const cases: Array<[number, number, number, number, number]> = [
      [500_000, 400_000, 700_000, 0, 500_000],
      [400_000, 500_000, 700_000, 0, 700_000],
      [500_000, 500_000, 700_000, 0, 500_000],
    ];
    for (const [pc, sc, pContrib, sContrib, expected] of cases) {
      const res = fixture(pc, sc, pContrib, sContrib);
      expect(res.invariants).toEqual([]);
      expect(res.federal.individualBreaks!.iraDeduction!.deductionCents).toBe(expected);
    }
  });

  it("is owner-swap symmetric and bounded by combined compensation", () => {
    runProperty({
      name: "mfj-spousal-ira-symmetry-and-bound",
      runs: 100,
      baseSeed: 0x219c_0001,
      generate: (rng) => ({
        taxYear: rng.pick(YEARS),
        primaryComp: rng.int(0, 12_000) * 100,
        spouseComp: rng.int(0, 12_000) * 100,
        primaryContrib: rng.int(0, 9_000) * 100,
        spouseContrib: rng.int(0, 9_000) * 100,
        primaryAge50: rng.bool(),
        spouseAge50: rng.bool(),
      }),
      check: (c) => {
        const build = (pc: number, sc: number, pContrib: number, sContrib: number, pAge50: boolean, sAge50: boolean) =>
          calculateReturn({
            taxYear: c.taxYear,
            filingStatus: "mfj",
            roundingMode: "cents",
            state: "none",
            w2s: [w2("w1", "primary", pc), w2("w2", "spouse", sc)],
            iraDeduction: {
              primary: { traditionalContributionCents: pContrib, age50OrOlder: pAge50 },
              spouse: { traditionalContributionCents: sContrib, age50OrOlder: sAge50 },
            },
          });
        const base = build(c.primaryComp, c.spouseComp, c.primaryContrib, c.spouseContrib, c.primaryAge50, c.spouseAge50);
        const swapped = build(c.spouseComp, c.primaryComp, c.spouseContrib, c.primaryContrib, c.spouseAge50, c.primaryAge50);
        const ira = base.federal.individualBreaks!.iraDeduction!;
        const swappedIra = swapped.federal.individualBreaks!.iraDeduction!;
        expect(base.invariants).toEqual([]);
        expect(swapped.invariants).toEqual([]);
        expect(ira.deductionCents).toBeLessThanOrEqual(ira.combinedCompensationCents);
        expect(ira.deductionCents).toBe(ira.primary.deductionCents + ira.spouse!.deductionCents);
        expect(swappedIra.deductionCents).toBe(ira.deductionCents);
      },
    });
  });
});

describe("property: QSS IRA deduction uses MFJ phaseout and excludes spouse IRA", () => {
  it("disallows workplace-covered QSS IRA above the MFJ phaseout and excludes spouse IRA entries", () => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "mfj",
      qualifyingSurvivingSpouse: true,
      roundingMode: "cents",
      state: "none",
      w2s: [w2("w1", "primary", 15_000_000)],
      iraDeduction: {
        primary: { traditionalContributionCents: 700_000, coveredByWorkplacePlan: true },
        spouse: { traditionalContributionCents: 700_000, coveredByWorkplacePlan: false },
      },
    });
    expect(result.invariants).toEqual([]);
    const ira = result.federal.individualBreaks?.iraDeduction;
    expect(ira === undefined).toBe(false);
    expect(ira!.deductionCents).toBe(0);
    expect(ira!.spouse).toBeUndefined();
    expect(result.warnings.some((w) => w.code === "IRA_SPOUSE_IGNORED_NON_JOINT")).toBe(true);
  });

  it("uses the MFJ $126k-$146k covered phaseout for QSS and never allows spousal IRA", () => {
    const qssAt = (wagesCents: number) =>
      calculateReturn({
        taxYear: 2025,
        filingStatus: "mfj",
        qualifyingSurvivingSpouse: true,
        roundingMode: "cents",
        state: "none",
        w2s: [w2("w1", "primary", wagesCents), w2("w2", "spouse", 5_000_000)],
        iraDeduction: {
          primary: { traditionalContributionCents: 700_000, coveredByWorkplacePlan: true },
          spouse: { traditionalContributionCents: 700_000, coveredByWorkplacePlan: true },
        },
      });
    const at100k = qssAt(10_000_000);
    expect(at100k.invariants).toEqual([]);
    const ira100 = at100k.federal.individualBreaks!.iraDeduction!;
    expect(ira100.deductionCents).toBe(700_000);
    expect(ira100.spouse).toBeUndefined();
    const at136k = qssAt(13_600_000);
    expect(at136k.invariants).toEqual([]);
    const ira136 = at136k.federal.individualBreaks!.iraDeduction!;
    expect(ira136.deductionCents).toBe(350_000);
    expect(ira136.spouse).toBeUndefined();
    const spouseCoveredIgnored = calculateReturn({
      taxYear: 2025,
      filingStatus: "mfj",
      qualifyingSurvivingSpouse: true,
      roundingMode: "cents",
      state: "none",
      w2s: [w2("w1", "primary", 24_000_000)],
      iraDeduction: {
        primary: { traditionalContributionCents: 700_000, coveredByWorkplacePlan: false },
        spouseCoveredByWorkplacePlan: true,
      },
    });
    expect(spouseCoveredIgnored.invariants).toEqual([]);
    expect(spouseCoveredIgnored.federal.individualBreaks!.iraDeduction!.deductionCents).toBe(700_000);
    expect(spouseCoveredIgnored.federal.individualBreaks!.iraDeduction!.spouse).toBeUndefined();
  });
});

describe("property: Solo 401(k) contributions establish IRA workplace coverage", () => {
  it("marks a $150,000-profit single filer covered from a $5,000 Solo 401(k) employee deferral and phases out the IRA deduction", () => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      primaryAge: 40,
      roundingMode: "cents",
      state: "none",
      scheduleCNetProfitCents: 15_000_000,
      seRetirement: { planType: "solo_401k", owner: "primary", employeeDeferralCents: 500_000, employerContributionCents: 0 },
      iraDeduction: { primary: { traditionalContributionCents: 700_000 } },
    });
    expect(result.invariants).toEqual([]);
    const ira = result.federal.individualBreaks!.iraDeduction!;
    expect(ira.primary.coveredByWorkplacePlan).toBe(true);
    expect(ira.deductionCents).toBe(0);
  });
});

describe("property: SE retirement deduction subtracted from IRA compensation (IRC 401(c)(2))", () => {
  it("subtracts Solo 401(k) deferral from SE IRA compensation cap so AGI never goes negative", () => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      scheduleCNetProfitCents: 1_000_000,
      seRetirement: { planType: "solo_401k", owner: "primary", employeeDeferralCents: 800_000, employerContributionCents: 0 },
      iraDeduction: { primary: { traditionalContributionCents: 700_000 } },
    });
    expect(result.invariants).toEqual([]);
    const ira = result.federal.individualBreaks?.iraDeduction;
    expect(ira === undefined).toBe(false);
    expect(ira!.primary.compensationCapCents).toBe(129_352);
    expect(ira!.deductionCents).toBe(129_352);
    expect(ira!.excessContributionCents).toBe(570_648);
    expect(result.federal.agiCents).toBe(0);

    const withHomeOffice = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      scheduleCNetProfitCents: 1_150_000,
      homeOffice: { squareFeet: 300 },
      seRetirement: { planType: "solo_401k", owner: "primary", employeeDeferralCents: 800_000, employerContributionCents: 0 },
      iraDeduction: { primary: { traditionalContributionCents: 700_000 } },
    });
    expect(withHomeOffice.invariants).toEqual([]);
    expect(withHomeOffice.federal.individualBreaks?.iraDeduction?.deductionCents).toBe(129_352);
    expect(withHomeOffice.federal.agiCents).toBe(0);
  });

  it("caps IRA SE compensation by net profit minus half SE tax minus SE retirement deduction", () => {
    runProperty({
      name: "se-retirement-reduces-ira-compensation",
      runs: 50,
      baseSeed: 0x401c_0003,
      generate: (rng) => ({
        taxYear: rng.pick(YEARS),
        profitCents: rng.int(5_000, 40_000) * 100,
        deferralCents: rng.int(1_000, 20_000) * 100,
        iraContribCents: rng.int(1_000, 7_000) * 100,
      }),
      check: (c) => {
        const result = calculateReturn({
          taxYear: c.taxYear,
          filingStatus: "single",
          roundingMode: "cents",
          state: "none",
          scheduleCNetProfitCents: c.profitCents,
          seRetirement: { planType: "solo_401k", owner: "primary", employeeDeferralCents: c.deferralCents, employerContributionCents: 0 },
          iraDeduction: { primary: { traditionalContributionCents: c.iraContribCents } },
        });
        expect(result.invariants).toEqual([]);
        const ira = result.federal.individualBreaks!.iraDeduction!;
        expect(ira.primary.compensationCapCents).toBeGreaterThanOrEqual(0);
        expect(ira.primary.compensationCapCents).toBeLessThanOrEqual(c.profitCents);
        expect(ira.deductionCents).toBeLessThanOrEqual(ira.primary.compensationCapCents);
        expect(result.federal.agiCents).toBeGreaterThanOrEqual(0);
        const withoutDeferral = calculateReturn({
          taxYear: c.taxYear,
          filingStatus: "single",
          roundingMode: "cents",
          state: "none",
          scheduleCNetProfitCents: c.profitCents,
          seRetirement: { planType: "solo_401k", owner: "primary", employeeDeferralCents: 0, employerContributionCents: 0 },
          iraDeduction: { primary: { traditionalContributionCents: c.iraContribCents } },
        });
        expect(withoutDeferral.invariants).toEqual([]);
        expect(withoutDeferral.federal.individualBreaks!.iraDeduction!.primary.compensationCapCents).toBeGreaterThanOrEqual(
          ira.primary.compensationCapCents,
        );
      },
    });
  });
});
