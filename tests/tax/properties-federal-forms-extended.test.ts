import { describe, expect, it } from "vitest";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { taxParamsFor } from "../../src/tax/core/params.js";
import { FILING_STATUSES, type FilingStatus, type RoundingMode, type TaxYear } from "../../src/tax/core/schemas.js";
import { FORM_1116_QDCG_EXCEPTION_THRESHOLD_CENTS } from "../../src/tax/credits.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { ALL_CELLS, baseReturn, wage } from "../helpers/properties-federal-forms-helpers.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

describe("Form 1116 QDCG rate-differential adjustment and adjustment exception", () => {
  it("enforces exception boundaries, exact 0/37-15/37-20/37 scaling, conservation, monotonicity, and AMT alignment", () => {
    runProperty({
      name: "form-1116-qdcg-rate-differential-and-exception",
      runs: 200,
      baseSeed: 0x1116_2001,
      generate: (rng: SeededRng) => {
        const cell = ALL_CELLS[rng.int(0, ALL_CELLS.length - 1)]!;
        const highBracket = rng.bool(0.45);
        return {
          cell,
          wages: highBracket ? rng.cents(450_000, 750_000) : rng.cents(20_000, 180_000),
          foreignOrd: rng.cents(0, 30_000),
          foreignQdcg: rng.bool(0.5) ? rng.cents(0, 19_500) : rng.cents(20_000, 90_000),
          domesticQdcg: rng.cents(0, 40_000),
          paid: rng.cents(100, 15_000),
          deltaPassive: rng.cents(100, 10_000),
          splitPlacement: rng.bool(),
        };
      },
      check: ({ cell, wages, foreignOrd, foreignQdcg, domesticQdcg, paid, deltaPassive, splitPlacement }) => {
        const foreignPassive = foreignOrd + foreignQdcg;
        const totalQualified = foreignQdcg + domesticQdcg;
        const totalOrdDiv = foreignOrd + totalQualified;
        const build = (extraOrdPassive = 0, useTopLevel = false) =>
          baseReturn(cell, {
            w2s: [wage(wages)],
            form1099Divs: [
              {
                id: "div-intl",
                payer: "Global Equity ETF",
                box1aOrdinaryDividendsCents: totalOrdDiv + extraOrdPassive,
                box1bQualifiedDividendsCents: totalQualified,
                box7ForeignTaxPaidCents: paid,
                ...(!useTopLevel
                  ? { foreignPassiveIncomeCents: foreignPassive + extraOrdPassive, foreignQualifiedDividendsAndLtcgCents: foreignQdcg }
                  : {}),
              },
            ],
            ...(useTopLevel
              ? { foreignPassiveIncomeCents: foreignPassive + extraOrdPassive, foreignQualifiedDividendsAndLtcgCents: foreignQdcg }
              : {}),
          });

        const input = build(0, splitPlacement);
        const res = calculateReturn(input);
        const f1116 = res.federal.form1116!;
        expect(res.invariants).toEqual([]);
        expect(res.warnings.some((w) => w.code === "FTC_FORM_1116_QDCG_ADJUSTMENT")).toBe(false);
        expect(filingReadiness(input, res).reasons.some((r) => r.code === "FTC_FORM_1116_QDCG_ADJUSTMENT")).toBe(false);

        expect(f1116.allowedCreditCents + f1116.carryforwardOutCents).toBe(f1116.foreignTaxPaidCents);
        expect(f1116.adjustedForeignPassiveIncomeCents).toBeGreaterThanOrEqual(0);
        expect(f1116.adjustedForeignPassiveIncomeCents).toBeLessThanOrEqual(f1116.foreignPassiveIncomeCents);
        expect(f1116.adjustedWorldwideTaxableIncomeCents).toBeGreaterThanOrEqual(0);
        expect(f1116.adjustedWorldwideTaxableIncomeCents).toBeLessThanOrEqual(f1116.worldwideTaxableIncomeCents);
        expect(f1116.limitationCents).toBeLessThanOrEqual(res.federal.incomeTaxCents);

        const params = taxParamsFor(cell.taxYear, cell.filingStatus);
        const math = makeLineMath(cell.roundingMode);
        const top24Ceiling = params.federal.ordinaryBrackets[3]!.upToCents;
        const wwTi = f1116.worldwideTaxableIncomeCents;
        const wwPref = Math.min(wwTi, res.federal.qualifiedDividendsCents);
        const expectedApplied =
          wwPref > 0 && !(wwTi - wwPref <= top24Ceiling && math.line(foreignQdcg) < FORM_1116_QDCG_EXCEPTION_THRESHOLD_CENTS);
        expect(f1116.qdcgAdjustmentApplied).toBe(expectedApplied);
        if (!expectedApplied) {
          expect(f1116.adjustedForeignPassiveIncomeCents).toBe(f1116.foreignPassiveIncomeCents);
          expect(f1116.adjustedWorldwideTaxableIncomeCents).toBe(f1116.worldwideTaxableIncomeCents);
        }

        expect(calculateReturn(build(0, !splitPlacement)).federal.form1116).toEqual(f1116);
        const moreOrd = calculateReturn(build(deltaPassive, splitPlacement)).federal.form1116!;
        if (moreOrd.qdcgAdjustmentApplied === f1116.qdcgAdjustmentApplied) {
          expect(moreOrd.adjustedForeignPassiveIncomeCents).toBeGreaterThanOrEqual(f1116.adjustedForeignPassiveIncomeCents);
        }
      },
    });
  });

  it("switches cleanly at the $20,000 exception cliff, scales 0%/15%/20% brackets, and aligns AMT Form 1116", () => {
    const cell = { taxYear: 2025 as TaxYear, filingStatus: "single" as FilingStatus, roundingMode: "cents" as RoundingMode };
    const make = (foreignQdcgCents: number, wagesCents: number, isoCents = 0) =>
      calculateReturn(
        baseReturn(cell, {
          w2s: [wage(wagesCents)],
          isoBargainElementCents: isoCents,
          form1099Divs: [
            {
              id: "d1",
              payer: "Intl ETF",
              box1aOrdinaryDividendsCents: foreignQdcgCents,
              box1bQualifiedDividendsCents: foreignQdcgCents,
              box7ForeignTaxPaidCents: 600_000,
              foreignPassiveIncomeCents: foreignQdcgCents,
              foreignQualifiedDividendsAndLtcgCents: foreignQdcgCents,
            },
          ],
        }),
      );

    const belowCliff = make(1_999_999, 10_000_000);
    expect(belowCliff.federal.form1116!.qdcgAdjustmentApplied).toBe(false);
    expect(belowCliff.warnings.some((w) => w.code === "FTC_FORM_1116_QDCG_ADJUSTMENT")).toBe(false);

    const atCliff = make(2_000_000, 10_000_000);
    expect(atCliff.federal.form1116!.qdcgAdjustmentApplied).toBe(true);
    expect(atCliff.federal.form1116!.adjustedForeignPassiveIncomeCents).toBe(Math.round((2_000_000 * 15) / 37));

    const zeroBracketOnly = make(2_500_000, 2_000_000);
    expect(zeroBracketOnly.federal.form1116!.qdcgAdjustmentApplied).toBe(true);
    expect(zeroBracketOnly.federal.form1116!.adjustedForeignPassiveIncomeCents).toBe(0);
    expect(zeroBracketOnly.federal.form1116!.allowedCreditCents).toBe(0);

    const highBracketSmall = make(500_000, 60_000_000);
    expect(highBracketSmall.federal.form1116!.qdcgAdjustmentApplied).toBe(true);
    expect(highBracketSmall.federal.form1116!.adjustedForeignPassiveIncomeCents).toBe(Math.round((500_000 * 20) / 37));

    const uncappedExceeds20k = calculateReturn(
      baseReturn(cell, {
        w2s: [wage(12_000_000)],
        form1099Divs: [
          {
            id: "d-uncapped",
            payer: "Intl ETF",
            box1aOrdinaryDividendsCents: 2_500_000,
            box1bQualifiedDividendsCents: 2_500_000,
            box7ForeignTaxPaidCents: 400_000,
            foreignPassiveIncomeCents: 1_500_000,
            foreignQualifiedDividendsAndLtcgCents: 2_500_000,
          },
        ],
      }),
    );
    expect(uncappedExceeds20k.federal.form1116!.qdcgAdjustmentApplied).toBe(true);
    expect(uncappedExceeds20k.federal.form1116!.adjustedForeignPassiveIncomeCents).toBe(Math.round((1_500_000 * 15) / 37));

    const amt26 = make(3_000_000, 12_000_000, 10_000_000);
    const amt28 = make(3_000_000, 20_000_000, 25_000_000);
    expect(amt26.federal.form6251!.amtTaxableExcessCents).toBeLessThanOrEqual(
      taxParamsFor(2025, "single").federal.amt.rate28ThresholdCents,
    );
    expect(amt28.federal.form6251!.amtTaxableExcessCents).toBeGreaterThan(taxParamsFor(2025, "single").federal.amt.rate28ThresholdCents);
    const amtNoQdcg = calculateReturn(
      baseReturn(cell, {
        w2s: [wage(20_000_000)],
        isoBargainElementCents: 25_000_000,
        form1099Divs: [
          {
            id: "d1",
            payer: "Intl ETF",
            box1aOrdinaryDividendsCents: 3_000_000,
            box1bQualifiedDividendsCents: 0,
            box7ForeignTaxPaidCents: 600_000,
            foreignPassiveIncomeCents: 3_000_000,
            foreignQualifiedDividendsAndLtcgCents: 0,
          },
        ],
      }),
    );
    expect(amt28.federal.form6251!.amtForeignTaxCreditCents).toBeLessThan(amtNoQdcg.federal.form6251!.amtForeignTaxCreditCents);
    const amtExcessStacking = calculateReturn(
      baseReturn(cell, {
        w2s: [wage(47_000_000)],
        isoBargainElementCents: 1_000_000,
        form1099Divs: [
          {
            id: "d-stack",
            payer: "Intl ETF",
            box1aOrdinaryDividendsCents: 10_000_000,
            box1bQualifiedDividendsCents: 10_000_000,
            box7ForeignTaxPaidCents: 800_000,
            foreignPassiveIncomeCents: 1_500_000,
            foreignQualifiedDividendsAndLtcgCents: 1_500_000,
          },
        ],
      }),
    );
    expect(amtExcessStacking.federal.form6251!.amtiCents).toBeGreaterThan(taxParamsFor(2025, "single").federal.ltcgBrackets[1]!.upToCents);
    expect(amtExcessStacking.federal.form6251!.amtTaxableExcessCents).toBeLessThanOrEqual(
      taxParamsFor(2025, "single").federal.ltcgBrackets[1]!.upToCents,
    );
    expect(amtExcessStacking.federal.form6251!.amtForeignTaxCreditCents).toBeGreaterThan(0);
  });
});
describe("Form 2210 Part II Box E joint/separate status transitions", () => {
  it("triggers Box E only when status changes and Line 8 < Line 5, uses current-year AGI thresholds, and preserves allocation/sum laws", () => {
    runProperty({
      name: "form-2210-box-e-transitions",
      runs: 200,
      baseSeed: 0x2210_2002,
      generate: (rng: SeededRng) => ({
        cell: ALL_CELLS[rng.int(0, ALL_CELLS.length - 1)]!,
        priorStatus: FILING_STATUSES[rng.int(0, FILING_STATUSES.length - 1)]!,
        wages: rng.cents(50_000, 250_000),
        priorTax: rng.cents(1_000, 40_000),
        spousePriorTax: rng.cents(0, 30_000),
        priorAgi: rng.cents(40_000, 200_000),
        ratioHundredths: rng.int(0, 100),
      }),
      check: ({ cell, priorStatus, wages, priorTax, spousePriorTax, priorAgi, ratioHundredths }) => {
        const math = makeLineMath(cell.roundingMode);
        const curParams = taxParamsFor(cell.taxYear, cell.filingStatus);
        const priorParams = taxParamsFor(cell.taxYear, priorStatus);
        const res = calculateReturn(
          baseReturn(cell, {
            w2s: [wage(wages)],
            form2210: {
              priorYearTaxCents: priorTax,
              priorYearAgiCents: priorAgi,
              priorYearFilingStatus: priorStatus,
              priorYearJointTaxAllocationRatio: ratioHundredths / 100,
              priorYearSpouseSeparateTaxCents: spousePriorTax,
            },
          }),
        );
        const f22 = res.federal.form2210!;
        expect(res.invariants).toEqual([]);
        expect(f22.boxETriggered).toBe(
          curParams.includesSpouseWages !== priorParams.includesSpouseWages && f22.priorYearThresholdCents < f22.currentYearThresholdCents,
        );
        expect(f22.highIncomeAgiThresholdCents).toBe(curParams.federal.form2210HighIncomeAgiThresholdCents);
        expect(f22.priorYearSafeHarborPercent).toBe(
          math.line(priorAgi) > curParams.federal.form2210HighIncomeAgiThresholdCents ? 110 : 100,
        );

        if (priorParams.includesSpouseWages && !curParams.includesSpouseWages) {
          const complement = calculateReturn(
            baseReturn(cell, {
              w2s: [wage(wages)],
              form2210: {
                priorYearTaxCents: priorTax,
                priorYearAgiCents: priorAgi,
                priorYearFilingStatus: priorStatus,
                priorYearJointTaxAllocationRatio: (100 - ratioHundredths) / 100,
              },
            }),
          ).federal.form2210!;
          const unit = cell.roundingMode === "wholeDollar" ? 100 : 1;
          expect(Math.abs(f22.priorYearTaxCents + complement.priorYearTaxCents - math.line(priorTax))).toBeLessThanOrEqual(unit);
        } else if (!priorParams.includesSpouseWages && curParams.includesSpouseWages) {
          expect(f22.priorYearTaxCents).toBe(math.line(priorTax) + math.line(spousePriorTax));
        } else {
          expect(f22.priorYearTaxCents).toBe(math.line(priorTax));
        }

        const legacy = calculateReturn(
          baseReturn(cell, { w2s: [wage(wages)], form2210: { priorYearTaxCents: priorTax, priorYearAgiCents: priorAgi } }),
        ).federal.form2210!;
        expect(legacy.boxETriggered).toBe(false);
        expect(legacy.highIncomeAgiThresholdCents).toBe(curParams.federal.form2210HighIncomeAgiThresholdCents);
      },
    });
  });

  it("applies current-year $150k/$75k threshold on $100k prior AGI, gates Box E on Line 8 < Line 5, and warns when allocation ratio is omitted", () => {
    const mfsToMfj = calculateReturn(
      baseReturn(
        { taxYear: 2025, filingStatus: "mfj", roundingMode: "cents" },
        {
          w2s: [wage(20_000_000)],
          form2210: {
            priorYearTaxCents: 1_000_000,
            priorYearSpouseSeparateTaxCents: 500_000,
            priorYearAgiCents: 10_000_000,
            priorYearFilingStatus: "mfs",
          },
        },
      ),
    );
    const s2j = mfsToMfj.federal.form2210!;
    expect([
      s2j.boxETriggered,
      s2j.highIncomeAgiThresholdCents,
      s2j.priorYearSafeHarborPercent,
      s2j.priorYearTaxCents,
      s2j.priorYearThresholdCents,
    ]).toEqual([true, 15_000_000, 100, 1_500_000, 1_500_000]);

    const mfjToMfs = calculateReturn(
      baseReturn(
        { taxYear: 2025, filingStatus: "mfs", roundingMode: "cents" },
        {
          w2s: [wage(12_000_000)],
          form2210: {
            priorYearTaxCents: 2_000_000,
            priorYearAgiCents: 10_000_000,
            priorYearFilingStatus: "mfj",
            priorYearJointTaxAllocationRatio: 0.4,
          },
        },
      ),
    );
    const j2s = mfjToMfs.federal.form2210!;
    expect([
      j2s.boxETriggered,
      j2s.highIncomeAgiThresholdCents,
      j2s.priorYearSafeHarborPercent,
      j2s.priorYearTaxCents,
      j2s.priorYearThresholdCents,
    ]).toEqual([true, 7_500_000, 110, 800_000, 880_000]);
    expect(mfjToMfs.warnings.some((w) => w.code === "FORM_2210_BOX_E_ALLOCATION_ESTIMATE")).toBe(false);

    const mfjToMfsNoRatio = calculateReturn(
      baseReturn(
        { taxYear: 2025, filingStatus: "mfs", roundingMode: "cents" },
        { w2s: [wage(8_000_000)], form2210: { priorYearTaxCents: 3_000_000, priorYearAgiCents: 10_000_000, priorYearFilingStatus: "mfj" } },
      ),
    );
    expect(mfjToMfsNoRatio.warnings.some((w) => w.code === "FORM_2210_BOX_E_ALLOCATION_ESTIMATE")).toBe(true);
    expect(mfjToMfsNoRatio.federal.form2210!.boxETriggered).toBe(false);
  });
});
