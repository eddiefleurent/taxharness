import { describe, expect, it } from "vitest";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { taxParamsFor } from "../../src/tax/core/params.js";
import { TAX_YEARS } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { ALL_CELLS, baseReturn, wage } from "../helpers/properties-federal-forms-helpers.js";
import { ROUNDING_MODES, runProperty, type SeededRng } from "../helpers/property-harness.js";

describe("Form 1116 passive foreign tax credit limitation", () => {
  it("conserves paid credit + carryforward, enforces limitation bounds and monotonicity across all 20 cells x both rounding modes", () => {
    runProperty({
      name: "form-1116-passive-conservation-bounds-monotonicity",
      runs: 240,
      baseSeed: 0x1116_0001,
      generate: (rng: SeededRng) => ({
        cell: ALL_CELLS[rng.int(0, ALL_CELLS.length - 1)]!,
        wages: rng.bool(0.15) ? 0 : rng.cents(10_000, 350_000),
        divOrd: rng.cents(500, 40_000),
        paid: rng.cents(0, 6_000),
        foreignPassive: rng.cents(100, 80_000),
        deltaPassive: rng.cents(1, 15_000),
        deltaPaid: rng.cents(1, 3_000),
        onDiv: rng.bool(),
      }),
      check: ({ cell, wages, divOrd, paid, foreignPassive, deltaPassive, deltaPaid, onDiv }) => {
        const makeInput = (paidCents: number, passiveCents: number) =>
          baseReturn(cell, {
            w2s: wages > 0 ? [wage(wages)] : [],
            form1099Divs: [
              {
                id: "div-1",
                payer: "Intl Fund",
                box1aOrdinaryDividendsCents: divOrd,
                box7ForeignTaxPaidCents: paidCents,
                ...(onDiv ? { foreignPassiveIncomeCents: passiveCents } : {}),
              },
            ],
            ...(!onDiv ? { foreignPassiveIncomeCents: passiveCents } : {}),
          });

        const res = calculateReturn(makeInput(paid, foreignPassive));
        const f = res.federal;
        const f1116 = f.form1116;
        expect(f1116 === undefined).toBe(false);
        if (!f1116) return;

        expect(res.invariants).toEqual([]);
        expect(f.foreignTaxCreditCents).toBe(f1116.allowedCreditCents);
        expect(f.foreignTaxCreditCarryforwardOutCents).toBe(f1116.carryforwardOutCents);
        expect(f1116.allowedCreditCents + f1116.carryforwardOutCents).toBe(f1116.foreignTaxPaidCents);
        expect(f1116.allocatedDeductionCents).toBeGreaterThanOrEqual(0);
        expect(f1116.allocatedDeductionCents).toBeLessThanOrEqual(f.deductionCents);
        expect(f1116.netForeignPassiveIncomeCents).toBe(Math.max(0, f1116.foreignPassiveIncomeCents - f1116.allocatedDeductionCents));
        expect(f1116.allowedCreditCents).toBeGreaterThanOrEqual(0);
        expect(f1116.carryforwardOutCents).toBeGreaterThanOrEqual(0);
        expect(f1116.limitationCents).toBeGreaterThanOrEqual(0);
        expect(f1116.limitationCents).toBeLessThanOrEqual(f.incomeTaxCents);
        expect(f1116.allowedCreditCents).toBeLessThanOrEqual(f1116.limitationCents);
        expect(f1116.allowedCreditCents).toBeLessThanOrEqual(f1116.foreignTaxPaidCents);

        if (f1116.worldwideTaxableIncomeCents <= 0 || f1116.netForeignPassiveIncomeCents === 0 || f.incomeTaxCents === 0) {
          expect(f1116.limitationCents).toBe(0);
          expect(f1116.allowedCreditCents).toBe(0);
          expect(f1116.carryforwardOutCents).toBe(f1116.foreignTaxPaidCents);
        } else if (f1116.netForeignPassiveIncomeCents >= f1116.worldwideTaxableIncomeCents) {
          expect(f1116.limitationCents).toBe(f.incomeTaxCents);
        }

        const carryWarn = res.warnings.find((w) => w.code === "FTC_FORM_1116_CARRYFORWARD");
        expect(carryWarn !== undefined).toBe(f1116.carryforwardOutCents > 0);
        if (carryWarn) {
          expect(carryWarn.message).toContain("1-year carryback");
          expect(carryWarn.message).toContain("10-year carryforward");
        }

        const morePassive = calculateReturn(makeInput(paid, foreignPassive + deltaPassive)).federal;
        expect(morePassive.foreignTaxCreditCents).toBeGreaterThanOrEqual(f.foreignTaxCreditCents);
        expect(morePassive.foreignTaxCreditCarryforwardOutCents).toBeLessThanOrEqual(f.foreignTaxCreditCarryforwardOutCents);

        const morePaid = calculateReturn(makeInput(paid + deltaPaid, foreignPassive)).federal;
        expect(morePaid.foreignTaxCreditCents).toBeGreaterThanOrEqual(f.foreignTaxCreditCents);
        expect(morePaid.foreignTaxCreditCarryforwardOutCents).toBeGreaterThanOrEqual(f.foreignTaxCreditCarryforwardOutCents);

        const otherPlacement = calculateReturn(
          baseReturn(cell, {
            w2s: wages > 0 ? [wage(wages)] : [],
            form1099Divs: [
              {
                id: "div-1",
                payer: "Intl Fund",
                box1aOrdinaryDividendsCents: divOrd,
                box7ForeignTaxPaidCents: paid,
                ...(!onDiv ? { foreignPassiveIncomeCents: foreignPassive } : {}),
              },
            ],
            ...(onDiv ? { foreignPassiveIncomeCents: foreignPassive } : {}),
          }),
        );
        expect(otherPlacement.federal).toEqual(f);
      },
    });
  });

  it("preserves exact direct-credit cap and FTC_FORM_1116_REQUIRED invariant when foreign passive income is omitted", () => {
    for (const cell of ALL_CELLS) {
      const cap = cell.filingStatus === "mfj" ? 60_000 : 30_000;
      const below = calculateReturn(
        baseReturn(cell, {
          w2s: [wage(20_000_000)],
          form1099Divs: [{ id: "d", payer: "Fund", box1aOrdinaryDividendsCents: 1_000_000, box7ForeignTaxPaidCents: cap }],
        }),
      );
      expect(below.federal.form1116).toBeUndefined();
      expect(below.federal.foreignTaxCreditCents).toBe(cap);
      expect(below.federal.foreignTaxCreditCarryforwardOutCents).toBe(0);
      expect(below.invariants).toEqual([]);

      const above = calculateReturn(
        baseReturn(cell, {
          w2s: [wage(20_000_000)],
          form1099Divs: [{ id: "d", payer: "Fund", box1aOrdinaryDividendsCents: 1_000_000, box7ForeignTaxPaidCents: cap + 10_000 }],
        }),
      );
      expect(above.federal.form1116).toBeUndefined();
      expect(above.federal.foreignTaxCreditCents).toBe(cap);
      expect(above.federal.foreignTaxCreditCarryforwardOutCents).toBe(0);
      expect(above.invariants.some((v) => v.code === "FTC_FORM_1116_REQUIRED")).toBe(true);
    }
  });

  it("applies Form 1116 deduction allocation, combined aggregation, partial-entry guard, QDCG review, and separate AMT Form 1116", () => {
    const workedInput = baseReturn(
      { taxYear: 2025, filingStatus: "single", roundingMode: "cents" },
      {
        w2s: [wage(9_000_000)],
        foreignPassiveIncomeCents: 400_000,
        form1099Divs: [
          {
            id: "d-intl",
            payer: "Intl Bond Fund",
            box1aOrdinaryDividendsCents: 1_000_000,
            box7ForeignTaxPaidCents: 250_000,
            foreignPassiveIncomeCents: 600_000,
          },
        ],
      },
    );
    const worked = calculateReturn(workedInput);
    const f1116 = worked.federal.form1116!;
    expect(f1116.foreignPassiveIncomeCents).toBe(1_000_000);
    expect(f1116.allocatedDeductionCents).toBe(157_500);
    expect(f1116.netForeignPassiveIncomeCents).toBe(842_500);
    expect(f1116.worldwideTaxableIncomeCents).toBe(8_425_000);
    expect(f1116.limitationCents).toBe(Math.round(worked.federal.incomeTaxCents * 0.1));
    expect(f1116.allowedCreditCents).toBe(f1116.limitationCents);
    expect(f1116.carryforwardOutCents).toBe(250_000 - f1116.limitationCents);
    const ready = filingReadiness(workedInput, worked);
    expect(ready.manualSteps.map((s) => s.code)).toContain("FORM_1116_ATTACHMENT_REQUIRED");
    expect(ready.manualSteps.map((s) => s.code)).toContain("SCHEDULE_B_FOREIGN_REVIEW");
    expect(ready.reasons.some((r) => r.code === "FTC_FORM_1116_QDCG_ADJUSTMENT")).toBe(false);

    const partialInput = baseReturn(
      { taxYear: 2025, filingStatus: "single", roundingMode: "wholeDollar" },
      {
        w2s: [wage(12_000_000)],
        form1099Divs: [
          {
            id: "d1",
            payer: "Fund A",
            box1aOrdinaryDividendsCents: 500_000,
            box7ForeignTaxPaidCents: 40_000,
            foreignPassiveIncomeCents: 0,
          },
          { id: "d2", payer: "Fund B", box1aOrdinaryDividendsCents: 500_000, box7ForeignTaxPaidCents: 40_000 },
        ],
      },
    );
    const partial = calculateReturn(partialInput);
    expect(partial.federal.form1116).toBeUndefined();
    expect(partial.invariants.some((v) => v.code === "FTC_FORM_1116_REQUIRED")).toBe(true);
    expect(filingReadiness(partialInput, partial).status).toBe("draft");

    const qdcgInput = baseReturn(
      { taxYear: 2025, filingStatus: "single", roundingMode: "wholeDollar" },
      {
        w2s: [wage(10_000_000)],
        form1099Divs: [
          {
            id: "d-q",
            payer: "Intl Equity",
            box1aOrdinaryDividendsCents: 2_500_000,
            box1bQualifiedDividendsCents: 2_200_000,
            box7ForeignTaxPaidCents: 150_000,
            foreignPassiveIncomeCents: 2_500_000,
          },
        ],
      },
    );
    const qdcgRes = calculateReturn(qdcgInput);
    expect(qdcgRes.warnings.some((w) => w.code === "FTC_FORM_1116_QDCG_ADJUSTMENT")).toBe(true);
    expect(filingReadiness(qdcgInput, qdcgRes).reasons.some((r) => r.code === "FTC_FORM_1116_QDCG_ADJUSTMENT")).toBe(true);

    const amtFtcRes = calculateReturn(
      baseReturn(
        { taxYear: 2025, filingStatus: "single", roundingMode: "cents" },
        {
          w2s: [wage(10_000_000)],
          isoBargainElementCents: 20_000_000,
          form1099Divs: [
            {
              id: "d-amt",
              payer: "Intl Bond",
              box1aOrdinaryDividendsCents: 2_000_000,
              box7ForeignTaxPaidCents: 500_000,
              foreignPassiveIncomeCents: 2_000_000,
            },
          ],
        },
      ),
    );
    const amt6251 = amtFtcRes.federal.form6251!;
    const reg1116 = amtFtcRes.federal.form1116!;
    const expectedAmtLimit = Math.round((amt6251.tentativeMinimumTaxBeforeFtcCents * 2_000_000) / amt6251.amtiCents);
    expect(amt6251.amtForeignTaxCreditCents).toBe(Math.min(500_000, expectedAmtLimit));
    expect(amt6251.amtForeignTaxCreditCents).not.toBe(reg1116.allowedCreditCents);
    expect(amt6251.tentativeMinimumTaxCents).toBe(amt6251.tentativeMinimumTaxBeforeFtcCents - amt6251.amtForeignTaxCreditCents);
  });
});
describe("Form 8889 HSA prior-year excess carryforward and Medicare-enrollment proration", () => {
  it("prorates base + catch-up by Medicare start month, blocks last-month override, and conserves prior-year excess across all 20 cells x both modes", () => {
    runProperty({
      name: "form-8889-medicare-and-prior-excess",
      runs: 240,
      baseSeed: 0x8889_0002,
      generate: (rng: SeededRng) => ({
        cell: ALL_CELLS[rng.int(0, ALL_CELLS.length - 1)]!,
        coverage: rng.pick(["self", "family"] as const),
        age55: rng.bool(),
        eligibleMonths: rng.int(0, 12),
        medicareStartMonth: rng.int(1, 12),
        lastMonthRule: rng.bool(),
        employer: rng.cents(0, 5_000),
        direct: rng.cents(0, 6_000),
        priorExcess: rng.cents(0, 4_000),
        yearEndValue: rng.cents(0, 10_000),
      }),
      check: ({
        cell,
        coverage,
        age55,
        eligibleMonths,
        medicareStartMonth,
        lastMonthRule,
        employer,
        direct,
        priorExcess,
        yearEndValue,
      }) => {
        const math = makeLineMath(cell.roundingMode);
        const run = (medMonth: number | undefined, prior: number) =>
          calculateReturn(
            baseReturn(cell, {
              w2s: [{ ...wage(12_000_000), box12: employer > 0 ? [{ code: "W", amountCents: employer }] : [] }],
              hsa: {
                coverage,
                age55OrOlder: age55,
                eligibleMonths,
                ...(medMonth !== undefined ? { medicareStartMonth: medMonth } : {}),
                lastMonthRule,
                directContributionsCents: direct,
                priorYearExcessHsaCents: prior,
                yearEndAccountValueCents: yearEndValue,
              },
            }),
          );

        const res = run(medicareStartMonth, priorExcess);
        const hsa = res.federal.hsa;
        expect(hsa === undefined).toBe(false);
        if (!hsa) return;

        const p = hsa.primary;
        const expectedEffMonths = Math.min(eligibleMonths, medicareStartMonth - 1);
        expect(p.effectiveEligibleMonths).toBe(expectedEffMonths);

        const limits = taxParamsFor(cell.taxYear, cell.filingStatus).federal.hsa;
        const expectedLimit =
          math.applyRationalRate(limits[coverage], BigInt(expectedEffMonths), 12n) +
          math.applyRationalRate(age55 ? limits.catchUpCents : 0, BigInt(expectedEffMonths), 12n);
        expect(p.annualLimitCents).toBe(expectedLimit);

        if (medicareStartMonth === 1) {
          expect(p.annualLimitCents).toBe(0);
          expect(p.priorYearExcessAbsorbedCents).toBe(0);
        }
        if (medicareStartMonth < 12) {
          const later = run(medicareStartMonth + 1, priorExcess).federal.hsa!.primary;
          expect(later.annualLimitCents).toBeGreaterThanOrEqual(p.annualLimitCents);
        }

        const totalInput = p.employerBox12WCents + p.directContributionsCents + p.priorYearExcessCents;
        const unusedCurrentLimit = Math.max(0, p.annualLimitCents - (p.employerBox12WCents + p.directContributionsCents));
        expect(p.priorYearExcessAbsorbedCents).toBe(Math.min(p.priorYearExcessCents, unusedCurrentLimit));
        expect(p.deductionCents + Math.min(p.employerBox12WCents, p.annualLimitCents) + p.excessContributionCents).toBe(totalInput);

        if (totalInput <= p.annualLimitCents) {
          expect(p.excessContributionCents).toBe(0);
          expect(p.excessContributionExciseCents).toBe(0);
        }
        expect(p.excessContributionExciseCents).toBe(
          math.applyRationalRate(Math.min(p.excessContributionCents, math.line(yearEndValue)), 3n, 50n),
        );
        expect(res.invariants).toEqual([]);

        const baseline = calculateReturn(
          baseReturn(cell, {
            w2s: [{ ...wage(12_000_000), box12: employer > 0 ? [{ code: "W", amountCents: employer }] : [] }],
            hsa: {
              coverage,
              age55OrOlder: age55,
              eligibleMonths,
              lastMonthRule,
              directContributionsCents: direct,
              yearEndAccountValueCents: yearEndValue,
            },
          }),
        );
        expect(run(undefined, 0).federal.hsa).toEqual(baseline.federal.hsa);
      },
    });
  });

  it("supports MFJ spouse Medicare proration and prior-year excess absorption cleanly", () => {
    for (const taxYear of TAX_YEARS) {
      for (const roundingMode of ROUNDING_MODES) {
        const res = calculateReturn(
          baseReturn(
            { taxYear, filingStatus: "mfj", roundingMode },
            {
              w2s: [wage(15_000_000), wage(8_000_000, "w-spouse", "spouse")],
              hsa: {
                coverage: "family",
                spouseCoverage: "family",
                eligibleMonths: 12,
                spouseEligibleMonths: 12,
                spouseMedicareStartMonth: 7,
                spouseLastMonthRule: true,
                spouseAge55OrOlder: true,
                priorYearExcessHsaCents: 100_000,
                spousePriorYearExcessHsaCents: 150_000,
              },
            },
          ),
        );
        const hsa = res.federal.hsa!;
        expect(hsa.spouse === undefined).toBe(false);
        expect(hsa.spouse!.effectiveEligibleMonths).toBe(6);
        expect(hsa.spouse!.priorYearExcessAbsorbedCents).toBe(150_000);
        expect(hsa.priorYearExcessAbsorbedCents).toBe(250_000);
        expect(hsa.excessContributionCents).toBe(0);
      }
    }
  });

  it("gives full family HSA limit to sole eligible spouse when other spouse is on Medicare and reduces prior excess by taxable distributions first", () => {
    const medFull = calculateReturn(
      baseReturn(
        { taxYear: 2025, filingStatus: "mfj", roundingMode: "cents" },
        {
          w2s: [wage(15_000_000), wage(5_000_000, "w-spouse", "spouse")],
          hsa: {
            coverage: "family",
            spouseCoverage: "family",
            eligibleMonths: 12,
            spouseEligibleMonths: 12,
            age55OrOlder: true,
            spouseAge55OrOlder: true,
            spouseMedicareStartMonth: 1,
            directContributionsCents: 955_000,
          },
        },
      ),
    ).federal.hsa!;
    expect(medFull.primary.annualLimitCents).toBe(955_000);
    expect(medFull.spouse!.annualLimitCents).toBe(0);
    expect(medFull.deductionCents).toBe(955_000);
    expect(medFull.excessContributionCents).toBe(0);

    const midYear = calculateReturn(
      baseReturn(
        { taxYear: 2025, filingStatus: "mfj", roundingMode: "cents" },
        {
          w2s: [wage(15_000_000), wage(5_000_000, "w-spouse", "spouse")],
          hsa: {
            coverage: "family",
            spouseCoverage: "family",
            eligibleMonths: 12,
            spouseEligibleMonths: 12,
            age55OrOlder: true,
            spouseAge55OrOlder: true,
            spouseMedicareStartMonth: 7,
          },
        },
      ),
    ).federal.hsa!;
    expect(midYear.primary.annualLimitCents).toBe(641_250 + 100_000);
    expect(midYear.spouse!.annualLimitCents).toBe(213_750 + 50_000);

    const agreedZero = calculateReturn(
      baseReturn(
        { taxYear: 2025, filingStatus: "mfj", roundingMode: "cents" },
        {
          w2s: [wage(15_000_000), wage(5_000_000, "w-spouse", "spouse")],
          hsa: { coverage: "family", spouseCoverage: "family", eligibleMonths: 12, spouseEligibleMonths: 6, primaryFamilyLimitCents: 0 },
        },
      ),
    ).federal.hsa!;
    expect(agreedZero.primary.annualLimitCents).toBe(427_500);
    expect(agreedZero.spouse!.annualLimitCents).toBe(427_500);

    const distReduces = calculateReturn(
      baseReturn(
        { taxYear: 2025, filingStatus: "single", roundingMode: "cents" },
        {
          w2s: [wage(10_000_000)],
          hsa: { coverage: "self", eligibleMonths: 12, directContributionsCents: 0, priorYearExcessHsaCents: 100_000 },
          form1099SAs: [{ box1GrossDistributionCents: 100_000, qualifiedMedicalExpensesCents: 0 }],
        },
      ),
    ).federal.hsa!.primary;
    expect([
      distReduces.taxableDistributionCents,
      distReduces.priorYearExcessReducedByDistributionsCents,
      distReduces.priorYearExcessAbsorbedCents,
      distReduces.deductionCents,
      distReduces.excessContributionCents,
    ]).toEqual([100_000, 100_000, 0, 0, 0]);

    const distAndUnused = calculateReturn(
      baseReturn(
        { taxYear: 2025, filingStatus: "single", roundingMode: "cents" },
        {
          w2s: [wage(10_000_000)],
          hsa: { coverage: "self", eligibleMonths: 1, directContributionsCents: 0, priorYearExcessHsaCents: 150_000 },
          form1099SAs: [{ box1GrossDistributionCents: 60_000, qualifiedMedicalExpensesCents: 0 }],
        },
      ),
    ).federal.hsa!.primary;
    expect([
      distAndUnused.priorYearExcessReducedByDistributionsCents,
      distAndUnused.priorYearExcessAbsorbedCents,
      distAndUnused.deductionCents,
      distAndUnused.excessContributionCents,
    ]).toEqual([60_000, 35_833, 35_833, 54_167]);

    const distFullAbsorb = calculateReturn(
      baseReturn(
        { taxYear: 2025, filingStatus: "single", roundingMode: "cents" },
        {
          w2s: [wage(10_000_000)],
          hsa: { coverage: "self", eligibleMonths: 12, directContributionsCents: 0, priorYearExcessHsaCents: 150_000 },
          form1099SAs: [{ box1GrossDistributionCents: 60_000, qualifiedMedicalExpensesCents: 0 }],
        },
      ),
    ).federal.hsa!.primary;
    expect([
      distFullAbsorb.priorYearExcessReducedByDistributionsCents,
      distFullAbsorb.priorYearExcessAbsorbedCents,
      distFullAbsorb.deductionCents,
      distFullAbsorb.excessContributionCents,
    ]).toEqual([60_000, 90_000, 90_000, 0]);
  });
});
