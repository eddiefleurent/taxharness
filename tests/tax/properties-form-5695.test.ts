import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as fc from "fast-check";
import { PDFCheckBox, PDFDocument, PDFTextField } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { form5695Triggered } from "../../src/export/federal/f5695-fields.js";
import { FORM_5695_FIELDS, mapForm5695Fields, mapSchedule3Fields, SCHEDULE_3_FIELDS } from "../../src/export/federal/irs-field-maps.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { scheduleThreeCreditsCents } from "../../src/tax/index.js";
import { testWithOfficialForms as test } from "../helpers/official-forms.js";

const FORMS_DIR = resolve(process.cwd(), "assets/forms/2025");

function baseReturn(wagesCents: number, taxYear: 2022 | 2023 | 2024 | 2025 | 2026 = 2025) {
  return {
    taxYear,
    filingStatus: "single" as const,
    roundingMode: "cents" as const,
    state: "none" as const,
    w2s: [{ id: "w1", owner: "primary" as const, employer: "Acme", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
  };
}

async function fillAndReadPdf(templateFile: string, text: Record<string, string>, checkboxes: Record<string, boolean | string>) {
  const doc = await PDFDocument.load(readFileSync(resolve(FORMS_DIR, templateFile)));
  const form = doc.getForm();
  for (const [name, value] of Object.entries(text)) {
    const field = form.getField(name);
    expect(field).toBeInstanceOf(PDFTextField);
    (field as PDFTextField).setText(value);
  }
  for (const [name, checked] of Object.entries(checkboxes)) {
    const field = form.getField(name);
    expect(field).toBeInstanceOf(PDFCheckBox);
    if (checked) (field as PDFCheckBox).check();
  }
  const bytes = await doc.save();
  const reloaded = await PDFDocument.load(bytes);
  const reloadedForm = reloaded.getForm();
  return {
    text: (name: string) => (reloadedForm.getField(name) as PDFTextField).getText(),
    checked: (name: string) => (reloadedForm.getField(name) as PDFCheckBox).isChecked(),
  };
}

describe("Form 5695 Part I — Residential Clean Energy Credit (IRC §25D)", () => {
  it("preserves 30% math, tax-liability cap, carryforward conservation, and Schedule 3 Line 5a reconciliation", () => {
    fc.assert(
      fc.property(
        fc.record({
          wages: fc.integer({ min: 0, max: 250_000 }).map((d) => d * 100),
          solar: fc.integer({ min: 0, max: 60_000 }).map((d) => d * 100),
          solarWater: fc.integer({ min: 0, max: 15_000 }).map((d) => d * 100),
          wind: fc.integer({ min: 0, max: 15_000 }).map((d) => d * 100),
          geothermal: fc.integer({ min: 0, max: 25_000 }).map((d) => d * 100),
          battery: fc.integer({ min: 0, max: 20_000 }).map((d) => d * 100),
          fuelCell: fc.integer({ min: 0, max: 20_000 }).map((d) => d * 100),
          fuelCellHalfKw: fc.integer({ min: 0, max: 10 }),
          priorCarryforward: fc.integer({ min: 0, max: 15_000 }).map((d) => d * 100),
        }),
        (c) => {
          const baseline = calculateReturn(baseReturn(c.wages));
          const draft = {
            ...baseReturn(c.wages),
            form5695: {
              solarElectricCostCents: c.solar,
              solarWaterHeatingCostCents: c.solarWater,
              smallWindEnergyCostCents: c.wind,
              geothermalHeatPumpCostCents: c.geothermal,
              batteryStorageCostCents: c.battery,
              batteryStorageCapacityKwh: 13.5,
              fuelCellCostCents: c.fuelCell,
              fuelCellCapacityKw: c.fuelCellHalfKw * 0.5,
              priorYearCarryforwardCents: c.priorCarryforward,
            },
          };
          const parsed = TaxReturnInputSchema.parse(draft);
          const result = calculateReturn(parsed);
          const f5695 = result.federal.individualBreaks?.form5695;
          expect(result.invariants).toEqual([]);
          expect(f5695 === undefined).toBe(false);
          if (!f5695) return;

          const p1 = f5695.partI;
          const expectedCleanCost = c.solar + c.solarWater + c.wind + c.geothermal + c.battery;
          const expectedCleanCredit = Math.round(expectedCleanCost * 0.3);
          const expectedFuelCellRaw = Math.round(c.fuelCell * 0.3);
          const expectedFuelCellCap = c.fuelCell > 0 ? c.fuelCellHalfKw * 50_000 : 0;
          const expectedFuelCellCredit = Math.min(expectedFuelCellRaw, expectedFuelCellCap);
          const expectedAvailable = expectedCleanCredit + expectedFuelCellCredit + c.priorCarryforward;

          expect(p1.qualifiedCleanEnergyCostCents).toBe(expectedCleanCost);
          expect(p1.cleanEnergyCreditCents).toBe(expectedCleanCredit);
          expect(p1.fuelCellCreditCents).toBe(expectedFuelCellCredit);
          expect(p1.totalAvailableCents).toBe(expectedAvailable);
          expect(p1.creditCents).toBeGreaterThanOrEqual(0);
          expect(p1.carryforwardToNextYearCents).toBeGreaterThanOrEqual(0);
          expect(p1.creditCents).toBeLessThanOrEqual(baseline.federal.incomeTaxCents);
          expect(p1.creditCents + p1.carryforwardToNextYearCents).toBe(p1.totalAvailableCents);
          expect(result.federal.totalTaxCents).toBe(baseline.federal.totalTaxCents - p1.creditCents);
          expect(scheduleThreeCreditsCents(result.federal)).toBe(p1.creditCents);

          const s3 = mapSchedule3Fields(parsed, result);
          if (p1.creditCents > 0) {
            expect(s3.text[SCHEDULE_3_FIELDS.line5aResidentialCleanEnergyCredit]).toBe(formatIrsDollarString(p1.creditCents, "cents"));
            expect(s3.text[SCHEDULE_3_FIELDS.line8NonrefundableCredits]).toBe(formatIrsDollarString(p1.creditCents, "cents"));
          }
        },
      ),
      { numRuns: 80 },
    );
  });

  it("is monotonic in solar electric property cost", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 20_000, max: 180_000 }).map((d) => d * 100),
        fc.integer({ min: 0, max: 40_000 }).map((d) => d * 100),
        fc.integer({ min: 1, max: 20_000 }).map((d) => d * 100),
        (wages, baseSolar, delta) => {
          const r1 = calculateReturn({ ...baseReturn(wages), form5695: { solarElectricCostCents: baseSolar } });
          const r2 = calculateReturn({ ...baseReturn(wages), form5695: { solarElectricCostCents: baseSolar + delta } });
          const p1a = r1.federal.individualBreaks!.form5695!.partI;
          const p1b = r2.federal.individualBreaks!.form5695!.partI;
          expect(p1b.totalAvailableCents).toBeGreaterThanOrEqual(p1a.totalAvailableCents);
          expect(p1b.creditCents).toBeGreaterThanOrEqual(p1a.creditCents);
          expect(r2.federal.totalTaxCents).toBeLessThanOrEqual(r1.federal.totalTaxCents);
        },
      ),
      { numRuns: 60 },
    );
  });

  it("disqualifies battery storage below 3 kWh and in 2022, and caps fuel cell below 0.5 kW at $0", () => {
    const lowBattery = calculateReturn({
      ...baseReturn(100_000_00, 2025),
      form5695: { batteryStorageCostCents: 10_000_00, batteryStorageCapacityKwh: 2.9 },
    });
    expect(lowBattery.federal.individualBreaks?.form5695?.partI.creditCents).toBe(0);
    expect(lowBattery.warnings.some((w) => w.code === "FORM_5695_BATTERY_STORAGE_INELIGIBLE")).toBe(true);
    expect(lowBattery.invariants).toEqual([]);

    const battery2022 = calculateReturn({
      ...baseReturn(100_000_00, 2022),
      form5695: { batteryStorageCostCents: 10_000_00, batteryStorageCapacityKwh: 13.5 },
    });
    expect(battery2022.federal.individualBreaks?.form5695?.partI.creditCents).toBe(0);
    expect(battery2022.warnings.some((w) => w.code === "FORM_5695_BATTERY_STORAGE_INELIGIBLE")).toBe(true);

    const tinyFuelCell = calculateReturn({
      ...baseReturn(100_000_00, 2025),
      form5695: { fuelCellCostCents: 5_000_00, fuelCellCapacityKw: 0.4 },
    });
    expect(tinyFuelCell.federal.individualBreaks?.form5695?.partI.fuelCellCapacityKw).toBe(0);
    expect(tinyFuelCell.federal.individualBreaks?.form5695?.partI.fuelCellCapacityCapCents).toBe(0);
    expect(tinyFuelCell.federal.individualBreaks?.form5695?.partI.fuelCellCreditCents).toBe(0);
  });

  it("normalizes non-half-kW fuel cell capacity to floored half-kW units for both PDF display and line 10 cap", () => {
    const input = TaxReturnInputSchema.parse({
      ...baseReturn(100_000_00, 2025),
      form5695: { fuelCellCostCents: 5_000_00, fuelCellCapacityKw: 1.2 },
    });
    const result = calculateReturn(input);
    const p1 = result.federal.individualBreaks!.form5695!.partI;
    expect(p1.fuelCellCapacityKw).toBe(1.0);
    expect(p1.fuelCellCapacityCapCents).toBe(100_000);
    expect(p1.fuelCellCreditCents).toBe(100_000);
    const mapped = mapForm5695Fields(input, result);
    expect(mapped.text[FORM_5695_FIELDS.line10FuelCellKwWhole]).toBe("1");
    expect(mapped.text[FORM_5695_FIELDS.line10FuelCellKwDecimal]).toBe("00");
    expect(mapped.text[FORM_5695_FIELDS.line10FuelCellCapacityCap]).toBe(formatIrsDollarString(100_000, "cents"));
    expect(mapped.manualSteps.some((s) => s.code === "FORM_5695_QMID_AND_PROPERTY_ADDRESS")).toBe(true);
  });
});

