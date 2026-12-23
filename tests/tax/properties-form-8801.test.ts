import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { rollForward } from "../../src/tax/carryover-ledger.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { passThroughTransferLines } from "../../src/tax/pass-through-transfer-lines.js";

const dollars = (n: number) => n * 100;
const w2 = (cents: number) => [
  { id: "w", employer: "Employer", owner: "primary" as const, box1WagesCents: cents, box2FedWithheldCents: 0 },
];

function base(extra: Record<string, unknown>) {
  return TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", w2s: w2(dollars(200_000)), ...extra });
}

describe("Form 8801 minimum tax credit (IRC 53; Form 8801 Parts I and II)", () => {
  it("turns AMT caused only by an ISO bargain element (a deferral item) entirely into next year's credit", () => {
    const r = calculateReturn(base({ isoBargainElementCents: dollars(300_000) }));
    expect(r.federal.amtCents).toBeGreaterThan(0);
    expect(r.federal.form8801).toMatchObject({
      netMinimumTaxOnExclusionItemsCents: 0,
      creditGeneratedCents: r.federal.amtCents,
      nextYearCreditAvailableCents: r.federal.amtCents,
    });
  });

  it("generates no credit when exclusion items such as private activity bond interest cause the AMT", () => {
    const r = calculateReturn(base({ privateActivityBondInterestCents: dollars(400_000) }));
    expect(r.federal.amtCents).toBeGreaterThan(0);
    expect(r.federal.form8801).toBeUndefined();
    expect(r.federal.amtCreditCarryforwardOutCents).toBe(0);
  });

  it("uses the credit next year up to regular tax minus tentative minimum tax and carries the rest forward", () => {
    const year1 = base({ isoBargainElementCents: dollars(300_000) });
    const r1 = calculateReturn(year1);
    const seed = rollForward(r1, year1);
    expect(seed.priorYearAmtCreditCents).toBe(r1.federal.form8801?.nextYearCreditAvailableCents);
    const r2 = calculateReturn({ ...seed, w2s: w2(dollars(300_000)) });
    const f = r2.federal.form8801;
    const available = r1.federal.amtCents;
    expect(f?.priorCreditAvailableCents).toBe(available);
    expect(f?.creditAllowedCents).toBe(Math.min(available, f?.creditLimitCents ?? -1));
    expect(r2.federal.priorYearAmtCreditUsedCents).toBe(f?.creditAllowedCents);
    expect(f?.nextYearCreditAvailableCents).toBe(available - (f?.creditAllowedCents ?? 0));
  });

  it("flags ISO shares exercised in an earlier year and sold this year for the line 2k adjustment", () => {
    const r = calculateReturn(
      base({
        capitalLots: [
          {
            id: "lot",
            source: "1099-b",
            broker: "Broker",
            term: "long",
            description: "ISO shares",
            dateAcquired: "2022-03-01",
            dateSold: "2025-06-01",
            proceedsCents: dollars(50_000),
            costBasisCents: dollars(10_000),
          },
        ],
        equityCompFacts: [{ id: "f", lotId: "lot", plan: "iso", actualCostCents: dollars(10_000), acquisitionFmvCents: dollars(30_000) }],
      }),
    );
    expect(r.warnings.map((w) => w.code)).toContain("FORM_8801_ISO_DISPOSITION_ADJUSTMENT");
  });
});

describe("Form 8801 credit generated equals the AMT not explained by exclusion items", () => {
  it("matches the AMT of the same return with every deferral item removed", () => {
    fc.assert(
      fc.property(
        fc.nat({ max: dollars(500_000) }),
        fc.nat({ max: dollars(300_000) }),
        fc.integer({ min: -dollars(50_000), max: dollars(200_000) }),
        fc.nat({ max: dollars(100_000) }),
        fc.integer({ min: dollars(50_000), max: dollars(600_000) }),
        (iso, pab, depreciation, depletion, wages) => {
          const prefs = { depreciationAdjustmentCents: depreciation, depletionPreferenceCents: depletion };
          const full = calculateReturn(
            base({ w2s: w2(wages), isoBargainElementCents: iso, privateActivityBondInterestCents: pab, amtPreferences: prefs }),
          );
          const exclusionOnly = calculateReturn(
            base({ w2s: w2(wages), privateActivityBondInterestCents: pab, amtPreferences: { depletionPreferenceCents: depletion } }),
          );
          const generated = Math.max(0, full.federal.amtCents - exclusionOnly.federal.amtCents);
          expect(full.federal.form8801?.creditGeneratedCents ?? 0).toBe(generated);
          expect(full.federal.form8801?.nextYearCreditAvailableCents ?? 0).toBe(generated);
          expect(generated).toBeLessThanOrEqual(full.federal.amtCents);
        },
      ),
      { numRuns: 60 },
    );
  });
});

