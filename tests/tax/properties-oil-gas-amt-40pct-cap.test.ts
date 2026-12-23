import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { FORM_6251_FIELDS, mapForm6251Fields } from "../../src/export/federal/f6251-fields.js";
import { buildFilingPlan } from "../../src/export/filing-plan/filing-plan.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

type TaxYear = 2022 | 2023 | 2024 | 2025 | 2026;
type OracleStatus = "single" | "mfs";
type OracleMode = "wholeDollar" | "cents";

const dollars = (n: number) => n * 100;

interface StatutoryAmtTable {
  exemptionCents: number;
  phaseoutCents: number;
  rate28ThresholdCents: number;
  phaseoutRateNum: bigint;
  phaseoutRateDen: bigint;
  mfsAddBack: boolean;
}

const STATUTORY_AMT: Record<TaxYear, Record<OracleStatus, StatutoryAmtTable>> = {
  2022: {
    single: {
      exemptionCents: dollars(75_900),
      phaseoutCents: dollars(539_900),
      rate28ThresholdCents: dollars(206_100),
      phaseoutRateNum: 1n,
      phaseoutRateDen: 4n,
      mfsAddBack: false,
    },
    mfs: {
      exemptionCents: dollars(59_050),
      phaseoutCents: dollars(539_900),
      rate28ThresholdCents: dollars(103_050),
      phaseoutRateNum: 1n,
      phaseoutRateDen: 4n,
      mfsAddBack: true,
    },
  },
  2023: {
    single: {
      exemptionCents: dollars(81_300),
      phaseoutCents: dollars(578_150),
      rate28ThresholdCents: dollars(220_700),
      phaseoutRateNum: 1n,
      phaseoutRateDen: 4n,
      mfsAddBack: false,
    },
    mfs: {
      exemptionCents: dollars(63_250),
      phaseoutCents: dollars(578_150),
      rate28ThresholdCents: dollars(110_350),
      phaseoutRateNum: 1n,
      phaseoutRateDen: 4n,
      mfsAddBack: true,
    },
  },
  2024: {
    single: {
      exemptionCents: dollars(85_700),
      phaseoutCents: dollars(609_350),
      rate28ThresholdCents: dollars(232_600),
      phaseoutRateNum: 1n,
      phaseoutRateDen: 4n,
      mfsAddBack: false,
    },
    mfs: {
      exemptionCents: dollars(66_650),
      phaseoutCents: dollars(609_350),
      rate28ThresholdCents: dollars(116_300),
      phaseoutRateNum: 1n,
      phaseoutRateDen: 4n,
      mfsAddBack: true,
    },
  },
  2025: {
    single: {
      exemptionCents: dollars(88_100),
      phaseoutCents: dollars(626_350),
      rate28ThresholdCents: dollars(239_100),
      phaseoutRateNum: 1n,
      phaseoutRateDen: 4n,
      mfsAddBack: false,
    },
    mfs: {
      exemptionCents: dollars(68_500),
      phaseoutCents: dollars(626_350),
      rate28ThresholdCents: dollars(119_550),
      phaseoutRateNum: 1n,
      phaseoutRateDen: 4n,
      mfsAddBack: true,
    },
  },
  2026: {
    single: {
      exemptionCents: dollars(90_100),
      phaseoutCents: dollars(500_000),
      rate28ThresholdCents: dollars(244_500),
      phaseoutRateNum: 1n,
      phaseoutRateDen: 2n,
      mfsAddBack: false,
    },
    mfs: {
      exemptionCents: dollars(70_100),
      phaseoutCents: dollars(500_000),
      rate28ThresholdCents: dollars(122_250),
      phaseoutRateNum: 1n,
      phaseoutRateDen: 2n,
      mfsAddBack: true,
    },
  },
};

function roundDiv(num: bigint, den: bigint, mode: OracleMode): number {
  const neg = num < 0n;
  const abs = neg ? -num : num;
  if (mode === "wholeDollar") {
    const unit = den * 100n;
    const rounded = ((abs * 2n + unit) / (2n * unit)) * 100n;
    return Number(neg ? -rounded : rounded);
  }
  const rounded = (abs * 2n + den) / (2n * den);
  return Number(neg ? -rounded : rounded);
}

function lineVal(cents: number, mode: OracleMode): number {
  return roundDiv(BigInt(cents), 1n, mode);
}

