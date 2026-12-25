"""Z3 model, proofs, and certified Bun evaluators for src/tax/form-5695.ts."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not, Or, Sum

from common import ROUNDING_MODES, _line_nonneg, _max0, _min2, _round_nonneg, concrete_values, expect_counterexample, prove
from form_5695_sync_cases import FLAG_DEFAULTS, form_5695_sync_cases  # noqa: F401

# IRC 25D (30 percent) and IRC 25C as amended by P.L. 117-169 for 2023-2025.
IRA_LAW = {
    "clean_active": True, "battery": True, "home_active": True, "pre_ira": False, "clean_rate": 30, "home_rate": 30,
    "general": 120_000, "door": 25_000, "doors": 50_000, "windows": 60_000, "audit": 15_000, "item": 60_000, "furnace": 60_000,
    "heat_pump": 200_000, "half_kw": 50_000, "battery_wh": 3_000,
}
# Former IRC 25C(b): a $500 lifetime credit, $200 of it for windows, with per-item dollar caps.
PRE_IRA_LAW = {
    **IRA_LAW, "battery": False, "pre_ira": True, "home_rate": 10, "general": 50_000, "door": 50_000, "windows": 20_000,
    "audit": 0, "item": 30_000, "furnace": 15_000, "heat_pump": 30_000,
}
# P.L. 119-21 70505 and 70506 end both credits after December 31, 2025; 25D(c) carryforwards survive.
SUNSET_LAW = {**IRA_LAW, "clean_active": False, "battery": False, "home_active": False}
LAW_BY_YEAR = {2022: PRE_IRA_LAW, 2023: IRA_LAW, 2024: IRA_LAW, 2025: IRA_LAW, 2026: SUNSET_LAW}

CLEAN_COSTS = ("solarElectric", "solarWaterHeating", "smallWindEnergy", "geothermalHeatPump")
SECTION_B_COSTS = ("centralAirConditioner", "waterHeater", "furnaceOrBoiler")
HEAT_PUMP_COSTS = ("heatPump", "heatPumpWaterHeater", "biomassStoveOrBoiler")
HOME_COSTS = ("insulationAndAirSealing", "exteriorDoors", "windowsAndSkylights", *SECTION_B_COSTS, "electricalPanel", "homeEnergyAudit", *HEAT_PUMP_COSTS)
COST_KEYS = (*CLEAN_COSTS, "batteryStorage", "fuelCell", *HOME_COSTS)
PRIOR_KEYS = ("priorYearCarryforward", "priorYearLifetimeSection25cCredit", "priorYearLifetimeWindowsCredit")


def _percent(cents, rate: int, mode: str):
    return _round_nonneg(cents * rate, 100, mode)


def split_doors_model(total, count: int, mode: str, mutant: str | None = None) -> list:
    """Even split: door i of n receives floor((units + n - 1 - i) / n) currency units."""
    unit = 1 if mode == "cents" else 100
    offsets = [0 if mutant == "drop_remainder" else count - 1 - i for i in range(count)]
    return [((total / unit + offset) / count) * unit for offset in offsets]


def door_credit_model(doors: list, law: dict, total_cap, mode: str, mutant: str | None = None) -> dict:
    """Form 5695 lines 19a-19h by order statistics: a door's rank counts the doors listed ahead of it by cost."""
    ranks = [
        Sum([If(Or(other > door, And(other == door, BoolVal(j < i))), 1, 0) for j, other in enumerate(doors)])
        for i, door in enumerate(doors)
    ]
    top = Sum([If(rank == 0, door, 0) for rank, door in zip(ranks, doors, strict=True)])
    next_two = Sum([If(And(rank >= 1, rank <= 2), door, 0) for rank, door in zip(ranks, doors, strict=True)])
    others = Sum([If(rank >= 3, door, 0) for rank, door in zip(ranks, doors, strict=True)])
    top_credit = _percent(top, law["home_rate"], mode)
    top_credit = top_credit if mutant == "uncapped_top_door" else _min2(top_credit, law["door"])
    rest_credit = _percent(next_two + others, law["home_rate"], mode)
    return {
        "mostExpensiveDoorCostCents": top, "mostExpensiveDoorCreditCents": top_credit,
        "nextTwoDoorsCostCents": next_two, "otherDoorsCostCents": others,
        "remainingDoorsCostCents": next_two + others, "remainingDoorsCreditCents": rest_credit,
        "exteriorDoorsCreditCents": _min2(top_credit + rest_credit, total_cap),
    }