type OracleMode = "wholeDollar" | "cents";

function roundRationalForMode(num: bigint, den: bigint, mode: OracleMode): number {
  const neg = num < 0n;
  const abs = neg ? -num : num;
  if (mode === "wholeDollar") {
    const unit = den * 100n;
    const rounded = Number(((abs * 2n + unit) / (unit * 2n)) * 100n);
    return neg ? -rounded : rounded;
  }
  const rounded = Number((abs * 2n + den) / (den * 2n));
  return neg ? -rounded : rounded;
}

function roundLineForMode(cents: number, mode: OracleMode): number {
  return roundRationalForMode(BigInt(cents), 1n, mode);
}

function oracle2025SingleForm8801PartOne(args: {
  mode: OracleMode;
  agiCents: number;
  qbiDeductionCents: number;
  regularTaxCents: number;
  fullAmtCents: number;
  oilGasCostDepletionCents: number;
  oilGasBasisBeforeDepletionCents: number;
  manualDepletionPreferenceCents: number;
  privateActivityBondInterestCents: number;
}): { exclusionTmtCents: number; netMinTaxOnExclusionCents: number; creditGeneratedCents: number } {
  const { mode } = args;
  const allowedDepletion = roundLineForMode(args.oilGasCostDepletionCents, mode);
  const basis = roundLineForMode(args.oilGasBasisBeforeDepletionCents, mode);
  const oilGasExcessDepletion = Math.max(0, allowedDepletion - basis);
  const pab = roundLineForMode(args.privateActivityBondInterestCents, mode);
  const manualDepletion = roundLineForMode(args.manualDepletionPreferenceCents, mode);
  const exclusionPreferences = pab + manualDepletion + oilGasExcessDepletion;
  const exclusionAmti = args.agiCents - args.qbiDeductionCents + exclusionPreferences;
  const baseExemption = 8_810_000;
  const phaseoutThreshold = 62_635_000;
  const rate28Threshold = 23_910_000;
  const exclusionTmtCents =
    exclusionAmti <= baseExemption && exclusionPreferences === 0
      ? 0
      : (() => {
          const excessOverPhaseout = Math.max(0, exclusionAmti - phaseoutThreshold);
          const exemptionReduction = roundRationalForMode(BigInt(excessOverPhaseout), 4n, mode);
          const exemption = Math.max(0, baseExemption - exemptionReduction);
          const amtExcess = Math.max(0, exclusionAmti - exemption);
          const tier26 = Math.min(amtExcess, rate28Threshold);
          const tier28 = Math.max(0, amtExcess - rate28Threshold);
          return roundRationalForMode(BigInt(tier26) * 26n + BigInt(tier28) * 28n, 100n, mode);
        })();
  const netMinTaxOnExclusionCents = Math.max(0, exclusionTmtCents - args.regularTaxCents);
  const creditGeneratedCents = Math.max(0, args.fullAmtCents - netMinTaxOnExclusionCents);
  return { exclusionTmtCents, netMinTaxOnExclusionCents, creditGeneratedCents };
}