function oracleForm6251Line2tAndAmt(args: {
  taxYear: TaxYear;
  filingStatus: OracleStatus;
  mode: OracleMode;
  agiCents: number;
  qbiDeductionCents: number;
  regularTaxCents: number;
  grossIncomeCents: number;
  operatingExpensesCents: number;
  idcIncurredCents: number;
  isIndependentProducer: boolean;
  electIdcAmortization60Months: boolean;
  privateActivityBondInterestCents: number;
  manualIdcPreferenceCents: number;
}) {
  const { mode, taxYear, filingStatus } = args;
  const tbl = STATUTORY_AMT[taxYear][filingStatus];
  const gross = lineVal(args.grossIncomeCents, mode);
  const opex = lineVal(args.operatingExpensesCents, mode);
  const idcIncurred = lineVal(args.idcIncurredCents, mode);
  const idcDed = args.electIdcAmortization60Months ? roundDiv(BigInt(idcIncurred), 5n, mode) : idcIncurred;

  let rawExcessIdcCents = 0;
  if (!args.electIdcAmortization60Months && idcIncurred > 0) {
    const straightLine10Yr = roundDiv(BigInt(idcIncurred), 10n, mode);
    const excessIdc = Math.max(0, idcIncurred - straightLine10Yr);
    const netIncomeForTest = Math.max(0, gross - opex - idcDed + excessIdc);
    const netOffset = roundDiv(BigInt(netIncomeForTest) * 65n, 100n, mode);
    rawExcessIdcCents = Math.max(0, excessIdc - netOffset);
  }

  const pab = lineVal(args.privateActivityBondInterestCents, mode);
  const manualIdc = lineVal(args.manualIdcPreferenceCents, mode);
  const nonIndependentIdc = args.isIndependentProducer ? 0 : rawExcessIdcCents;
  const independentExcessIdc = args.isIndependentProducer ? rawExcessIdcCents : 0;

  const amtiBase = args.agiCents - args.qbiDeductionCents + pab + manualIdc + nonIndependentIdc;
  const amtiWithout57a2e = amtiBase + independentExcessIdc;
  const exclusionCap40Pct = roundDiv(BigInt(Math.max(0, amtiWithout57a2e)) * 40n, 100n, mode);
  const cappedIndependentIdc = independentExcessIdc > 0 ? Math.max(0, independentExcessIdc - exclusionCap40Pct) : 0;
  const line2tIdcPreferenceCents = manualIdc + nonIndependentIdc + cappedIndependentIdc;
  const amtiBeforeMfs = amtiBase + cappedIndependentIdc;

  const computeTmt = (preMfsAmti: number): { amtiCents: number; tmtCents: number } => {
    const fullPhaseoutSpan = Number((BigInt(tbl.exemptionCents) * tbl.phaseoutRateDen) / tbl.phaseoutRateNum);
    const mfsAddBack = tbl.mfsAddBack
      ? Math.min(
          tbl.exemptionCents,
          roundDiv(
            BigInt(Math.max(0, preMfsAmti - (tbl.phaseoutCents + fullPhaseoutSpan))) * tbl.phaseoutRateNum,
            tbl.phaseoutRateDen,
            mode,
          ),
        )
      : 0;
    const amtiCents = preMfsAmti + mfsAddBack;
    const reduction = roundDiv(BigInt(Math.max(0, amtiCents - tbl.phaseoutCents)) * tbl.phaseoutRateNum, tbl.phaseoutRateDen, mode);
    const exemption = Math.max(0, tbl.exemptionCents - reduction);
    const excess = Math.max(0, amtiCents - exemption);
    if (excess <= 0) return { amtiCents, tmtCents: 0 };
    const tier26 = Math.min(excess, tbl.rate28ThresholdCents);
    const tier28 = Math.max(0, excess - tbl.rate28ThresholdCents);
    const tmtCents = roundDiv(BigInt(tier26) * 26n + BigInt(tier28) * 28n, 100n, mode);
    return { amtiCents, tmtCents };
  };

  const full = computeTmt(amtiBeforeMfs);
  const amtCents = Math.max(0, full.tmtCents - args.regularTaxCents);

  const exclusionPreMfsAmti = args.agiCents - args.qbiDeductionCents + pab;
  const exclusionTriggered = exclusionPreMfsAmti > tbl.exemptionCents || pab > 0;
  const exclusionTmtCents = exclusionTriggered ? computeTmt(exclusionPreMfsAmti).tmtCents : 0;
  const netMinTaxOnExclusionCents = Math.max(0, exclusionTmtCents - args.regularTaxCents);
  const creditGeneratedCents = Math.max(0, amtCents - netMinTaxOnExclusionCents);

  return {
    rawExcessIdcCents,
    cappedIndependentIdc,
    line2tIdcPreferenceCents,
    amtiCents: full.amtiCents,
    tmtCents: full.tmtCents,
    amtCents,
    exclusionTmtCents,
    netMinTaxOnExclusionCents,
    creditGeneratedCents,
  };
}

