import { describe, expect, it } from "vitest";
import { scheduleCTriggered } from "../../src/export/federal/f1040sc-fields.js";
import { mapScheduleEFields, scheduleETriggered } from "../../src/export/federal/f1040se-fields.js";
import { mapScheduleCFields, reconcileOfficialPdfFields } from "../../src/export/index.js";
import { TAX_YEARS, type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { runProperty } from "../helpers/property-harness.js";

const d = (dollars: number): number => Math.round(dollars * 100);

function parseInput(draft: Partial<TaxReturnInputDraft>) {
  return TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "cents",
    state: "none",
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: d(250_000), box2FedWithheldCents: d(60_000) }],
    ...draft,
  });
}

function readyInput(draft: Partial<TaxReturnInputDraft>) {
  return parseInput({
    roundingMode: "wholeDollar",
    federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
    form2210: { priorYearTaxCents: 0, letIrsCalculatePenalty: true },
    ...draft,
  });
}

interface OracleForm8582Input {
  taxYear: TaxYear;
  wagesCents: number;
  unlimitedWorkingNetCents: number;
  limitedWorkingNetCents: number;
  activeRentalNetCents: number;
  deductibleHalfSeTaxCents: number;
}

function oracleForm8582Single(o: OracleForm8582Input) {
  const activeNet = o.activeRentalNetCents;
  const otherPassiveNet = o.limitedWorkingNetCents;
  const line4Net = activeNet + otherPassiveNet;

  if (line4Net >= 0) {
    const allowedLoss = Math.max(0, -activeNet) + Math.max(0, -otherPassiveNet);
    return {
      scheduleCNetCents: o.unlimitedWorkingNetCents,
      scheduleEOrdinaryCents: line4Net,
      specialAllowanceCents: 0,
      passiveLossAllowedCents: allowedLoss,
      passiveLossDisallowedCents: 0,
    };
  }

  const netPassiveLoss = -line4Net;
  const halfSeAddBack = o.taxYear <= 2025 ? o.deductibleHalfSeTaxCents : 0;
  const magi = Math.max(0, o.wagesCents + o.unlimitedWorkingNetCents - o.deductibleHalfSeTaxCents + halfSeAddBack);
  const phaseoutRemaining = Math.max(0, d(150_000) - magi);
  const maxAllowance = Math.min(d(25_000), Math.floor((phaseoutRemaining + 1) / 2));
  const activeRentalLossForAllowance = Math.min(Math.max(0, -activeNet), netPassiveLoss);
  const specialAllowance = Math.min(activeRentalLossForAllowance, maxAllowance);
  const disallowed = netPassiveLoss - specialAllowance;
  const totalLosses = Math.max(0, -activeNet) + Math.max(0, -otherPassiveNet);

  return {
    scheduleCNetCents: o.unlimitedWorkingNetCents,
    scheduleEOrdinaryCents: specialAllowance === 0 ? 0 : -specialAllowance,
    specialAllowanceCents: specialAllowance,
    passiveLossAllowedCents: totalLosses - disallowed,
    passiveLossDisallowedCents: disallowed,
  };
}

