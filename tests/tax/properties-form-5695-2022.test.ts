import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { form5695Triggered, mapForm5695Fields } from "../../src/export/federal/f5695-fields.js";
import { FORM_5695_FIELDS, mapSchedule3Fields, SCHEDULE_3_FIELDS } from "../../src/export/federal/irs-field-maps.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { scheduleThreeCreditsCents } from "../../src/tax/index.js";

function return2022(wagesCents: number) {
  return {
    taxYear: 2022 as const,
    filingStatus: "single" as const,
    roundingMode: "cents" as const,
    state: "none" as const,
    w2s: [{ id: "w1", owner: "primary" as const, employer: "Acme", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
  };
}

function tenPercentCents(cents: number): number {
  return Math.round(cents / 10);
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
    expect(acAndHeatPump.federal.individualBreaks?.form5695?.partII.centralAirConditionerCreditCents).toBe(30_000);
    expect(acAndHeatPump.federal.individualBreaks?.form5695?.partII.heatPumpAndBiomassCreditCents).toBe(30_000);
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
    expect(partII?.heatPumpAndBiomassCreditCents).toBe(60_000);
    expect(partII?.tentativeCreditCents).toBe(50_000);
    expect(partII?.creditCents).toBe(50_000);
    expect(result.federal.individualBreaks?.form5695?.partIICreditCents).toBe(50_000);

    const threeItems = calculateReturn({
      ...return2022(80_000_00),
      form5695: { heatPumpCostCents: 5_000_00, heatPumpWaterHeaterCostCents: 5_000_00, biomassStoveOrBoilerCostCents: 5_000_00 },
    });
    const threePartII = threeItems.federal.individualBreaks?.form5695?.partII;
    expect(threePartII?.heatPumpAndBiomassCreditCents).toBe(90_000);
    expect(threePartII?.tentativeCreditCents).toBe(50_000);
    expect(threePartII?.creditCents).toBe(50_000);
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

  it("matches independent statutory oracle across randomized 2022 pre-IRA inputs, prior lifetime credits, and tax limits", () => {
    fc.assert(
      fc.property(
        fc.record({
          wages: fc.integer({ min: 0, max: 120_000 }).map((dollars) => dollars * 100),
          insulation: fc.integer({ min: 0, max: 8_000 }).map((dollars) => dollars * 100),
          doors: fc.array(
            fc.integer({ min: 0, max: 3_000 }).map((dollars) => dollars * 100),
            { minLength: 0, maxLength: 4 },
          ),
          windows: fc.integer({ min: 0, max: 4_000 }).map((dollars) => dollars * 100),
          centralAc: fc.integer({ min: 0, max: 1_000 }).map((dollars) => dollars * 100),
          waterHeater: fc.integer({ min: 0, max: 1_000 }).map((dollars) => dollars * 100),
          furnace: fc.integer({ min: 0, max: 1_000 }).map((dollars) => dollars * 100),
          heatPump: fc.integer({ min: 0, max: 1_000 }).map((dollars) => dollars * 100),
          hpWaterHeater: fc.integer({ min: 0, max: 1_000 }).map((dollars) => dollars * 100),
          biomass: fc.integer({ min: 0, max: 1_000 }).map((dollars) => dollars * 100),
          panel: fc.integer({ min: 0, max: 2_000 }).map((dollars) => dollars * 100),
          audit: fc.integer({ min: 0, max: 800 }).map((dollars) => dollars * 100),
          priorLifetime: fc.integer({ min: 0, max: 700 }).map((dollars) => dollars * 100),
          priorWindows: fc.integer({ min: 0, max: 300 }).map((dollars) => dollars * 100),
        }),
        (c) => {
          const baseline = calculateReturn(return2022(c.wages));
          const parsed = TaxReturnInputSchema.parse({
            ...return2022(c.wages),
            form5695: {
              insulationAndAirSealingCostCents: c.insulation,
              exteriorDoorCostsCents: c.doors,
              windowsAndSkylightsCostCents: c.windows,
              centralAirConditionerCostCents: c.centralAc,
              waterHeaterCostCents: c.waterHeater,
              furnaceOrBoilerCostCents: c.furnace,
              electricalPanelCostCents: c.panel,
              electricalPanelEnabledPropertyInstalled: true,
              homeEnergyAuditCostCents: c.audit,
              homeEnergyAuditCertified: true,
              heatPumpCostCents: c.heatPump,
              heatPumpWaterHeaterCostCents: c.hpWaterHeater,
              biomassStoveOrBoilerCostCents: c.biomass,
              priorYearLifetimeSection25cCreditCents: c.priorLifetime,
              priorYearLifetimeWindowsCreditCents: c.priorWindows,
            },
          });
          const result = calculateReturn(parsed);
          const f5695 = result.federal.individualBreaks?.form5695;
          expect(result.invariants).toEqual([]);
          expect(result.warnings.some((w) => w.code === "FORM_5695_PART_II_INACTIVE_YEAR")).toBe(false);
          expect(result.warnings.some((w) => w.code === "FORM_5695_ELECTRICAL_PANEL_INELIGIBLE_2022")).toBe(c.panel > 0);
          expect(result.warnings.some((w) => w.code === "FORM_5695_HOME_ENERGY_AUDIT_INELIGIBLE_2022")).toBe(c.audit > 0);
          if (!f5695) throw new Error("expected form5695 result");

          const remainingLifetime = Math.max(0, 50_000 - Math.max(c.priorLifetime, c.priorWindows));
          const remainingWindows = Math.max(0, 20_000 - c.priorWindows);
          const insCr = Math.min(tenPercentCents(c.insulation), 50_000);
          const sortedDoors = c.doors.filter((v) => v > 0).sort((a, b) => b - a);
          const firstDoorCr = Math.min(tenPercentCents(sortedDoors[0] ?? 0), 50_000);
          const restDoorsCr = tenPercentCents(sortedDoors.slice(1).reduce((a, b) => a + b, 0));
          const doorsCr = Math.min(firstDoorCr + restDoorsCr, 50_000);
          const winCr = Math.min(tenPercentCents(c.windows), remainingWindows);
          const acCr = Math.min(c.centralAc, 30_000);
          const whCr = Math.min(c.waterHeater, 30_000);
          const furnCr = Math.min(c.furnace, 15_000);
          const hpCr = Math.min(c.heatPump, 30_000) + Math.min(c.hpWaterHeater, 30_000) + Math.min(c.biomass, 30_000);
          const expectedTentative = Math.min(insCr + doorsCr + winCr + acCr + whCr + furnCr + hpCr, remainingLifetime);
          const expectedCredit = Math.min(expectedTentative, baseline.federal.incomeTaxCents);

          const p2 = f5695.partII;
          expect(p2.windowsAndSkylightsCreditCents).toBe(winCr);
          expect(p2.centralAirConditionerCreditCents).toBe(acCr);
          expect(p2.waterHeaterCreditCents).toBe(whCr);
          expect(p2.furnaceOrBoilerCreditCents).toBe(furnCr);
          expect(p2.heatPumpAndBiomassCreditCents).toBe(hpCr);
          expect(p2.electricalPanelCreditCents).toBe(0);
          expect(p2.homeEnergyAuditCreditCents).toBe(0);
          expect(p2.tentativeCreditCents).toBe(expectedTentative);
          expect(p2.tentativeCreditCents).toBeLessThanOrEqual(50_000);
          expect(p2.creditCents).toBe(expectedCredit);
          expect(f5695.carryforwardToNextYearCents).toBe(0);
          expect(result.federal.totalTaxCents).toBe(baseline.federal.totalTaxCents - expectedCredit);
          expect(scheduleThreeCreditsCents(result.federal)).toBe(expectedCredit);

          const s3 = mapSchedule3Fields(parsed, result);
          if (expectedCredit > 0) {
            expect(s3.text[SCHEDULE_3_FIELDS.line5bEnergyEfficientHomeImprovementCredit]).toBe(
              formatIrsDollarString(expectedCredit, "cents"),
            );
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