def exterior_doors_model(facts: dict, law: dict, eligible, mode: str) -> tuple[dict, dict]:
    itemized = [_line_nonneg(cost, mode) for cost in facts["doors"]]
    total, count = _line_nonneg(facts["exteriorDoors"], mode), facts["doorCount"]
    has_items = Or([cost > 0 for cost in itemized]) if itemized else BoolVal(False)
    aggregate = And(eligible, Not(has_items), total > 0, BoolVal(count != 0))
    pre_ira, multiple = law["pre_ira"], count is not None and count >= 2
    split = multiple and not pre_ira
    fallback = split_doors_model(total, count, mode) if split else [total]
    cap = law["doors"] if split or pre_ira else law["door"]
    rows = [door_credit_model(itemized or [IntVal(0)], law, law["doors"], mode), door_credit_model(fallback, law, cap, mode)]
    fields = {
        key: If(And(eligible, has_items), rows[0][key], If(aggregate, rows[1][key], 0)) for key in rows[0]
    }
    notices = {
        "splitDoorNotice": If(aggregate, count if split else 0, 0),
        "singleDoorNotice": And(aggregate, BoolVal(not pre_ira and not multiple and count != 1)),
    }
    return fields, notices


def home_improvement_model(facts: dict, law: dict, limit, mode: str, mutant: str | None = None) -> dict:
    active, pre_ira = BoolVal(law["home_active"]), law["pre_ira"]
    lines = {key: _line_nonneg(facts[key], mode) for key in (*HOME_COSTS, *PRIOR_KEYS)}
    envelope = And(active, facts["mainHomeInUs"], facts["originalUser"], facts["expectedUseAtLeast5Years"], Not(facts["relatedToNewConstruction"]))
    property_ok = And(active, facts["residenceInUs"], facts["originallyPlacedInServiceByTaxpayer"])
    doors, notices = exterior_doors_model(facts, law, envelope, mode)
    door_costs = Sum([IntVal(0), *(_line_nonneg(cost, mode) for cost in facts["doors"])])
    cost = {key: If(envelope, lines[key], 0) for key in ("insulationAndAirSealing", "windowsAndSkylights")}
    cost |= {key: If(property_ok, lines[key], 0) for key in (*SECTION_B_COSTS, *HEAT_PUMP_COSTS)}
    pump_cost = Sum([cost[key] for key in HEAT_PUMP_COSTS])
    enabling = Or(facts["electricalPanelEnabledPropertyInstalled"], Sum([cost[key] for key in SECTION_B_COSTS]) + pump_cost > 0)
    panel_ok = And(BoolVal(not pre_ira), property_ok, enabling)
    audit_ok = And(BoolVal(not pre_ira), active, facts["homeEnergyAuditCertified"], facts["mainHomeInUs"])
    cost["electricalPanel"], cost["homeEnergyAudit"] = If(panel_ok, lines["electricalPanel"], 0), If(audit_ok, lines["homeEnergyAudit"], 0)
    prior_windows = lines["priorYearLifetimeWindowsCredit"]
    prior_general = lines["priorYearLifetimeSection25cCredit"]
    prior = If(prior_general > prior_windows, prior_general, prior_windows)
    lifetime_left = law["general"] if mutant == "ignore_prior_lifetime" else _max0(law["general"] - prior)
    window_cap = _max0(law["windows"] - prior_windows) if pre_ira else law["windows"]

    def item(key: str, cap):
        return _min2(cost[key] if pre_ira else _percent(cost[key], law["home_rate"], mode), cap)

    credit = {
        "insulationCreditCents": _min2(_percent(cost["insulationAndAirSealing"], law["home_rate"], mode), law["general"]),
        "windowsAndSkylightsCreditCents": _min2(_percent(cost["windowsAndSkylights"], law["home_rate"], mode), window_cap),
        "centralAirConditionerCreditCents": item("centralAirConditioner", law["item"]),
        "waterHeaterCreditCents": item("waterHeater", law["item"]),
        "furnaceOrBoilerCreditCents": item("furnaceOrBoiler", law["furnace"]),
        "electricalPanelCreditCents": _min2(_percent(cost["electricalPanel"], law["home_rate"], mode), law["item"]),
        "homeEnergyAuditCreditCents": _min2(_percent(cost["homeEnergyAudit"], law["home_rate"], mode), law["audit"]),
    }
    uncapped = Sum(list(credit.values())) + doors["exteriorDoorsCreditCents"]
    if pre_ira:
        general = _min2(uncapped, lifetime_left)
        pump = _min2(Sum([item(key, law["item"]) for key in HEAT_PUMP_COSTS]), lifetime_left - general)
    else:
        general = uncapped if mutant == "uncapped_general" else _min2(uncapped, law["general"])
        pump = _min2(_percent(pump_cost, law["home_rate"], mode), law["heat_pump"])
    tax_limit = _max0(limit)
    any_cost = Sum([lines[key] for key in HOME_COSTS]) + door_costs
    return {
        "sectionAEligible": envelope, "sectionBEligible": property_ok, "electricalPanelEligible": panel_ok, "homeEnergyAuditEligible": audit_ok,
        **{f"{key}CostCents": value for key, value in cost.items()}, **doors, **credit,
        "generalBucketUncappedCents": uncapped, "generalBucketCappedCents": general,
        "heatPumpAndBiomassCostCents": pump_cost, "heatPumpAndBiomassCreditCents": pump,
        "tentativeCreditCents": general + pump, "taxLimitCents": tax_limit, "creditCents": _min2(general + pump, tax_limit),
        **notices,
        "panelNotice": And(BoolVal(pre_ira), lines["electricalPanel"] > 0), "auditNotice": And(BoolVal(pre_ira), lines["homeEnergyAudit"] > 0),
        "repealNotice": And(Not(active), any_cost > 0), "inactiveNotice": BoolVal(False),
    }