describe("Form 8801 Part I oil and gas excess IDC deferral (IRC 53(d)(1)(B)(ii); IRC 57(a)(1)-(2))", () => {
  it("preserves the full $72,515.00 minimum tax credit carryforward on the 2025 Single IDC regression case", () => {
    const year1Input = base({
      roundingMode: "wholeDollar",
      w2s: w2(dollars(400_000)),
      oilGasBreaks: {
        properties: [
          {
            propertyName: "Non-independent working interest",
            isWorkingInterest: true,
            limitedLiability: false,
            isIndependentProducer: false,
            intangibleDrillingCostsCents: dollars(350_000),
          },
        ],
      },
    });
    const year1 = calculateReturn(year1Input);
    expect(year1.federal.oilGasBreaks?.totalIdcAmtPreferenceCents).toBe(dollars(315_000));
    expect(year1.federal.oilGasBreaks?.totalExcessDepletionAmtPreferenceCents).toBe(0);
    expect(year1.federal.amtCents).toBe(7_251_500);
    expect(year1.federal.form8801).toMatchObject({
      exclusionTentativeMinimumTaxCents: 0,
      netMinimumTaxOnExclusionItemsCents: 0,
      creditGeneratedCents: 7_251_500,
      nextYearCreditAvailableCents: 7_251_500,
    });
    const seed = rollForward(year1, year1Input);
    expect(seed.priorYearAmtCreditCents).toBe(7_251_500);
    const year2 = calculateReturn({ ...seed, w2s: w2(dollars(400_000)) });
    expect(year2.federal.form8801?.priorCreditAvailableCents).toBe(7_251_500);
    expect(passThroughTransferLines(year2.federal)).toContainEqual(["Form 8801", "21", "Minimum tax credit available", 7_251_500]);
    expect(year2.federal.priorYearAmtCreditUsedCents).toBeGreaterThan(0);
  });

  it("matches an independent IRC 53(d)(1)(B)(ii) Part I oracle for non-independent oil and gas returns across rounding modes", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<OracleMode>("wholeDollar", "cents"),
        fc.integer({ min: dollars(150_000), max: dollars(650_000) }),
        fc.nat({ max: dollars(120_000) }),
        fc.nat({ max: dollars(60_000) }),
        fc.integer({ min: dollars(50_000), max: dollars(400_000) }),
        fc.nat({ max: dollars(150_000) }),
        fc.nat({ max: dollars(100_000) }),
        fc.boolean(),
        fc.nat({ max: dollars(100_000) }),
        fc.nat({ max: dollars(80_000) }),
        fc.nat({ max: dollars(80_000) }),
        (
          roundingMode,
          wagesCents,
          grossIncomeCents,
          operatingExpensesCents,
          idcCents,
          costDepletionCents,
          basisCents,
          includeManualPrefs,
          manualIdcCents,
          manualDepletionCents,
          pabCents,
        ) => {
          const input = base({
            roundingMode,
            w2s: w2(wagesCents),
            privateActivityBondInterestCents: pabCents,
            ...(includeManualPrefs && {
              amtPreferences: { intangibleDrillingCostsCents: manualIdcCents, depletionPreferenceCents: manualDepletionCents },
            }),
            oilGasBreaks: {
              properties: [
                {
                  propertyName: "Working Interest A",
                  isWorkingInterest: true,
                  limitedLiability: false,
                  isIndependentProducer: false,
                  grossIncomeCents,
                  operatingExpensesCents,
                  intangibleDrillingCostsCents: idcCents,
                  costDepletionCents,
                  adjustedBasisBeforeDepletionCents: basisCents,
                },
              ],
            },
          });
          const result = calculateReturn(input);
          const oracle = oracle2025SingleForm8801PartOne({
            mode: roundingMode,
            agiCents: result.federal.agiCents,
            qbiDeductionCents: result.federal.qbiDeductionCents,
            regularTaxCents: result.federal.incomeTaxCents,
            fullAmtCents: result.federal.amtCents,
            oilGasCostDepletionCents: costDepletionCents,
            oilGasBasisBeforeDepletionCents: basisCents,
            manualDepletionPreferenceCents: includeManualPrefs ? manualDepletionCents : 0,
            privateActivityBondInterestCents: pabCents,
          });
          if (oracle.creditGeneratedCents > 0) {
            expect(result.federal.form8801).toMatchObject({
              exclusionTentativeMinimumTaxCents: oracle.exclusionTmtCents,
              netMinimumTaxOnExclusionItemsCents: oracle.netMinTaxOnExclusionCents,
              creditGeneratedCents: oracle.creditGeneratedCents,
              nextYearCreditAvailableCents: oracle.creditGeneratedCents,
            });
          } else {
            expect(result.federal.form8801).toBeUndefined();
          }
          const seed = rollForward(result, input);
          expect(seed.priorYearAmtCreditCents).toBe(oracle.creditGeneratedCents);
        },
      ),
      { numRuns: 100 },
    );
  });
});
