import { describe, expect, it } from "vitest";
import { FORM_1040_FIELDS, mapForm1040Fields } from "../../src/export/federal/f1040-fields.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import { individualBreaksParamsFor } from "../../src/tax/core/individual-breaks-params.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const QCD_YEARS: readonly TaxYear[] = [2024, 2025, 2026];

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

function ira1099R(id: string, owner: "primary" | "spouse", grossCents: number, iraSepSimple = true) {
  return {
    id,
    payer: "Custodian IRA",
    owner,
    box1GrossDistributionCents: grossCents,
    box2aTaxableAmountCents: grossCents,
    box4FedWithheldCents: 0,
    box7DistributionCode: "7",
    iraSepSimple,
  };
}

function baseReturn(overrides: Partial<TaxReturnInputDraft>): TaxReturnInputDraft {
  return { taxYear: 2025, filingStatus: "single", state: "none", roundingMode: "cents", ...overrides };
}

describe("property: Qualified Charitable Distribution (QCD, IRC 408(d)(8))", () => {
  it("enforces age 70.5+ gate, annual per-taxpayer cap, taxable IRA cap, and monotonicity", () => {
    runProperty({
      name: "qcd-cap-age-gate-and-monotonicity",
      runs: 120,
      baseSeed: 408_001,
      generate: (rng) => ({
        taxYear: rng.pick(QCD_YEARS),
        age70HalfOrOlder: rng.bool(0.75),
        iraGross: rng.int(10_000, 150_000) * 100,
        pensionGross: rng.int(0, 40_000) * 100,
        qcdLow: rng.int(0, 80_000) * 100,
        qcdDelta: rng.int(0, 60_000) * 100,
      }),
      check: (c) => {
        const make = (qcdCents: number) =>
          calculateReturn(
            baseReturn({
              taxYear: c.taxYear,
              filingStatus: "single",
              form1099Rs: [
                ira1099R("r-ira", "primary", c.iraGross, true),
                ...(c.pensionGross > 0 ? [ira1099R("r-pen", "primary", c.pensionGross, false)] : []),
              ],
              qcd: { primary: { distributionCents: qcdCents, age70HalfOrOlder: c.age70HalfOrOlder } },
            }),
          );
        const cap = individualBreaksParamsFor(c.taxYear).qcdAnnualCapCents;
        const low = make(c.qcdLow);
        const high = make(c.qcdLow + c.qcdDelta);
        const qLow = low.federal.individualBreaks!.qcd!;
        const qHigh = high.federal.individualBreaks!.qcd!;

        expect(low.invariants).toEqual([]);
        expect(high.invariants).toEqual([]);
        expect(qLow.grossIraDistributionsCents).toBe(c.iraGross);
        expect(qHigh.grossIraDistributionsCents).toBe(c.iraGross);
        expect(qHigh.excludedQcdCents).toBeGreaterThanOrEqual(qLow.excludedQcdCents);
        expect(high.federal.taxableIraAndPensionCents).toBeLessThanOrEqual(low.federal.taxableIraAndPensionCents);
        expect(low.federal.taxableIraAndPensionCents).toBe(c.iraGross + c.pensionGross - qLow.excludedQcdCents);

        if (!c.age70HalfOrOlder) {
          expect(qHigh.excludedQcdCents).toBe(0);
          if (c.qcdLow + c.qcdDelta > 0) {
            expect(high.warnings.some((w) => w.code === "QCD_INELIGIBLE_AGE")).toBe(true);
          }
        } else {
          expect(qHigh.excludedQcdCents).toBe(Math.min(c.qcdLow + c.qcdDelta, cap, c.iraGross));
          if (c.qcdLow + c.qcdDelta > cap) {
            expect(high.warnings.some((w) => w.code === "QCD_OVER_ANNUAL_CAP")).toBe(true);
          }
        }
      },
    });
  });

  it("models IRC 408(d)(8)(A) anti-abuse reduction for prior and current-year post-70.5 deductible IRA contributions", () => {
    const withPriorPost70Half = calculateReturn(
      baseReturn({
        taxYear: 2025,
        filingStatus: "single",
        primaryAge: 73,
        form1099Rs: [ira1099R("r1", "primary", 50_000_00, true)],
        qcd: {
          primary: {
            distributionCents: 30_000_00,
            age70HalfOrOlder: true,
            postAge70HalfDeductibleIraCents: 8_000_00,
            priorReducedQcdCents: 2_000_00,
          },
        },
      }),
    );
    const q1 = withPriorPost70Half.federal.individualBreaks!.qcd!;
    expect(q1.antiAbuseReductionCents).toBe(6_000_00);
    expect(q1.excludedQcdCents).toBe(24_000_00);
    expect(withPriorPost70Half.federal.taxableIraAndPensionCents).toBe(26_000_00);
    expect(withPriorPost70Half.warnings.some((w) => w.code === "QCD_ANTI_ABUSE_REDUCTION")).toBe(true);

    const withSameYearDeductible = calculateReturn(
      baseReturn({
        taxYear: 2025,
        filingStatus: "single",
        primaryAge: 72,
        w2s: [w2("w1", "primary", 40_000_00)],
        form1099Rs: [ira1099R("r1", "primary", 30_000_00, true)],
        iraDeduction: { primary: { traditionalContributionCents: 8_000_00, coveredByWorkplacePlan: false } },
        qcd: { primary: { distributionCents: 20_000_00, age70HalfOrOlder: true } },
      }),
    );
    const q2 = withSameYearDeductible.federal.individualBreaks!.qcd!;
    expect(withSameYearDeductible.federal.individualBreaks!.iraDeduction!.deductionCents).toBe(8_000_00);
    expect(q2.antiAbuseReductionCents).toBe(8_000_00);
    expect(q2.excludedQcdCents).toBe(12_000_00);
    expect(withSameYearDeductible.federal.taxableIraAndPensionCents).toBe(18_000_00);
    expect(withSameYearDeductible.federal.totalIncomeCents).toBe(58_000_00);
    expect(withSameYearDeductible.federal.agiCents).toBe(50_000_00);
  });

  it("applies taxable-first QCD ordering before Form 8606 basis proration (Pub 590-B Amy example) and preserves Form 1040 line 4a", () => {
    const amyDraft = baseReturn({
      taxYear: 2025,
      filingStatus: "single",
      primaryAge: 75,
      form1099Rs: [ira1099R("r1", "primary", 25_000_00, true)],
      form8606: { priorBasisCents: 10_000_00, yearEndTraditionalIraValueCents: 5_000_00 },
      qcd: { primary: { distributionCents: 25_000_00, age70HalfOrOlder: true } },
    });
    const amy = calculateReturn(amyDraft);
    expect(amy.federal.individualBreaks!.qcd!.excludedQcdCents).toBe(20_000_00);
    expect(amy.federal.taxableIraAndPensionCents).toBe(0);
    expect(amy.federal.form8606!.remainingBasisCarryforwardCents).toBe(5_000_00);
    const f1040 = mapForm1040Fields(TaxReturnInputSchema.parse(amyDraft), amy);
    expect(f1040.text[FORM_1040_FIELDS.line4aIraDistributions]).toBe(formatIrsDollarString(25_000_00, "cents"));
    const missing8606 = calculateReturn(
      baseReturn({
        taxYear: 2025,
        filingStatus: "single",
        w2s: [w2("w1", "primary", 100_000_00)],
        form1099Rs: [ira1099R("r1", "primary", 7_000_00, true)],
        iraDeduction: { primary: { traditionalContributionCents: 7_000_00, coveredByWorkplacePlan: true } },
      }),
    );
    expect(missing8606.warnings.some((w) => w.code === "FORM_8606_MISSING_BALANCE_FOR_SAME_YEAR_BASIS")).toBe(true);
    expect(amy.invariants).toEqual([]);
  });

  it("prevents QCD double-counting in Schedule A (fail-safe when omitted) and applies exact 2024-2026 line 4b caps", () => {
    const failSafeOmitted = calculateReturn(
      baseReturn({
        taxYear: 2025,
        filingStatus: "single",
        primaryAge: 75,
        form1099Rs: [ira1099R("r1", "primary", 100_000_00, true)],
        scheduleA: { stateAndLocalTaxesCents: 10_000_00, mortgageInterestCents: 12_000_00, charitableCashCents: 35_000_00 },
        qcd: { primary: { distributionCents: 25_000_00, age70HalfOrOlder: true } },
      }),
    );
    expect(failSafeOmitted.federal.taxableIraAndPensionCents).toBe(75_000_00);
    expect(failSafeOmitted.federal.scheduleA!.charitableCashDeductibleCents).toBe(10_000_00);
    expect(failSafeOmitted.warnings.some((w) => w.code === "QCD_EXCLUDED_FROM_SCHEDULE_A")).toBe(true);

    const separateCashConfirmed = calculateReturn(
      baseReturn({
        taxYear: 2025,
        filingStatus: "single",
        primaryAge: 75,
        form1099Rs: [ira1099R("r1", "primary", 100_000_00, true)],
        scheduleA: { stateAndLocalTaxesCents: 10_000_00, mortgageInterestCents: 12_000_00, charitableCashCents: 10_000_00 },
        qcd: { primary: { distributionCents: 25_000_00, age70HalfOrOlder: true }, charitableCashIncludesQcd: false },
      }),
    );
    expect(separateCashConfirmed.federal.scheduleA!.charitableCashDeductibleCents).toBe(10_000_00);
    expect(separateCashConfirmed.warnings.some((w) => w.code === "QCD_NO_SCHEDULE_A_DOUBLE_COUNT")).toBe(true);

    const expectedByYear: Array<[TaxYear, number, number]> = [
      [2024, 105_000_00, 15_000_00],
      [2025, 108_000_00, 12_000_00],
      [2026, 111_000_00, 9_000_00],
    ];
    for (const [taxYear, expectedExcluded, expectedLine4b] of expectedByYear) {
      const res = calculateReturn(
        baseReturn({
          taxYear,
          filingStatus: "single",
          primaryAge: 74,
          form1099Rs: [ira1099R("r1", "primary", 120_000_00, true)],
          qcd: { primary: { distributionCents: 120_000_00, age70HalfOrOlder: true } },
        }),
      );
      expect(res.federal.individualBreaks!.qcd!.grossIraDistributionsCents).toBe(120_000_00);
      expect(res.federal.individualBreaks!.qcd!.excludedQcdCents).toBe(expectedExcluded);
      expect(res.federal.taxableIraAndPensionCents).toBe(expectedLine4b);
      expect(res.invariants).toEqual([]);
    }
  });
});
