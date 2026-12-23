import { describe, expect, it } from "vitest";
import type { RoundingMode, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import {
  EXCEPTION_LIMIT_CENTS,
  IRS_AMT_28_THRESHOLD_CENTS,
  IRS_LTCG_THRESHOLDS_CENTS,
  IRS_TOP_24_CEILING_CENTS,
  oracleForm1116Worksheet,
  oracleRoundLine,
  oracleRoundQuotient,
  ROUNDING_MODES,
  STATUS_SPECS,
  type StatusSpec,
  TAX_YEARS,
} from "../helpers/form-1116-qdcg-oracle.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("Missing expected worksheet or fixture");
  return value;
}

function makeDraft(
  taxYear: TaxYear,
  spec: StatusSpec,
  roundingMode: RoundingMode,
  overrides: Partial<TaxReturnInputDraft>,
): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus: spec.filingStatus,
    ...(spec.qualifyingSurvivingSpouse ? { qualifyingSurvivingSpouse: true } : {}),
    roundingMode,
    w2s: [],
    form1099Divs: [],
    ...overrides,
  };
}

describe("Form 1116 unified QDCG adjustment and 24% ceiling across all baskets", () => {
  it("applies Line 18 QDCG reduction for $300k wages + $300k U.S. qualified dividends across 2022-2026 with general, foreignBranch, and section951a parity", () => {
    const singleSpec = required(STATUS_SPECS[0]);

    for (const taxYear of TAX_YEARS) {
      for (const mode of ROUNDING_MODES) {
        const categories = [
          {
            name: "general" as const,
            fields: { foreignGeneralIncomeCents: 10_000_000, foreignGeneralTaxPaidCents: 4_000_000 },
            pick: (f: ReturnType<typeof calculateReturn>["federal"]) => required(f.form1116General),
          },
          {
            name: "foreignBranch" as const,
            fields: { foreignBranchIncomeCents: 10_000_000, foreignBranchTaxPaidCents: 4_000_000 },
            pick: (f: ReturnType<typeof calculateReturn>["federal"]) => required(f.form1116ForeignBranch),
          },
          {
            name: "section951a" as const,
            fields: { foreignSection951aIncomeCents: 10_000_000, foreignSection951aTaxPaidCents: 4_000_000 },
            pick: (f: ReturnType<typeof calculateReturn>["federal"]) => required(f.form1116Section951a),
          },
        ];

        const limitations: number[] = [];
        const totalTaxes: number[] = [];

        for (const category of categories) {
          const res = calculateReturn(
            makeDraft(taxYear, singleSpec, mode, {
              w2s: [{ id: "w1", owner: "primary", employer: "Foreign Co", box1WagesCents: 30_000_000, box2FedWithheldCents: 0 }],
              form1099Divs: [
                {
                  id: "d1",
                  payer: "US Equity ETF",
                  box1aOrdinaryDividendsCents: 30_000_000,
                  box1bQualifiedDividendsCents: 30_000_000,
                  box7ForeignTaxPaidCents: 0,
                },
              ],
              ...category.fields,
            }),
          );
          expect(res.invariants).toEqual([]);
          const basket = category.pick(res.federal);
          const oracle = oracleForm1116Worksheet({
            taxYear,
            statusKey: "single",
            mode,
            foreignGrossCents: 10_000_000,
            foreignTaxCents: 4_000_000,
            foreignQdcgCents: 0,
            worldwideGrossCents: basket.worldwideGrossIncomeCents,
            deductionCents: res.federal.deductionCents,
            line18TaxableIncomeCents: basket.worldwideTaxableIncomeCents,
            worldwideNcgCents: res.federal.qualifiedDividendsCents,
            taxBeforeCreditCents: res.federal.incomeTaxCents,
          });
          expect(basket.qdcgAdjustmentApplied).toBe(true);
          expect(basket.adjustedWorldwideTaxableIncomeCents).toBe(oracle.adjustedLine18Cents);
          expect(basket.limitationCents).toBe(oracle.limitationCents);
          expect(basket.allowedCreditCents).toBe(oracle.allowedCreditCents);
          limitations.push(basket.limitationCents);
          totalTaxes.push(res.federal.totalTaxCents);

          const unadjustedLim = oracleRoundQuotient(
            BigInt(res.federal.incomeTaxCents) * BigInt(basket.netForeignPassiveIncomeCents),
            BigInt(basket.worldwideTaxableIncomeCents),
            mode,
          );
          expect(basket.allowedCreditCents).toBeGreaterThan(Math.min(4_000_000, unadjustedLim));
        }

        expect(limitations[1]).toBe(limitations[0]);
        expect(limitations[2]).toBe(limitations[0]);
        expect(totalTaxes[1]).toBe(totalTaxes[0]);
        expect(totalTaxes[2]).toBe(totalTaxes[0]);
      }
    }
  });

  it("denies Adjustment Exception in 32%/35% brackets for $300k wages + $15k foreign QDCG across 2022-2026", () => {
    const singleSpec = required(STATUS_SPECS[0]);
    const expectedTaxIncreaseDollars: Record<TaxYear, number> = { 2022: 2216, 2023: 2160, 2024: 2113, 2025: 2086, 2026: 2062 };

    for (const taxYear of TAX_YEARS) {
      for (const mode of ROUNDING_MODES) {
        const res = calculateReturn(
          makeDraft(taxYear, singleSpec, mode, {
            w2s: [{ id: "w1", owner: "primary", employer: "US Corp", box1WagesCents: 30_000_000, box2FedWithheldCents: 0 }],
            form1099Divs: [
              {
                id: "d1",
                payer: "Intl ETF",
                box1aOrdinaryDividendsCents: 1_500_000,
                box1bQualifiedDividendsCents: 1_500_000,
                box7ForeignTaxPaidCents: 450_000,
                foreignPassiveIncomeCents: 1_500_000,
                foreignQualifiedDividendsAndLtcgCents: 1_500_000,
              },
            ],
          }),
        );
        expect(res.invariants).toEqual([]);
        const passive = required(res.federal.form1116);
        const oracle = oracleForm1116Worksheet({
          taxYear,
          statusKey: "single",
          mode,
          foreignGrossCents: 1_500_000,
          foreignTaxCents: 450_000,
          foreignQdcgCents: 1_500_000,
          worldwideGrossCents: passive.worldwideGrossIncomeCents,
          deductionCents: res.federal.deductionCents,
          line18TaxableIncomeCents: passive.worldwideTaxableIncomeCents,
          worldwideNcgCents: res.federal.qualifiedDividendsCents,
          taxBeforeCreditCents: res.federal.incomeTaxCents,
        });
        expect(passive.qdcgAdjustmentApplied).toBe(true);
        expect(passive.adjustedForeignPassiveIncomeCents).toBe(oracle.adjustedForeignIncomeCents);
        expect(passive.adjustedWorldwideTaxableIncomeCents).toBe(oracle.adjustedLine18Cents);
        expect(passive.limitationCents).toBe(oracle.limitationCents);
        expect(passive.allowedCreditCents).toBe(oracle.allowedCreditCents);

        const unadjustedNetFor = Math.max(0, passive.foreignPassiveIncomeCents - passive.allocatedDeductionCents);
        const unadjustedLim = oracleRoundQuotient(
          BigInt(res.federal.incomeTaxCents) * BigInt(unadjustedNetFor),
          BigInt(passive.worldwideTaxableIncomeCents),
          mode,
        );
        const unadjustedAllowed = Math.min(450_000, unadjustedLim);
        const taxIncreaseDollars = Math.round((unadjustedAllowed - passive.allowedCreditCents) / 100);
        expect(Math.abs(taxIncreaseDollars - expectedTaxIncreaseDollars[taxYear])).toBeLessThanOrEqual(1);
      }
    }
  });

  it("matches independent worksheet oracle across 2022-2026, all 5 filing statuses, all 4 baskets, 24%/32%/35% boundaries, $20k cliff, and non-passive QDCG fields", () => {
    runProperty({
      name: "form-1116-qdcg-all-baskets-and-24-ceiling",
      runs: 250,
      baseSeed: 0x1116_904b,
      generate: (rng: SeededRng) => {
        const taxYear = rng.pick(TAX_YEARS);
        const statusSpec = rng.pick(STATUS_SPECS);
        const mode = rng.pick(ROUNDING_MODES);
        const basket = rng.pick(["passive", "general", "foreignBranch", "section951a"] as const);
        const top24 = IRS_TOP_24_CEILING_CENTS[taxYear][statusSpec.key];
        const band = rng.pick(["below24", "at24", "in32", "in35", "above20ltcg"] as const);
        const targetTi =
          band === "below24"
            ? rng.int(4_000_000, top24 - 1_000_000)
            : band === "at24"
              ? top24
              : band === "in32"
                ? top24 + rng.int(500_000, 4_000_000)
                : band === "in35"
                  ? top24 + rng.int(5_000_000, 15_000_000)
                  : IRS_LTCG_THRESHOLDS_CENTS[taxYear][statusSpec.key][1] + rng.int(2_000_000, 10_000_000);
        const foreignQdcgBand = rng.pick(["zero", "under20k", "at20k", "over20k"] as const);
        const foreignQdcgCents =
          foreignQdcgBand === "zero"
            ? 0
            : foreignQdcgBand === "under20k"
              ? rng.int(100_000, 1_999_900)
              : foreignQdcgBand === "at20k"
                ? 2_000_000
                : rng.int(2_000_100, 6_000_000);
        const domesticQdcgCents = rng.int(1_000_000, 12_000_000);
        const foreignOrdCents = rng.int(1_000_000, 8_000_000);
        const foreignTaxCents = rng.int(200_000, 4_000_000);
        const unconfirmedRateGain = rng.bool(0.15);
        return {
          taxYear,
          statusSpec,
          mode,
          basket,
          targetTi,
          foreignQdcgCents,
          domesticQdcgCents,
          foreignOrdCents,
          foreignTaxCents,
          unconfirmedRateGain,
        };
      },
      check: ({
        taxYear,
        statusSpec,
        mode,
        basket,
        targetTi,
        foreignQdcgCents,
        domesticQdcgCents,
        foreignOrdCents,
        foreignTaxCents,
        unconfirmedRateGain,
      }) => {
        const foreignGrossCents = foreignOrdCents + foreignQdcgCents;
        const totalQdcgCents = foreignQdcgCents + domesticQdcgCents;
        const wagesCents = targetTi + 1_500_000;
        const basketFields: Partial<TaxReturnInputDraft> =
          basket === "passive"
            ? {
                form1099Divs: [
                  {
                    id: "d-pass",
                    payer: "Global ETF",
                    box1aOrdinaryDividendsCents: totalQdcgCents + foreignOrdCents,
                    box1bQualifiedDividendsCents: totalQdcgCents,
                    box7ForeignTaxPaidCents: foreignTaxCents,
                    foreignPassiveIncomeCents: foreignGrossCents,
                    foreignQualifiedDividendsAndLtcgCents: foreignQdcgCents,
                  },
                ],
              }
            : {
                form1099Divs: [
                  {
                    id: "d-dom",
                    payer: "US ETF",
                    box1aOrdinaryDividendsCents: totalQdcgCents,
                    box1bQualifiedDividendsCents: totalQdcgCents,
                    box7ForeignTaxPaidCents: 0,
                  },
                ],
                ...(basket === "general" && {
                  foreignGeneralIncomeCents: foreignGrossCents,
                  foreignGeneralTaxPaidCents: foreignTaxCents,
                  ...(foreignQdcgCents > 0 && { foreignGeneralQdcgCents: foreignQdcgCents }),
                }),
                ...(basket === "foreignBranch" && {
                  foreignBranchIncomeCents: foreignGrossCents,
                  foreignBranchTaxPaidCents: foreignTaxCents,
                  ...(foreignQdcgCents > 0 && { foreignBranchQdcgCents: foreignQdcgCents }),
                }),
                ...(basket === "section951a" && {
                  foreignSection951aIncomeCents: foreignGrossCents,
                  foreignSection951aTaxPaidCents: foreignTaxCents,
                  ...(foreignQdcgCents > 0 && { foreignSection951aQdcgCents: foreignQdcgCents }),
                }),
              };

        const res = calculateReturn(
          makeDraft(taxYear, statusSpec, mode, {
            w2s: [{ id: "w1", owner: "primary", employer: "Employer", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
            ...basketFields,
            ...(unconfirmedRateGain && { k1LongTermCapitalGainCents: 500_000 }),
          }),
        );
        expect(res.invariants).toEqual([]);
        const actual =
          basket === "passive"
            ? res.federal.form1116!
            : basket === "general"
              ? res.federal.form1116General!
              : basket === "foreignBranch"
                ? res.federal.form1116ForeignBranch!
                : required(res.federal.form1116Section951a);
        const wwNcgCents = res.federal.qualifiedDividendsCents + (unconfirmedRateGain ? oracleRoundLine(500_000, mode) : 0);
        const oracle = oracleForm1116Worksheet({
          taxYear,
          statusKey: statusSpec.key,
          mode,
          foreignGrossCents,
          foreignTaxCents,
          foreignQdcgCents,
          worldwideGrossCents: actual.worldwideGrossIncomeCents,
          deductionCents: res.federal.deductionCents,
          line18TaxableIncomeCents: actual.worldwideTaxableIncomeCents,
          worldwideNcgCents: wwNcgCents,
          taxBeforeCreditCents: res.federal.incomeTaxCents,
        });
        expect(actual.qdcgAdjustmentApplied).toBe(oracle.qdcgAdjustmentApplied);
        expect(actual.adjustedForeignPassiveIncomeCents).toBe(oracle.adjustedForeignIncomeCents);
        expect(actual.adjustedWorldwideTaxableIncomeCents).toBe(oracle.adjustedLine18Cents);
        expect(actual.limitationCents).toBe(oracle.limitationCents);
        expect(actual.allowedCreditCents).toBe(oracle.allowedCreditCents);
      },
    });
  });

  it("keeps passiveBasketWarnings consistent with applyForm1116QdcgAdjustment at the 24% ceiling", () => {
    const singleSpec = required(STATUS_SPECS[0]);
    const below24 = calculateReturn(
      makeDraft(2025, singleSpec, "cents", {
        w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 }],
        form1099Divs: [
          {
            id: "d1",
            payer: "Intl ETF",
            box1aOrdinaryDividendsCents: 1_500_000,
            box1bQualifiedDividendsCents: 1_500_000,
            box7ForeignTaxPaidCents: 200_000,
            foreignPassiveIncomeCents: 1_500_000,
          },
        ],
      }),
    );
    expect(required(below24.federal.form1116).qdcgAdjustmentApplied).toBe(false);
    expect(below24.warnings.some((w) => w.code === "FTC_FORM_1116_QDCG_ADJUSTMENT")).toBe(false);

    const above24ViaQdcg = calculateReturn(
      makeDraft(2025, singleSpec, "cents", {
        w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 30_000_000, box2FedWithheldCents: 0 }],
        form1099Divs: [
          {
            id: "d1",
            payer: "Global ETF",
            box1aOrdinaryDividendsCents: 20_000_000,
            box1bQualifiedDividendsCents: 20_000_000,
            box7ForeignTaxPaidCents: 200_000,
            foreignPassiveIncomeCents: 1_000_000,
          },
        ],
      }),
    );
    expect(required(above24ViaQdcg.federal.form1116).qdcgAdjustmentApplied).toBe(false);
    expect(required(above24ViaQdcg.federal.form1116).adjustedWorldwideTaxableIncomeCents).toBe(
      required(above24ViaQdcg.federal.form1116).worldwideTaxableIncomeCents,
    );
    expect(above24ViaQdcg.warnings.some((w) => w.code === "FTC_FORM_1116_QDCG_ADJUSTMENT")).toBe(true);
  });

  it("applies unified QDCG adjustment with 28% AMT top rate in both 26% and 28% AMT brackets across all four AMT Form 1116 baskets", () => {
    const singleSpec = required(STATUS_SPECS[0]);
    for (const taxYear of TAX_YEARS) {
      const rate28Thr = IRS_AMT_28_THRESHOLD_CENTS[taxYear].single;
      for (const amtCase of [
        { label: "26%-bracket", wagesCents: 22_500_000, divCents: 3_000_000, isoCents: 100_000, in28Bracket: false },
        {
          label: "ISO crosses 20% threshold only in AMT income",
          wagesCents: 30_000_000,
          divCents: 3_000_000,
          isoCents: 45_000_000,
          in28Bracket: true,
        },
        { label: "28%-bracket", wagesCents: 30_000_000, divCents: 25_000_000, isoCents: 20_000_000, in28Bracket: true },
      ]) {
        const categories = [
          {
            basketKey: "passiveAllowedCreditCents" as const,
            foreignQdcgCents: 0,
            fields: { foreignPassiveIncomeCents: 8_000_000, foreignQualifiedDividendsAndLtcgCents: 0 },
            passiveTaxCents: 3_000_000,
          },
          {
            basketKey: "generalAllowedCreditCents" as const,
            foreignQdcgCents: 0,
            fields: { foreignGeneralIncomeCents: 8_000_000, foreignGeneralTaxPaidCents: 3_000_000 },
            passiveTaxCents: 0,
          },
          {
            basketKey: "foreignBranchAllowedCreditCents" as const,
            foreignQdcgCents: 0,
            fields: { foreignBranchIncomeCents: 8_000_000, foreignBranchTaxPaidCents: 3_000_000 },
            passiveTaxCents: 0,
          },
          {
            basketKey: "section951aAllowedCreditCents" as const,
            foreignQdcgCents: 0,
            fields: { foreignSection951aIncomeCents: 8_000_000, foreignSection951aTaxPaidCents: 3_000_000 },
            passiveTaxCents: 0,
          },
        ];

        const amtCredits: number[] = [];
        for (const cat of categories) {
          const res = calculateReturn(
            makeDraft(taxYear, singleSpec, "cents", {
              w2s: [{ id: "w1", owner: "primary", employer: "Foreign Co", box1WagesCents: amtCase.wagesCents, box2FedWithheldCents: 0 }],
              isoBargainElementCents: amtCase.isoCents,
              form1099Divs: [
                {
                  id: "d1",
                  payer: "US Fund",
                  box1aOrdinaryDividendsCents: amtCase.divCents,
                  box1bQualifiedDividendsCents: amtCase.divCents,
                  box7ForeignTaxPaidCents: cat.passiveTaxCents,
                },
              ],
              ...cat.fields,
            }),
          );
          expect(res.invariants).toEqual([]);
          const f6251 = required(res.federal.form6251);
          expect(f6251.amtTaxableExcessCents > rate28Thr).toBe(amtCase.in28Bracket);
          const oracle = oracleForm1116Worksheet({
            taxYear,
            statusKey: "single",
            mode: "cents",
            foreignGrossCents: 8_000_000,
            foreignTaxCents: 3_000_000,
            foreignQdcgCents: cat.foreignQdcgCents,
            worldwideGrossCents: amtCase.wagesCents + amtCase.divCents + amtCase.isoCents,
            deductionCents: 0,
            line18TaxableIncomeCents: f6251.amtiCents,
            worldwideNcgCents: res.federal.qualifiedDividendsCents,
            taxBeforeCreditCents: f6251.tentativeMinimumTaxBeforeFtcCents,
            topRatePercent: 28,
            stackingBaseCents: f6251.amtTaxableExcessCents,
            amt: {
              regularOrdinaryCents: res.federal.taxableIncomeCents - res.federal.qualifiedDividendsCents,
              rate28ThresholdCents: rate28Thr,
            },
          });
          expect(oracle.qdcgAdjustmentApplied).toBe(true);
          expect(required(f6251.amtForm1116Baskets)[cat.basketKey]).toBe(oracle.allowedCreditCents);
          expect(f6251.amtForeignTaxCreditCents).toBe(oracle.allowedCreditCents);
          amtCredits.push(oracle.allowedCreditCents);
        }
        expect(amtCredits[1]).toBe(amtCredits[0]);
        expect(amtCredits[2]).toBe(amtCredits[0]);
        expect(amtCredits[3]).toBe(amtCredits[0]);
      }
    }
  });

  const usDividends = (cents: number) => ({
    id: "d-us",
    payer: "US Fund",
    box1aOrdinaryDividendsCents: cents,
    box1bQualifiedDividendsCents: cents,
    box7ForeignTaxPaidCents: 0,
  });
  const wages = (cents: number) => [
    { id: "w1", owner: "primary" as const, employer: "Co", box1WagesCents: cents, box2FedWithheldCents: 0 },
  ];

  it("tests the exception against ordinary income, to the cent, not total taxable income", () => {
    for (const taxYear of TAX_YEARS) {
      for (const spec of STATUS_SPECS) {
        const run = (wageCents: number) =>
          calculateReturn(
            makeDraft(taxYear, spec, "cents", {
              w2s: wages(wageCents),
              form1099Divs: [usDividends(30_000_000)],
              foreignGeneralIncomeCents: 5_000_000,
              foreignGeneralTaxPaidCents: 2_000_000,
            }),
          );
        const deductionCents = run(30_000_000).federal.deductionCents;
        const ceiling = IRS_TOP_24_CEILING_CENTS[taxYear][spec.key];
        const at = run(ceiling + deductionCents).federal;
        const above = run(ceiling + deductionCents + 1).federal;
        expect(at.taxableIncomeCents - at.qualifiedDividendsCents).toBe(ceiling);
        expect(at.taxableIncomeCents).toBeGreaterThan(ceiling);
        expect(required(at.form1116General).qdcgAdjustmentApplied).toBe(false);
        expect(required(above.form1116General).qdcgAdjustmentApplied).toBe(true);
      }
    }
  });

  it("measures the $20,000 exception limit across all baskets together", () => {
    runProperty({
      name: "form-1116-qdcg-20k-across-baskets",
      runs: 60,
      baseSeed: 0x1116_20aa,
      generate: (rng: SeededRng) => ({
        taxYear: rng.pick(TAX_YEARS),
        passive: rng.int(100_000, 1_999_900),
        general: rng.int(100_000, 1_999_900),
      }),
      check: ({ taxYear, passive, general }) => {
        const res = calculateReturn(
          makeDraft(taxYear, required(STATUS_SPECS[0]), "cents", {
            w2s: wages(10_000_000),
            form1099Divs: [usDividends(8_000_000)],
            foreignPassiveIncomeCents: 3_000_000,
            foreignQualifiedDividendsAndLtcgCents: passive,
            foreignGeneralIncomeCents: 3_000_000,
            foreignGeneralQdcgCents: general,
            foreignGeneralTaxPaidCents: 1_000_000,
          }),
        );
        const applied = passive + general >= EXCEPTION_LIMIT_CENTS;
        expect(required(res.federal.form1116).qdcgAdjustmentApplied).toBe(applied);
        expect(required(res.federal.form1116General).qdcgAdjustmentApplied).toBe(applied);
      },
    });
  });

  it("denies the AMT exception when Form 6251 line 17 exceeds the 28% threshold", () => {
    for (const taxYear of TAX_YEARS) {
      const run = (isoCents: number) =>
        calculateReturn(
          makeDraft(taxYear, required(STATUS_SPECS[0]), "cents", {
            w2s: wages(15_000_000),
            form1099Divs: [usDividends(11_000_000)],
            isoBargainElementCents: isoCents,
            foreignGeneralIncomeCents: 8_000_000,
            foreignGeneralTaxPaidCents: 3_000_000,
          }),
        ).federal;
      for (const [isoCents, applied] of [
        [6_000_000, false],
        [30_000_000, true],
      ] as const) {
        const federal = run(isoCents);
        const f6251 = required(federal.form6251);
        const line17 = f6251.amtTaxableExcessCents - federal.qualifiedDividendsCents;
        expect(line17 > IRS_AMT_28_THRESHOLD_CENTS[taxYear].single).toBe(applied);
        const oracle = oracleForm1116Worksheet({
          taxYear,
          statusKey: "single",
          mode: "cents",
          foreignGrossCents: 8_000_000,
          foreignTaxCents: 3_000_000,
          foreignQdcgCents: 0,
          worldwideGrossCents: 26_000_000 + isoCents,
          deductionCents: 0,
          line18TaxableIncomeCents: f6251.amtiCents,
          worldwideNcgCents: federal.qualifiedDividendsCents,
          taxBeforeCreditCents: f6251.tentativeMinimumTaxBeforeFtcCents,
          topRatePercent: 28,
          stackingBaseCents: f6251.amtTaxableExcessCents,
          amt: {
            regularOrdinaryCents: federal.taxableIncomeCents - federal.qualifiedDividendsCents,
            rate28ThresholdCents: IRS_AMT_28_THRESHOLD_CENTS[taxYear].single,
          },
        });
        expect(oracle.qdcgAdjustmentApplied).toBe(applied);
        expect(required(f6251.amtForm1116Baskets).generalAllowedCreditCents).toBe(oracle.allowedCreditCents);
        expect(required(federal.form1116General).qdcgAdjustmentApplied).toBe(false);
      }
    }
  });
});
