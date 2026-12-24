const d = (dollars: number): number => Math.round(dollars * 100);

type Form5695PartIIRegime = "pre_ira_2022" | "ira_2023_2025" | "repealed_2026";

export interface Form5695YearParams {
  partIPropertyActive: boolean;
  partICarryforwardAllowed: boolean;
  partIRatePercent: number;
  batteryStorageEligible: boolean;
  batteryStorageMinKwh: number;
  fuelCellCapPerHalfKwCents: number;
  partIIActive: boolean;
  partIIRegime: Form5695PartIIRegime;
  partIIRatePercent: number;
  generalAnnualCapCents: number;
  exteriorDoorPerDoorCapCents: number;
  exteriorDoorsMaxCapCents: number;
  windowsAndSkylightsCapCents: number;
  homeEnergyAuditCapCents: number;
  residentialEnergyPropertyItemCapCents: number;
  furnaceOrBoilerCapCents: number;
  heatPumpAndBiomassAnnualCapCents: number;
}

export const FORM_5695_IRA_2023_TO_2025: Form5695YearParams = {
  partIPropertyActive: true,
  partICarryforwardAllowed: true,
  partIRatePercent: 30,
  batteryStorageEligible: true,
  batteryStorageMinKwh: 3,
  fuelCellCapPerHalfKwCents: d(500),
  partIIActive: true,
  partIIRegime: "ira_2023_2025",
  partIIRatePercent: 30,
  generalAnnualCapCents: d(1_200),
  exteriorDoorPerDoorCapCents: d(250),
  exteriorDoorsMaxCapCents: d(500),
  windowsAndSkylightsCapCents: d(600),
  homeEnergyAuditCapCents: d(150),
  residentialEnergyPropertyItemCapCents: d(600),
  furnaceOrBoilerCapCents: d(600),
  heatPumpAndBiomassAnnualCapCents: d(2_000),
};

export const FORM_5695_2022: Form5695YearParams = {
  ...FORM_5695_IRA_2023_TO_2025,
  batteryStorageEligible: false,
  partIIActive: true,
  partIIRegime: "pre_ira_2022",
  partIIRatePercent: 10,
  generalAnnualCapCents: d(500),
  exteriorDoorPerDoorCapCents: d(500),
  exteriorDoorsMaxCapCents: d(500),
  windowsAndSkylightsCapCents: d(200),
  homeEnergyAuditCapCents: 0,
  residentialEnergyPropertyItemCapCents: d(300),
  furnaceOrBoilerCapCents: d(150),
  heatPumpAndBiomassAnnualCapCents: d(300),
};

export const FORM_5695_2026_OBBB_SUNSET: Form5695YearParams = {
  ...FORM_5695_IRA_2023_TO_2025,
  partIPropertyActive: false,
  batteryStorageEligible: false,
  partIIActive: false,
  partIIRegime: "repealed_2026",
};
