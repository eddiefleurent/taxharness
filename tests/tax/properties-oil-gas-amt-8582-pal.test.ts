import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { FORM_6251_FIELDS, mapForm6251Fields } from "../../src/export/federal/f6251-fields.js";
import { buildFilingPlan } from "../../src/export/filing-plan/filing-plan.js";
import { TAX_YEARS, type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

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

function oraclePassiveOilGasAmt(args: {
  taxYear: TaxYear;
  filingStatus: OracleStatus;
  mode: OracleMode;
  agiCents: number;
  qbiDeductionCents: number;
  regularTaxCents: number;
  passiveIncomeCents: number;
  grossIncomeCents: number;
  operatingExpensesCents: number;
  idcIncurredCents: number;
  isIndependentProducer: boolean;
  disposedAll: boolean;
}) {
  const { taxYear, filingStatus, mode } = args;
  const tbl = STATUTORY_AMT[taxYear][filingStatus];
  const passiveInc = lineVal(args.passiveIncomeCents, mode);
  const gross = lineVal(args.grossIncomeCents, mode);
  const opex = lineVal(args.operatingExpensesCents, mode);
  const idc = lineVal(args.idcIncurredCents, mode);
  const straightLine10Yr = idc > 0 ? roundDiv(BigInt(idc), 10n, mode) : 0;
  const excessIdc = Math.max(0, idc - straightLine10Yr);
  const amtOilGasNet = Math.max(0, gross - opex - idc + excessIdc);
  const rawExcessIdcPref = Math.max(0, excessIdc - roundDiv(BigInt(amtOilGasNet) * 65n, 100n, mode));

  const wellRegNet = gross - opex - idc;
  const evalPassiveScheduleE = (wellNet: number): number => {
    const combined = passiveInc + wellNet;
    if (args.disposedAll) return combined;
    return Math.max(0, combined);
  };

  const regScheduleE = evalPassiveScheduleE(wellRegNet);
  const with57a2eScheduleE = args.isIndependentProducer ? regScheduleE : evalPassiveScheduleE(wellRegNet + rawExcessIdcPref);
  const without57a2eScheduleE = evalPassiveScheduleE(wellRegNet + rawExcessIdcPref);

  const line2mPassiveAdjustmentCents = with57a2eScheduleE - regScheduleE;
  const passiveIndependentDeltaCents = args.isIndependentProducer ? without57a2eScheduleE - with57a2eScheduleE : 0;

  const amtiWith57a2e = args.agiCents - args.qbiDeductionCents + line2mPassiveAdjustmentCents;
  const amtiWithout57a2e = amtiWith57a2e + passiveIndependentDeltaCents;
  const cap40Pct = roundDiv(BigInt(Math.max(0, amtiWithout57a2e)) * 40n, 100n, mode);
  const line2tCappedIndependentIdcCents = passiveIndependentDeltaCents > 0 ? Math.max(0, passiveIndependentDeltaCents - cap40Pct) : 0;
  const amtiBeforeMfs = amtiWith57a2e + line2tCappedIndependentIdcCents;

  const computeTmt = (preMfsAmti: number) => {
    const fullSpan = Number((BigInt(tbl.exemptionCents) * tbl.phaseoutRateDen) / tbl.phaseoutRateNum);
    const mfsAddBack = tbl.mfsAddBack
      ? Math.min(
          tbl.exemptionCents,
          roundDiv(BigInt(Math.max(0, preMfsAmti - (tbl.phaseoutCents + fullSpan))) * tbl.phaseoutRateNum, tbl.phaseoutRateDen, mode),
        )
      : 0;
    const amtiCents = preMfsAmti + mfsAddBack;
    const reduction = roundDiv(BigInt(Math.max(0, amtiCents - tbl.phaseoutCents)) * tbl.phaseoutRateNum, tbl.phaseoutRateDen, mode);
    const exemption = Math.max(0, tbl.exemptionCents - reduction);
    const excess = Math.max(0, amtiCents - exemption);
    if (excess <= 0) return { amtiCents, tmtCents: 0 };
    const tier26 = Math.min(excess, tbl.rate28ThresholdCents);
    const tier28 = Math.max(0, excess - tbl.rate28ThresholdCents);
    return { amtiCents, tmtCents: roundDiv(BigInt(tier26) * 26n + BigInt(tier28) * 28n, 100n, mode) };
  };

  const full = computeTmt(amtiBeforeMfs);
  const amtCents = Math.max(0, full.tmtCents - args.regularTaxCents);
  const exclPreMfs = args.agiCents - args.qbiDeductionCents;
  const exclTriggered = exclPreMfs > tbl.exemptionCents;
  const exclTmt = exclTriggered ? computeTmt(exclPreMfs).tmtCents : 0;
  const netMinTaxOnExcl = Math.max(0, exclTmt - args.regularTaxCents);
  const creditGeneratedCents = Math.max(0, amtCents - netMinTaxOnExcl);

  return {
    line2mPassiveAdjustmentCents,
    passiveIndependentDeltaCents,
    line2tCappedIndependentIdcCents,
    totalOilGasAmtPreferenceCents: line2mPassiveAdjustmentCents + line2tCappedIndependentIdcCents,
    amtiCents: full.amtiCents,
    amtCents,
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
    w2s: [{ id: "w1", owner: "primary", employer: "Employer", box1WagesCents: dollars(400_000), box2FedWithheldCents: dollars(120_000) }],
    ...draft,
  });
}

