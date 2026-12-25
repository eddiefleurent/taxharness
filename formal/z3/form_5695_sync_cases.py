"""Form 5695 replay cases: caps, eligibility gates, door layouts, and year regimes in both rounding modes."""

from __future__ import annotations

from common import ROUNDING_MODES

FLAG_DEFAULTS = {
    "mainHomeInUs": True, "originalUser": True, "expectedUseAtLeast5Years": True, "relatedToNewConstruction": False,
    "residenceInUs": True, "originallyPlacedInServiceByTaxpayer": True, "electricalPanelEnabledPropertyInstalled": False,
    "homeEnergyAuditCertified": True, "batteryStorageAtLeast3Kwh": True, "fuelCellMainHomeInUs": True,
}
_CLEAN = {
    "solarElectricCostCents": 1_234_567, "solarWaterHeatingCostCents": 200_150, "smallWindEnergyCostCents": 70_051,
    "geothermalHeatPumpCostCents": 900_049, "batteryStorageCostCents": 500_250, "fuelCellCostCents": 800_333,
}
_HOME_MODEST = {
    "insulationAndAirSealingCostCents": 40_151, "exteriorDoorCostsCents": [30_051, 90_049, 50_150], "windowsAndSkylightsCostCents": 61_050,
    "centralAirConditionerCostCents": 35_049, "waterHeaterCostCents": 21_250, "furnaceOrBoilerCostCents": 11_351,
    "electricalPanelCostCents": 45_650, "homeEnergyAuditCostCents": 30_050, "heatPumpCostCents": 100_149,
    "heatPumpWaterHeaterCostCents": 50_250, "biomassStoveOrBoilerCostCents": 20_351,
}
_HOME_LARGE = {key: 1_000_000 if key != "exteriorDoorCostsCents" else [150_000, 200_000, 300_000, 180_000, 175_000] for key in _HOME_MODEST}
_ROOMY = 100_000_000


def _door_inputs() -> list[dict]:
    aggregates = [
        {"exteriorDoorsCostCents": total, **({} if count is None else {"exteriorDoorCount": count})}
        for total in (0, 1, 100, 10_002, 100_003, 400_000)
        for count in (None, 0, 1, 2, 3, 7)
    ]
    return aggregates + [
        {"exteriorDoorCostsCents": doors, "exteriorDoorsCostCents": 70_000}
        for doors in ([0], [1], [100], [0, 0, 400], [30_000], [11_000, 53_000, 29_000, 41_000, 17_000], [90_000, 90_000], [200_000, 10_000])
    ]


def _single_cost_inputs(names: tuple[str, ...]) -> list[dict]:
    return [{name: amount} for name in names for amount in (1, 2, 100, 5_000, 170_000)]


def form_5695_sync_cases() -> list[dict]:
    cases: list[dict] = []
    home_costs = tuple(key for key in _HOME_MODEST if key != "exteriorDoorCostsCents")
    enabling = ("centralAirConditionerCostCents", "waterHeaterCostCents", "furnaceOrBoilerCostCents", "heatPumpCostCents", "heatPumpWaterHeaterCostCents", "biomassStoveOrBoilerCostCents")
    for mode in ROUNDING_MODES:
        def add(year: int, given: dict, mode=mode, **extra) -> None:
            cases.append({"mode": mode, "year": year, "input": given, "limitI": _ROOMY, "limitII": _ROOMY, **extra})

        for year in (2022, 2023, 2024, 2025, 2026):
            everything = {**_CLEAN, **_HOME_MODEST, "batteryStorageCapacityKwh": 13.5, "priorYearCarryforwardCents": 45_050}
            add(year, {})
            add(year, everything, capacityE10=55_000_000_000)
            add(year, {**_CLEAN, **_HOME_LARGE}, capacityE10=10_000_000_000, limitI=300_000, limitII=250_000)
            add(year, everything, limitI=0, limitII=0)
            add(year, everything, limitI=-1, limitII=-1)
            add(year, {"solarElectricCostCents": 1, "insulationAndAirSealingCostCents": 1}, limitI=0)
            add(year, {"priorYearCarryforwardCents": 1}, limitI=0)
            add(year, {"priorYearCarryforwardCents": 200}, limitI=100)
            add(year, {"batteryStorageCostCents": 1, "electricalPanelCostCents": 1, "homeEnergyAuditCostCents": 1})
            add(year, {"batteryStorageCostCents": 90_000, "batteryStorageAtLeast3Kwh": False})
            for given in _door_inputs():
                add(year, given)
        for year in (2022, 2025):
            for flag, default in FLAG_DEFAULTS.items():
                add(year, {**_CLEAN, **_HOME_MODEST, flag: not default}, capacityE10=20_000_000_000)
        for given in _single_cost_inputs(home_costs):
            add(2022, given)
            add(2025, given)
        for name in home_costs:
            add(2026, {name: 1})
            add(2026, {name: 100})
        for kwh in (2.999, 3, 3.001):
            add(2024, {"batteryStorageCostCents": 90_000, "batteryStorageCapacityKwh": kwh, "batteryStorageAtLeast3Kwh": kwh < 3})
        add(2022, {"batteryStorageCostCents": 90_000, "batteryStorageCapacityKwh": 13.5})
        for capacity in (0, 4_000_000_000, 4_999_999_996, 5_000_000_000, 7_400_000_000, 9_999_999_996, 10_000_000_000, 32_000_000_000):
            add(2025, {"fuelCellCostCents": 4_000_000}, capacityE10=capacity)
        for cost in (0, 1, 2, 100):
            add(2025, {"fuelCellCostCents": cost}, capacityE10=30_000_000_000)
        for name in enabling:
            for amount in (1, 100):
                add(2025, {"electricalPanelCostCents": 90_000, name: amount})
        add(2025, {"electricalPanelCostCents": 90_000})
        add(2025, {"electricalPanelCostCents": 90_000, "electricalPanelEnabledPropertyInstalled": True})
        add(2025, {"electricalPanelCostCents": 90_000, "electricalPanelEnabledPropertyInstalled": True, "residenceInUs": False})
        for general, windows in ((0, 0), (10_000, 15_000), (15_000, 5_000), (49_900, 0), (50_000, 0), (0, 20_000), (60_000, 25_000), (30_000, 19_900)):
            prior = {"priorYearLifetimeSection25cCreditCents": general, "priorYearLifetimeWindowsCreditCents": windows}
            add(2022, {**_HOME_LARGE, **prior})
            add(2022, {**_HOME_MODEST, **prior})
            add(2022, {"windowsAndSkylightsCostCents": 1_000_000, **prior})
            add(2022, {"heatPumpCostCents": 40_000, "heatPumpWaterHeaterCostCents": 9_000, "biomassStoveOrBoilerCostCents": 8_000, **prior})
        for omit in (1, 2):
            add(2025, {**_CLEAN, **_HOME_MODEST}, omit=omit)
    return cases
