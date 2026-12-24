import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { form5695Triggered, mapForm5695Fields } from "../../src/export/federal/f5695-fields.js";
import { FORM_5695_FIELDS, mapSchedule3Fields, SCHEDULE_3_FIELDS } from "../../src/export/federal/irs-field-maps.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { taxParamsFor } from "../../src/tax/core/params.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { Form5695InputSchema } from "../../src/tax/core/schemas-individual-breaks.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { calculateForm5695PartII } from "../../src/tax/form-5695.js";
import { scheduleThreeCreditsCents } from "../../src/tax/index.js";

const PRE_IRA_2022_CAPS = {
  overallLifetimeCents: 50_000,
  windowsLifetimeCents: 20_000,
  residentialPropertyItemCents: 30_000,
  furnaceOrBoilerCents: 15_000,
} as const;

function return2022(wagesCents: number) {
  return {
    taxYear: 2022 as const,
    filingStatus: "single" as const,
    roundingMode: "cents" as const,
    state: "none" as const,
    w2s: [{ id: "w1", owner: "primary" as const, employer: "Acme", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
  };
}

interface PreIra2022RandomCase {
  insulationDollars: number;
  doorsDollars: number[];
  windowsDollars: number;
  centralAcDollars: number;
  waterHeaterDollars: number;
  furnaceDollars: number;
  heatPumpDollars: number;
  hpWaterHeaterDollars: number;
  biomassDollars: number;
  priorOverallDollars: number;
  priorWindowsDollars: number;
}

function oracle2022PartII(c: PreIra2022RandomCase, taxLimitCents: number) {
  const priorLifetimeCents = (c.priorOverallDollars > 0 ? c.priorOverallDollars : c.priorWindowsDollars) * 100;
  const remainingLifetimeCents = Math.max(0, PRE_IRA_2022_CAPS.overallLifetimeCents - priorLifetimeCents);
  const remainingWindowsCents = Math.max(0, PRE_IRA_2022_CAPS.windowsLifetimeCents - c.priorWindowsDollars * 100);
  const efficiencyCredit = (dollars: number) => dollars * 10;
  const propertyCredit = (dollars: number, capCents: number) => Math.min(dollars * 100, capCents);
  const insulationCreditCents = Math.min(efficiencyCredit(c.insulationDollars), PRE_IRA_2022_CAPS.overallLifetimeCents);
  const doorDollars = c.doorsDollars.reduce((total, dollars) => total + dollars, 0);
  const doorsCreditCents = Math.min(efficiencyCredit(doorDollars), PRE_IRA_2022_CAPS.overallLifetimeCents);
  const windowsCreditCents = Math.min(efficiencyCredit(c.windowsDollars), remainingWindowsCents);
  const centralAcCreditCents = propertyCredit(c.centralAcDollars, PRE_IRA_2022_CAPS.residentialPropertyItemCents);
  const waterHeaterCreditCents = propertyCredit(c.waterHeaterDollars, PRE_IRA_2022_CAPS.residentialPropertyItemCents);
  const furnaceCreditCents = propertyCredit(c.furnaceDollars, PRE_IRA_2022_CAPS.furnaceOrBoilerCents);
  const heatPumpCreditsCents = [c.heatPumpDollars, c.hpWaterHeaterDollars, c.biomassDollars].reduce(
    (total, dollars) => total + propertyCredit(dollars, PRE_IRA_2022_CAPS.residentialPropertyItemCents),
    0,
  );
  const generalBucketUncappedCents =
    insulationCreditCents + doorsCreditCents + windowsCreditCents + centralAcCreditCents + waterHeaterCreditCents + furnaceCreditCents;
  const generalBucketCappedCents = Math.min(generalBucketUncappedCents, remainingLifetimeCents);
  const heatPumpAndBiomassCreditCents = Math.min(heatPumpCreditsCents, remainingLifetimeCents - generalBucketCappedCents);
  const tentativeCreditCents = generalBucketCappedCents + heatPumpAndBiomassCreditCents;
  return {
    insulationCreditCents,
    doorsCreditCents,
    windowsCreditCents,
    centralAcCreditCents,
    waterHeaterCreditCents,
    furnaceCreditCents,
    generalBucketUncappedCents,
    generalBucketCappedCents,
    heatPumpAndBiomassCreditCents,
    tentativeCreditCents,
    creditCents: Math.min(tentativeCreditCents, taxLimitCents),
  };
}

describe("Form 5695 Part II — 2022 pre-IRA Nonbusiness Energy Property Credit (IRC §25C)", () => {
  it("computes $500 credit for $3,000 insulation and $2,000 windows in 2022 with zero inactive-year warnings", () => {
    const input = TaxReturnInputSchema.parse({
      ...return2022(80_000_00),
      form5695: { insulationAndAirSealingCostCents: 3_000_00, windowsAndSkylightsCostCents: 2_000_00 },
    });
    const result = calculateReturn(input);
    const f5695 = result.federal.individualBreaks?.form5695;
    expect(result.invariants).toEqual([]);
    expect(result.warnings.some((w) => w.code === "FORM_5695_PART_II_INACTIVE_YEAR")).toBe(false);
    if (!f5695) throw new Error("expected form5695 result");
    expect(f5695.partIICreditCents).toBe(50_000);
    expect(f5695.partII.insulationCreditCents).toBe(30_000);
    expect(f5695.partII.windowsAndSkylightsCreditCents).toBe(20_000);
    expect(f5695.partII.tentativeCreditCents).toBe(50_000);
    expect(f5695.partII.creditCents).toBe(50_000);
    expect(form5695Triggered(input, result)).toBe(true);

    const mapped = mapForm5695Fields(input, result);
    expect(mapped.divergence).toBeUndefined();
    expect(mapped.text[FORM_5695_FIELDS.line30TentativePartIICredit]).toBe(formatIrsDollarString(50_000, "cents"));
    expect(mapped.text[FORM_5695_FIELDS.line32EnergyEfficientHomeImprovementCredit]).toBe(formatIrsDollarString(50_000, "cents"));
    expect(mapped.manualSteps.some((s) => s.code === "FORM_5695_QMID_AND_PROPERTY_ADDRESS")).toBe(false);
  });

  it("reduces 2022 $500 overall and $200 windows lifetime caps dollar-for-dollar by prior 2006-2021 credits", () => {
    const prior350 = calculateReturn({
      ...return2022(80_000_00),
      form5695: {
        insulationAndAirSealingCostCents: 3_000_00,
        windowsAndSkylightsCostCents: 2_000_00,
        priorYearLifetimeSection25cCreditCents: 35_000,
      },
    });
    expect(prior350.invariants).toEqual([]);
    expect(prior350.federal.individualBreaks?.form5695?.partIICreditCents).toBe(15_000);

    const priorWindows150 = calculateReturn({
      ...return2022(80_000_00),
      form5695: {
        windowsAndSkylightsCostCents: 2_000_00,
        priorYearLifetimeSection25cCreditCents: 15_000,
        priorYearLifetimeWindowsCreditCents: 15_000,
      },
    });
    expect(priorWindows150.federal.individualBreaks?.form5695?.partII.windowsAndSkylightsCreditCents).toBe(5_000);
    expect(priorWindows150.federal.individualBreaks?.form5695?.partIICreditCents).toBe(5_000);

    const exhausted = calculateReturn({
      ...return2022(80_000_00),
      form5695: {
        insulationAndAirSealingCostCents: 5_000_00,
        windowsAndSkylightsCostCents: 3_000_00,
        priorYearLifetimeSection25cCreditCents: 60_000,
        priorYearLifetimeWindowsCreditCents: 25_000,
      },
    });
    expect(exhausted.federal.individualBreaks?.form5695?.partII.windowsAndSkylightsCreditCents).toBe(0);
    expect(exhausted.federal.individualBreaks?.form5695?.partIICreditCents).toBe(0);
  });

  it("enforces $150 furnace/boiler and $300 residential energy property caps inside $500 lifetime cap and warns on 2023+ items", () => {
    const furnaceOnly = calculateReturn({ ...return2022(80_000_00), form5695: { furnaceOrBoilerCostCents: 4_000_00 } });
    expect(furnaceOnly.federal.individualBreaks?.form5695?.partII.furnaceOrBoilerCreditCents).toBe(15_000);
    expect(furnaceOnly.federal.individualBreaks?.form5695?.partIICreditCents).toBe(15_000);

    const acAndFurnace = calculateReturn({
      ...return2022(80_000_00),
      form5695: { centralAirConditionerCostCents: 5_000_00, furnaceOrBoilerCostCents: 3_000_00 },
    });
    expect(acAndFurnace.federal.individualBreaks?.form5695?.partII.centralAirConditionerCreditCents).toBe(30_000);
    expect(acAndFurnace.federal.individualBreaks?.form5695?.partII.furnaceOrBoilerCreditCents).toBe(15_000);
    expect(acAndFurnace.federal.individualBreaks?.form5695?.partIICreditCents).toBe(45_000);

    const acAndHeatPump = calculateReturn({
      ...return2022(80_000_00),
      form5695: { centralAirConditionerCostCents: 5_000_00, heatPumpCostCents: 6_000_00 },
    });
    const acAndHeatPumpPartII = acAndHeatPump.federal.individualBreaks?.form5695?.partII;
    expect(acAndHeatPumpPartII?.centralAirConditionerCreditCents).toBe(30_000);
    expect(acAndHeatPumpPartII?.generalBucketCappedCents).toBe(30_000);
    expect(acAndHeatPumpPartII?.heatPumpAndBiomassCreditCents).toBe(20_000);
    expect(acAndHeatPumpPartII?.tentativeCreditCents).toBe(50_000);
    expect(acAndHeatPump.federal.individualBreaks?.form5695?.partIICreditCents).toBe(50_000);

    const ineligible2023Items = calculateReturn({
      ...return2022(80_000_00),
      form5695: {
        electricalPanelCostCents: 2_500_00,
        electricalPanelEnabledPropertyInstalled: true,
        homeEnergyAuditCostCents: 600_00,
        homeEnergyAuditCertified: true,
      },
    });
    expect(ineligible2023Items.invariants).toEqual([]);
    expect(ineligible2023Items.federal.individualBreaks?.form5695?.partII.electricalPanelCreditCents).toBe(0);
    expect(ineligible2023Items.federal.individualBreaks?.form5695?.partII.homeEnergyAuditCreditCents).toBe(0);
    expect(ineligible2023Items.federal.individualBreaks?.form5695?.partIICreditCents).toBe(0);
    expect(ineligible2023Items.warnings.some((w) => w.code === "FORM_5695_ELECTRICAL_PANEL_INELIGIBLE_2022")).toBe(true);
    expect(ineligible2023Items.warnings.some((w) => w.code === "FORM_5695_HOME_ENERGY_AUDIT_INELIGIBLE_2022")).toBe(true);
    expect(ineligible2023Items.warnings.some((w) => w.code === "FORM_5695_PART_II_INACTIVE_YEAR")).toBe(false);
  });

  it("caps separate 2022 heat pump and heat pump water heater credits at $300 each within the $500 lifetime cap", () => {
    const result = calculateReturn({
      ...return2022(80_000_00),
      form5695: { heatPumpCostCents: 5_000_00, heatPumpWaterHeaterCostCents: 2_000_00 },
    });
    expect(result.invariants).toEqual([]);
    const partII = result.federal.individualBreaks?.form5695?.partII;
    expect(partII?.generalBucketUncappedCents).toBe(0);
    expect(partII?.generalBucketCappedCents).toBe(0);
    expect(partII?.heatPumpAndBiomassCreditCents).toBe(50_000);
    expect(partII?.tentativeCreditCents).toBe(50_000);
    expect(partII?.creditCents).toBe(50_000);
    expect((partII?.generalBucketCappedCents ?? 0) + (partII?.heatPumpAndBiomassCreditCents ?? 0)).toBe(partII?.tentativeCreditCents);
    expect(result.federal.individualBreaks?.form5695?.partIICreditCents).toBe(50_000);

    const threeItems = calculateReturn({
      ...return2022(80_000_00),
      form5695: { heatPumpCostCents: 5_000_00, heatPumpWaterHeaterCostCents: 5_000_00, biomassStoveOrBoilerCostCents: 5_000_00 },
    });
    const threePartII = threeItems.federal.individualBreaks?.form5695?.partII;
    expect(threePartII?.generalBucketCappedCents).toBe(0);
    expect(threePartII?.heatPumpAndBiomassCreditCents).toBe(50_000);
    expect(threePartII?.tentativeCreditCents).toBe(50_000);
    expect(threePartII?.creditCents).toBe(50_000);
    expect((threePartII?.generalBucketCappedCents ?? 0) + (threePartII?.heatPumpAndBiomassCreditCents ?? 0)).toBe(
      threePartII?.tentativeCreditCents,
    );
  });

  it("counts prior window credits toward the 2022 overall lifetime cap even when the overall prior field is omitted", () => {
    const result = calculateReturn({
      ...return2022(80_000_00),
      form5695: { insulationAndAirSealingCostCents: 5_000_00, priorYearLifetimeWindowsCreditCents: 20_000 },
    });
    expect(result.invariants).toEqual([]);
    const partII = result.federal.individualBreaks?.form5695?.partII;
    expect(partII?.insulationCreditCents).toBe(50_000);
    expect(partII?.generalBucketCappedCents).toBe(30_000);
    expect(partII?.tentativeCreditCents).toBe(30_000);
    expect(partII?.creditCents).toBe(30_000);
    expect(result.federal.individualBreaks?.form5695?.partIICreditCents).toBe(30_000);
  });

  it("rejects fractional and overflowing cent amounts when aggregating 2022 enabled property", () => {
    const params = taxParamsFor(2022, "single");
    const math = makeLineMath("cents");
    const overflowing = Form5695InputSchema.parse({ centralAirConditionerCostCents: Number.MAX_SAFE_INTEGER, waterHeaterCostCents: 1 });
    expect(() => calculateForm5695PartII(overflowing, params, 50_000, math)).toThrow(RangeError);
    const fractional = { ...Form5695InputSchema.parse({}), centralAirConditionerCostCents: 100.5 };
    expect(() => calculateForm5695PartII(fractional, params, 50_000, math)).toThrow(RangeError);
  });

  it("matches independent statutory oracle across randomized 2022 pre-IRA inputs, prior lifetime credits, and tax limits", () => {
    fc.assert(
      fc.property(
        fc.record({
          wagesDollars: fc.integer({ min: 0, max: 120_000 }),
          insulationDollars: fc.integer({ min: 0, max: 8_000 }),
          doorsDollars: fc.array(fc.integer({ min: 0, max: 3_000 }), { minLength: 0, maxLength: 4 }),
          windowsDollars: fc.integer({ min: 0, max: 4_000 }),
          centralAcDollars: fc.integer({ min: 0, max: 1_000 }),
          waterHeaterDollars: fc.integer({ min: 0, max: 1_000 }),
          furnaceDollars: fc.integer({ min: 0, max: 1_000 }),
          heatPumpDollars: fc.integer({ min: 0, max: 1_000 }),
          hpWaterHeaterDollars: fc.integer({ min: 0, max: 1_000 }),
          biomassDollars: fc.integer({ min: 0, max: 1_000 }),
          panelDollars: fc.integer({ min: 0, max: 2_000 }),
          auditDollars: fc.integer({ min: 0, max: 800 }),
          priorWindowsDollars: fc.integer({ min: 0, max: 300 }),
          includePriorOverall: fc.boolean(),
          priorOverallExtraDollars: fc.integer({ min: 0, max: 700 }),
        }),
        (c) => {
          const priorOverallDollars = c.includePriorOverall ? c.priorWindowsDollars + c.priorOverallExtraDollars : 0;
          const baseline = calculateReturn(return2022(c.wagesDollars * 100));
          const parsed = TaxReturnInputSchema.parse({
            ...return2022(c.wagesDollars * 100),
            form5695: {
              insulationAndAirSealingCostCents: c.insulationDollars * 100,
              exteriorDoorCostsCents: c.doorsDollars.map((dollars) => dollars * 100),
              windowsAndSkylightsCostCents: c.windowsDollars * 100,
              centralAirConditionerCostCents: c.centralAcDollars * 100,
              waterHeaterCostCents: c.waterHeaterDollars * 100,
              furnaceOrBoilerCostCents: c.furnaceDollars * 100,
              electricalPanelCostCents: c.panelDollars * 100,
              electricalPanelEnabledPropertyInstalled: true,
              homeEnergyAuditCostCents: c.auditDollars * 100,
              homeEnergyAuditCertified: true,
              heatPumpCostCents: c.heatPumpDollars * 100,
              heatPumpWaterHeaterCostCents: c.hpWaterHeaterDollars * 100,
              biomassStoveOrBoilerCostCents: c.biomassDollars * 100,
              priorYearLifetimeSection25cCreditCents: priorOverallDollars * 100,
              priorYearLifetimeWindowsCreditCents: c.priorWindowsDollars * 100,
            },
          });
          const result = calculateReturn(parsed);
          const f5695 = result.federal.individualBreaks?.form5695;
          expect(result.invariants).toEqual([]);
          expect(result.warnings.some((w) => w.code === "FORM_5695_PART_II_INACTIVE_YEAR")).toBe(false);
          expect(result.warnings.some((w) => w.code === "FORM_5695_ELECTRICAL_PANEL_INELIGIBLE_2022")).toBe(c.panelDollars > 0);
          expect(result.warnings.some((w) => w.code === "FORM_5695_HOME_ENERGY_AUDIT_INELIGIBLE_2022")).toBe(c.auditDollars > 0);
          if (!f5695) throw new Error("expected form5695 result");

          const expected = oracle2022PartII(
            {
              insulationDollars: c.insulationDollars,
              doorsDollars: c.doorsDollars,
              windowsDollars: c.windowsDollars,
              centralAcDollars: c.centralAcDollars,
              waterHeaterDollars: c.waterHeaterDollars,
              furnaceDollars: c.furnaceDollars,
              heatPumpDollars: c.heatPumpDollars,
              hpWaterHeaterDollars: c.hpWaterHeaterDollars,
              biomassDollars: c.biomassDollars,
              priorOverallDollars,
              priorWindowsDollars: c.priorWindowsDollars,
            },
            baseline.federal.incomeTaxCents,
          );

          const p2 = f5695.partII;
          expect(p2.insulationCreditCents).toBe(expected.insulationCreditCents);
          expect(p2.exteriorDoorsCreditCents).toBe(expected.doorsCreditCents);
          expect(p2.windowsAndSkylightsCreditCents).toBe(expected.windowsCreditCents);
          expect(p2.centralAirConditionerCreditCents).toBe(expected.centralAcCreditCents);
          expect(p2.waterHeaterCreditCents).toBe(expected.waterHeaterCreditCents);
          expect(p2.furnaceOrBoilerCreditCents).toBe(expected.furnaceCreditCents);
          expect(p2.electricalPanelCreditCents).toBe(0);
          expect(p2.homeEnergyAuditCreditCents).toBe(0);
          expect(p2.generalBucketUncappedCents).toBe(expected.generalBucketUncappedCents);
          expect(p2.generalBucketCappedCents).toBe(expected.generalBucketCappedCents);
          expect(p2.heatPumpAndBiomassCreditCents).toBe(expected.heatPumpAndBiomassCreditCents);
          expect(p2.tentativeCreditCents).toBe(expected.tentativeCreditCents);
          expect(p2.tentativeCreditCents).toBeLessThanOrEqual(50_000);
          expect(p2.generalBucketCappedCents + p2.heatPumpAndBiomassCreditCents).toBe(p2.tentativeCreditCents);
          expect(p2.creditCents).toBe(expected.creditCents);
          expect(f5695.carryforwardToNextYearCents).toBe(0);
          expect(result.federal.totalTaxCents).toBe(baseline.federal.totalTaxCents - expected.creditCents);
          expect(scheduleThreeCreditsCents(result.federal)).toBe(expected.creditCents);

          const s3 = mapSchedule3Fields(parsed, result);
          if (expected.creditCents > 0) {
            expect(s3.text[SCHEDULE_3_FIELDS.line5bEnergyEfficientHomeImprovementCredit]).toBe(
              formatIrsDollarString(expected.creditCents, "cents"),
            );
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
