import { describe, expect, it } from "vitest";
import { verifyFullReturnReconciliation } from "../../formal/export/reconciliation/random-full-return.js";
import { FORM_1116_FIELDS, mapForm1116Fields } from "../../src/export/federal/f1116-fields.js";
import { FORM_1116_2026_FIELDS } from "../../src/export/federal/f1116-fields-2026.js";
import { type RoundingMode, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { JSON_BACKED_REVIEW_ANCHORS } from "../../src/ui/shared/review-anchor-registry.js";
import { warningAnchor } from "../../src/ui/shared/review-targets.js";
import { ROUNDING_MODES, runProperty } from "../helpers/property-harness.js";

function oracleRoundRational(num: bigint, den: bigint, mode: RoundingMode): number {
  if (num <= 0n || den <= 0n) return 0;
  if (mode === "wholeDollar") {
    const dollars = (num * 2n + den * 100n) / (den * 200n);
    return Number(dollars * 100n);
  }
  return Number((num * 2n + den) / (den * 2n));
}

function parsePdfMoneyCents(value: string | undefined): number {
  if (!value) return 0;
  const neg = value.startsWith("-") || value.startsWith("(");
  const cleaned = value.replace(/[(),$-]/g, "");
  const [whole = "0", frac = ""] = cleaned.split(".");
  const cents = Number(BigInt(whole || "0") * 100n + BigInt(`${frac}00`.slice(0, 2)));
  return neg ? -cents : cents;
}

describe("Form 1116 Lines 4a and 4b interest apportionment", () => {
  it("matches the statutory sample homeowner return in TY2025 and TY2026 and reconciles PDF Line 6", () => {
    const expectedByYear = [
      { taxYear: 2025 as const, expectedCreditCents: 769_175, expectedCarryforwardCents: 230_825, fields: FORM_1116_FIELDS },
      { taxYear: 2026 as const, expectedCreditCents: 762_950, expectedCarryforwardCents: 237_050, fields: FORM_1116_2026_FIELDS },
    ];
    for (const { taxYear, expectedCreditCents, expectedCarryforwardCents, fields } of expectedByYear) {
      const input = TaxReturnInputSchema.parse({
        taxYear,
        filingStatus: "single",
        roundingMode: "cents",
        w2s: [{ id: "w1", owner: "primary", employer: "Employer", box1WagesCents: 15_000_000, box2FedWithheldCents: 0 }],
        form1099Divs: [
          {
            id: "d1",
            payer: "IntlFund",
            box1aOrdinaryDividendsCents: 5_000_000,
            box1bQualifiedDividendsCents: 0,
            box7ForeignTaxPaidCents: 1_000_000,
            foreignPassiveIncomeCents: 5_000_000,
          },
        ],
        scheduleA: { mortgageInterestCents: 3_200_000, realEstateTaxesCents: 1_000_000 },
      });
      const result = calculateReturn(input);
      expect(result.invariants).toEqual([]);
      expect(result.federal.form1116?.allocatedDeductionCents).toBe(250_000);
      expect(result.federal.form1116?.line4aInterestCents).toBe(800_000);
      expect(result.federal.form1116?.line4bInterestCents).toBe(0);
      expect(result.federal.form1116?.netForeignPassiveIncomeCents).toBe(3_950_000);
      expect(result.federal.form1116?.allowedCreditCents).toBe(expectedCreditCents);
      expect(result.federal.form1116?.carryforwardOutCents).toBe(expectedCarryforwardCents);
      expect(result.warnings.some((w) => w.code === "FTC_FORM_1116_LINE_4_INTEREST_REVIEW")).toBe(false);

      const mapped = mapForm1116Fields(input, result);
      expect(mapped.divergence).toBeUndefined();
      expect(parsePdfMoneyCents(mapped.text[fields.line3gColA])).toBe(250_000);
      expect(parsePdfMoneyCents(mapped.text[fields.line4aColA])).toBe(800_000);
      expect(parsePdfMoneyCents(mapped.text[fields.line4bColA])).toBe(0);
      expect(parsePdfMoneyCents(mapped.text[fields.line6ColA])).toBe(1_050_000);
      expect(parsePdfMoneyCents(mapped.text[fields.line6Total])).toBe(1_050_000);
      expect(parsePdfMoneyCents(mapped.text[fields.line7NetForeignIncome])).toBe(3_950_000);
    }
  });

  it("property: apportions $0 Line 4a and $0 Line 4b at or below $5,000 gross foreign income and for standard-deduction filers", () => {
    runProperty({
      name: "form 1116 interest de minimis and standard deduction exemption",
      runs: 40,
      baseSeed: 0x1116_4a01,
      generate: (rng) => ({
        taxYear: rng.pick([2025, 2026] as const),
        roundingMode: rng.pick(ROUNDING_MODES),
        wagesCents: rng.int(80_000, 200_000) * 100,
        foreignDivCents: rng.pick([100_000, 350_000, 500_000]),
        foreignTaxCents: rng.int(400, 1_000) * 100,
        mortgageCents: rng.int(20_000, 40_000) * 100,
        invInterestCents: rng.int(2_000, 8_000) * 100,
        standardPath: rng.int(0, 1) === 1,
      }),
      check: ({ taxYear, roundingMode, wagesCents, foreignDivCents, foreignTaxCents, mortgageCents, invInterestCents, standardPath }) => {
        const draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus: "single",
          roundingMode,
          w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
          form1099Ints: [{ id: "i", payer: "B", box1InterestCents: invInterestCents + 100_000 }],
          form1099Divs: [
            {
              id: "d",
              payer: "F",
              box1aOrdinaryDividendsCents: standardPath ? 3_000_000 : foreignDivCents,
              box1bQualifiedDividendsCents: 0,
              box7ForeignTaxPaidCents: foreignTaxCents,
              foreignPassiveIncomeCents: standardPath ? 3_000_000 : foreignDivCents,
            },
          ],
          ...(standardPath
            ? { scheduleA: { mortgageInterestCents: 300_000 } }
            : {
                scheduleA: {
                  mortgageInterestCents: mortgageCents,
                  realEstateTaxesCents: 1_000_000,
                  investmentInterest: { expensesCents: invInterestCents },
                },
              }),
        };
        const result = calculateReturn(draft);
        expect(result.invariants).toEqual([]);
        expect(result.federal.form1116?.line4aInterestCents).toBe(0);
        expect(result.federal.form1116?.line4bInterestCents).toBe(0);
        expect(result.warnings.some((w) => w.code === "FTC_FORM_1116_LINE_4_INTEREST_REVIEW")).toBe(false);
      },
    });
  });

  it("property: apportions Line 4a mortgage interest and Line 4b investment interest by statutory ratios and clears warning when assets are provided", () => {
    runProperty({
      name: "form 1116 lines 4a and 4b independent oracle",
      runs: 40,
      baseSeed: 0x1116_4a02,
      generate: (rng) => ({
        taxYear: rng.pick([2025, 2026] as const),
        roundingMode: rng.pick(ROUNDING_MODES),
        wagesCents: rng.int(100_000, 220_000) * 100,
        foreignDivCents: rng.int(10_000, 60_000) * 100,
        foreignTaxCents: rng.int(2_000, 10_000) * 100,
        mortgageCents: rng.int(18_000, 35_000) * 100,
        invInterestCents: rng.int(2_000, 12_000) * 100,
        foreignAssetsCents: rng.int(100_000, 400_000) * 100,
        usAssetsCents: rng.int(400_000, 1_200_000) * 100,
      }),
      check: ({
        taxYear,
        roundingMode,
        wagesCents,
        foreignDivCents,
        foreignTaxCents,
        mortgageCents,
        invInterestCents,
        foreignAssetsCents,
        usAssetsCents,
      }) => {
        const worldwideAssetsCents = foreignAssetsCents + usAssetsCents;
        const invIncomeCents = invInterestCents + 500_000;
        const baseDraft: TaxReturnInputDraft = {
          taxYear,
          filingStatus: "single",
          roundingMode,
          w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
          form1099Ints: [{ id: "i", payer: "Broker", box1InterestCents: invIncomeCents }],
          form1099Divs: [
            {
              id: "d",
              payer: "Intl",
              box1aOrdinaryDividendsCents: foreignDivCents,
              box1bQualifiedDividendsCents: 0,
              box7ForeignTaxPaidCents: foreignTaxCents,
              foreignPassiveIncomeCents: foreignDivCents,
            },
          ],
          scheduleA: {
            mortgageInterestCents: mortgageCents,
            realEstateTaxesCents: 1_000_000,
            investmentInterest: { expensesCents: invInterestCents },
          },
        };
        const withoutAssets = calculateReturn(baseDraft);
        expect(withoutAssets.invariants).toEqual([]);
        const warning = withoutAssets.warnings.find((w) => w.code === "FTC_FORM_1116_LINE_4_INTEREST_REVIEW");
        expect(JSON_BACKED_REVIEW_ANCHORS).toContain(warning?.target?.section);
        expect(warningAnchor("FTC_FORM_1116_LINE_4_INTEREST_REVIEW", baseDraft)).toBe(warning?.target?.section);
        expect(withoutAssets.federal.form1116?.line4bInterestCents).toBe(0);

        const withAssetsDraft: TaxReturnInputDraft = {
          ...baseDraft,
          foreignPassiveAssetsCents: foreignAssetsCents,
          worldwideTotalAssetsCents: worldwideAssetsCents,
        };
        const parsed = TaxReturnInputSchema.parse(withAssetsDraft);
        const withAssets = calculateReturn(parsed);
        expect(withAssets.invariants).toEqual([]);
        expect(withAssets.warnings.some((w) => w.code === "FTC_FORM_1116_LINE_4_INTEREST_REVIEW")).toBe(false);
        expect(filingReadiness(withAssetsDraft, withAssets).reasons.some((r) => r.code === "FTC_FORM_1116_LINE_4_INTEREST_REVIEW")).toBe(
          false,
        );

        const totalGrossCents = BigInt(wagesCents + invIncomeCents + foreignDivCents);
        const expectedLine4a = oracleRoundRational(BigInt(mortgageCents) * BigInt(foreignDivCents), totalGrossCents, roundingMode);
        const expectedLine4b = oracleRoundRational(
          BigInt(invInterestCents) * BigInt(foreignAssetsCents),
          BigInt(worldwideAssetsCents),
          roundingMode,
        );
        const f1116 = withAssets.federal.form1116;
        expect(f1116?.line4aInterestCents).toBe(expectedLine4a);
        expect(f1116?.line4bInterestCents).toBe(expectedLine4b);
        expect(f1116?.netForeignPassiveIncomeCents).toBe(
          Math.max(0, foreignDivCents - (f1116?.allocatedDeductionCents ?? 0) - expectedLine4a - expectedLine4b),
        );

        const fields = taxYear === 2026 ? FORM_1116_2026_FIELDS : FORM_1116_FIELDS;
        const mapped = mapForm1116Fields(parsed, withAssets);
        expect(mapped.divergence).toBeUndefined();
        const line2 = parsePdfMoneyCents(mapped.text[fields.line2ColA]);
        const line3g = parsePdfMoneyCents(mapped.text[fields.line3gColA]);
        const line4a = parsePdfMoneyCents(mapped.text[fields.line4aColA]);
        const line4b = parsePdfMoneyCents(mapped.text[fields.line4bColA]);
        const line6 = parsePdfMoneyCents(mapped.text[fields.line6ColA]);
        expect(line4a).toBe(expectedLine4a);
        expect(line4b).toBe(expectedLine4b);
        expect(line6).toBe(line2 + line3g + line4a + line4b);
        expect(parsePdfMoneyCents(mapped.text[fields.line6Total])).toBe(line3g + expectedLine4a + expectedLine4b);
        if (taxYear === 2025)
          expect(verifyFullReturnReconciliation(withAssetsDraft, "itemized interest").scheduleChecks).toBeGreaterThan(0);
      },
    });
  });

  it("applies TY2026 Section 68 scaling to regular Line 4a/4b while AMT Form 1116 uses unreduced AMT interest and AMT gross income", () => {
    const baseDraft: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 80_000_000, box2FedWithheldCents: 0 }],
      isoBargainElementCents: 20_000_000,
      form1099Ints: [{ id: "i", payer: "Broker", box1InterestCents: 2_000_000 }],
      form1099Divs: [
        {
          id: "d",
          payer: "Intl",
          box1aOrdinaryDividendsCents: 10_000_000,
          box1bQualifiedDividendsCents: 0,
          box7ForeignTaxPaidCents: 4_000_000,
          foreignPassiveIncomeCents: 10_000_000,
        },
      ],
      foreignPassiveAssetsCents: 25_000_000,
      worldwideTotalAssetsCents: 100_000_000,
      scheduleA: {
        mortgageInterestCents: 3_000_000,
        realEstateTaxesCents: 1_000_000,
        charitableCashCents: 4_000_000,
        investmentInterest: { expensesCents: 1_000_000 },
      },
    };
    const withInterest = calculateReturn(baseDraft);
    expect(withInterest.invariants).toEqual([]);
    const section68 = withInterest.federal.scheduleA?.section68ReductionCents ?? 0;
    const before68 = withInterest.federal.scheduleA?.itemizedBeforeSection68Cents ?? 0;
    expect(section68).toBeGreaterThan(0);
    const scaledMortgage = 3_000_000 - oracleRoundRational(BigInt(section68) * 3_000_000n, BigInt(before68), "cents");
    const scaledInvestment = 1_000_000 - oracleRoundRational(BigInt(section68) * 1_000_000n, BigInt(before68), "cents");
    const regGross = 92_000_000n;
    expect(withInterest.federal.form1116?.line4aInterestCents).toBe(
      oracleRoundRational(BigInt(scaledMortgage) * 10_000_000n, regGross, "cents"),
    );
    expect(withInterest.federal.form1116?.line4bInterestCents).toBe(
      oracleRoundRational(BigInt(scaledInvestment) * 25_000_000n, 100_000_000n, "cents"),
    );

    const noInterestDraft: TaxReturnInputDraft = {
      ...baseDraft,
      scheduleA: { realEstateTaxesCents: 1_000_000, charitableCashCents: 8_000_000 },
    };
    const withoutInterest = calculateReturn(noInterestDraft);
    expect(withInterest.federal.form6251?.amtForeignTaxCreditCents).toBeLessThan(
      withoutInterest.federal.form6251?.amtForeignTaxCreditCents ?? 0,
    );
  });
});

it.each([0, 1, 24, 25, 49, 50, 99])("uses combined foreign income at the whole-dollar cutoff with %i extra cents per category", (extra) => {
  const result = calculateReturn({
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 10000000, box2FedWithheldCents: 0 }],
    form1099Ints: [{ id: "i", payer: "B", box1InterestCents: 1000000 }],
    scheduleA: { mortgageInterestCents: 2000000, investmentInterest: { expensesCents: 100000 } },
    foreignBranchIncomeCents: 250000 + extra,
    foreignSection951aIncomeCents: 250000 + extra,
    foreignBranchTaxPaidCents: 50000,
    foreignSection951aTaxPaidCents: 50000,
  });
  expect(result.warnings.some((w) => w.code === "FTC_FORM_1116_LINE_4_INTEREST_REVIEW")).toBe(extra >= 25);
});