describe("IRC 469(c)(3)(A) limited-liability oil and gas working interests via Form 8582 and Schedule E", () => {
  it("suspends -$80,000 limited-liability IDC loss on Form 8582 with $0 Schedule C and statutory tax parity across 2022-2026", () => {
    for (const taxYear of TAX_YEARS) {
      const baseInput = parseInput({ taxYear });
      const baseResult = calculateReturn(baseInput);

      const llcInput = parseInput({
        taxYear,
        oilGasBreaks: {
          properties: [
            {
              propertyName: "Permian LLC Working Interest",
              isWorkingInterest: true,
              limitedLiability: true,
              grossIncomeCents: 0,
              operatingExpensesCents: 0,
              intangibleDrillingCostsCents: d(80_000),
              isIndependentProducer: true,
            },
          ],
        },
      });
      const res = calculateReturn(llcInput);
      const oracle = oracleForm8582Single({
        taxYear,
        wagesCents: d(250_000),
        unlimitedWorkingNetCents: 0,
        limitedWorkingNetCents: -d(80_000),
        activeRentalNetCents: 0,
        deductibleHalfSeTaxCents: 0,
      });

      expect(res.invariants).toEqual([]);
      expect(res.federal.scheduleCNetProfitCents).toBe(oracle.scheduleCNetCents);
      expect(res.federal.hasScheduleCActivity).toBeUndefined();
      expect(res.federal.seTaxCents).toBe(0);
      expect(res.federal.scheduleEOrdinaryIncomeCents).toBe(oracle.scheduleEOrdinaryCents);
      expect(res.federal.passiveLossDisallowedCents).toBe(oracle.passiveLossDisallowedCents);
      expect(res.federal.form8582?.specialAllowanceCents).toBe(oracle.specialAllowanceCents);
      expect(res.federal.form8582?.passiveLossDisallowedCents).toBe(oracle.passiveLossDisallowedCents);
      expect(res.federal.taxableIncomeCents).toBe(baseResult.federal.taxableIncomeCents);
      expect(res.federal.totalTaxCents).toBe(baseResult.federal.totalTaxCents);

      const idcWarn = res.warnings.find((w) => w.code === "OIL_GAS_IDC_WORKING_INTEREST");
      expect(idcWarn?.message.includes("IRC 469(c)(3)(A)")).toBe(true);
      expect(idcWarn?.message.includes("Form 8582")).toBe(true);

      const readyIn = readyInput({ taxYear, oilGasBreaks: llcInput.oilGasBreaks });
      const readyRes = calculateReturn(readyIn);
      expect(readyRes.invariants).toEqual([]);
      expect(filingReadiness(readyIn, readyRes).status).toBe("ready");

      expect(scheduleCTriggered(llcInput, res)).toBe(false);
      expect(scheduleETriggered(llcInput, res)).toBe(true);
      if (taxYear === 2025) {
        const seMapped = mapScheduleEFields(llcInput, res);
        expect(seMapped.divergence).toBeUndefined();
        expect(() => reconcileOfficialPdfFields(llcInput, res, { supportingForms: { f1040se: [seMapped] } })).not.toThrow();
      }
    }
  });

  it("routes $100,000 profitable limited-liability working interest to Schedule E with $0 SE tax, NIIT inclusion, and passive loss offset across 2022-2026", () => {
    for (const taxYear of TAX_YEARS) {
      const profitInput = parseInput({
        taxYear,
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: d(150_000), box2FedWithheldCents: d(40_000) }],
        oilGasBreaks: {
          properties: [
            {
              propertyName: "Eagle Ford LLC WI",
              isWorkingInterest: true,
              limitedLiability: true,
              grossIncomeCents: d(120_000),
              operatingExpensesCents: d(20_000),
              intangibleDrillingCostsCents: 0,
              costDepletionCents: 0,
              isIndependentProducer: false,
            },
          ],
        },
      });
      const res = calculateReturn(profitInput);

      expect(res.invariants).toEqual([]);
      expect(res.federal.seTaxCents).toBe(0);
      expect(res.federal.scheduleCNetProfitCents).toBe(0);
      expect(res.federal.hasScheduleCActivity).toBeUndefined();
      expect(res.federal.scheduleEOrdinaryIncomeCents).toBe(d(100_000));
      expect(res.federal.passiveLossDisallowedCents).toBe(0);
      expect(res.federal.niitCents).toBe(d(1_900));
      expect(scheduleCTriggered(profitInput, res)).toBe(false);
      expect(scheduleETriggered(profitInput, res)).toBe(true);
      if (taxYear === 2025) {
        const seMapped = mapScheduleEFields(profitInput, res);
        expect(seMapped.divergence).toBeUndefined();
        expect(() => reconcileOfficialPdfFields(profitInput, res, { supportingForms: { f1040se: [seMapped] } })).not.toThrow();
      }

      const offsetInput = parseInput({
        taxYear,
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: d(150_000), box2FedWithheldCents: d(40_000) }],
        oilGasBreaks: profitInput.oilGasBreaks,
        scheduleEProperties: [
          {
            address: "123 Rental Way",
            propertyType: "1",
            rentsReceivedCents: d(15_000),
            expensesCents: d(50_000),
            activeRentalParticipation: true,
          },
        ],
      });
      const offsetRes = calculateReturn(offsetInput);
      const oracle = oracleForm8582Single({
        taxYear,
        wagesCents: d(150_000),
        unlimitedWorkingNetCents: 0,
        limitedWorkingNetCents: d(100_000),
        activeRentalNetCents: -d(35_000),
        deductibleHalfSeTaxCents: 0,
      });

      expect(offsetRes.invariants).toEqual([]);
      expect(offsetRes.federal.seTaxCents).toBe(0);
      expect(offsetRes.federal.scheduleEOrdinaryIncomeCents).toBe(oracle.scheduleEOrdinaryCents);
      expect(offsetRes.federal.passiveLossAllowedCents).toBe(oracle.passiveLossAllowedCents);
      expect(offsetRes.federal.passiveLossDisallowedCents).toBe(oracle.passiveLossDisallowedCents);
    }
  });

  it("excludes limited-liability working interests from the Form 8582 $25,000 active rental real estate special allowance", () => {
    const lowMagiOnlyLlc = calculateReturn(
      parseInput({
        taxYear: 2025,
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: d(60_000), box2FedWithheldCents: d(8_000) }],
        oilGasBreaks: {
          properties: [
            {
              propertyName: "Low-MAGI LLC Well",
              isWorkingInterest: true,
              limitedLiability: true,
              grossIncomeCents: 0,
              intangibleDrillingCostsCents: d(20_000),
            },
          ],
        },
      }),
    );
    expect(lowMagiOnlyLlc.invariants).toEqual([]);
    expect(lowMagiOnlyLlc.federal.form8582?.specialAllowanceCents).toBe(0);
    expect(lowMagiOnlyLlc.federal.passiveLossDisallowedCents).toBe(d(20_000));
    expect(lowMagiOnlyLlc.federal.scheduleEOrdinaryIncomeCents).toBe(0);

    const lowMagiWithRental = calculateReturn(
      parseInput({
        taxYear: 2025,
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: d(60_000), box2FedWithheldCents: d(8_000) }],
        oilGasBreaks: {
          properties: [
            {
              propertyName: "Low-MAGI LLC Well",
              isWorkingInterest: true,
              limitedLiability: true,
              grossIncomeCents: 0,
              intangibleDrillingCostsCents: d(20_000),
            },
          ],
        },
        scheduleEProperties: [
          {
            address: "456 Active Rental Ave",
            propertyType: "1",
            rentsReceivedCents: d(10_000),
            expensesCents: d(25_000),
            activeRentalParticipation: true,
          },
        ],
      }),
    );
    expect(lowMagiWithRental.invariants).toEqual([]);
    expect(lowMagiWithRental.federal.form8582?.specialAllowanceCents).toBe(d(15_000));
    expect(lowMagiWithRental.federal.scheduleEOrdinaryIncomeCents).toBe(-d(15_000));
    expect(lowMagiWithRental.federal.passiveLossDisallowedCents).toBe(d(20_000));
  });

  it("routes mixed unlimited-liability and limited-liability working interests separately and preserves unlimited-liability parity", () => {
    for (const taxYear of TAX_YEARS) {
      const unlimitedOnlyInput = parseInput({
        taxYear,
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: d(100_000), box2FedWithheldCents: d(20_000) }],
        oilGasBreaks: {
          properties: [
            {
              propertyName: "Direct General Well",
              isWorkingInterest: true,
              limitedLiability: false,
              grossIncomeCents: d(50_000),
              operatingExpensesCents: d(10_000),
              intangibleDrillingCostsCents: d(5_000),
              isIndependentProducer: true,
              percentageDepletionRatePercent: 0,
            },
          ],
        },
      });
      const unlimitedOnly = calculateReturn(unlimitedOnlyInput);

      const mixedInput = parseInput({
        taxYear,
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: d(100_000), box2FedWithheldCents: d(20_000) }],
        oilGasBreaks: {
          properties: [
            {
              propertyName: "Direct General Well",
              isWorkingInterest: true,
              limitedLiability: false,
              grossIncomeCents: d(50_000),
              operatingExpensesCents: d(10_000),
              intangibleDrillingCostsCents: d(5_000),
              isIndependentProducer: true,
              percentageDepletionRatePercent: 0,
            },
            {
              propertyName: "LP Limited Well",
              isWorkingInterest: true,
              limitedLiability: true,
              grossIncomeCents: d(5_000),
              operatingExpensesCents: 0,
              intangibleDrillingCostsCents: d(45_000),
              isIndependentProducer: true,
              percentageDepletionRatePercent: 0,
            },
          ],
        },
      });
      const mixed = calculateReturn(mixedInput);

      expect(mixed.invariants).toEqual([]);
      expect(mixed.federal.scheduleCNetProfitCents).toBe(d(35_000));
      expect(mixed.federal.scheduleCNetProfitCents).toBe(unlimitedOnly.federal.scheduleCNetProfitCents);
      expect(mixed.federal.seTaxCents).toBe(unlimitedOnly.federal.seTaxCents);
      expect(mixed.federal.seTaxCents).toBeGreaterThan(0);
      expect(mixed.federal.scheduleEOrdinaryIncomeCents).toBe(0);
      expect(mixed.federal.passiveLossDisallowedCents).toBe(d(40_000));
      expect(mixed.federal.totalTaxCents).toBe(unlimitedOnly.federal.totalTaxCents);

      const idcWarn = mixed.warnings.find((w) => w.code === "OIL_GAS_IDC_WORKING_INTEREST");
      expect(idcWarn?.message.includes("nonpassive working-interest exception")).toBe(true);
      expect(idcWarn?.message.includes("IRC 469(c)(3)(A)")).toBe(true);
      expect(idcWarn?.message.includes("Form 8582")).toBe(true);

      if (taxYear === 2025) {
        const scMapped = mapScheduleCFields(mixedInput, mixed);
        const seMapped = mapScheduleEFields(mixedInput, mixed);
        expect(scMapped.divergence).toBeUndefined();
        expect(scMapped.extraCopies).toBeUndefined();
        expect(seMapped.divergence).toBeUndefined();
        expect(() =>
          reconcileOfficialPdfFields(mixedInput, mixed, { supportingForms: { f1040sc: [scMapped], f1040se: [seMapped] } }),
        ).not.toThrow();
      }
    }
  });

  it("excludes Form 8582 suspended percentage depletion from the IRC 613A(d)(1) 65% taxable-income cap add-back", () => {
    const baseInput = parseInput({
      taxYear: 2025,
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: d(40_000), box2FedWithheldCents: d(5_000) }],
    });
    const baseTaxable = calculateReturn(baseInput).federal.taxableIncomeCents;

    const res = calculateReturn(
      parseInput({
        taxYear: 2025,
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: d(40_000), box2FedWithheldCents: d(5_000) }],
        oilGasBreaks: {
          properties: [
            {
              propertyName: "Carryforward LLC Well",
              isWorkingInterest: true,
              limitedLiability: true,
              grossIncomeCents: d(10_000),
              operatingExpensesCents: d(9_000),
              priorDepletionCarryforwardCents: d(30_000),
              isIndependentProducer: true,
              percentageDepletionRatePercent: 15,
            },
          ],
        },
      }),
    );

    const expectedPreDepletionBase = baseTaxable + d(1_000);
    const expected65Cap = Number((BigInt(expectedPreDepletionBase) * 65n * 2n + 100n) / 200n);
    expect(res.invariants).toEqual([]);
    expect(res.federal.oilGasBreaks?.taxableIncome65PercentCapCents).toBe(expected65Cap);
    expect(res.federal.oilGasBreaks?.totalAllowedPercentageDepletionCents).toBe(expected65Cap);
    expect(res.federal.passiveLossDisallowedCents).toBe(expected65Cap - d(1_000));
    expect(res.federal.scheduleEOrdinaryIncomeCents).toBe(0);
    expect(res.federal.taxableIncomeCents).toBe(baseTaxable);
  });

  it("property: matches independent IRC 469(c)(3)(A) and Form 8582 worksheet oracle across 2022-2026", () => {
    runProperty({
      name: "oil-gas-limited-liability-form-8582-oracle",
      runs: 40,
      baseSeed: 0x469c_3a26,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        wagesCents: rng.cents(30_000, 220_000, false),
        unlimitedGrossCents: rng.cents(0, 40_000, true),
        unlimitedExpCents: rng.cents(0, 25_000, true),
        limitedGrossCents: rng.cents(0, 60_000, true),
        limitedExpCents: rng.cents(0, 80_000, true),
        rentalRentsCents: rng.cents(0, 20_000, true),
        rentalExpCents: rng.cents(0, 45_000, true),
      }),
      check: (g) => {
        const unlimitedNet = g.unlimitedGrossCents - g.unlimitedExpCents;
        const limitedNet = g.limitedGrossCents - g.limitedExpCents;
        const rentalNet = g.rentalRentsCents - g.rentalExpCents;

        const input = parseInput({
          taxYear: g.taxYear,
          w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: g.wagesCents, box2FedWithheldCents: 0 }],
          oilGasBreaks: {
            properties: [
              {
                propertyName: "Direct Well",
                isWorkingInterest: true,
                limitedLiability: false,
                grossIncomeCents: g.unlimitedGrossCents,
                operatingExpensesCents: g.unlimitedExpCents,
                isIndependentProducer: false,
              },
              {
                propertyName: "LLC Well",
                isWorkingInterest: true,
                limitedLiability: true,
                grossIncomeCents: g.limitedGrossCents,
                operatingExpensesCents: g.limitedExpCents,
                isIndependentProducer: false,
              },
            ],
          },
          scheduleEProperties: [
            {
              address: "Rental Property",
              propertyType: "1",
              rentsReceivedCents: g.rentalRentsCents,
              expensesCents: g.rentalExpCents,
              activeRentalParticipation: true,
            },
          ],
        });
        const res = calculateReturn(input);
        const oracle = oracleForm8582Single({
          taxYear: g.taxYear,
          wagesCents: g.wagesCents,
          unlimitedWorkingNetCents: unlimitedNet,
          limitedWorkingNetCents: limitedNet,
          activeRentalNetCents: rentalNet,
          deductibleHalfSeTaxCents: res.federal.deductibleHalfSeTaxCents,
        });

        expect(res.invariants).toEqual([]);
        expect(res.federal.scheduleCNetProfitCents).toBe(oracle.scheduleCNetCents);
        expect(res.federal.scheduleEOrdinaryIncomeCents).toBe(oracle.scheduleEOrdinaryCents);
        expect(res.federal.form8582?.specialAllowanceCents).toBe(oracle.specialAllowanceCents);
        expect(res.federal.passiveLossAllowedCents).toBe(oracle.passiveLossAllowedCents);
        expect(res.federal.passiveLossDisallowedCents).toBe(oracle.passiveLossDisallowedCents);
        expect(limitedNet + rentalNet + res.federal.passiveLossDisallowedCents).toBe(res.federal.scheduleEOrdinaryIncomeCents);
      },
    });
  });
});

it("exports both passive wells when their income and allowed loss cancel on Schedule E", () => {
  for (const taxYear of TAX_YEARS) {
    const well = { isWorkingInterest: true, limitedLiability: true, isIndependentProducer: false };
    const input = parseInput({
      taxYear,
      oilGasBreaks: {
        properties: [
          { ...well, propertyName: "East well", grossIncomeCents: d(5000) },
          { ...well, propertyName: "West well", grossIncomeCents: 0, operatingExpensesCents: d(5000) },
        ],
      },
    });
    const result = calculateReturn(input);
    expect(result.federal.scheduleEOrdinaryIncomeCents).toBe(0);
    expect(result.federal.passiveLossDisallowedCents).toBe(0);
    expect(scheduleETriggered(input, result)).toBe(true);
    expect(Object.values(mapScheduleEFields(input, result).text)).toEqual(expect.arrayContaining(["East well", "West well"]));
  }
});