const DIRECT_WELL = { propertyName: "Direct Well", isWorkingInterest: true, isIndependentProducer: false };
const LLC_WELL = { ...DIRECT_WELL, propertyName: "LLC Well", limitedLiability: true };

describe("IRC 58(b) AMT Form 8582 interaction with limited-liability oil and gas working interest IDC", () => {
  it("charges $0 AMT across 2022-2026 for $400k wages and $250k suspended limited-liability well IDC for both integrated and independent producers", () => {
    for (const taxYear of TAX_YEARS) {
      const baseline = calculateReturn(makeInput({ taxYear }));
      for (const isIndependentProducer of [false, true]) {
        const input = makeInput({
          taxYear,
          oilGasBreaks: {
            properties: [
              {
                propertyName: "Suspended LLC Well",
                isWorkingInterest: true,
                limitedLiability: true,
                isIndependentProducer,
                intangibleDrillingCostsCents: dollars(250_000),
              },
            ],
          },
        });
        const result = calculateReturn(input);
        const plan = buildFilingPlan(input, result);

        expect(result.invariants).toEqual([]);
        expect(plan.readyToFile).toBe(true);
        expect(result.federal.agiCents).toBe(dollars(400_000));
        expect(result.federal.passiveLossDisallowedCents).toBe(dollars(250_000));
        expect(result.federal.amtCents).toBe(0);
        expect(result.federal.totalTaxCents).toBe(baseline.federal.totalTaxCents);
        expect(result.federal.form6251).toBeUndefined();
        expect(result.federal.form8801).toBeUndefined();
        expect(result.federal.oilGasBreaks?.totalIdcAmtPreferenceCents).toBe(0);
        expect(result.federal.oilGasBreaks?.passiveAmtAdjustmentCents).toBeUndefined();
        expect(result.federal.oilGasBreaks?.totalAmtPreferenceCents).toBe(0);

        const idcWarn = result.warnings.find((w) => w.code === "OIL_GAS_IDC_WORKING_INTEREST");
        expect(idcWarn?.message).toContain("IRC 469(c)(3)(A)");
        expect(idcWarn?.message).not.toContain("Form 6251, line 2t");
        expect(idcWarn?.message).not.toContain("Form 6251, line 2m");
      }
    }
  });

  it("recomputes AMT Form 8582 accurately for small, partial, and full passive income offsets", () => {
    const smallOffsetIntegrated = calculateReturn(
      makeInput({
        taxYear: 2025,
        passiveActivities: [{ name: "Passive LP", currentIncomeOrLossCents: dollars(20_000) }],
        oilGasBreaks: {
          properties: [
            {
              propertyName: "LLC Integrated Well",
              isWorkingInterest: true,
              limitedLiability: true,
              isIndependentProducer: false,
              intangibleDrillingCostsCents: dollars(250_000),
            },
          ],
        },
      }),
    );
    expect(smallOffsetIntegrated.invariants).toEqual([]);
    expect(smallOffsetIntegrated.federal.scheduleEOrdinaryIncomeCents).toBe(0);
    expect(smallOffsetIntegrated.federal.passiveLossDisallowedCents).toBe(dollars(230_000));
    expect(smallOffsetIntegrated.federal.oilGasBreaks?.passiveAmtAdjustmentCents).toBeUndefined();
    expect(smallOffsetIntegrated.federal.oilGasBreaks?.totalAmtPreferenceCents).toBe(0);
    expect(smallOffsetIntegrated.federal.amtCents).toBe(0);

    const partialIntegratedInput = makeInput({
      taxYear: 2025,
      passiveActivities: [{ name: "Passive LP", currentIncomeOrLossCents: dollars(100_000) }],
      oilGasBreaks: {
        properties: [
          {
            propertyName: "LLC Integrated Well",
            isWorkingInterest: true,
            limitedLiability: true,
            isIndependentProducer: false,
            intangibleDrillingCostsCents: dollars(250_000),
          },
        ],
      },
    });
    const partialIntegrated = calculateReturn(partialIntegratedInput);
    expect(partialIntegrated.invariants).toEqual([]);
    expect(partialIntegrated.federal.scheduleEOrdinaryIncomeCents).toBe(0);
    expect(partialIntegrated.federal.passiveLossDisallowedCents).toBe(dollars(150_000));
    expect(partialIntegrated.federal.oilGasBreaks?.passiveAmtAdjustmentCents).toBe(dollars(75_000));
    expect(partialIntegrated.federal.oilGasBreaks?.totalIdcAmtPreferenceCents).toBe(0);
    expect(partialIntegrated.federal.oilGasBreaks?.totalAmtPreferenceCents).toBe(dollars(75_000));
    expect(partialIntegrated.federal.form6251?.otherAmtPreferencesCents).toBe(dollars(75_000));
    const partialIntF6251 = mapForm6251Fields(partialIntegratedInput, partialIntegrated);
    expect(partialIntF6251.divergence).toBeUndefined();
    expect(partialIntF6251.text[FORM_6251_FIELDS.line2mPassiveActivities]).toBe("75,000");
    expect(partialIntF6251.text[FORM_6251_FIELDS.line2tIntangibleDrillingCosts]).toBeUndefined();
    expect(partialIntF6251.text[FORM_6251_FIELDS.line3OtherAdjustments]).toBeUndefined();

    const partialIndepInput = makeInput({
      taxYear: 2025,
      w2s: [{ id: "w1", owner: "primary", employer: "Employer", box1WagesCents: dollars(100_000), box2FedWithheldCents: dollars(20_000) }],
      passiveActivities: [{ name: "Passive LP", currentIncomeOrLossCents: dollars(100_000) }],
      oilGasBreaks: {
        properties: [
          {
            propertyName: "LLC Independent Well",
            isWorkingInterest: true,
            limitedLiability: true,
            isIndependentProducer: true,
            intangibleDrillingCostsCents: dollars(250_000),
          },
        ],
      },
    });
    const partialIndep = calculateReturn(partialIndepInput);
    expect(partialIndep.invariants).toEqual([]);
    expect(partialIndep.federal.oilGasBreaks?.passiveAmtAdjustmentCents).toBeUndefined();
    expect(partialIndep.federal.oilGasBreaks?.independentProducerExcessIdcCents).toBe(dollars(75_000));
    expect(partialIndep.federal.oilGasBreaks?.totalIdcAmtPreferenceCents).toBe(dollars(5_000));
    expect(partialIndep.federal.form6251?.independentProducerIdcAmtPreferenceCents).toBe(dollars(5_000));
    const partialIndepF6251 = mapForm6251Fields(partialIndepInput, partialIndep);
    expect(partialIndepF6251.divergence).toBeUndefined();
    expect(partialIndepF6251.text[FORM_6251_FIELDS.line2mPassiveActivities]).toBeUndefined();
    expect(partialIndepF6251.text[FORM_6251_FIELDS.line2tIntangibleDrillingCosts]).toBe("5,000");

    const fullIndepInput = makeInput({
      taxYear: 2025,
      w2s: [{ id: "w1", owner: "primary", employer: "Employer", box1WagesCents: dollars(100_000), box2FedWithheldCents: dollars(20_000) }],
      passiveActivities: [{ name: "Passive LP", currentIncomeOrLossCents: dollars(300_000) }],
      oilGasBreaks: {
        properties: [
          {
            propertyName: "LLC Independent Well",
            isWorkingInterest: true,
            limitedLiability: true,
            isIndependentProducer: true,
            intangibleDrillingCostsCents: dollars(250_000),
          },
        ],
      },
    });
    const fullIndep = calculateReturn(fullIndepInput);
    expect(fullIndep.invariants).toEqual([]);
    expect(fullIndep.federal.agiCents).toBe(dollars(150_000));
    expect(fullIndep.federal.oilGasBreaks?.independentProducerExcessIdcCents).toBe(dollars(225_000));
    expect(fullIndep.federal.oilGasBreaks?.totalIdcAmtPreferenceCents).toBe(dollars(75_000));
    expect(fullIndep.federal.form6251?.amtiCents).toBe(dollars(225_000));
    expect(fullIndep.federal.amtCents).toBe(dollars(10_527));
    expect(fullIndep.federal.form8801?.creditGeneratedCents).toBe(dollars(10_527));
    expect(mapForm6251Fields(fullIndepInput, fullIndep).divergence).toBeUndefined();
  });

  it("handles mixed nonpassive and passive wells without double-counting and releases preferences on full disposition", () => {
    const mixedInput = makeInput({
      taxYear: 2025,
      oilGasBreaks: {
        properties: [
          {
            propertyName: "Active Direct Well",
            isWorkingInterest: true,
            limitedLiability: false,
            isIndependentProducer: false,
            intangibleDrillingCostsCents: dollars(100_000),
          },
          {
            propertyName: "Suspended LLC Well",
            isWorkingInterest: true,
            limitedLiability: true,
            isIndependentProducer: false,
            intangibleDrillingCostsCents: dollars(250_000),
          },
        ],
      },
    });
    const mixed = calculateReturn(mixedInput);
    expect(mixed.invariants).toEqual([]);
    expect(mixed.federal.oilGasBreaks?.totalIdcAmtPreferenceCents).toBe(dollars(90_000));
    expect(mixed.federal.oilGasBreaks?.passiveAmtAdjustmentCents).toBeUndefined();
    expect(mixed.federal.oilGasBreaks?.totalAmtPreferenceCents).toBe(dollars(90_000));
    const mixedF6251 = mapForm6251Fields(mixedInput, mixed);
    expect(mixedF6251.divergence).toBeUndefined();
    expect(mixedF6251.text[FORM_6251_FIELDS.line2tIntangibleDrillingCosts]).toBe("90,000");
    expect(mixedF6251.text[FORM_6251_FIELDS.line2mPassiveActivities]).toBeUndefined();

    const disposedInput = makeInput({
      taxYear: 2025,
      disposedAllPassiveActivities: true,
      oilGasBreaks: {
        properties: [
          {
            propertyName: "Disposed LLC Integrated Well",
            isWorkingInterest: true,
            limitedLiability: true,
            isIndependentProducer: false,
            intangibleDrillingCostsCents: dollars(250_000),
          },
        ],
      },
    });
    const disposed = calculateReturn(disposedInput);
    expect(disposed.invariants).toEqual([]);
    expect(disposed.federal.passiveLossDisallowedCents).toBe(0);
    expect(disposed.federal.oilGasBreaks?.passiveAmtAdjustmentCents).toBe(dollars(225_000));
    expect(disposed.federal.oilGasBreaks?.totalIdcAmtPreferenceCents).toBe(0);
    expect(disposed.federal.form6251?.otherAmtPreferencesCents).toBe(dollars(225_000));
    const disposedF6251 = mapForm6251Fields(disposedInput, disposed);
    expect(disposedF6251.divergence).toBeUndefined();
    expect(disposedF6251.text[FORM_6251_FIELDS.line2mPassiveActivities]).toBe("225,000");
    expect(disposedF6251.text[FORM_6251_FIELDS.line2tIntangibleDrillingCosts]).toBeUndefined();
  });

  it("ignores a wholly suspended passive well when testing a nonpassive well against 65% of oil and gas net income", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<TaxYear>(...TAX_YEARS),
        fc.constantFrom<OracleMode>("wholeDollar", "cents"),
        fc.integer({ min: 0, max: dollars(1_500_000) }),
        fc.integer({ min: dollars(10_000), max: dollars(700_000) }),
        fc.integer({ min: dollars(10_000), max: dollars(1_500_000) }),
        fc.boolean(),
        (taxYear, roundingMode, activeGrossCents, activeIdcCents, suspendedIdcCents, isIndependentProducer) => {
          const activeWell = {
            ...DIRECT_WELL,
            isIndependentProducer,
            percentageDepletionRatePercent: 0,
            grossIncomeCents: activeGrossCents,
            intangibleDrillingCostsCents: activeIdcCents,
          };
          const suspendedWell = { ...LLC_WELL, isIndependentProducer, intangibleDrillingCostsCents: suspendedIdcCents };
          const alone = calculateReturn(makeInput({ taxYear, roundingMode, oilGasBreaks: { properties: [activeWell] } }));
          const both = calculateReturn(makeInput({ taxYear, roundingMode, oilGasBreaks: { properties: [activeWell, suspendedWell] } }));
          expect(both.invariants).toEqual([]);
          expect(both.federal.passiveLossDisallowedCents).toBe(lineVal(suspendedIdcCents, roundingMode));
          expect(both.federal.oilGasBreaks?.totalIdcAmtPreferenceCents).toBe(alone.federal.oilGasBreaks?.totalIdcAmtPreferenceCents);
          expect(both.federal.amtCents).toBe(alone.federal.amtCents);
          expect(both.federal.totalTaxCents).toBe(alone.federal.totalTaxCents);
        },
      ),
      { numRuns: 60 },
    );
  });

  it("counts only the allowed share of a partly suspended passive well in the 65% test", () => {
    const result = calculateReturn(
      makeInput({
        passiveActivities: [{ name: "Passive LP", currentIncomeOrLossCents: dollars(250_000) }],
        oilGasBreaks: {
          properties: [
            { ...DIRECT_WELL, grossIncomeCents: dollars(1_000_000), intangibleDrillingCostsCents: dollars(500_000) },
            { ...LLC_WELL, intangibleDrillingCostsCents: dollars(1_000_000) },
          ],
        },
      }),
    );
    expect(result.federal.passiveLossDisallowedCents).toBe(dollars(750_000));
    expect(result.federal.oilGasBreaks?.passiveAmtAdjustmentCents).toBeUndefined();
    expect(result.federal.oilGasBreaks?.totalIdcAmtPreferenceCents).toBe(dollars(49_167));
  });

  it("keeps depletion reported on Form 6251 line 2m as a Form 8801 exclusion item that generates no credit", () => {
    for (const taxYear of TAX_YEARS) {
      const result = calculateReturn(
        makeInput({
          taxYear,
          oilGasBreaks: { properties: [{ ...LLC_WELL, grossIncomeCents: dollars(300_000), costDepletionCents: dollars(250_000) }] },
        }),
      );
      expect(result.federal.oilGasBreaks?.passiveAmtAdjustmentCents).toBe(dollars(250_000));
      expect(result.federal.oilGasBreaks?.totalExcessDepletionAmtPreferenceCents).toBe(0);
      expect(result.federal.amtCents).toBeGreaterThan(dollars(40_000));
      expect(result.federal.form8801).toBeUndefined();
    }
  });

  it("matches the independent IRC 58(b) and 57(a)(2)(E) oracle across 2022-2026, Single/MFS, rounding modes, and passive offsets", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<TaxYear>(...TAX_YEARS),
        fc.constantFrom<OracleStatus>("single", "mfs"),
        fc.constantFrom<OracleMode>("wholeDollar", "cents"),
        fc.integer({ min: dollars(80_000), max: dollars(500_000) }),
        fc.nat({ max: dollars(400_000) }),
        fc.nat({ max: dollars(80_000) }),
        fc.nat({ max: dollars(30_000) }),
        fc.integer({ min: dollars(20_000), max: dollars(350_000) }),
        fc.boolean(),
        fc.boolean(),
        (
          taxYear,
          filingStatus,
          roundingMode,
          wagesCents,
          passiveIncomeCents,
          grossCents,
          opexCents,
          idcCents,
          isIndependent,
          disposedAll,
        ) => {
          const input = makeInput({
            taxYear,
            filingStatus,
            roundingMode,
            disposedAllPassiveActivities: disposedAll,
            w2s: [{ id: "w1", owner: "primary", employer: "Employer", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
            ...(passiveIncomeCents > 0
              ? { passiveActivities: [{ name: "Passive LP", currentIncomeOrLossCents: passiveIncomeCents }] }
              : {}),
            oilGasBreaks: {
              properties: [
                {
                  propertyName: "LLC Working Interest",
                  isWorkingInterest: true,
                  limitedLiability: true,
                  isIndependentProducer: isIndependent,
                  percentageDepletionRatePercent: 0,
                  grossIncomeCents: grossCents,
                  operatingExpensesCents: opexCents,
                  intangibleDrillingCostsCents: idcCents,
                },
              ],
            },
          });
          const result = calculateReturn(input);
          const oracle = oraclePassiveOilGasAmt({
            taxYear,
            filingStatus,
            mode: roundingMode,
            agiCents: result.federal.agiCents,
            qbiDeductionCents: result.federal.qbiDeductionCents,
            regularTaxCents: result.federal.incomeTaxCents,
            passiveIncomeCents,
            grossIncomeCents: grossCents,
            operatingExpensesCents: opexCents,
            idcIncurredCents: idcCents,
            isIndependentProducer: isIndependent,
            disposedAll,
          });

          expect(result.invariants).toEqual([]);
          expect(result.federal.oilGasBreaks?.passiveAmtAdjustmentCents ?? 0).toBe(oracle.line2mPassiveAdjustmentCents);
          expect(result.federal.oilGasBreaks?.totalIdcAmtPreferenceCents ?? 0).toBe(oracle.line2tCappedIndependentIdcCents);
          expect(result.federal.oilGasBreaks?.totalAmtPreferenceCents ?? 0).toBe(oracle.totalOilGasAmtPreferenceCents);
          expect(result.federal.amtCents).toBe(oracle.amtCents);
          if (oracle.creditGeneratedCents > 0) {
            expect(result.federal.form8801?.creditGeneratedCents).toBe(oracle.creditGeneratedCents);
          } else {
            expect(result.federal.form8801).toBeUndefined();
          }
          if (result.federal.form6251) {
            expect(mapForm6251Fields(input, result).divergence).toBeUndefined();
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
