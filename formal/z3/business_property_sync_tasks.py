"""Dispatcher for farm, vehicle, casualty, home-office, and oil-and-gas Z3 proofs and evaluators."""

from __future__ import annotations

import macrs_section179_sync
from farm_schedule_sync import farm_schedule_sync_cases, farm_schedule_sync_expected, prove_farm_schedule_sync
from form_4684_casualty_sync import form_4684_casualty_sync_cases, form_4684_casualty_sync_expected, prove_form_4684_casualty_sync
from form_8829_home_office_sync import form_8829_home_office_sync_cases, form_8829_home_office_sync_expected, prove_form_8829_home_office_sync
from oil_gas_income_limit_sync import oil_gas_income_limit_sync_cases, oil_gas_income_limit_sync_expected, prove_oil_gas_income_limit_sync
from oil_gas_property_sync import oil_gas_property_sync_cases, oil_gas_property_sync_expected, prove_oil_gas_property_sync
from vehicle_cost_segregation_sync import (
    prove_vehicle_cost_segregation_sync, vehicle_cost_segregation_sync_cases, vehicle_cost_segregation_sync_expected,
)

BUSINESS_PROPERTY_SYNC_EVALUATORS = {
    "farmSchedule": farm_schedule_sync_expected,
    "vehicleCostSegregation": vehicle_cost_segregation_sync_expected,
    "macrsSection179": macrs_section179_sync.expected,
    "casualtyLoss": form_4684_casualty_sync_expected,
    "homeOffice": form_8829_home_office_sync_expected,
    "oilGasProperties": oil_gas_property_sync_expected,
    "oilGasIncomeLimit": oil_gas_income_limit_sync_expected,
}

BUSINESS_PROPERTY_SYNC_SPECS = (
    ("farmSchedule", "Schedule F Part I/III and Schedule J farm income averaging rows"),
    ("vehicleCostSegregation", "IRC 280F passenger-auto caps, bonus rates, and cost segregation rows"),
    ("macrsSection179", "Form 4562 recovery schedule, IRC 179 limit, bonus and activity routing rows"),
    ("casualtyLoss", "Form 4684 Section A/B/C casualty, theft, and disaster loss rows"),
    ("homeOffice", "Form 8829 simplified home-office method rows"),
    ("oilGasProperties", "IRC 263(c) drilling cost, IRC 613A depletion, and IRC 57(a) preference rows"),
    ("oilGasIncomeLimit", "IRC 613A(d)(1) 65% income limit iteration and passive AMT reconciliation rows"),
)

BUSINESS_PROPERTY_SYNC_CHUNK_SIZES = {"farmSchedule": 40, "oilGasIncomeLimit": 40, "oilGasProperties": 80, "macrsSection179": 40}


def business_property_sync_cases() -> dict[str, list[dict]]:
    return {
        "farmSchedule": farm_schedule_sync_cases(),
        "vehicleCostSegregation": vehicle_cost_segregation_sync_cases(),
        "macrsSection179": macrs_section179_sync.cases(),
        "casualtyLoss": form_4684_casualty_sync_cases(),
        "homeOffice": form_8829_home_office_sync_cases(),
        "oilGasProperties": oil_gas_property_sync_cases(),
        "oilGasIncomeLimit": oil_gas_income_limit_sync_cases(),
    }


def prove_business_property_sync() -> None:
    prove_farm_schedule_sync()
    prove_vehicle_cost_segregation_sync()
    macrs_section179_sync.proof()
    prove_form_4684_casualty_sync()
    prove_form_8829_home_office_sync()
    prove_oil_gas_property_sync()
    prove_oil_gas_income_limit_sync()