def clean_energy_model(facts: dict, law: dict, limit, mode: str, mutant: str | None = None) -> dict:
    active = BoolVal(law["clean_active"] or mutant == "expenditures_after_sunset")
    lines = {key: _line_nonneg(facts[key], mode) for key in (*CLEAN_COSTS, "batteryStorage", "fuelCell", "priorYearCarryforward")}
    big_enough = facts["batteryStorageAtLeast3Kwh"] if facts["batteryWh"] is None else facts["batteryWh"] >= law["battery_wh"]
    battery_ok = And(active, BoolVal(law["battery"]), big_enough)
    fuel_ok = And(active, facts["fuelCellMainHomeInUs"])
    cost = {key: If(active, lines[key], 0) for key in CLEAN_COSTS}
    battery_cost, fuel_cost = If(battery_ok, lines["batteryStorage"], 0), If(fuel_ok, lines["fuelCell"], 0)
    qualified = Sum(list(cost.values())) + battery_cost
    capacity = facts["capacityE10"]
    # IRC 25D(b)(1) caps fuel cells at $500 per half kilowatt; the ten-billionth tolerance absorbs decimal input noise.
    units = If(And(fuel_cost > 0, capacity >= 5_000_000_000), (2 * capacity + 10) / 10_000_000_000, 0)
    fuel_tentative, fuel_cap = _percent(fuel_cost, law["clean_rate"], mode), units * law["half_kw"]
    fuel_credit = _min2(fuel_tentative, fuel_cap)
    credit = _percent(qualified, law["clean_rate"], mode)
    available = credit + fuel_credit + lines["priorYearCarryforward"]
    used = _min2(available, _max0(limit))
    carry = IntVal(0) if mutant == "forfeit_unused" else available - used
    notice = 1 if law["battery"] else 2
    return {
        **{f"{key}CostCents": value for key, value in cost.items()},
        "batteryStorageEligible": battery_ok, "batteryStorageCostCents": battery_cost,
        "qualifiedCleanEnergyCostCents": qualified, "cleanEnergyCreditCents": credit,
        "fuelCellEligible": fuel_ok, "fuelCellCostCents": fuel_cost, "fuelCellTentativeCreditCents": fuel_tentative,
        "fuelCellHalfKwUnits": units, "fuelCellCapacityCapCents": fuel_cap, "fuelCellCreditCents": fuel_credit,
        "priorYearCarryforwardCents": lines["priorYearCarryforward"], "totalAvailableCents": available,
        "taxLimitCents": _max0(limit), "creditCents": used, "carryforwardToNextYearCents": carry,
        "batteryNotice": If(And(active, lines["batteryStorage"] > 0, Not(battery_ok)), notice, 0),
        "repealNotice": And(Not(active), Sum([lines[key] for key in (*CLEAN_COSTS, "batteryStorage", "fuelCell")]) > 0),
        "carryforwardNoticeCents": If(carry > 0, carry, -1),
    }


def _prove_with_mutants(name: str, domain: list, law, mutants: tuple[str, ...]) -> None:
    prove(name, [*domain, Not(law(None))])
    for mutant in mutants:
        expect_counterexample(f"{name} {mutant}", [*domain, Not(law(mutant))])


