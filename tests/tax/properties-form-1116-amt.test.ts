import { describe, expect, it } from "vitest";
import { FORM_6251_FIELDS, form6251Triggered, mapForm6251Fields } from "../../src/export/federal/f6251-fields.js";
import { type FilingStatus, type RoundingMode, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { TAX_YEARS as ALL_TAX_YEARS, IRS_AMT_28_THRESHOLD_CENTS, oracleForm1116Worksheet } from "../helpers/form-1116-qdcg-oracle.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("Missing expected worksheet or fixture");
  return value;
}

const FILING_STATUSES: readonly FilingStatus[] = ["single", "mfj", "hoh", "mfs"];
const TAX_YEARS: readonly TaxYear[] = [2025, 2026];
const ROUNDING_MODES: readonly RoundingMode[] = ["cents", "wholeDollar"];

function oracleLine(cents: number, mode: RoundingMode): number {
  if (mode === "cents") return cents;
  const sign = cents < 0 ? -1 : 1;
  return sign * Math.floor((Math.abs(cents) + 50) / 100) * 100;
}

function oracleRatio(num: bigint, den: bigint, mode: RoundingMode): number {
  if (den <= 0n || num <= 0n) return 0;
  if (mode === "cents") return Number((2n * num + den) / (2n * den));
  return Number(((num + 50n * den) / (100n * den)) * 100n);
}

function oracleAmtBasketCredit(
  args: {
    taxPaidCents: number;
    priorCarryforwardCents: number;
    foreignIncomeCents: number;
    worldwideGrossCents: number;
    amtDeductionCents: number;
    amtMortgageInterestCents: number;
    totalGrossForeignIncomeCents: number;
    amtiCents: number;
    line7Cents: number;
    allowCarryover: boolean;
  },
  mode: RoundingMode,
): number {
  const paid = oracleLine(args.taxPaidCents, mode);
  const prior = args.allowCarryover ? oracleLine(args.priorCarryforwardCents, mode) : 0;
  const available = paid + prior;
  const foreignIncome = oracleLine(args.foreignIncomeCents, mode);
  const gross = Math.max(foreignIncome, args.worldwideGrossCents);
  const amtDed = oracleLine(Math.max(0, args.amtDeductionCents), mode);
  const allocated =
    amtDed > 0 && foreignIncome > 0 && gross > 0
      ? Math.min(amtDed, oracleRatio(BigInt(amtDed) * BigInt(foreignIncome), BigInt(gross), mode))
      : 0;
  const mort = oracleLine(Math.max(0, args.amtMortgageInterestCents), mode);
  const line4a =
    args.totalGrossForeignIncomeCents > 500_000 && mort > 0 && foreignIncome > 0 && gross > 0
      ? Math.min(mort, oracleRatio(BigInt(mort) * BigInt(foreignIncome), BigInt(gross), mode))
      : 0;
  const netForeign = Math.max(0, foreignIncome - allocated - line4a);
  const cappedForeign = Math.min(netForeign, Math.max(0, args.amtiCents));
  const limit =
    args.amtiCents > 0 && args.line7Cents > 0 && cappedForeign > 0
      ? Math.min(args.line7Cents, oracleRatio(BigInt(args.line7Cents) * BigInt(cappedForeign), BigInt(args.amtiCents), mode))
      : 0;
  return Math.min(available, limit);
}

