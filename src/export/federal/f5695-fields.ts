import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { divergence, type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const p1 = (path: string) => `topmostSubform[0].Page1[0].${path}`;
const p2 = (path: string) => `topmostSubform[0].Page2[0].${path}`;
const p3 = (path: string) => `topmostSubform[0].Page3[0].${path}`;
const p4 = (path: string) => `topmostSubform[0].Page4[0].${path}`;

export const FORM_5695_FIELDS = {
  line1SolarElectric: p1("f1_08[0]"),
  line2SolarWaterHeating: p1("f1_09[0]"),
  line3SmallWind: p1("f1_10[0]"),
  line4GeothermalHeatPump: p1("f1_11[0]"),
  line5aBatteryYes: p1("c1_1[0]"),
  line5aBatteryNo: p1("c1_1[1]"),
  line5bBatteryStorage: p1("f1_12[0]"),
  line6aQualifiedCleanEnergyTotal: p1("f1_13[0]"),
  line6bCleanEnergyCredit: p1("f1_14[0]"),
  line7aFuelCellYes: p1("c1_2[0]"),
  line7aFuelCellNo: p1("c1_2[1]"),
  line8FuelCellCosts: p1("f1_20[0]"),
  line9FuelCellTentativeCredit: p1("f1_21[0]"),
  line10FuelCellKwWhole: p1("f1_22[0]"),
  line10FuelCellKwDecimal: p1("f1_23[0]"),
  line10FuelCellCapacityCap: p1("f1_24[0]"),
  line11FuelCellCredit: p1("f1_25[0]"),
  line12PriorYearCarryforward: p1("f1_26[0]"),
  line13TotalAvailable: p1("f1_27[0]"),
  line14TaxLimit: p1("f1_28[0]"),
  line15ResidentialCleanEnergyCredit: p1("f1_29[0]"),
  line16CarryforwardToNextYear: p1("f1_30[0]"),
  line17aMainHomeYes: p2("c2_1[0]"),
  line17aMainHomeNo: p2("c2_1[1]"),
  line17bOriginalUserYes: p2("c2_2[0]"),
  line17bOriginalUserNo: p2("c2_2[1]"),
  line17cFiveYearsYes: p2("c2_3[0]"),
  line17cFiveYearsNo: p2("c2_3[1]"),
  line17eConstructionYes: p2("c2_4[0]"),
  line17eConstructionNo: p2("c2_4[1]"),
  line18aInsulationCost: p2("f2_08[0]"),
  line18bInsulationCredit: p2("f2_09[0]"),
  line19aMostExpensiveDoorCost: p2("f2_10[0]"),
  line19cMostExpensiveDoorCredit: p2("f2_13[0]"),
  line19dNextTwoDoorsCost: p2("f2_14[0]"),
  line19eOtherDoorsCost: p2("f2_21[0]"),
  line19fRemainingDoorsCost: p2("f2_22[0]"),
  line19gRemainingDoorsCredit: p2("f2_23[0]"),
  line19hExteriorDoorsCredit: p2("f2_24[0]"),
  line20aTopWindowsCost: p2("f2_25[0]"),
  line20bOtherWindowsCost: p2("f2_38[0]"),
  line20cTotalWindowsCost: p2("f2_39[0]"),
  line20dWindowsCredit: p2("f2_40[0]"),
  line21aResidenceYes: p3("c3_1[0]"),
  line21aResidenceNo: p3("c3_1[1]"),
  line21bOriginalServiceYes: p3("c3_2[0]"),
  line21bOriginalServiceNo: p3("c3_2[1]"),
  line22aCentralAcMostExpensive: p3("f3_21[0]"),
  line22bCentralAcOther: p3("f3_24[0]"),
  line22cCentralAcTotal: p3("f3_25[0]"),
  line22dCentralAcCredit: p3("f3_26[0]"),
  line23aWaterHeaterTopTwo: p3("f3_27[0]"),
  line23bWaterHeaterOther: p3("f3_33[0]"),
  line23cWaterHeaterTotal: p3("f3_34[0]"),
  line23dWaterHeaterCredit: p3("f3_35[0]"),
  line24aFurnaceMostExpensive: p3("f3_36[0]"),
  line24bFurnaceOther: p3("f3_39[0]"),
  line24cFurnaceTotal: p3("f3_40[0]"),
  line24dFurnaceCredit: p3("f3_41[0]"),
  line25aEnablingPropertyYes: p3("c3_4[0]"),
  line25aEnablingPropertyNo: p3("c3_4[1]"),
  line25cEnablingPropertyCost: p3("f3_49[0]"),
  line25eEnablingPropertyCredit: p3("f3_52[0]"),
  line26aHomeEnergyAuditYes: p4("c4_1[0]"),
  line26aHomeEnergyAuditNo: p4("c4_1[1]"),
  line26bHomeEnergyAuditCost: p4("f4_01[0]"),
  line26cHomeEnergyAuditCredit: p4("f4_02[0]"),
  line27GeneralBucketUncapped: p4("f4_03[0]"),
  line28GeneralBucketCapped: p4("f4_04[0]"),
  line29aHeatPumpMostExpensive: p4("f4_05[0]"),
  line29bHeatPumpOther: p4("f4_08[0]"),
  line29cHeatPumpWaterHeaterMostExpensive: p4("f4_09[0]"),
  line29dHeatPumpWaterHeaterOther: p4("f4_12[0]"),
  line29eBiomassMostExpensive: p4("f4_13[0]"),
  line29fBiomassOther: p4("f4_16[0]"),
  line29gHeatPumpAndBiomassTotal: p4("f4_17[0]"),
  line29hHeatPumpAndBiomassCredit: p4("f4_18[0]"),
  line30TentativePartIICredit: p4("f4_19[0]"),
  line31PartIITaxLimit: p4("f4_20[0]"),
  line32EnergyEfficientHomeImprovementCredit: p4("f4_21[0]"),
} as const;

const FORM_5695_FIELDS_2026 = {
  name: p1("f1_1[0]"),
  ssn: p1("f1_2[0]"),
  line1PriorYearCarryforward: p1("f1_3[0]"),
  line2TaxLimit: p1("f1_4[0]"),
  line3ResidentialCleanEnergyCredit: p1("f1_5[0]"),
  line4CarryforwardToNextYear: p1("f1_6[0]"),
} as const;

export function form5695Fields2026() {
  return FORM_5695_FIELDS_2026;
}

export function form5695Triggered(_input: TaxReturnInput, result: TaxCalculationResult): boolean {
  const form = result.federal.individualBreaks?.form5695;
  if (!form) return false;
  return form.totalCreditCents > 0 || form.carryforwardToNextYearCents > 0;
}

export function mapForm5695Fields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const { federal } = result;
  const out = supportingFieldWriter(federal.roundingMode);
  const form = federal.individualBreaks?.form5695;
  if (!form || !form5695Triggered(input, result)) return out.done();

  const { partI, partII } = form;
  if (federal.taxYear >= 2026) {
    const F26 = FORM_5695_FIELDS_2026;
    out.amount(F26.line1PriorYearCarryforward, partI.priorYearCarryforwardCents);
    out.amount(F26.line2TaxLimit, partI.taxLimitCents);
    out.amount(F26.line3ResidentialCleanEnergyCredit, partI.creditCents);
    out.nonZero(F26.line4CarryforwardToNextYear, partI.carryforwardToNextYearCents);
    if (
      sumSafeCents([partI.creditCents, partI.carryforwardToNextYearCents]) !== partI.priorYearCarryforwardCents ||
      partI.creditCents !== Math.min(partI.priorYearCarryforwardCents, partI.taxLimitCents)
    ) {
      out.diverge(divergence("FORM_5695_MISMATCH", "Form 5695", "line 3 does not reconcile with Schedule 3, line 5a."));
    }
    return out.done();
  }

  const F = FORM_5695_FIELDS;

  if (partI.totalAvailableCents > 0) {
    out.nonZero(F.line1SolarElectric, partI.solarElectricCostCents);
    out.nonZero(F.line2SolarWaterHeating, partI.solarWaterHeatingCostCents);
    out.nonZero(F.line3SmallWind, partI.smallWindEnergyCostCents);
    out.nonZero(F.line4GeothermalHeatPump, partI.geothermalHeatPumpCostCents);
    if (partI.batteryStorageCostCents > 0) {
      out.check(F.line5aBatteryYes, true);
      out.amount(F.line5bBatteryStorage, partI.batteryStorageCostCents);
    }
    if (partI.qualifiedCleanEnergyCostCents > 0) {
      out.amount(F.line6aQualifiedCleanEnergyTotal, partI.qualifiedCleanEnergyCostCents);
      out.amount(F.line6bCleanEnergyCredit, partI.cleanEnergyCreditCents);
    }
    if (partI.fuelCellCostCents > 0) {
      out.check(F.line7aFuelCellYes, true);
      out.amount(F.line8FuelCellCosts, partI.fuelCellCostCents);
      out.amount(F.line9FuelCellTentativeCredit, partI.fuelCellTentativeCreditCents);
      const kwParts = partI.fuelCellCapacityKw.toFixed(2).split(".");
      out.note(F.line10FuelCellKwWhole, kwParts[0] ?? "0");
      out.note(F.line10FuelCellKwDecimal, kwParts[1] ?? "00");
      out.amount(F.line10FuelCellCapacityCap, partI.fuelCellCapacityCapCents);
      out.amount(F.line11FuelCellCredit, partI.fuelCellCreditCents);
    }
    out.nonZero(F.line12PriorYearCarryforward, partI.priorYearCarryforwardCents);
    out.amount(F.line13TotalAvailable, partI.totalAvailableCents);
    out.amount(F.line14TaxLimit, partI.taxLimitCents);
    out.amount(F.line15ResidentialCleanEnergyCredit, partI.creditCents);
    out.nonZero(F.line16CarryforwardToNextYear, partI.carryforwardToNextYearCents);
  }

  if (partII.tentativeCreditCents > 0) {
    const isNewConstruction = input.form5695?.relatedToNewConstruction === true;
    const hasSectionA =
      !isNewConstruction &&
      (partII.insulationAndAirSealingCostCents > 0 || partII.mostExpensiveDoorCostCents > 0 || partII.windowsAndSkylightsCostCents > 0);
    if (isNewConstruction) {
      out.check(F.line17eConstructionYes, true);
    } else if (hasSectionA) {
      out.check(F.line17aMainHomeYes, true);
      out.check(F.line17bOriginalUserYes, true);
      out.check(F.line17cFiveYearsYes, true);
      out.check(F.line17eConstructionNo, true);
    }
    if (!isNewConstruction) {
      if (partII.insulationAndAirSealingCostCents > 0) {
        out.amount(F.line18aInsulationCost, partII.insulationAndAirSealingCostCents);
        out.amount(F.line18bInsulationCredit, partII.insulationCreditCents);
      }
      if (partII.mostExpensiveDoorCostCents > 0) {
        out.amount(F.line19aMostExpensiveDoorCost, partII.mostExpensiveDoorCostCents);
        out.amount(F.line19cMostExpensiveDoorCredit, partII.mostExpensiveDoorCreditCents);
        out.nonZero(F.line19dNextTwoDoorsCost, partII.nextTwoDoorsCostCents);
        out.nonZero(F.line19eOtherDoorsCost, partII.otherDoorsCostCents);
        out.nonZero(F.line19fRemainingDoorsCost, partII.remainingDoorsCostCents);
        out.nonZero(F.line19gRemainingDoorsCredit, partII.remainingDoorsCreditCents);
        out.amount(F.line19hExteriorDoorsCredit, partII.exteriorDoorsCreditCents);
      }
      if (partII.windowsAndSkylightsCostCents > 0) {
        out.amount(F.line20aTopWindowsCost, partII.windowsAndSkylightsCostCents);
        out.amount(F.line20cTotalWindowsCost, partII.windowsAndSkylightsCostCents);
        out.amount(F.line20dWindowsCredit, partII.windowsAndSkylightsCreditCents);
      }
    }

    const hasSectionBProperty =
      partII.centralAirConditionerCostCents > 0 ||
      partII.waterHeaterCostCents > 0 ||
      partII.furnaceOrBoilerCostCents > 0 ||
      partII.electricalPanelCostCents > 0 ||
      partII.heatPumpAndBiomassCostCents > 0;
    if (hasSectionBProperty) {
      out.check(F.line21aResidenceYes, true);
      out.check(F.line21bOriginalServiceYes, true);
    }
    if (partII.centralAirConditionerCostCents > 0) {
      out.amount(F.line22aCentralAcMostExpensive, partII.centralAirConditionerCostCents);
      out.amount(F.line22cCentralAcTotal, partII.centralAirConditionerCostCents);
      out.amount(F.line22dCentralAcCredit, partII.centralAirConditionerCreditCents);
    }
    if (partII.waterHeaterCostCents > 0) {
      out.amount(F.line23aWaterHeaterTopTwo, partII.waterHeaterCostCents);
      out.amount(F.line23cWaterHeaterTotal, partII.waterHeaterCostCents);
      out.amount(F.line23dWaterHeaterCredit, partII.waterHeaterCreditCents);
    }
    if (partII.furnaceOrBoilerCostCents > 0) {
      out.amount(F.line24aFurnaceMostExpensive, partII.furnaceOrBoilerCostCents);
      out.amount(F.line24cFurnaceTotal, partII.furnaceOrBoilerCostCents);
      out.amount(F.line24dFurnaceCredit, partII.furnaceOrBoilerCreditCents);
    }
    if (partII.electricalPanelCostCents > 0) {
      out.check(F.line25aEnablingPropertyYes, true);
      out.amount(F.line25cEnablingPropertyCost, partII.electricalPanelCostCents);
      out.amount(F.line25eEnablingPropertyCredit, partII.electricalPanelCreditCents);
    }
    if (partII.homeEnergyAuditCostCents > 0) {
      out.check(F.line26aHomeEnergyAuditYes, true);
      out.amount(F.line26bHomeEnergyAuditCost, partII.homeEnergyAuditCostCents);
      out.amount(F.line26cHomeEnergyAuditCredit, partII.homeEnergyAuditCreditCents);
    }
    if (partII.generalBucketUncappedCents > 0) {
      out.amount(F.line27GeneralBucketUncapped, partII.generalBucketUncappedCents);
      out.amount(F.line28GeneralBucketCapped, partII.generalBucketCappedCents);
    }
    if (partII.heatPumpAndBiomassCostCents > 0) {
      out.nonZero(F.line29aHeatPumpMostExpensive, partII.heatPumpCostCents);
      out.nonZero(F.line29cHeatPumpWaterHeaterMostExpensive, partII.heatPumpWaterHeaterCostCents);
      out.nonZero(F.line29eBiomassMostExpensive, partII.biomassStoveOrBoilerCostCents);
      out.amount(F.line29gHeatPumpAndBiomassTotal, partII.heatPumpAndBiomassCostCents);
      out.amount(F.line29hHeatPumpAndBiomassCredit, partII.heatPumpAndBiomassCreditCents);
    }
    out.amount(F.line30TentativePartIICredit, partII.tentativeCreditCents);
    out.amount(F.line31PartIITaxLimit, partII.taxLimitCents);
    out.amount(F.line32EnergyEfficientHomeImprovementCredit, partII.creditCents);
  }

  if (input.taxYear >= 2025 && (partII.tentativeCreditCents > 0 || partI.fuelCellCostCents > 0)) {
    out.step({
      code: "FORM_5695_QMID_AND_PROPERTY_ADDRESS",
      message: `Enter the required ${input.taxYear} Qualified Manufacturer Identification Number (QMID) codes for qualifying Part II property and the property address on Form 5695 before filing.`,
    });
  }

  if (
    sumSafeCents([partI.creditCents, partI.carryforwardToNextYearCents]) !== partI.totalAvailableCents ||
    partI.creditCents !== Math.min(partI.totalAvailableCents, partI.taxLimitCents) ||
    partII.creditCents !== Math.min(partII.tentativeCreditCents, partII.taxLimitCents)
  ) {
    out.diverge(divergence("FORM_5695_MISMATCH", "Form 5695", "lines 15 and 32 do not reconcile with Schedule 3, lines 5a and 5b."));
  }
  return out.done();
}
