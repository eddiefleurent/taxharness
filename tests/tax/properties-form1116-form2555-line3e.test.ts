import { describe, expect, it } from "vitest";
import { FORM_1116_FIELDS, mapForm1116Fields } from "../../src/export/federal/f1116-fields.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import type { ExportReconciliationIssue } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { reconcileSupportingForms } from "../../src/export/reconcile/runtime-reconcile-supporting.js";
import { type FilingStatus, type RoundingMode, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { ROUNDING_MODES, runProperty, type SeededRng } from "../helpers/property-harness.js";

const FEIE_LIMIT_2025_CENTS = 13_000_000;
const HOUSING_BASE_2025_CENTS = 2_080_000;
const HOUSING_CAP_2025_CENTS = 3_900_000;
const STANDARD_DEDUCTION_2025_CENTS: Record<"single" | "mfj" | "mfs", number> = { single: 1_575_000, mfj: 3_150_000, mfs: 1_575_000 };

function oracleLine(cents: number, mode: RoundingMode): number {
  if (mode === "cents") return cents;
  const sign = cents < 0 ? -1 : 1;
  return sign * Math.floor((Math.abs(cents) + 50) / 100) * 100;
}

function oracleRational(num: bigint, den: bigint, mode: RoundingMode): number {
  if (den <= 0n || num <= 0n) return 0;
  if (mode === "cents") return Number((2n * num + den) / (2n * den));
  return Number(((num + 50n * den) / (100n * den)) * 100n);
}

function oracleRatioString(numCents: number, denCents: number): string {
  if (numCents <= 0 || denCents <= 0) return "0.0000";
  if (numCents >= denCents) return "1.0000";
  const num = BigInt(numCents);
  const den = BigInt(denCents);
  const scaled = (num * 10_000n * 2n + den) / (den * 2n);
  if (scaled >= 10_000n) return "1.0000";
  return `0.${scaled.toString().padStart(4, "0")}`;
}

function oracleForm1116Basket(args: {
  foreignIncomeCents: number;
  grossForeignIncomeCents?: number;
  worldwideGrossBeforeFloorCents: number;
  deductionCents: number;
  worldwideTaxableCents: number;
  usTaxCents: number;
  foreignTaxPaidCents: number;
  mode: RoundingMode;
}) {
  const foreignIncome = oracleLine(args.foreignIncomeCents, args.mode);
  const line3d = oracleLine(args.grossForeignIncomeCents ?? args.foreignIncomeCents, args.mode);
  const line3e = Math.max(line3d, Math.max(0, args.worldwideGrossBeforeFloorCents));
  const ded = oracleLine(Math.max(0, args.deductionCents), args.mode);
  const line3g =
    ded > 0 && line3d > 0 && line3e > 0 ? Math.min(ded, oracleRational(BigInt(ded) * BigInt(line3d), BigInt(line3e), args.mode)) : 0;
  const netForeign = Math.max(0, foreignIncome - line3g);
  const taxable = Math.max(0, args.worldwideTaxableCents);
  const capped = Math.min(netForeign, taxable);
  const usTax = Math.max(0, args.usTaxCents);
  const line21 =
    taxable > 0 && usTax > 0 && capped > 0
      ? Math.min(usTax, oracleRational(BigInt(usTax) * BigInt(capped), BigInt(taxable), args.mode))
      : 0;
  const paid = oracleLine(args.foreignTaxPaidCents, args.mode);
  const allowedCreditCents = Math.min(paid, line21);
  return { line3e, line3g, line3f: oracleRatioString(line3d, line3e), netForeign, line21, allowedCreditCents };
}

function runAndReconcile(draft: TaxReturnInputDraft) {
  const parsed = TaxReturnInputSchema.parse(draft);
  const result = calculateReturn(parsed);
  const mapped = mapForm1116Fields(parsed, result);
  const copies = [mapped, ...(mapped.extraCopies?.map((copy) => copy.values) ?? [])];
  const issues: ExportReconciliationIssue[] = [];
  reconcileSupportingForms(result, { f1116: copies }, issues, parsed);
  return { parsed, result, mapped, issues };
}

describe("Form 1116 Line 3e adds back Form 2555 exclusions", () => {
  it("matches the 2025 single reproduction: Line 3e = $200,000, Line 3g = $1,575, credit = $4,422, readyToFile = true", () => {
    const { parsed, result, mapped, issues } = runAndReconcile({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "Global Co", box1WagesCents: 18_000_000, box2FedWithheldCents: 1_000_000 }],
      form1099Divs: [
        {
          id: "d1",
          payer: "Foreign Fund",
          box1aOrdinaryDividendsCents: 2_000_000,
          box1bQualifiedDividendsCents: 0,
          box7ForeignTaxPaidCents: 500_000,
          foreignPassiveIncomeCents: 2_000_000,
        },
      ],
      foreignEarnedIncome: [
        { owner: "primary", qualifyingTest: "bona_fide_residence", qualifyingDays: 365, foreignEarnedWagesCents: 18_000_000 },
      ],
    });
    expect(result.invariants).toEqual([]);
    expect(filingReadiness(parsed, result).status).toBe("ready");
    expect(result.federal.totalIncomeCents).toBe(7_000_000);
    expect(result.federal.form2555?.netExclusionCents).toBe(13_000_000);
    const f1116 = result.federal.form1116;
    expect(f1116 !== undefined).toBe(true);
    expect(f1116?.worldwideGrossIncomeCents).toBe(20_000_000);
    expect(f1116?.allocatedDeductionCents).toBe(157_500);
    expect(f1116?.limitationCents).toBe(442_200);
    expect(f1116?.allowedCreditCents).toBe(442_200);
    expect(result.federal.foreignTaxCreditCents).toBe(442_200);
    expect(mapped.divergence).toBeUndefined();
    expect(mapped.text[FORM_1116_FIELDS.line3eColA]).toBe("200,000");
    expect(mapped.text[FORM_1116_FIELDS.line3fColA]).toBe("0.1000");
    expect(mapped.text[FORM_1116_FIELDS.line3gColA]).toBe("1,575");
    expect(mapped.text[FORM_1116_FIELDS.line21Limitation]).toBe("4,422");
    expect(mapped.text[FORM_1116_FIELDS.line35ForeignTaxCredit]).toBe("4,422");
    expect(issues).toEqual([]);
  });

  it("matches the independent Line 3e, 3g, and 21 oracle across single, MFJ, and MFS returns and both rounding modes", () => {
    const statuses: readonly ("single" | "mfj" | "mfs")[] = ["single", "mfj", "mfs"];
    runProperty({
      name: "form1116-line3e-form2555-statuses",
      runs: 120,
      baseSeed: 0x1116_2555,
      generate: (rng: SeededRng) => {
        const filingStatus = rng.pick(statuses);
        const roundingMode = rng.pick(ROUNDING_MODES);
        const primaryWagesCents = rng.int(140_000, 220_000) * 100 + rng.pick([0, 49, 50, 51, 99]);
        const spouseWagesCents = filingStatus === "single" ? 0 : rng.int(60_000, 160_000) * 100 + rng.pick([0, 49, 50, 51, 99]);
        const passiveDivCents = rng.int(5_000, 30_000) * 100 + rng.pick([0, 49, 50, 51, 99]);
        const passiveTaxCents = rng.int(1_000, 8_000) * 100 + rng.pick([0, 49, 50, 51, 99]);
        const housingExpensesCents = rng.bool(0.5) ? rng.int(22_000, 42_000) * 100 : 0;
        const disallowedDeductionsCents = rng.bool(0.4) ? rng.int(500, 3_000) * 100 : 0;
        return {
          filingStatus,
          roundingMode,
          primaryWagesCents,
          spouseWagesCents,
          passiveDivCents,
          passiveTaxCents,
          housingExpensesCents,
          disallowedDeductionsCents,
        };
      },
      check: (c) => {
        const includeSpouse = c.filingStatus === "mfj";
        const w2s = [
          { id: "w-p", owner: "primary" as const, employer: "Co", box1WagesCents: c.primaryWagesCents, box2FedWithheldCents: 0 },
          ...(c.spouseWagesCents > 0
            ? [{ id: "w-s", owner: "spouse" as const, employer: "SpCo", box1WagesCents: c.spouseWagesCents, box2FedWithheldCents: 0 }]
            : []),
        ];
        const foreignEarnedIncome = [
          {
            owner: "primary" as const,
            qualifyingTest: "bona_fide_residence" as const,
            qualifyingDays: 365,
            foreignEarnedWagesCents: c.primaryWagesCents,
            housingExpensesCents: c.housingExpensesCents,
            deductionsAllocableToExcludedIncomeCents: c.disallowedDeductionsCents,
          },
          ...(c.spouseWagesCents > 0
            ? [
                {
                  owner: "spouse" as const,
                  qualifyingTest: "bona_fide_residence" as const,
                  qualifyingDays: 365,
                  foreignEarnedWagesCents: c.spouseWagesCents,
                },
              ]
            : []),
        ];
        const { result, mapped, issues } = runAndReconcile({
          taxYear: 2025,
          filingStatus: c.filingStatus,
          roundingMode: c.roundingMode,
          state: "none",
          w2s,
          form1099Divs: [
            {
              id: "d-p",
              owner: "primary",
              payer: "Fund",
              box1aOrdinaryDividendsCents: c.passiveDivCents,
              box1bQualifiedDividendsCents: 0,
              box7ForeignTaxPaidCents: c.passiveTaxCents,
              foreignPassiveIncomeCents: c.passiveDivCents,
            },
          ],
          foreignEarnedIncome,
        });
        expect(result.invariants).toEqual([]);
        const pWages = oracleLine(c.primaryWagesCents, c.roundingMode);
        const sWages = includeSpouse ? oracleLine(c.spouseWagesCents, c.roundingMode) : 0;
        const pHousingRaw = oracleLine(c.housingExpensesCents, c.roundingMode);
        const pHousingExcl = Math.min(Math.max(0, Math.min(pHousingRaw, HOUSING_CAP_2025_CENTS) - HOUSING_BASE_2025_CENTS), pWages);
        const pFeie = Math.min(FEIE_LIMIT_2025_CENTS, pWages - pHousingExcl);
        const pDisallowed = Math.min(oracleLine(c.disallowedDeductionsCents, c.roundingMode), pFeie + pHousingExcl);
        const sFeie = includeSpouse ? Math.min(FEIE_LIMIT_2025_CENTS, sWages) : 0;
        const expectedAddBack = pFeie + pHousingExcl - pDisallowed + sFeie;
        const expectedTotalWages = oracleLine(c.primaryWagesCents + (includeSpouse ? c.spouseWagesCents : 0), c.roundingMode);
        const expectedDivs = oracleLine(c.passiveDivCents, c.roundingMode);
        const expectedWorldwideGross = expectedTotalWages + expectedDivs;
        expect(result.federal.totalIncomeCents).toBe(expectedWorldwideGross - expectedAddBack);

        const oracle = oracleForm1116Basket({
          foreignIncomeCents: c.passiveDivCents,
          worldwideGrossBeforeFloorCents: expectedWorldwideGross,
          deductionCents: STANDARD_DEDUCTION_2025_CENTS[c.filingStatus],
          worldwideTaxableCents: result.federal.taxableIncomeCents,
          usTaxCents: result.federal.incomeTaxCents,
          foreignTaxPaidCents: c.passiveTaxCents,
          mode: c.roundingMode,
        });
        const f1116 = result.federal.form1116;
        expect(f1116 !== undefined).toBe(true);
        expect(f1116?.worldwideGrossIncomeCents).toBe(oracle.line3e);
        expect(f1116?.allocatedDeductionCents).toBe(oracle.line3g);
        expect(f1116?.limitationCents).toBe(oracle.line21);
        expect(f1116?.allowedCreditCents).toBe(oracle.allowedCreditCents);
        expect(mapped.divergence).toBeUndefined();
        expect(mapped.text[FORM_1116_FIELDS.line3eColA]).toBe(formatIrsDollarString(oracle.line3e, c.roundingMode));
        expect(mapped.text[FORM_1116_FIELDS.line3fColA]).toBe(oracle.line3f);
        expect(mapped.text[FORM_1116_FIELDS.line3gColA]).toBe(formatIrsDollarString(oracle.line3g, c.roundingMode));
        expect(mapped.text[FORM_1116_FIELDS.line21Limitation]).toBe(formatIrsDollarString(oracle.line21, c.roundingMode));
        expect(issues).toEqual([]);
      },
    });
  });

  it("applies pre-exclusion worldwide gross income across all regular baskets (passive, general, foreign branch, section 951A) and AMT baskets", () => {
    for (const roundingMode of ROUNDING_MODES) {
      const { result, mapped, issues } = runAndReconcile({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode,
        state: "none",
        w2s: [{ id: "w1", owner: "primary", employer: "Global Co", box1WagesCents: 26_000_000, box2FedWithheldCents: 0 }],
        isoBargainElementCents: 12_000_000,
        form1099Divs: [
          {
            id: "d1",
            owner: "primary",
            payer: "Foreign Fund",
            box1aOrdinaryDividendsCents: 2_000_000,
            box1bQualifiedDividendsCents: 0,
            box7ForeignTaxPaidCents: 600_000,
            foreignPassiveIncomeCents: 2_000_000,
          },
        ],
        foreignGeneralIncomeCents: 16_000_000,
        foreignGeneralTaxPaidCents: 2_000_000,
        foreignBranchIncomeCents: 3_000_000,
        foreignBranchTaxPaidCents: 700_000,
        foreignSection951aIncomeCents: 1_500_000,
        foreignSection951aTaxPaidCents: 400_000,
        foreignEarnedIncome: [
          { owner: "primary", qualifyingTest: "bona_fide_residence", qualifyingDays: 365, foreignEarnedWagesCents: 16_000_000 },
        ],
      });
      expect(result.invariants).toEqual([]);
      expect(result.federal.totalIncomeCents).toBe(15_000_000);
      const expectedLine3e = 28_000_000;
      const enteredIncomes = [2_000_000, 16_000_000, 3_000_000, 1_500_000];
      const baskets = [
        result.federal.form1116,
        result.federal.form1116General,
        result.federal.form1116ForeignBranch,
        result.federal.form1116Section951a,
      ];
      for (const [index, basket] of baskets.entries()) {
        expect(basket !== undefined).toBe(true);
        expect(basket?.worldwideGrossIncomeCents).toBe(expectedLine3e);
        expect(basket?.grossForeignIncomeCents).toBe(enteredIncomes[index]);
        const oracle = oracleForm1116Basket({
          foreignIncomeCents: basket?.foreignPassiveIncomeCents ?? 0,
          grossForeignIncomeCents: enteredIncomes[index] ?? 0,
          worldwideGrossBeforeFloorCents: expectedLine3e,
          deductionCents: result.federal.deductionCents,
          worldwideTaxableCents: result.federal.taxableIncomeCents,
          usTaxCents: result.federal.incomeTaxCents,
          foreignTaxPaidCents: basket?.foreignTaxPaidCents ?? 0,
          mode: roundingMode,
        });
        expect(basket?.allocatedDeductionCents).toBe(oracle.line3g);
        expect(basket?.limitationCents).toBe(oracle.line21);
      }
      expect(mapped.divergence).toBeUndefined();
      expect(mapped.text[FORM_1116_FIELDS.line3eColA]).toBe(formatIrsDollarString(expectedLine3e, roundingMode));
      expect(mapped.extraCopies?.length).toBe(3);
      for (const copy of mapped.extraCopies ?? []) {
        expect(copy.values.text[FORM_1116_FIELDS.line3eColA]).toBe(formatIrsDollarString(expectedLine3e, roundingMode));
      }
      expect(issues).toEqual([]);

      const f6251 = result.federal.form6251;
      expect(f6251 !== undefined).toBe(true);
      const amtLine3e = expectedLine3e + 12_000_000;
      const amtDed = Math.max(0, result.federal.deductionCents - (f6251?.deductionAddBackCents ?? 0));
      const amtOracleCredits = baskets.map(
        (basket, index) =>
          oracleForm1116Basket({
            foreignIncomeCents: basket?.foreignPassiveIncomeCents ?? 0,
            grossForeignIncomeCents: enteredIncomes[index] ?? 0,
            worldwideGrossBeforeFloorCents: amtLine3e,
            deductionCents: amtDed,
            worldwideTaxableCents: f6251?.amtiCents ?? 0,
            usTaxCents: f6251?.tentativeMinimumTaxBeforeFtcCents ?? 0,
            foreignTaxPaidCents: basket?.foreignTaxPaidCents ?? 0,
            mode: roundingMode,
          }).allowedCreditCents,
      );
      const expectedAmtFtc = Math.min(
        f6251?.tentativeMinimumTaxBeforeFtcCents ?? 0,
        amtOracleCredits.reduce((acc, v) => acc + v, 0),
      );
      expect(f6251?.amtForeignTaxCreditCents).toBe(expectedAmtFtc);
    }
  });

  it("excludes Form 2555 housing deduction (Schedule 1 Line 24j), supports manual form2555 entries, and keeps zero add-back for non-qualifying filers", () => {
    const selfEmployed = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      scheduleCNetProfitCents: 18_000_000,
      form1099Divs: [
        {
          id: "d1",
          payer: "Fund",
          box1aOrdinaryDividendsCents: 2_000_000,
          box1bQualifiedDividendsCents: 0,
          box7ForeignTaxPaidCents: 500_000,
          foreignPassiveIncomeCents: 2_000_000,
        },
      ],
      foreignEarnedIncome: [
        {
          owner: "primary",
          qualifyingTest: "bona_fide_residence",
          qualifyingDays: 365,
          foreignSelfEmploymentIncomeCents: 18_000_000,
          housingExpensesCents: 3_500_000,
        },
      ],
    });
    expect(selfEmployed.invariants).toEqual([]);
    expect((selfEmployed.federal.form2555?.housingDeductionCents ?? 0) > 0).toBe(true);
    expect(selfEmployed.federal.form2555?.housingExclusionCents).toBe(0);
    expect(selfEmployed.federal.form2555?.netExclusionCents).toBe(13_000_000);
    expect(selfEmployed.federal.form1116?.worldwideGrossIncomeCents).toBe(20_000_000);

    const manual = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 5_000_000, box2FedWithheldCents: 0 }],
      form1099Divs: [
        {
          id: "d1",
          payer: "Fund",
          box1aOrdinaryDividendsCents: 2_000_000,
          box1bQualifiedDividendsCents: 0,
          box7ForeignTaxPaidCents: 500_000,
          foreignPassiveIncomeCents: 2_000_000,
        },
      ],
      form2555: {
        foreignEarnedIncomeExclusionCents: 10_000_000,
        foreignHousingExclusionCents: 1_500_000,
        disallowedDeductionsCents: 500_000,
      },
    });
    expect(manual.invariants).toEqual([]);
    expect(manual.federal.totalIncomeCents).toBe(7_000_000);
    expect(manual.federal.form1116?.worldwideGrossIncomeCents).toBe(18_000_000);

    const nonQualifying = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 }],
      form1099Divs: [
        {
          id: "d1",
          payer: "Fund",
          box1aOrdinaryDividendsCents: 2_000_000,
          box1bQualifiedDividendsCents: 0,
          box7ForeignTaxPaidCents: 500_000,
          foreignPassiveIncomeCents: 2_000_000,
        },
      ],
      foreignEarnedIncome: [
        {
          owner: "primary",
          qualifyingTest: "physical_presence",
          qualifyingDays: 329,
          physicalPresenceFullDays: 329,
          foreignEarnedWagesCents: 10_000_000,
        },
      ],
    });
    expect(nonQualifying.invariants).toEqual([]);
    expect(nonQualifying.federal.totalIncomeCents).toBe(12_000_000);
    expect(nonQualifying.federal.form1116?.worldwideGrossIncomeCents).toBe(12_000_000);
  });

  it("leaves a business loss out of line 3e and never lets line 3e fall below the foreign income", () => {
    const withLoss = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      scheduleCNetProfitCents: -15_000_000,
      form1099Divs: [
        {
          id: "d1",
          payer: "Fund",
          box1aOrdinaryDividendsCents: 3_000_000,
          box1bQualifiedDividendsCents: 0,
          box7ForeignTaxPaidCents: 400_000,
          foreignPassiveIncomeCents: 3_000_000,
        },
      ],
      form2555: { foreignEarnedIncomeExclusionCents: 2_000_000 },
    });
    expect(withLoss.invariants).toEqual([]);
    expect(withLoss.federal.totalIncomeCents).toBe(-12_000_000);
    expect(withLoss.federal.form1116?.worldwideGrossIncomeCents).toBe(5_000_000);
    expect(withLoss.federal.form1116?.allocatedDeductionCents).toBe(945_000);

    const floored = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      scheduleCNetProfitCents: -15_000_000,
      foreignPassiveIncomeCents: 3_000_000,
      form1099Divs: [{ id: "d1", payer: "Fund", box1aOrdinaryDividendsCents: 1_000_000, box7ForeignTaxPaidCents: 400_000 }],
    });
    expect(floored.invariants).toEqual([]);
    expect(floored.federal.form1116?.worldwideGrossIncomeCents).toBe(3_000_000);
    expect(floored.federal.form1116?.allocatedDeductionCents).toBe(STANDARD_DEDUCTION_2025_CENTS.single);
  });

  it("leaves returns without Form 2555 exclusions unchanged across filing statuses", () => {
    const statuses: readonly FilingStatus[] = ["single", "mfj", "mfs", "hoh"];
    for (const filingStatus of statuses) {
      const result = calculateReturn({
        taxYear: 2025,
        filingStatus,
        roundingMode: "cents",
        state: "none",
        w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 15_000_000, box2FedWithheldCents: 0 }],
        form1099Divs: [
          {
            id: "d1",
            owner: "primary",
            payer: "Fund",
            box1aOrdinaryDividendsCents: 2_000_000,
            box1bQualifiedDividendsCents: 0,
            box7ForeignTaxPaidCents: 500_000,
            foreignPassiveIncomeCents: 2_000_000,
          },
        ],
      });
      expect(result.invariants).toEqual([]);
      expect(result.federal.form1116?.worldwideGrossIncomeCents).toBe(result.federal.totalIncomeCents);
    }
  });
});
