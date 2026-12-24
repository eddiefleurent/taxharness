import { type Form5695YearParams, individualBreaksParamsFor } from "./core/individual-breaks-params.js";
import type { LineMath } from "./core/line-math.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import type { Form5695Input } from "./core/schemas-individual-breaks.js";
import type { EngineWarning } from "./guards.js";

export interface Form5695PartIResult {
  solarElectricCostCents: number;
  solarWaterHeatingCostCents: number;
  smallWindEnergyCostCents: number;
  geothermalHeatPumpCostCents: number;
  batteryStorageEligible: boolean;
  batteryStorageCostCents: number;
  qualifiedCleanEnergyCostCents: number;
  cleanEnergyCreditCents: number;
  fuelCellEligible: boolean;
  fuelCellCostCents: number;
  fuelCellTentativeCreditCents: number;
  fuelCellCapacityKw: number;
  fuelCellCapacityCapCents: number;
  fuelCellCreditCents: number;
  priorYearCarryforwardCents: number;
  totalAvailableCents: number;
  taxLimitCents: number;
  creditCents: number;
  carryforwardToNextYearCents: number;
}

export interface Form5695PartIIResult {
  sectionAEligible: boolean;
  insulationAndAirSealingCostCents: number;
  insulationCreditCents: number;
  mostExpensiveDoorCostCents: number;
  mostExpensiveDoorCreditCents: number;
  nextTwoDoorsCostCents: number;
  otherDoorsCostCents: number;
  remainingDoorsCostCents: number;
  remainingDoorsCreditCents: number;
  exteriorDoorsCreditCents: number;
  windowsAndSkylightsCostCents: number;
  windowsAndSkylightsCreditCents: number;
  sectionBEligible: boolean;
  centralAirConditionerCostCents: number;
  centralAirConditionerCreditCents: number;
  waterHeaterCostCents: number;
  waterHeaterCreditCents: number;
  furnaceOrBoilerCostCents: number;
  furnaceOrBoilerCreditCents: number;
  electricalPanelEligible: boolean;
  electricalPanelCostCents: number;
  electricalPanelCreditCents: number;
  homeEnergyAuditEligible: boolean;
  homeEnergyAuditCostCents: number;
  homeEnergyAuditCreditCents: number;
  generalBucketUncappedCents: number;
  generalBucketCappedCents: number;
  heatPumpCostCents: number;
  heatPumpWaterHeaterCostCents: number;
  biomassStoveOrBoilerCostCents: number;
  heatPumpAndBiomassCostCents: number;
  heatPumpAndBiomassCreditCents: number;
  tentativeCreditCents: number;
  taxLimitCents: number;
  creditCents: number;
}

export interface Form5695Result {
  partI: Form5695PartIResult;
  partII: Form5695PartIIResult;
  partICreditCents: number;
  partIICreditCents: number;
  totalCreditCents: number;
  carryforwardToNextYearCents: number;
}

const ZERO_DOORS = {
  mostExpensiveDoorCostCents: 0,
  mostExpensiveDoorCreditCents: 0,
  nextTwoDoorsCostCents: 0,
  otherDoorsCostCents: 0,
  remainingDoorsCostCents: 0,
  remainingDoorsCreditCents: 0,
  exteriorDoorsCreditCents: 0,
};

function applyPercent(math: LineMath, cents: number, ratePercent: number): number {
  return cents > 0 && ratePercent > 0 ? math.applyRationalRate(cents, BigInt(ratePercent), 100n) : 0;
}