describe("Form 5695 Part II — Energy Efficient Home Improvement Credit (IRC §25C)", () => {
  it("enforces all sub-caps, $1,200 general cap, $2,000 heat-pump cap, $3,200 total cap, and zero carryforward", () => {
    fc.assert(
      fc.property(
        fc.record({
          wages: fc.integer({ min: 0, max: 200_000 }).map((d) => d * 100),
          insulation: fc.integer({ min: 0, max: 10_000 }).map((d) => d * 100),
          doors: fc.array(
            fc.integer({ min: 0, max: 3_000 }).map((d) => d * 100),
            { minLength: 0, maxLength: 5 },
          ),
          windows: fc.integer({ min: 0, max: 5_000 }).map((d) => d * 100),
          centralAc: fc.integer({ min: 0, max: 5_000 }).map((d) => d * 100),
          waterHeater: fc.integer({ min: 0, max: 5_000 }).map((d) => d * 100),
          furnace: fc.integer({ min: 0, max: 5_000 }).map((d) => d * 100),
          panel: fc.integer({ min: 0, max: 5_000 }).map((d) => d * 100),
          audit: fc.integer({ min: 0, max: 2_000 }).map((d) => d * 100),
          heatPump: fc.integer({ min: 0, max: 15_000 }).map((d) => d * 100),
          hpWaterHeater: fc.integer({ min: 0, max: 8_000 }).map((d) => d * 100),
          biomass: fc.integer({ min: 0, max: 8_000 }).map((d) => d * 100),
        }),
        (c) => {
          const baseline = calculateReturn(baseReturn(c.wages));
          const draft = {
            ...baseReturn(c.wages),
            form5695: {
              insulationAndAirSealingCostCents: c.insulation,
              exteriorDoorCostsCents: c.doors,
              windowsAndSkylightsCostCents: c.windows,
              centralAirConditionerCostCents: c.centralAc,
              waterHeaterCostCents: c.waterHeater,
              furnaceOrBoilerCostCents: c.furnace,
              electricalPanelCostCents: c.panel,
              homeEnergyAuditCostCents: c.audit,
              heatPumpCostCents: c.heatPump,
              heatPumpWaterHeaterCostCents: c.hpWaterHeater,
              biomassStoveOrBoilerCostCents: c.biomass,
            },
          };
          const parsed = TaxReturnInputSchema.parse(draft);
          const result = calculateReturn(parsed);
          const f5695 = result.federal.individualBreaks?.form5695;
          expect(result.invariants).toEqual([]);
          expect(f5695 === undefined).toBe(false);
          if (!f5695) return;

          const p2 = f5695.partII;
          expect(p2.insulationCreditCents).toBeLessThanOrEqual(120_000);
          expect(p2.mostExpensiveDoorCreditCents).toBeLessThanOrEqual(25_000);
          expect(p2.exteriorDoorsCreditCents).toBeLessThanOrEqual(50_000);
          expect(p2.windowsAndSkylightsCreditCents).toBeLessThanOrEqual(60_000);
          expect(p2.centralAirConditionerCreditCents).toBeLessThanOrEqual(60_000);
          expect(p2.waterHeaterCreditCents).toBeLessThanOrEqual(60_000);
          expect(p2.furnaceOrBoilerCreditCents).toBeLessThanOrEqual(60_000);
          expect(p2.electricalPanelCreditCents).toBeLessThanOrEqual(60_000);
          expect(p2.homeEnergyAuditCreditCents).toBeLessThanOrEqual(15_000);
          expect(p2.generalBucketCappedCents).toBeLessThanOrEqual(120_000);
          expect(p2.heatPumpAndBiomassCreditCents).toBeLessThanOrEqual(200_000);
          expect(p2.tentativeCreditCents).toBe(p2.generalBucketCappedCents + p2.heatPumpAndBiomassCreditCents);
          expect(p2.tentativeCreditCents).toBeLessThanOrEqual(320_000);
          expect(p2.creditCents).toBe(Math.min(p2.tentativeCreditCents, baseline.federal.incomeTaxCents));
          expect(f5695.carryforwardToNextYearCents).toBe(0);
          expect(result.federal.totalTaxCents).toBe(baseline.federal.totalTaxCents - p2.creditCents);
          expect(scheduleThreeCreditsCents(result.federal)).toBe(p2.creditCents);

          const s3 = mapSchedule3Fields(parsed, result);
          if (p2.creditCents > 0) {
            expect(s3.text[SCHEDULE_3_FIELDS.line5bEnergyEfficientHomeImprovementCredit]).toBe(
              formatIrsDollarString(p2.creditCents, "cents"),
            );
          }
        },
      ),
      { numRuns: 80 },
    );
  });

  it("applies exact per-door ($250), two-door ($500), window ($600), audit ($150), and combined $3,200 caps", () => {
    const oneExpensiveDoor = calculateReturn({ ...baseReturn(100_000_00), form5695: { exteriorDoorCostsCents: [2_000_00] } });
    expect(oneExpensiveDoor.federal.individualBreaks?.form5695?.partII.exteriorDoorsCreditCents).toBe(25_000);

    const twoMixedDoors = calculateReturn({ ...baseReturn(100_000_00), form5695: { exteriorDoorCostsCents: [2_000_00, 300_00] } });
    expect(twoMixedDoors.federal.individualBreaks?.form5695?.partII.exteriorDoorsCreditCents).toBe(34_000);

    const maxBothBuckets = calculateReturn({
      ...baseReturn(150_000_00),
      form5695: {
        insulationAndAirSealingCostCents: 2_000_00,
        windowsAndSkylightsCostCents: 3_000_00,
        homeEnergyAuditCostCents: 800_00,
        centralAirConditionerCostCents: 3_000_00,
        heatPumpCostCents: 8_000_00,
      },
    });
    const p2 = maxBothBuckets.federal.individualBreaks!.form5695!.partII;
    expect(p2.windowsAndSkylightsCreditCents).toBe(60_000);
    expect(p2.homeEnergyAuditCreditCents).toBe(15_000);
    expect(p2.centralAirConditionerCreditCents).toBe(60_000);
    expect(p2.generalBucketCappedCents).toBe(120_000);
    expect(p2.heatPumpAndBiomassCreditCents).toBe(200_000);
    expect(p2.creditCents).toBe(320_000);
  });

  test("disqualifies Part II Section A on new construction and skips PDF lines 18-20 while checking line 17e Yes", async () => {
    const input = TaxReturnInputSchema.parse({
      ...baseReturn(120_000_00, 2025),
      form5695: {
        relatedToNewConstruction: true,
        insulationAndAirSealingCostCents: 2_000_00,
        exteriorDoorCostsCents: [1_200_00, 1_200_00],
        windowsAndSkylightsCostCents: 3_000_00,
        heatPumpCostCents: 8_000_00,
      },
    });
    const result = calculateReturn(input);
    const p2 = result.federal.individualBreaks!.form5695!.partII;
    expect(p2.sectionAEligible).toBe(false);
    expect(p2.insulationCreditCents).toBe(0);
    expect(p2.exteriorDoorsCreditCents).toBe(0);
    expect(p2.windowsAndSkylightsCreditCents).toBe(0);
    expect(p2.heatPumpAndBiomassCreditCents).toBe(200_000);
    expect(p2.creditCents).toBe(200_000);

    const mapped = mapForm5695Fields(input, result);
    expect(mapped.checkboxes[FORM_5695_FIELDS.line17eConstructionYes]).toBe(true);
    expect(mapped.checkboxes[FORM_5695_FIELDS.line17eConstructionNo]).toBeUndefined();
    expect(mapped.text[FORM_5695_FIELDS.line18aInsulationCost]).toBeUndefined();
    expect(mapped.text[FORM_5695_FIELDS.line19aMostExpensiveDoorCost]).toBeUndefined();
    expect(mapped.text[FORM_5695_FIELDS.line20aTopWindowsCost]).toBeUndefined();

    const pdf = await fillAndReadPdf("f5695.pdf", mapped.text, mapped.checkboxes);
    expect(pdf.checked(FORM_5695_FIELDS.line17eConstructionYes)).toBe(true);
    expect(pdf.text(FORM_5695_FIELDS.line18bInsulationCredit)).toBeUndefined();
    expect(pdf.text(FORM_5695_FIELDS.line19hExteriorDoorsCredit)).toBeUndefined();
    expect(pdf.text(FORM_5695_FIELDS.line20dWindowsCredit)).toBeUndefined();
  });

  it("honors exteriorDoorCount (0, 1, 2+, and omitted) across 2022-2026 and rounding modes", () => {
    const omitted = calculateReturn({ ...baseReturn(100_000_00, 2025), form5695: { exteriorDoorsCostCents: 2_300_00 } });
    const p2Omitted = omitted.federal.individualBreaks!.form5695!.partII;
    expect(p2Omitted.mostExpensiveDoorCostCents).toBe(2_300_00);
    expect(p2Omitted.remainingDoorsCostCents).toBe(0);
    expect(p2Omitted.exteriorDoorsCreditCents).toBe(25_000);
    expect(omitted.warnings.some((w) => w.code === "FORM_5695_EXTERIOR_DOORS_UNITEMIZED")).toBe(true);
    expect(omitted.invariants).toEqual([]);

    const zero = calculateReturn({ ...baseReturn(100_000_00, 2025), form5695: { exteriorDoorsCostCents: 2_300_00, exteriorDoorCount: 0 } });
    expect(zero.federal.individualBreaks!.form5695!.partII.exteriorDoorsCreditCents).toBe(0);
    expect(zero.warnings.some((w) => w.code === "FORM_5695_EXTERIOR_DOORS_UNITEMIZED")).toBe(false);

    const one = calculateReturn({ ...baseReturn(100_000_00, 2025), form5695: { exteriorDoorsCostCents: 2_300_00, exteriorDoorCount: 1 } });
    expect(one.federal.individualBreaks!.form5695!.partII.exteriorDoorsCreditCents).toBe(25_000);
    expect(one.warnings.some((w) => w.code === "FORM_5695_EXTERIOR_DOORS_UNITEMIZED")).toBe(false);

    const two = calculateReturn({ ...baseReturn(100_000_00, 2025), form5695: { exteriorDoorsCostCents: 2_300_00, exteriorDoorCount: 2 } });
    const p2Two = two.federal.individualBreaks!.form5695!.partII;
    expect(p2Two.mostExpensiveDoorCostCents).toBe(1_150_00);
    expect(p2Two.remainingDoorsCostCents).toBe(1_150_00);
    expect(p2Two.exteriorDoorsCreditCents).toBe(50_000);
    expect(two.federal.totalTaxCents).toBe(omitted.federal.totalTaxCents - 25_000);
    expect(two.warnings.some((w) => w.code === "FORM_5695_EXTERIOR_DOORS_UNITEMIZED")).toBe(true);
    expect(two.invariants).toEqual([]);

    const threeWholeDollar = calculateReturn({
      ...baseReturn(100_000_00, 2025),
      roundingMode: "wholeDollar",
      form5695: { exteriorDoorsCostCents: 2_300_00, exteriorDoorCount: 3 },
    });
    const p2ThreeWd = threeWholeDollar.federal.individualBreaks!.form5695!.partII;
    expect(p2ThreeWd.mostExpensiveDoorCostCents % 100).toBe(0);
    expect(p2ThreeWd.remainingDoorsCostCents % 100).toBe(0);
    expect(p2ThreeWd.mostExpensiveDoorCostCents + p2ThreeWd.remainingDoorsCostCents).toBe(2_300_00);
    expect(p2ThreeWd.exteriorDoorsCreditCents).toBe(50_000);

    const preIraZero = calculateReturn({
      ...baseReturn(100_000_00, 2022),
      form5695: { exteriorDoorsCostCents: 2_300_00, exteriorDoorCount: 0 },
    });
    expect(preIraZero.federal.individualBreaks!.form5695!.partII.exteriorDoorsCreditCents).toBe(0);
    const preIraTwo = calculateReturn({
      ...baseReturn(100_000_00, 2022),
      form5695: { exteriorDoorsCostCents: 100_05, exteriorDoorCount: 2 },
    });
    expect(preIraTwo.federal.individualBreaks!.form5695!.partII.exteriorDoorsCreditCents).toBe(1_001);
    expect(preIraTwo.warnings.some((w) => w.code === "FORM_5695_EXTERIOR_DOORS_UNITEMIZED")).toBe(false);

    const repealed2026 = calculateReturn({
      ...baseReturn(100_000_00, 2026),
      form5695: { exteriorDoorsCostCents: 2_300_00, exteriorDoorCount: 2 },
    });
    expect(repealed2026.federal.individualBreaks!.form5695!.partII.exteriorDoorsCreditCents).toBe(0);

    const cheap = calculateReturn({ ...baseReturn(100_000_00, 2025), form5695: { exteriorDoorsCostCents: 500_00, exteriorDoorCount: 2 } });
    expect(cheap.federal.individualBreaks!.form5695!.partII.exteriorDoorsCreditCents).toBe(15_000);
  });

  it("requires enabled property or explicit flag for electrical panel credit", () => {
    const panelOnly = calculateReturn({ ...baseReturn(100_000_00, 2025), form5695: { electricalPanelCostCents: 3_000_00 } });
    const p2None = panelOnly.federal.individualBreaks!.form5695!.partII;
    expect(p2None.electricalPanelEligible).toBe(false);
    expect(p2None.electricalPanelCreditCents).toBe(0);

    const panelWithHeatPump = calculateReturn({
      ...baseReturn(100_000_00, 2025),
      form5695: { electricalPanelCostCents: 3_000_00, heatPumpCostCents: 5_000_00 },
    });
    const p2Hp = panelWithHeatPump.federal.individualBreaks!.form5695!.partII;
    expect(p2Hp.electricalPanelEligible).toBe(true);
    expect(p2Hp.electricalPanelCreditCents).toBe(60_000);

    const panelWithFlag = calculateReturn({
      ...baseReturn(100_000_00, 2025),
      form5695: { electricalPanelCostCents: 1_500_00, electricalPanelEnabledPropertyInstalled: true },
    });
    const p2Flag = panelWithFlag.federal.individualBreaks!.form5695!.partII;
    expect(p2Flag.electricalPanelEligible).toBe(true);
    expect(p2Flag.electricalPanelCreditCents).toBe(45_000);
  });
});