def prove_form_5695_sync() -> None:
    facts: dict = {key: Ints(f"f5695_{key}")[0] for key in (*COST_KEYS, *PRIOR_KEYS, "capacityE10", "batteryWh")}
    facts |= {key: Bool(f"f5695_{key}") for key in FLAG_DEFAULTS}
    limit = Ints("f5695_limit")[0]
    door_vars = Ints("f5695_d0 f5695_d1 f5695_d2 f5695_d3")
    facts |= {"doors": [], "doorCount": None}
    domain = [And(value >= 0, value <= 100_000_000) for value in (*(facts[key] for key in (*COST_KEYS, *PRIOR_KEYS)), *door_vars)]
    domain += [facts["capacityE10"] >= 0, facts["capacityE10"] <= 10**12]
    for mode in ROUNDING_MODES:
        def split_law(mutant, mode=mode):
            total = _line_nonneg(door_vars[0], mode)
            parts = split_doors_model(total, 3, mode, mutant)
            return And(Sum(parts) == total, parts[0] - parts[2] <= (1 if mode == "cents" else 100), parts[0] >= parts[1], parts[1] >= parts[2])

        _prove_with_mutants(f"even door split conserves cost {mode}", domain, split_law, ("drop_remainder",))

        def door_law(mutant, mode=mode):
            row = door_credit_model(door_vars, IRA_LAW, IRA_LAW["doors"], mode, mutant)
            return And(
                row["mostExpensiveDoorCostCents"] + row["remainingDoorsCostCents"] == Sum(door_vars),
                *[row["mostExpensiveDoorCostCents"] >= door for door in door_vars],
                row["mostExpensiveDoorCreditCents"] <= 25_000, row["exteriorDoorsCreditCents"] <= 50_000,
            )

        _prove_with_mutants(f"door ordering and per-door cap {mode}", domain, door_law, ("uncapped_top_door",))

        def annual_law(mutant, mode=mode):
            row = home_improvement_model(facts, IRA_LAW, limit, mode, mutant)
            return And(row["generalBucketCappedCents"] <= 120_000, row["heatPumpAndBiomassCreditCents"] <= 200_000, row["creditCents"] <= 320_000)

        _prove_with_mutants(f"IRC 25C(b) annual caps {mode}", domain, annual_law, ("uncapped_general",))

        def lifetime_law(mutant, mode=mode):
            row = home_improvement_model(facts, PRE_IRA_LAW, limit, mode, mutant)
            prior = _line_nonneg(facts["priorYearLifetimeSection25cCredit"], mode)
            return Implies(prior <= 50_000, row["tentativeCreditCents"] + prior <= 50_000)

        _prove_with_mutants(f"former IRC 25C(b) lifetime cap {mode}", domain, lifetime_law, ("ignore_prior_lifetime",))

        def carry_law(mutant, mode=mode):
            row = clean_energy_model(facts, IRA_LAW, limit, mode, mutant)
            return And(row["creditCents"] + row["carryforwardToNextYearCents"] == row["totalAvailableCents"], row["creditCents"] <= _max0(limit))

        _prove_with_mutants(f"IRC 25D(c) carryforward conservation {mode}", domain, carry_law, ("forfeit_unused",))

        def sunset_law(mutant, mode=mode):
            row = clean_energy_model(facts, SUNSET_LAW, limit, mode, mutant)
            return row["totalAvailableCents"] == _line_nonneg(facts["priorYearCarryforward"], mode)

        _prove_with_mutants(f"2026 sunset leaves only prior carryforwards {mode}", domain, sunset_law, ("expenditures_after_sunset",))


def _concrete_facts(case: dict) -> dict:
    given = case["input"]
    facts: dict = {key: IntVal(given.get(f"{key}CostCents", 0)) for key in COST_KEYS}
    facts |= {key: IntVal(given.get(f"{key}Cents", 0)) for key in PRIOR_KEYS}
    facts |= {key: BoolVal(given.get(key, default)) for key, default in FLAG_DEFAULTS.items()}
    kwh = given.get("batteryStorageCapacityKwh")
    return facts | {
        "doors": [IntVal(cost) for cost in given.get("exteriorDoorCostsCents", [])],
        "doorCount": given.get("exteriorDoorCount"),
        "capacityE10": IntVal(case.get("capacityE10", 0)),
        "batteryWh": None if kwh is None else IntVal(round(kwh * 1_000)),
    }


def form_5695_sync_expected(case: dict) -> dict:
    facts, law = _concrete_facts(case), LAW_BY_YEAR[case["year"]]
    part_i = concrete_values(clean_energy_model(facts, law, IntVal(case["limitI"]), case["mode"]))
    part_ii = concrete_values(home_improvement_model(facts, law, IntVal(case["limitII"]), case["mode"]))
    combined = None if "omit" in case else {
        "partICreditCents": part_i["creditCents"], "partIICreditCents": part_ii["creditCents"],
        **concrete_values({"totalCreditCents": IntVal(part_i["creditCents"]) + part_ii["creditCents"]}),
        "carryforwardToNextYearCents": part_i["carryforwardToNextYearCents"], "keepsParts": True,
    }
    return {"partI": part_i, "partII": part_ii, "combined": combined}
