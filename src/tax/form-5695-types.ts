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
