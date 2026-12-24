import type { Form5695YearParams } from "./core/individual-breaks-params.js";
import type { LineMath } from "./core/line-math.js";
import { sumSafeCents } from "./core/money.js";
import type { Form5695Input } from "./core/schemas-individual-breaks.js";
import type { Form5695PartIIResult } from "./form-5695.js";
import type { EngineWarning } from "./guards.js";

export const FORM_5695_ZERO_DOORS = {
  mostExpensiveDoorCostCents: 0,
  mostExpensiveDoorCreditCents: 0,
  nextTwoDoorsCostCents: 0,
  otherDoorsCostCents: 0,
  remainingDoorsCostCents: 0,
  remainingDoorsCreditCents: 0,
  exteriorDoorsCreditCents: 0,
};

export function applyForm5695Percent(math: LineMath, cents: number, ratePercent: number): number {
  return cents > 0 && ratePercent > 0 ? math.applyRationalRate(cents, BigInt(ratePercent), 100n) : 0;
}

function computePreIra2022ExteriorDoors(input: Form5695Input, p: Form5695YearParams, math: LineMath) {
  const { line } = math;
  const rate = (c: number) => applyForm5695Percent(math, c, p.partIIRatePercent);
  const perDoorList = input.exteriorDoorCostsCents
    .map(line)
    .filter((c) => c > 0)
    .sort((a, b) => b - a);
  let mostExpensiveDoorCostCents = 0;
  let nextTwoDoorsCostCents = 0;
  let otherDoorsCostCents = 0;
  if (perDoorList.length > 0) {
    mostExpensiveDoorCostCents = perDoorList[0] ?? 0;
    nextTwoDoorsCostCents = sumSafeCents(perDoorList.slice(1, 3));
    otherDoorsCostCents = sumSafeCents(perDoorList.slice(3));
  } else {
    const aggregateCostCents = line(input.exteriorDoorsCostCents);
    if (aggregateCostCents <= 0) return { ...FORM_5695_ZERO_DOORS };
    mostExpensiveDoorCostCents = aggregateCostCents;
  }
  const mostExpensiveDoorCreditCents = Math.min(rate(mostExpensiveDoorCostCents), p.exteriorDoorPerDoorCapCents);
  const remainingDoorsCostCents = sumSafeCents([nextTwoDoorsCostCents, otherDoorsCostCents]);
  const remainingDoorsCreditCents = rate(remainingDoorsCostCents);
  const exteriorDoorsCreditCents = Math.min(
    sumSafeCents([mostExpensiveDoorCreditCents, remainingDoorsCreditCents]),
    p.exteriorDoorsMaxCapCents,
  );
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

export function calculateForm5695PartIIPreIra2022(
  input: Form5695Input,
  p: Form5695YearParams,
  limitCents: number,
  math: LineMath,
): { result: Form5695PartIIResult; warnings: EngineWarning[] } {
  const { line } = math;
  const warnings: EngineWarning[] = [];
  const rate = (c: number) => applyForm5695Percent(math, c, p.partIIRatePercent);

  if (line(input.electricalPanelCostCents) > 0) {
    warnings.push({
      code: "FORM_5695_ELECTRICAL_PANEL_INELIGIBLE_2022",
      message:
        "Electrical panelboard upgrades were added by the Inflation Reduction Act starting in 2023 and are not eligible for Form 5695 Part II in tax year 2022.",
    });
  }
  if (line(input.homeEnergyAuditCostCents) > 0) {
    warnings.push({
      code: "FORM_5695_HOME_ENERGY_AUDIT_INELIGIBLE_2022",
      message:
        "Home energy audits were added by the Inflation Reduction Act starting in 2023 and are not eligible for Form 5695 Part II in tax year 2022.",
    });
  }

  const remainingLifetimeCapCents = Math.max(
    0,
    sumSafeCents([p.generalAnnualCapCents, -line(input.priorYearLifetimeSection25cCreditCents)]),
  );
  const remainingWindowsCapCents = Math.max(
    0,
    sumSafeCents([p.windowsAndSkylightsCapCents, -line(input.priorYearLifetimeWindowsCreditCents)]),
  );

  const sectionAEligible =
    p.partIIActive && input.mainHomeInUs && input.originalUser && input.expectedUseAtLeast5Years && !input.relatedToNewConstruction;
  const insulationCost = sectionAEligible ? line(input.insulationAndAirSealingCostCents) : 0;
  const insulationCredit = Math.min(rate(insulationCost), p.generalAnnualCapCents);
  const doors = sectionAEligible ? computePreIra2022ExteriorDoors(input, p, math) : { ...FORM_5695_ZERO_DOORS };
  const windowsCost = sectionAEligible ? line(input.windowsAndSkylightsCostCents) : 0;
  const windowsCredit = Math.min(rate(windowsCost), remainingWindowsCapCents);

  const sectionBEligible = p.partIIActive && input.residenceInUs && input.originallyPlacedInServiceByTaxpayer;
  const acCost = sectionBEligible ? line(input.centralAirConditionerCostCents) : 0;
  const acCredit = Math.min(acCost, p.residentialEnergyPropertyItemCapCents);
  const whCost = sectionBEligible ? line(input.waterHeaterCostCents) : 0;
  const whCredit = Math.min(whCost, p.residentialEnergyPropertyItemCapCents);
  const furnaceCost = sectionBEligible ? line(input.furnaceOrBoilerCostCents) : 0;
  const furnaceCredit = Math.min(furnaceCost, p.furnaceOrBoilerCapCents);
  const hpCost = sectionBEligible ? line(input.heatPumpCostCents) : 0;
  const hpWhCost = sectionBEligible ? line(input.heatPumpWaterHeaterCostCents) : 0;
  const biomassCost = sectionBEligible ? line(input.biomassStoveOrBoilerCostCents) : 0;
  const hpTotalCost = sumSafeCents([hpCost, hpWhCost, biomassCost]);
  const hpCredit = Math.min(hpTotalCost, p.heatPumpAndBiomassAnnualCapCents);

  const uncapped = sumSafeCents([
    insulationCredit,
    doors.exteriorDoorsCreditCents,
    windowsCredit,
    acCredit,
    whCredit,
    furnaceCredit,
    hpCredit,
  ]);
  const capped = Math.min(uncapped, remainingLifetimeCapCents);
  const credit = Math.min(capped, limitCents);

  return {
    result: {
      ...doors,
      sectionAEligible,
      insulationAndAirSealingCostCents: insulationCost,
      insulationCreditCents: insulationCredit,
      windowsAndSkylightsCostCents: windowsCost,
      windowsAndSkylightsCreditCents: windowsCredit,
      sectionBEligible,
      centralAirConditionerCostCents: acCost,
      centralAirConditionerCreditCents: acCredit,
      waterHeaterCostCents: whCost,
      waterHeaterCreditCents: whCredit,
      furnaceOrBoilerCostCents: furnaceCost,
      furnaceOrBoilerCreditCents: furnaceCredit,
      electricalPanelEligible: false,
      electricalPanelCostCents: 0,
      electricalPanelCreditCents: 0,
      homeEnergyAuditEligible: false,
      homeEnergyAuditCostCents: 0,
      homeEnergyAuditCreditCents: 0,
      generalBucketUncappedCents: uncapped,
      generalBucketCappedCents: capped,
      heatPumpCostCents: hpCost,
      heatPumpWaterHeaterCostCents: hpWhCost,
      biomassStoveOrBoilerCostCents: biomassCost,
      heatPumpAndBiomassCostCents: hpTotalCost,
      heatPumpAndBiomassCreditCents: hpCredit,
      tentativeCreditCents: capped,
      taxLimitCents: limitCents,
      creditCents: credit,
    },
    warnings,
  };
}