function computeExteriorDoors(input: Form5695Input, p: Form5695YearParams, math: LineMath, warnings: EngineWarning[]) {
  const { line } = math;
  const rate = (c: number) => applyPercent(math, c, p.partIIRatePercent);
  const perDoorList = input.exteriorDoorCostsCents
    .map(line)
    .filter((c) => c > 0)
    .sort((a, b) => b - a);
  let mostExpensiveDoorCostCents = 0;
  let nextTwoDoorsCostCents = 0;
  let otherDoorsCostCents = 0;
  let maxAggregateCapCents = p.exteriorDoorsMaxCapCents;
  if (perDoorList.length > 0) {
    mostExpensiveDoorCostCents = perDoorList[0] ?? 0;
    nextTwoDoorsCostCents = sumSafeCents(perDoorList.slice(1, 3));
    otherDoorsCostCents = sumSafeCents(perDoorList.slice(3));
  } else {
    const aggregateCostCents = line(input.exteriorDoorsCostCents);
    if (aggregateCostCents <= 0) return { ...ZERO_DOORS };
    mostExpensiveDoorCostCents = aggregateCostCents;
    if (p.partIIRegime !== "pre_ira_2022") {
      maxAggregateCapCents = p.exteriorDoorPerDoorCapCents;
      warnings.push({
        code: "FORM_5695_EXTERIOR_DOORS_UNITEMIZED",
        message:
          "Aggregate exterior door costs were conservatively capped at the single-door limit ($250). Provide itemized per-door costs in exteriorDoorCostsCents to claim up to $500 across multiple doors.",
      });
    }
  }
  const mostExpensiveDoorCreditCents = Math.min(rate(mostExpensiveDoorCostCents), p.exteriorDoorPerDoorCapCents);
  const remainingDoorsCostCents = sumSafeCents([nextTwoDoorsCostCents, otherDoorsCostCents]);
  const remainingDoorsCreditCents = rate(remainingDoorsCostCents);
  const exteriorDoorsCreditCents = Math.min(sumSafeCents([mostExpensiveDoorCreditCents, remainingDoorsCreditCents]), maxAggregateCapCents);
  return {
    mostExpensiveDoorCostCents,
    mostExpensiveDoorCreditCents,
    nextTwoDoorsCostCents,
    otherDoorsCostCents,
    remainingDoorsCostCents,
    remainingDoorsCreditCents,
    exteriorDoorsCreditCents,
  };
}