describe("Per-basket AMT Form 1116 across all categories", () => {
  it("eliminates phantom AMT on $200,000 foreign wages and $40,000 foreign tax paid for general, foreign_branch, and section_951a", () => {
    const categories = [
      {
        name: "general",
        fields: { foreignGeneralIncomeCents: 20_000_000, foreignGeneralTaxPaidCents: 4_000_000 },
        basketKey: "generalAllowedCreditCents" as const,
      },
      {
        name: "foreign_branch",
        fields: { foreignBranchIncomeCents: 20_000_000, foreignBranchTaxPaidCents: 4_000_000 },
        basketKey: "foreignBranchAllowedCreditCents" as const,
      },
      {
        name: "section_951a",
        fields: { foreignSection951aIncomeCents: 20_000_000, foreignSection951aTaxPaidCents: 4_000_000 },
        basketKey: "section951aAllowedCreditCents" as const,
      },
    ];
    for (const category of categories) {
      const parsed = TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "cents",
        w2s: [{ id: "w-foreign", owner: "primary", employer: "Foreign Co", box1WagesCents: 20_000_000, box2FedWithheldCents: 0 }],
        ...category.fields,
      });
      const res = calculateReturn(parsed);
      expect(res.invariants).toEqual([]);
      expect(res.federal.amtCents).toBe(0);
      expect(res.federal.form6251 !== undefined).toBe(true);
      const f6251 = required(res.federal.form6251);
      expect(f6251.tentativeMinimumTaxBeforeFtcCents).toBe(2_909_400);
      expect(f6251.amtForeignTaxCreditCents).toBe(2_909_400);
      expect(f6251.tentativeMinimumTaxCents).toBe(0);
      expect(f6251.amtForm1116Baskets?.[category.basketKey]).toBe(2_909_400);
      expect(f6251.amtForm1116Baskets?.tentativeMinimumTaxCapAppliedCents).toBe(0);
      expect(res.warnings.map((w) => w.code)).not.toContain("FTC_FORM_1116_AMT_NON_PASSIVE_REVIEW");

      expect(form6251Triggered(parsed, res)).toBe(true);
      const mapped = mapForm6251Fields(parsed, res);
      expect(mapped.text[FORM_6251_FIELDS.line8AmtForeignTaxCredit]).toBe("29,094.00");
      expect(mapped.divergence?.code).not.toBe("FORM_6251_LINE_7_MISMATCH");
    }
  });

  it("matches an independent IRS Form 6251 Line 8 + Form 1116 AMT oracle across filing statuses, years 2025-2026, rounding modes, itemized/standard deductions, and single/multi-basket combinations", () => {
    runProperty({
      name: "form-1116-amt-multi-basket-oracle",
      runs: 200,
      baseSeed: 0x1116_6251,
      generate: (rng: SeededRng) => {
        const filingStatus = rng.pick(FILING_STATUSES);
        const taxYear = rng.pick(TAX_YEARS);
        const roundingMode = rng.pick(ROUNDING_MODES);
        const wagesCents = rng.cents(180_000, 450_000);
        const isoCents = rng.bool(0.5) ? rng.cents(20_000, 120_000) : 0;
        const useItemized = rng.bool(0.4);
        const mortgageInterestCents = useItemized ? rng.cents(18_000, 35_000) : 0;
        const saltCents = useItemized ? rng.cents(5_000, 20_000) : 0;
        const withPassive = rng.bool(0.5);
        const withGeneral = rng.bool(0.7);
        const withBranch = rng.bool(0.5);
        const with951a = rng.bool(0.5);
        const ensureNonPassive = !withGeneral && !withBranch && !with951a;
        return {
          filingStatus,
          taxYear,
          roundingMode,
          wagesCents,
          isoCents,
          useItemized,
          mortgageInterestCents,
          saltCents,
          withPassive,
          withGeneral: withGeneral || ensureNonPassive,
          withBranch,
          with951a,
          passiveIncome: rng.cents(5_000, 80_000),
          passiveTax: rng.cents(1_000, 25_000),
          generalIncome: rng.cents(20_000, 180_000),
          generalTax: rng.cents(5_000, 50_000),
          generalPrior: rng.bool(0.35) ? rng.cents(1_000, 15_000) : 0,
          branchIncome: rng.cents(10_000, 120_000),
          branchTax: rng.cents(2_000, 35_000),
          branchPrior: rng.bool(0.35) ? rng.cents(1_000, 10_000) : 0,
          s951aIncome: rng.cents(10_000, 100_000),
          s951aTax: rng.cents(2_000, 30_000),
        };
      },
      check: (c) => {
        const parsed = TaxReturnInputSchema.parse({
          taxYear: c.taxYear,
          filingStatus: c.filingStatus,
          roundingMode: c.roundingMode,
          w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: c.wagesCents, box2FedWithheldCents: 0 }],
          isoBargainElementCents: c.isoCents,
          ...(c.useItemized && {
            electItemized: true,
            scheduleA: { mortgageInterestCents: c.mortgageInterestCents, stateAndLocalIncomeTaxCents: c.saltCents },
          }),
          ...(c.withPassive && {
            form1099Divs: [{ id: "d", payer: "P", box1aOrdinaryDividendsCents: 0, box7ForeignTaxPaidCents: c.passiveTax }],
            foreignPassiveIncomeCents: c.passiveIncome,
          }),
          ...(c.withGeneral && {
            foreignGeneralIncomeCents: c.generalIncome,
            foreignGeneralTaxPaidCents: c.generalTax,
            priorForeignGeneralTaxCreditCarryforwardCents: c.generalPrior,
          }),
          ...(c.withBranch && {
            foreignBranchIncomeCents: c.branchIncome,
            foreignBranchTaxPaidCents: c.branchTax,
            priorForeignBranchTaxCreditCarryforwardCents: c.branchPrior,
          }),
          ...(c.with951a && { foreignSection951aIncomeCents: c.s951aIncome, foreignSection951aTaxPaidCents: c.s951aTax }),
        });
        const res = calculateReturn(parsed);
        expect(res.invariants).toEqual([]);
        const f = res.federal;
        const f6251 = f.form6251;
        if (!f6251) return;

        const amtDeductionCents = 0;
        const worldwideGrossCents = f.totalIncomeCents + f6251.isoBargainElementCents + f6251.privateActivityBondInterestCents;
        const totalGrossForeignIncomeCents =
          (c.withPassive ? c.passiveIncome : 0) +
          (c.withGeneral ? c.generalIncome : 0) +
          (c.withBranch ? c.branchIncome : 0) +
          (c.with951a ? c.s951aIncome : 0);
        const common = {
          worldwideGrossCents,
          amtDeductionCents,
          amtMortgageInterestCents: c.useItemized ? c.mortgageInterestCents : 0,
          totalGrossForeignIncomeCents,
          amtiCents: f6251.amtiCents,
          line7Cents: f6251.tentativeMinimumTaxBeforeFtcCents,
        };
        const rawPassive = c.withPassive
          ? oracleAmtBasketCredit(
              {
                ...common,
                taxPaidCents: c.passiveTax,
                priorCarryforwardCents: 0,
                foreignIncomeCents: c.passiveIncome,
                allowCarryover: true,
              },
              c.roundingMode,
            )
          : 0;
        const rawGeneral = c.withGeneral
          ? oracleAmtBasketCredit(
              {
                ...common,
                taxPaidCents: c.generalTax,
                priorCarryforwardCents: c.generalPrior,
                foreignIncomeCents: c.generalIncome,
                allowCarryover: true,
              },
              c.roundingMode,
            )
          : 0;
        const rawBranch = c.withBranch
          ? oracleAmtBasketCredit(
              {
                ...common,
                taxPaidCents: c.branchTax,
                priorCarryforwardCents: c.branchPrior,
                foreignIncomeCents: c.branchIncome,
                allowCarryover: true,
              },
              c.roundingMode,
            )
          : 0;
        const raw951a = c.with951a
          ? oracleAmtBasketCredit(
              { ...common, taxPaidCents: c.s951aTax, priorCarryforwardCents: 0, foreignIncomeCents: c.s951aIncome, allowCarryover: false },
              c.roundingMode,
            )
          : 0;

        const rawCombined = rawPassive + rawGeneral + rawBranch + raw951a;
        const expectedAmtFtc = Math.min(f6251.tentativeMinimumTaxBeforeFtcCents, rawCombined);
        expect(f6251.amtForeignTaxCreditCents).toBe(expectedAmtFtc);
        expect(f6251.amtForeignTaxCreditCents).toBeLessThanOrEqual(f6251.tentativeMinimumTaxBeforeFtcCents);
        expect(f6251.tentativeMinimumTaxCents).toBe(f6251.tentativeMinimumTaxBeforeFtcCents - expectedAmtFtc);
        const line10 = Math.max(0, f.incomeTaxCents - f.foreignTaxCreditCents);
        expect(f6251.amtCents).toBe(Math.max(0, f6251.tentativeMinimumTaxCents - line10));

        const baskets = required(f6251.amtForm1116Baskets);
        expect(
          baskets.passiveAllowedCreditCents +
            baskets.generalAllowedCreditCents +
            baskets.foreignBranchAllowedCreditCents +
            baskets.section951aAllowedCreditCents,
        ).toBe(expectedAmtFtc);
        expect(baskets.tentativeMinimumTaxCapCents).toBe(f6251.tentativeMinimumTaxBeforeFtcCents);
        expect(baskets.tentativeMinimumTaxCapAppliedCents).toBe(Math.max(0, rawCombined - f6251.tentativeMinimumTaxBeforeFtcCents));

        const hasWarningTrigger =
          f6251.isoBargainElementCents > 0 || (c.withGeneral && c.generalPrior > 0) || (c.withBranch && c.branchPrior > 0);
        expect(res.warnings.some((w) => w.code === "FTC_FORM_1116_AMT_NON_PASSIVE_REVIEW")).toBe(hasWarningTrigger);

        const mapped = mapForm6251Fields(parsed, res);
        expect(mapped.divergence?.code).not.toBe("FORM_6251_LINE_7_MISMATCH");
      },
    });
  });

  it("caps multi-basket AMT credits at Form 6251 Line 7, enforces Section 951A zero carryover, and preserves direct-credit AMT handling", () => {
    const cappedInput = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 20_000_000, box2FedWithheldCents: 0 }],
      isoBargainElementCents: 5_000_000,
      form1099Divs: [{ id: "d", payer: "P", box1aOrdinaryDividendsCents: 0, box7ForeignTaxPaidCents: 3_000_000 }],
      foreignPassiveIncomeCents: 12_000_000,
      foreignGeneralIncomeCents: 12_000_000,
      foreignGeneralTaxPaidCents: 3_000_000,
      foreignBranchIncomeCents: 10_000_000,
      foreignBranchTaxPaidCents: 2_500_000,
      foreignSection951aIncomeCents: 10_000_000,
      foreignSection951aTaxPaidCents: 2_500_000,
    });
    const capped = calculateReturn(cappedInput);
    const f6251 = required(capped.federal.form6251);
    expect(f6251.amtForeignTaxCreditCents).toBe(f6251.tentativeMinimumTaxBeforeFtcCents);
    expect(f6251.tentativeMinimumTaxCents).toBe(0);
    expect(f6251.amtCents).toBe(0);
    expect(required(f6251.amtForm1116Baskets).tentativeMinimumTaxCapAppliedCents).toBeGreaterThan(0);
    expect(required(capped.federal.form1116Section951a).carryforwardOutCents).toBe(0);
    expect(capped.warnings.map((w) => w.code)).toContain("FTC_FORM_1116_AMT_NON_PASSIVE_REVIEW");

    const directInput = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 15_000_000, box2FedWithheldCents: 0 }],
      isoBargainElementCents: 20_000_000,
      form1099Divs: [{ id: "d", payer: "P", box1aOrdinaryDividendsCents: 100_000, box7ForeignTaxPaidCents: 20_000 }],
    });
    const direct = calculateReturn(directInput);
    expect(required(direct.federal.form6251).amtForeignTaxCreditCents).toBe(20_000);
    expect(required(direct.federal.form6251).amtForm1116Baskets).toBeUndefined();
    expect(direct.warnings.map((w) => w.code)).not.toContain("FTC_FORM_1116_AMT_NON_PASSIVE_REVIEW");
  });

  it("keeps all AMTI on Form 1116 line 18 when qualified dividends fill the entire taxable excess", () => {
    for (const taxYear of ALL_TAX_YEARS) {
      const result = calculateReturn(
        TaxReturnInputSchema.parse({
          taxYear,
          filingStatus: "single",
          roundingMode: "cents",
          w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 5_000_000, box2FedWithheldCents: 0 }],
          form1099Divs: [
            {
              id: "d",
              payer: "Fund",
              box1aOrdinaryDividendsCents: 25_000_000,
              box1bQualifiedDividendsCents: 25_000_000,
              box7ForeignTaxPaidCents: 0,
            },
          ],
          foreignGeneralIncomeCents: 5_000_000,
          foreignGeneralQdcgCents: 2_000_000,
          foreignGeneralTaxPaidCents: 1_500_000,
        }),
      );
      expect(result.invariants).toEqual([]);
      const form = required(result.federal.form6251);
      expect(form.amtTaxableExcessCents).toBeLessThan(25_000_000);
      const adjustedIncome = 3_000_000 + oracleRatio(2_000_000n * 15n, 28n, "cents");
      expect(form.amtForeignTaxCreditCents).toBe(
        oracleRatio(BigInt(form.tentativeMinimumTaxBeforeFtcCents) * BigInt(adjustedIncome), 30_000_000n, "cents"),
      );
    }
  });

  it("enforces 15/28 and 25/28 AMT QDCG factors in the 26% bracket, skips adjustment when Part III does not reduce tax (100% 28% gain), and includes 28% gain in Line 17", () => {
    for (const taxYear of ALL_TAX_YEARS) {
      const rate28Thr = IRS_AMT_28_THRESHOLD_CENTS[taxYear].single;

      const only28 = calculateReturn(
        TaxReturnInputSchema.parse({
          taxYear,
          filingStatus: "single",
          roundingMode: "cents",
          w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 22_000_000, box2FedWithheldCents: 0 }],
          isoBargainElementCents: 5_000_000,
          form6252: {
            description: "Collectibles gain",
            sellingPriceCents: 4_000_000,
            adjustedBasisCents: 0,
            paymentsReceivedCurrentYearCents: 4_000_000,
            rate28GainCents: 4_000_000,
          },
          foreignGeneralIncomeCents: 8_000_000,
          foreignGeneralTaxPaidCents: 3_000_000,
        }),
      );
      expect(only28.invariants).toEqual([]);
      const f28 = only28.federal.form6251;
      if (!f28) throw new Error("Expected Form 6251 for 28% rate gain case");
      const unadjLimit = oracleRatio(BigInt(f28.tentativeMinimumTaxBeforeFtcCents) * 8_000_000n, BigInt(f28.amtiCents), "cents");
      expect(f28.amtForeignTaxCreditCents).toBe(Math.min(3_000_000, unadjLimit));

      const s1250Res = calculateReturn(
        TaxReturnInputSchema.parse({
          taxYear,
          filingStatus: "single",
          roundingMode: "cents",
          w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 22_000_000, box2FedWithheldCents: 0 }],
          isoBargainElementCents: 1_000_000,
          form6252: {
            description: "Depreciable realty",
            sellingPriceCents: 4_000_000,
            adjustedBasisCents: 0,
            paymentsReceivedCurrentYearCents: 4_000_000,
            unrecapturedSection1250GainCents: 4_000_000,
          },
          foreignGeneralIncomeCents: 8_000_000,
          foreignGeneralTaxPaidCents: 3_000_000,
        }),
      );
      expect(s1250Res.invariants).toEqual([]);
      const f25 = s1250Res.federal.form6251;
      if (!f25) throw new Error("Expected Form 6251 for section 1250 gain case");
      expect(f25.amtTaxableExcessCents).toBeLessThanOrEqual(rate28Thr);
      const s1250Oracle = oracleForm1116Worksheet({
        taxYear,
        statusKey: "single",
        mode: "cents",
        foreignGrossCents: 8_000_000,
        foreignTaxCents: 3_000_000,
        foreignQdcgCents: 0,
        worldwideGrossCents: 27_000_000,
        deductionCents: 0,
        line18TaxableIncomeCents: f25.amtiCents,
        worldwideNcgCents: 0,
        worldwide25Cents: 4_000_000,
        taxBeforeCreditCents: f25.tentativeMinimumTaxBeforeFtcCents,
        topRatePercent: 28,
        stackingBaseCents: f25.amtTaxableExcessCents,
        amt: { regularOrdinaryCents: s1250Res.federal.taxableIncomeCents - 4_000_000, rate28ThresholdCents: rate28Thr },
      });
      expect(s1250Oracle.qdcgAdjustmentApplied).toBe(true);
      expect(f25.amtForeignTaxCreditCents).toBe(s1250Oracle.allowedCreditCents);

      const pushIsoCents = rate28Thr - 9_000_000;
      const line17Push = calculateReturn(
        TaxReturnInputSchema.parse({
          taxYear,
          filingStatus: "single",
          roundingMode: "cents",
          w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 15_000_000, box2FedWithheldCents: 0 }],
          isoBargainElementCents: pushIsoCents,
          form1099Divs: [
            {
              id: "d",
              payer: "US Fund",
              box1aOrdinaryDividendsCents: 3_000_000,
              box1bQualifiedDividendsCents: 3_000_000,
              box7ForeignTaxPaidCents: 0,
            },
          ],
          form6252: {
            description: "Collectibles gain",
            sellingPriceCents: 6_000_000,
            adjustedBasisCents: 0,
            paymentsReceivedCurrentYearCents: 6_000_000,
            rate28GainCents: 6_000_000,
          },
          foreignGeneralIncomeCents: 8_000_000,
          foreignGeneralTaxPaidCents: 3_000_000,
        }),
      );
      expect(line17Push.invariants).toEqual([]);
      const fPush = line17Push.federal.form6251;
      if (!fPush) throw new Error("Expected Form 6251 for line 17 rate28 push case");
      const line17 = fPush.amtTaxableExcessCents - 3_000_000;
      expect(line17).toBeGreaterThan(rate28Thr);
      expect(fPush.amtTaxableExcessCents - 9_000_000).toBeLessThanOrEqual(rate28Thr);
      const pushOracle = oracleForm1116Worksheet({
        taxYear,
        statusKey: "single",
        mode: "cents",
        foreignGrossCents: 8_000_000,
        foreignTaxCents: 3_000_000,
        foreignQdcgCents: 0,
        worldwideGrossCents: 24_000_000 + pushIsoCents,
        deductionCents: 0,
        line18TaxableIncomeCents: fPush.amtiCents,
        worldwideNcgCents: 3_000_000,
        taxBeforeCreditCents: fPush.tentativeMinimumTaxBeforeFtcCents,
        topRatePercent: 28,
        stackingBaseCents: fPush.amtTaxableExcessCents,
        amt: { regularOrdinaryCents: line17Push.federal.taxableIncomeCents - 9_000_000, rate28ThresholdCents: rate28Thr },
      });
      expect(pushOracle.qdcgAdjustmentApplied).toBe(true);
      expect(fPush.amtForeignTaxCreditCents).toBe(pushOracle.allowedCreditCents);
    }
  });
});