function makeInput(draft: Partial<TaxReturnInputDraft>) {
  return TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: "none",
    federalDependentCredits: { dependents: [] },
    w2s: [{ id: "w1", owner: "primary", employer: "Employer", box1WagesCents: dollars(400_000), box2FedWithheldCents: dollars(50_000) }],
    ...draft,
  });
}

describe("IRC 57(a)(2)(E)(ii) 40% AMTI cap for independent-producer IDC on Form 6251", () => {
  it("matches statutory AMT across 2022-2026 for a Single filer with $400k wages and $250k independent IDC", () => {
    const expectedByYear: ReadonlyArray<[TaxYear, number]> = [
      [2022, dollars(12_038)],
      [2023, dollars(11_286)],
      [2024, dollars(10_679)],
      [2025, dollars(10_527)],
      [2026, dollars(10_340)],
    ];

    for (const [taxYear, expectedAmtCents] of expectedByYear) {
      const input = makeInput({
        taxYear,
        filingStatus: "single",
        roundingMode: "wholeDollar",
        oilGasBreaks: {
          properties: [
            {
              propertyName: "Permian Working Interest",
              isWorkingInterest: true,
              limitedLiability: false,
              isIndependentProducer: true,
              intangibleDrillingCostsCents: dollars(250_000),
            },
          ],
        },
      });
      const result = calculateReturn(input);
      const plan = buildFilingPlan(input, result);
      const oracle = oracleForm6251Line2tAndAmt({
        taxYear,
        filingStatus: "single",
        mode: "wholeDollar",
        agiCents: result.federal.agiCents,
        qbiDeductionCents: result.federal.qbiDeductionCents,
        regularTaxCents: result.federal.incomeTaxCents,
        grossIncomeCents: 0,
        operatingExpensesCents: 0,
        idcIncurredCents: dollars(250_000),
        isIndependentProducer: true,
        electIdcAmortization60Months: false,
        privateActivityBondInterestCents: 0,
        manualIdcPreferenceCents: 0,
      });

      expect(result.invariants).toEqual([]);
      expect(plan.readyToFile).toBe(true);
      expect(result.federal.oilGasBreaks?.independentProducerExcessIdcCents).toBe(dollars(225_000));
      expect(result.federal.oilGasBreaks?.nonIndependentIdcAmtPreferenceCents).toBe(0);
      expect(result.federal.oilGasBreaks?.totalIdcAmtPreferenceCents).toBe(dollars(75_000));
      expect(result.federal.form6251?.independentProducerIdcAmtPreferenceCents).toBe(dollars(75_000));
      expect(result.federal.form6251?.otherAmtPreferencesCents).toBe(dollars(75_000));
      expect(result.federal.form6251?.amtiCents).toBe(dollars(225_000));
      expect(result.federal.amtCents).toBe(expectedAmtCents);
      expect(result.federal.amtCents).toBe(oracle.amtCents);
      expect(result.federal.form8801).toMatchObject({
        netMinimumTaxOnExclusionItemsCents: 0,
        creditGeneratedCents: expectedAmtCents,
        nextYearCreditAvailableCents: expectedAmtCents,
      });

      const idcWarning = result.warnings.find((w) => w.code === "OIL_GAS_IDC_WORKING_INTEREST");
      expect(idcWarning?.message).toContain("$75,000.00");
      expect(idcWarning?.message).toContain("Form 6251, line 2t");

      const f6251 = mapForm6251Fields(input, result);
      expect(f6251.divergence).toBeUndefined();
      expect(f6251.text[FORM_6251_FIELDS.line2tIntangibleDrillingCosts]).toBe("75,000");
      expect(f6251.text[FORM_6251_FIELDS.line3OtherAdjustments]).toBeUndefined();
    }
  });

  it("keeps Form 6251 line 2t at $0 when independent-producer excess IDC stays at or below the 40% AMTI cap", () => {
    const input = makeInput({
      taxYear: 2025,
      oilGasBreaks: {
        properties: [
          {
            propertyName: "Moderate Working Interest",
            isWorkingInterest: true,
            limitedLiability: false,
            isIndependentProducer: true,
            intangibleDrillingCostsCents: dollars(50_000),
          },
        ],
      },
    });
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    expect(result.federal.oilGasBreaks?.independentProducerExcessIdcCents).toBe(dollars(45_000));
    expect(result.federal.oilGasBreaks?.totalIdcAmtPreferenceCents).toBe(0);
    expect(result.federal.form6251?.independentProducerIdcAmtPreferenceCents).toBeUndefined();
    expect(result.federal.form6251?.otherAmtPreferencesCents).toBeUndefined();
    expect(result.federal.amtCents).toBe(0);
    const idcWarning = result.warnings.find((w) => w.code === "OIL_GAS_IDC_WORKING_INTEREST");
    expect(idcWarning?.message).not.toContain("Form 6251, line 2t");
  });

  it("computes $0 excess IDC preference when electing 60-month IRC 59(e) amortization", () => {
    const input = makeInput({
      taxYear: 2025,
      oilGasBreaks: {
        properties: [
          {
            propertyName: "Amortized Working Interest",
            isWorkingInterest: true,
            limitedLiability: false,
            isIndependentProducer: true,
            intangibleDrillingCostsCents: dollars(250_000),
            electIdcAmortization60Months: true,
          },
        ],
      },
    });
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    expect(result.federal.oilGasBreaks?.totalIdcDeductionCents).toBe(dollars(50_000));
    expect(result.federal.oilGasBreaks?.independentProducerExcessIdcCents).toBe(0);
    expect(result.federal.oilGasBreaks?.totalIdcAmtPreferenceCents).toBe(0);
    expect(result.federal.form6251?.independentProducerIdcAmtPreferenceCents).toBeUndefined();
    expect(result.federal.amtCents).toBe(0);
  });

  it("preserves 100% inclusion for integrated producers and avoids double counting manual IDC preferences", () => {
    const integratedInput = makeInput({
      taxYear: 2025,
      oilGasBreaks: {
        properties: [
          {
            propertyName: "Integrated Well",
            isWorkingInterest: true,
            limitedLiability: false,
            isIndependentProducer: false,
            intangibleDrillingCostsCents: dollars(250_000),
          },
        ],
      },
    });
    const integrated = calculateReturn(integratedInput);
    expect(integrated.federal.oilGasBreaks?.nonIndependentIdcAmtPreferenceCents).toBe(dollars(225_000));
    expect(integrated.federal.oilGasBreaks?.independentProducerExcessIdcCents).toBe(0);
    expect(integrated.federal.oilGasBreaks?.totalIdcAmtPreferenceCents).toBe(dollars(225_000));
    expect(integrated.federal.form6251?.independentProducerIdcAmtPreferenceCents).toBeUndefined();
    expect(integrated.federal.form6251?.otherAmtPreferencesCents).toBe(dollars(225_000));

    const manualPlusIndependent = makeInput({
      taxYear: 2025,
      amtPreferences: { intangibleDrillingCostsCents: dollars(10_000) },
      oilGasBreaks: {
        properties: [
          {
            propertyName: "Independent Well",
            isWorkingInterest: true,
            limitedLiability: false,
            isIndependentProducer: true,
            intangibleDrillingCostsCents: dollars(250_000),
          },
        ],
      },
    });
    const combined = calculateReturn(manualPlusIndependent);
    const combinedOracle = oracleForm6251Line2tAndAmt({
      taxYear: 2025,
      filingStatus: "single",
      mode: "wholeDollar",
      agiCents: combined.federal.agiCents,
      qbiDeductionCents: combined.federal.qbiDeductionCents,
      regularTaxCents: combined.federal.incomeTaxCents,
      grossIncomeCents: 0,
      operatingExpensesCents: 0,
      idcIncurredCents: dollars(250_000),
      isIndependentProducer: true,
      electIdcAmortization60Months: false,
      privateActivityBondInterestCents: 0,
      manualIdcPreferenceCents: dollars(10_000),
    });
    expect(combined.federal.form6251?.independentProducerIdcAmtPreferenceCents).toBe(combinedOracle.cappedIndependentIdc);
    expect(combined.federal.form6251?.otherAmtPreferencesCents).toBe(combinedOracle.line2tIdcPreferenceCents);
    expect(combined.federal.amtCents).toBe(combinedOracle.amtCents);
    expect(combined.federal.form8801?.creditGeneratedCents).toBe(combinedOracle.creditGeneratedCents);
    const f6251 = mapForm6251Fields(manualPlusIndependent, combined);
    expect(f6251.divergence).toBeUndefined();
  });

  it("nets income across all wells and reduces deductions by excess IDC before the 65% test", () => {
    const well = (propertyName: string, isIndependentProducer: boolean, grossIncomeCents: number, idcCents: number) => ({
      propertyName,
      isWorkingInterest: true,
      limitedLiability: false,
      isIndependentProducer,
      percentageDepletionRatePercent: 0,
      grossIncomeCents,
      intangibleDrillingCostsCents: idcCents,
    });
    for (const isIndependent of [true, false]) {
      const oneWell = calculateReturn(
        makeInput({ oilGasBreaks: { properties: [well("Producing", isIndependent, dollars(500_000), dollars(250_000))] } }),
      );
      const twoWells = calculateReturn(
        makeInput({
          oilGasBreaks: {
            properties: [well("Drilling", isIndependent, 0, dollars(250_000)), well("Producing", isIndependent, dollars(500_000), 0)],
          },
        }),
      );
      for (const result of [oneWell, twoWells]) {
        expect(result.invariants).toEqual([]);
        expect(result.federal.oilGasBreaks?.independentProducerExcessIdcCents).toBe(0);
        expect(result.federal.oilGasBreaks?.totalIdcAmtPreferenceCents).toBe(0);
      }
    }
    const partial = calculateReturn(
      makeInput({
        oilGasBreaks: { properties: [well("Drilling", false, 0, dollars(250_000)), well("Producing", false, dollars(100_000), 0)] },
      }),
    );
    expect(partial.federal.oilGasBreaks?.totalIdcAmtPreferenceCents).toBe(dollars(176_250));
    expect(partial.federal.oilGasBreaks?.properties.map((p) => p.idcAmtPreferenceCents)).toEqual([dollars(176_250), 0]);
  });

  it("matches the independent Form 6251 Line 2t and Form 8801 oracle across 2022-2026, Single/MFS, and rounding modes", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<TaxYear>(2022, 2023, 2024, 2025, 2026),
        fc.constantFrom<OracleStatus>("single", "mfs"),
        fc.constantFrom<OracleMode>("wholeDollar", "cents"),
        fc.integer({ min: dollars(200_000), max: dollars(900_000) }),
        fc.nat({ max: dollars(100_000) }),
        fc.nat({ max: dollars(40_000) }),
        fc.integer({ min: dollars(20_000), max: dollars(500_000) }),
        fc.boolean(),
        fc.boolean(),
        fc.nat({ max: dollars(80_000) }),
        (taxYear, filingStatus, roundingMode, wagesCents, grossCents, opexCents, idcCents, isIndependent, elect60Mo, pabCents) => {
          const input = makeInput({
            taxYear,
            filingStatus,
            roundingMode,
            w2s: [{ id: "w1", owner: "primary", employer: "Employer", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
            privateActivityBondInterestCents: pabCents,
            oilGasBreaks: {
              properties: [
                {
                  propertyName: "Property A",
                  isWorkingInterest: true,
                  limitedLiability: false,
                  grossIncomeCents: grossCents,
                  operatingExpensesCents: opexCents,
                  intangibleDrillingCostsCents: idcCents,
                  electIdcAmortization60Months: elect60Mo,
                  isIndependentProducer: isIndependent,
                  percentageDepletionRatePercent: 0,
                },
              ],
            },
          });
          const result = calculateReturn(input);
          const oracle = oracleForm6251Line2tAndAmt({
            taxYear,
            filingStatus,
            mode: roundingMode,
            agiCents: result.federal.agiCents,
            qbiDeductionCents: result.federal.qbiDeductionCents,
            regularTaxCents: result.federal.incomeTaxCents,
            grossIncomeCents: grossCents,
            operatingExpensesCents: opexCents,
            idcIncurredCents: idcCents,
            isIndependentProducer: isIndependent,
            electIdcAmortization60Months: elect60Mo,
            privateActivityBondInterestCents: pabCents,
            manualIdcPreferenceCents: 0,
          });

          expect(result.invariants).toEqual([]);
          expect(result.federal.oilGasBreaks?.totalIdcAmtPreferenceCents).toBe(oracle.line2tIdcPreferenceCents);
          expect(result.federal.form6251?.independentProducerIdcAmtPreferenceCents ?? 0).toBe(oracle.cappedIndependentIdc);
          expect(result.federal.amtCents).toBe(oracle.amtCents);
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
          if (result.federal.form6251) {
            expect(mapForm6251Fields(input, result).divergence).toBeUndefined();
          }
        },
      ),
      { numRuns: 120 },
    );
  });
});