export function calculateForm5695PartII(
  input: Form5695Input | undefined,
  params: ReturnTaxParams,
  taxLimitCents: number,
  math: LineMath,
): { result: Form5695PartIIResult; warnings: EngineWarning[] } | undefined {
  if (!input) return undefined;
  const p = individualBreaksParamsFor(params.taxYear).form5695;
  const { line } = math;
  const warnings: EngineWarning[] = [];
  const warn = (code: EngineWarning["code"], message: string) => warnings.push({ code, message });
  const limitCents = Math.max(0, taxLimitCents);
  const isPreIra2022 = p.partIIRegime === "pre_ira_2022";

  if (isPreIra2022) {
    if (line(input.electricalPanelCostCents) > 0)
      warn(
        "FORM_5695_ELECTRICAL_PANEL_INELIGIBLE_2022",
        "Electrical panelboard upgrades were added by the Inflation Reduction Act starting in 2023 and are not eligible for Form 5695 Part II in tax year 2022.",
      );
    if (line(input.homeEnergyAuditCostCents) > 0)
      warn(
        "FORM_5695_HOME_ENERGY_AUDIT_INELIGIBLE_2022",
        "Home energy audits were added by the Inflation Reduction Act starting in 2023 and are not eligible for Form 5695 Part II in tax year 2022.",
      );
  } else if (!p.partIIActive) {
    const anyPartIICostCents = sumSafeCents(
      [
        input.insulationAndAirSealingCostCents,
        ...input.exteriorDoorCostsCents,
        input.exteriorDoorsCostCents,
        input.windowsAndSkylightsCostCents,
        input.centralAirConditionerCostCents,
        input.waterHeaterCostCents,
        input.furnaceOrBoilerCostCents,
        input.electricalPanelCostCents,
        input.homeEnergyAuditCostCents,
        input.heatPumpCostCents,
        input.heatPumpWaterHeaterCostCents,
        input.biomassStoveOrBoilerCostCents,
      ].map(line),
    );
    if (anyPartIICostCents > 0)
      warn(
        params.taxYear >= 2026 ? "FORM_5695_PART_II_REPEALED_2026" : "FORM_5695_PART_II_INACTIVE_YEAR",
        params.taxYear >= 2026
          ? "The IRC section 25C Energy Efficient Home Improvement Credit (Form 5695, Part II) was repealed for property placed in service after December 31, 2025 under P.L. 119-21."
          : `Form 5695 Part II IRA annual-cap rules do not apply to tax year ${params.taxYear}.`,
      );
  }

  const rate = (c: number) => applyPercent(math, c, p.partIIRatePercent);
  const remCap = (cap: number, prior: number) => Math.max(0, sumSafeCents([cap, -line(prior)]));
  const priorLifetimeCents = Math.max(line(input.priorYearLifetimeSection25cCreditCents), line(input.priorYearLifetimeWindowsCreditCents));
  const remainingLifetimeCapCents = remCap(p.generalAnnualCapCents, priorLifetimeCents);
  const remainingWindowsCapCents = remCap(p.windowsAndSkylightsCapCents, input.priorYearLifetimeWindowsCreditCents);
  const sectionAEligible =
    p.partIIActive && input.mainHomeInUs && input.originalUser && input.expectedUseAtLeast5Years && !input.relatedToNewConstruction;
  const insulationAndAirSealingCostCents = sectionAEligible ? line(input.insulationAndAirSealingCostCents) : 0;
  const insulationCreditCents = Math.min(rate(insulationAndAirSealingCostCents), p.generalAnnualCapCents);
  const doors = sectionAEligible ? computeExteriorDoors(input, p, math, warnings) : { ...ZERO_DOORS };
  const windowsAndSkylightsCostCents = sectionAEligible ? line(input.windowsAndSkylightsCostCents) : 0;
  const windowsAndSkylightsCreditCents = Math.min(
    rate(windowsAndSkylightsCostCents),
    isPreIra2022 ? remainingWindowsCapCents : p.windowsAndSkylightsCapCents,
  );

  const sectionBEligible = p.partIIActive && input.residenceInUs && input.originallyPlacedInServiceByTaxpayer;
  const itemCap = p.residentialEnergyPropertyItemCapCents;
  const secB = (raw: number) => (sectionBEligible ? line(raw) : 0);
  const itemCr = (cost: number, cap: number) => Math.min(isPreIra2022 ? cost : rate(cost), cap);
  const centralAirConditionerCostCents = secB(input.centralAirConditionerCostCents);
  const centralAirConditionerCreditCents = itemCr(centralAirConditionerCostCents, itemCap);
  const waterHeaterCostCents = secB(input.waterHeaterCostCents);
  const waterHeaterCreditCents = itemCr(waterHeaterCostCents, itemCap);
  const furnaceOrBoilerCostCents = secB(input.furnaceOrBoilerCostCents);
  const furnaceOrBoilerCreditCents = itemCr(furnaceOrBoilerCostCents, p.furnaceOrBoilerCapCents);
  const heatPumpCostCents = secB(input.heatPumpCostCents);
  const heatPumpWaterHeaterCostCents = secB(input.heatPumpWaterHeaterCostCents);
  const biomassStoveOrBoilerCostCents = secB(input.biomassStoveOrBoilerCostCents);
  const hpCosts = [heatPumpCostCents, heatPumpWaterHeaterCostCents, biomassStoveOrBoilerCostCents];
  const heatPumpAndBiomassCostCents = sumSafeCents(hpCosts);
  const hasEnabledPropertyInReturn =
    sumSafeCents([centralAirConditionerCostCents, waterHeaterCostCents, furnaceOrBoilerCostCents, heatPumpAndBiomassCostCents]) > 0;
  const electricalPanelEligible =
    !isPreIra2022 && sectionBEligible && (input.electricalPanelEnabledPropertyInstalled || hasEnabledPropertyInReturn);
  const electricalPanelCostCents = electricalPanelEligible ? line(input.electricalPanelCostCents) : 0;
  const electricalPanelCreditCents = Math.min(rate(electricalPanelCostCents), itemCap);
  const homeEnergyAuditEligible = !isPreIra2022 && p.partIIActive && input.homeEnergyAuditCertified && input.mainHomeInUs;
  const homeEnergyAuditCostCents = homeEnergyAuditEligible ? line(input.homeEnergyAuditCostCents) : 0;
  const homeEnergyAuditCreditCents = Math.min(rate(homeEnergyAuditCostCents), p.homeEnergyAuditCapCents);
  const preIraHpCreditCents = sumSafeCents(hpCosts.map((c) => itemCr(c, itemCap)));
  const generalBucketUncappedCents = sumSafeCents([
    insulationCreditCents,
    doors.exteriorDoorsCreditCents,
    windowsAndSkylightsCreditCents,
    centralAirConditionerCreditCents,
    waterHeaterCreditCents,
    furnaceOrBoilerCreditCents,
    electricalPanelCreditCents,
    homeEnergyAuditCreditCents,
  ]);
  const generalBucketCappedCents = Math.min(generalBucketUncappedCents, p.generalAnnualCapCents);
  const heatPumpAndBiomassCreditCents = Math.min(rate(heatPumpAndBiomassCostCents), p.heatPumpAndBiomassAnnualCapCents);
  const tentativeCreditCents = sumSafeCents([generalBucketCappedCents, heatPumpAndBiomassCreditCents]);
  const creditCents = Math.min(tentativeCreditCents, limitCents);
  const preIraGeneralCappedCents = Math.min(generalBucketUncappedCents, remainingLifetimeCapCents);
  const preIraHpCreditAllocatedCents = Math.min(preIraHpCreditCents, sumSafeCents([remainingLifetimeCapCents, -preIraGeneralCappedCents]));
  const preIraTentativeCents = sumSafeCents([preIraGeneralCappedCents, preIraHpCreditAllocatedCents]);
  return {
    result: {
      sectionAEligible,
      insulationAndAirSealingCostCents,
      insulationCreditCents,
      ...doors,
      windowsAndSkylightsCostCents,
      windowsAndSkylightsCreditCents,
      sectionBEligible,
      centralAirConditionerCostCents,
      centralAirConditionerCreditCents,
      waterHeaterCostCents,
      waterHeaterCreditCents,
      furnaceOrBoilerCostCents,
      furnaceOrBoilerCreditCents,
      electricalPanelEligible,
      electricalPanelCostCents,
      electricalPanelCreditCents,
      homeEnergyAuditEligible,
      homeEnergyAuditCostCents,
      homeEnergyAuditCreditCents,
      generalBucketUncappedCents,
      generalBucketCappedCents: isPreIra2022 ? preIraGeneralCappedCents : generalBucketCappedCents,
      heatPumpCostCents,
      heatPumpWaterHeaterCostCents,
      biomassStoveOrBoilerCostCents,
      heatPumpAndBiomassCostCents,
      heatPumpAndBiomassCreditCents: isPreIra2022 ? preIraHpCreditAllocatedCents : heatPumpAndBiomassCreditCents,
      tentativeCreditCents: isPreIra2022 ? preIraTentativeCents : tentativeCreditCents,
      taxLimitCents: limitCents,
      creditCents: isPreIra2022 ? Math.min(preIraTentativeCents, limitCents) : creditCents,
    },
    warnings,
  };
}