describe("Form 5695 credit-limit ordering, 2026 OBBBA sunset, and real PDF filling", () => {
  it("applies Part II before Part I so non-carryforward §25C uses tax liability first and §25D carries forward", () => {
    const res = calculateReturn({
      ...baseReturn(40_000_00),
      form5695: { solarElectricCostCents: 30_000_00, heatPumpCostCents: 10_000_00 },
    });
    const f5695 = res.federal.individualBreaks!.form5695!;
    expect(f5695.partII.creditCents).toBe(200_000);
    expect(f5695.partI.taxLimitCents).toBe(res.federal.incomeTaxCents - 200_000);
    expect(f5695.partI.creditCents).toBe(f5695.partI.taxLimitCents);
    expect(f5695.partI.creditCents + f5695.partI.carryforwardToNextYearCents).toBe(900_000);
    expect(res.federal.totalTaxCents).toBe(0);
  });

  it("enforces 2026 OBBBA repeal of new §25D and §25C property while preserving §25D carryforward", () => {
    const res2026 = calculateReturn({
      ...baseReturn(120_000_00, 2026),
      form5695: { solarElectricCostCents: 25_000_00, priorYearCarryforwardCents: 4_000_00, heatPumpCostCents: 8_000_00 },
    });
    const f5695 = res2026.federal.individualBreaks!.form5695!;
    expect(res2026.invariants).toEqual([]);
    expect(f5695.partI.cleanEnergyCreditCents).toBe(0);
    expect(f5695.partI.priorYearCarryforwardCents).toBe(400_000);
    expect(f5695.partI.creditCents).toBe(400_000);
    expect(f5695.partII.creditCents).toBe(0);
    expect(res2026.warnings.some((w) => w.code === "FORM_5695_PART_I_REPEALED_2026")).toBe(true);
    expect(res2026.warnings.some((w) => w.code === "FORM_5695_PART_II_REPEALED_2026")).toBe(true);
  });

  test("fills the official 2025 f5695.pdf and f1040s3.pdf AcroForm fields accurately", async () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      w2s: [{ id: "w1", owner: "primary", employer: "Solar Co", box1WagesCents: 85_000_00, box2FedWithheldCents: 12_000_00 }],
      form5695: {
        solarElectricCostCents: 30_000_00,
        batteryStorageCostCents: 10_000_00,
        batteryStorageCapacityKwh: 13.5,
        fuelCellCostCents: 5_000_00,
        fuelCellCapacityKw: 1.0,
        priorYearCarryforwardCents: 2_000_00,
        insulationAndAirSealingCostCents: 1_000_00,
        exteriorDoorCostsCents: [1_000_00, 1_000_00],
        windowsAndSkylightsCostCents: 2_000_00,
        homeEnergyAuditCostCents: 500_00,
        heatPumpCostCents: 7_000_00,
      },
    });
    const result = calculateReturn(input);
    const f5695 = result.federal.individualBreaks!.form5695!;
    expect(form5695Triggered(input, result)).toBe(true);

    const mapped5695 = mapForm5695Fields(input, result);
    expect(mapped5695.divergence).toBeUndefined();
    expect(mapped5695.manualSteps.some((s) => s.code === "FORM_5695_QMID_AND_PROPERTY_ADDRESS")).toBe(true);
    const pdf5695 = await fillAndReadPdf("f5695.pdf", mapped5695.text, mapped5695.checkboxes);
    const fmt = (cents: number) => formatIrsDollarString(cents, "wholeDollar");

    expect(pdf5695.text(FORM_5695_FIELDS.line1SolarElectric)).toBe(fmt(30_000_00));
    expect(pdf5695.checked(FORM_5695_FIELDS.line5aBatteryYes)).toBe(true);
    expect(pdf5695.text(FORM_5695_FIELDS.line5bBatteryStorage)).toBe(fmt(10_000_00));
    expect(pdf5695.text(FORM_5695_FIELDS.line6aQualifiedCleanEnergyTotal)).toBe(fmt(40_000_00));
    expect(pdf5695.text(FORM_5695_FIELDS.line6bCleanEnergyCredit)).toBe(fmt(12_000_00));
    expect(pdf5695.text(FORM_5695_FIELDS.line11FuelCellCredit)).toBe(fmt(1_000_00));
    expect(pdf5695.text(FORM_5695_FIELDS.line12PriorYearCarryforward)).toBe(fmt(2_000_00));
    expect(pdf5695.text(FORM_5695_FIELDS.line13TotalAvailable)).toBe(fmt(15_000_00));
    expect(pdf5695.text(FORM_5695_FIELDS.line15ResidentialCleanEnergyCredit)).toBe(fmt(f5695.partICreditCents));
    expect(pdf5695.text(FORM_5695_FIELDS.line16CarryforwardToNextYear)).toBe(fmt(f5695.carryforwardToNextYearCents));
    expect(pdf5695.text(FORM_5695_FIELDS.line18bInsulationCredit)).toBe(fmt(300_00));
    expect(pdf5695.text(FORM_5695_FIELDS.line19hExteriorDoorsCredit)).toBe(fmt(500_00));
    expect(pdf5695.text(FORM_5695_FIELDS.line20dWindowsCredit)).toBe(fmt(600_00));
    expect(pdf5695.text(FORM_5695_FIELDS.line26cHomeEnergyAuditCredit)).toBe(fmt(150_00));
    expect(pdf5695.text(FORM_5695_FIELDS.line28GeneralBucketCapped)).toBe(fmt(1_200_00));
    expect(pdf5695.text(FORM_5695_FIELDS.line29hHeatPumpAndBiomassCredit)).toBe(fmt(2_000_00));
    expect(pdf5695.text(FORM_5695_FIELDS.line30TentativePartIICredit)).toBe(fmt(3_200_00));
    expect(pdf5695.text(FORM_5695_FIELDS.line32EnergyEfficientHomeImprovementCredit)).toBe(fmt(f5695.partIICreditCents));

    const mappedS3 = mapSchedule3Fields(input, result);
    const pdfS3 = await fillAndReadPdf("f1040s3.pdf", mappedS3.text, mappedS3.checkboxes);
    expect(pdfS3.text(SCHEDULE_3_FIELDS.line5aResidentialCleanEnergyCredit)).toBe(fmt(f5695.partICreditCents));
    expect(pdfS3.text(SCHEDULE_3_FIELDS.line5bEnergyEfficientHomeImprovementCredit)).toBe(fmt(f5695.partIICreditCents));
    expect(pdfS3.text(SCHEDULE_3_FIELDS.line8NonrefundableCredits)).toBe(fmt(scheduleThreeCreditsCents(result.federal)));
  });
});