export function calculateForm5695PartI(
  input: Form5695Input | undefined,
  params: ReturnTaxParams,
  taxLimitCents: number,
  math: LineMath,
): { result: Form5695PartIResult; warnings: EngineWarning[] } | undefined {
  if (!input) return undefined;
  const p = individualBreaksParamsFor(params.taxYear).form5695;
  const { line } = math;
  const warnings: EngineWarning[] = [];
  const limitCents = Math.max(0, taxLimitCents);
  const rate = (c: number) => applyPercent(math, c, p.partIRatePercent);
  const rawBattery = line(input.batteryStorageCostCents);
  const act = (raw: number) => (p.partIPropertyActive ? line(raw) : 0);
  const solarElectricCostCents = act(input.solarElectricCostCents);
  const solarWaterHeatingCostCents = act(input.solarWaterHeatingCostCents);
  const smallWindEnergyCostCents = act(input.smallWindEnergyCostCents);
  const geothermalHeatPumpCostCents = act(input.geothermalHeatPumpCostCents);
  const batteryStorageEligible =
    p.partIPropertyActive &&
    p.batteryStorageEligible &&
    (input.batteryStorageCapacityKwh !== undefined
      ? input.batteryStorageCapacityKwh >= p.batteryStorageMinKwh
      : input.batteryStorageAtLeast3Kwh);
  const batteryStorageCostCents = batteryStorageEligible ? rawBattery : 0;
  const fuelCellEligible = p.partIPropertyActive && input.fuelCellMainHomeInUs;
  const fuelCellCostCents = fuelCellEligible ? line(input.fuelCellCostCents) : 0;
  const fuelCellTentativeCreditCents = rate(fuelCellCostCents);
  let fuelCellCapacityKw = 0;
  let fuelCellCapacityCapCents = 0;
  let fuelCellCreditCents = 0;
  if (p.partIPropertyActive) {
    if (rawBattery > 0 && !batteryStorageEligible)
      warnings.push({
        code: "FORM_5695_BATTERY_STORAGE_INELIGIBLE",
        message: p.batteryStorageEligible
          ? `Qualified battery storage technology must have a capacity of at least ${p.batteryStorageMinKwh} kWh to qualify for Form 5695 Part I.`
          : `Qualified battery storage technology is not eligible for Form 5695 Part I in tax year ${params.taxYear}.`,
      });
    const rawFuelCellCapacityKw = fuelCellEligible && fuelCellCostCents > 0 ? input.fuelCellCapacityKw : 0;
    const halfKwUnits = rawFuelCellCapacityKw >= 0.5 ? Math.floor(rawFuelCellCapacityKw * 2 + 1e-9) : 0;
    fuelCellCapacityKw = halfKwUnits * 0.5;
    fuelCellCapacityCapCents = halfKwUnits * p.fuelCellCapPerHalfKwCents;
    fuelCellCreditCents = Math.min(fuelCellTentativeCreditCents, fuelCellCapacityCapCents);
  } else if (
    sumSafeCents(
      [
        input.solarElectricCostCents,
        input.solarWaterHeatingCostCents,
        input.smallWindEnergyCostCents,
        input.geothermalHeatPumpCostCents,
        input.batteryStorageCostCents,
        input.fuelCellCostCents,
      ].map(line),
    ) > 0
  )
    warnings.push({
      code: "FORM_5695_PART_I_REPEALED_2026",
      message:
        "The IRC section 25D Residential Clean Energy Credit (Form 5695, Part I) was terminated and is not allowed for expenditures made after December 31, 2025 under P.L. 119-21 section 70506; an expenditure is treated as made when the original installation of the item is completed under IRC section 25D(e)(8)(A), not when the property is placed in service, subject to the section 25D(e)(8)(B) exception for construction or reconstruction (when original use begins). Prior-year credit carryforwards remain eligible.",
    });

  const qualifiedCleanEnergyCostCents = sumSafeCents([
    solarElectricCostCents,
    solarWaterHeatingCostCents,
    smallWindEnergyCostCents,
    geothermalHeatPumpCostCents,
    batteryStorageCostCents,
  ]);
  const cleanEnergyCreditCents = rate(qualifiedCleanEnergyCostCents);
  const priorYearCarryforwardCents = p.partICarryforwardAllowed ? line(input.priorYearCarryforwardCents) : 0;
  const totalAvailableCents = sumSafeCents([cleanEnergyCreditCents, fuelCellCreditCents, priorYearCarryforwardCents]);
  const creditCents = Math.min(totalAvailableCents, limitCents);
  const carryforwardToNextYearCents = sumSafeCents([totalAvailableCents, -creditCents]);

  if (carryforwardToNextYearCents > 0) {
    warnings.push({
      code: "FORM_5695_PART_I_CARRYFORWARD",
      message: `Carry forward ${formatUsd(carryforwardToNextYearCents)} of unused Form 5695 Part I residential clean energy credit to next tax year under IRC section 25D(c).`,
    });
  }

  return {
    result: {
      solarElectricCostCents,
      solarWaterHeatingCostCents,
      smallWindEnergyCostCents,
      geothermalHeatPumpCostCents,
      batteryStorageEligible,
      batteryStorageCostCents,
      qualifiedCleanEnergyCostCents,
      cleanEnergyCreditCents,
      fuelCellEligible,
      fuelCellCostCents,
      fuelCellTentativeCreditCents,
      fuelCellCapacityKw,
      fuelCellCapacityCapCents,
      fuelCellCreditCents,
      priorYearCarryforwardCents,
      totalAvailableCents,
      taxLimitCents: limitCents,
      creditCents,
      carryforwardToNextYearCents,
    },
    warnings,
  };
}

export function combineForm5695(
  partI: Form5695PartIResult | undefined,
  partII: Form5695PartIIResult | undefined,
): Form5695Result | undefined {
  if (!partI || !partII) return undefined;
  return {
    partI,
    partII,
    partICreditCents: partI.creditCents,
    partIICreditCents: partII.creditCents,
    totalCreditCents: sumSafeCents([partI.creditCents, partII.creditCents]),
    carryforwardToNextYearCents: partI.carryforwardToNextYearCents,
  };
}
