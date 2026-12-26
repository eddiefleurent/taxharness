"""Dispatcher for foreign, energy, and household credit carryover Z3 proofs, cases, and evaluators."""

from __future__ import annotations

import dependent_care_sync
import foreign_credit_inputs_sync
import foreign_income_return_sync
import foreign_tax_vintages_sync
import statement_boxes_sync
from carryover_credits_sync import carryover_credits_sync_cases, carryover_credits_sync_expected, prove_carryover_credits_sync
from form_1116_resolution_model import prove_form_1116_resolution_sync
from form_1116_resolution_sync import form_1116_resolution_sync_cases, form_1116_resolution_sync_expected
from form_5695_sync import form_5695_sync_cases, form_5695_sync_expected, prove_form_5695_sync
from household_estimate_params_sync import (
    household_estimate_params_sync_cases, household_estimate_params_sync_expected, prove_household_estimate_params_sync,
)

CREDIT_CARRYOVER_SYNC_EVALUATORS = {
    "carryoverCredits": carryover_credits_sync_expected,
    "form1116Resolution": form_1116_resolution_sync_expected,
    "form5695Credits": form_5695_sync_expected,
    "householdEstimateParams": household_estimate_params_sync_expected,
    "foreignCreditInputs": foreign_credit_inputs_sync.expected,
    "foreignIncomeReturn": foreign_income_return_sync.expected,
    "foreignTaxVintages": foreign_tax_vintages_sync.expected,
    "dependentCareFacts": dependent_care_sync.expected,
    "statementBoxes": statement_boxes_sync.expected,
}

CREDIT_CARRYOVER_SYNC_CHUNK_SIZES = {"form1116Resolution": 80, "form5695Credits": 80, "foreignCreditInputs": 200, "foreignIncomeReturn": 80, "dependentCareFacts": 80}

CREDIT_CARRYOVER_SYNC_SPECS = (
    ("carryoverCredits", "next-year carryover seed rows for interest, mortgage, adoption, home office, energy, housing, and depletion"),
    ("form1116Resolution", "Form 1116 four-category routing, cap, vintage, carryback, and review-notice rows"),
    ("form5695Credits", "Form 5695 Part I/II cap, eligibility, door, and carryforward rows across 2022-2026 and both modes"),
    ("householdEstimateParams", "Schedule H coverage-threshold and IRC 6621 quarterly underpayment-rate rows"),
    ("foreignCreditInputs", "Form 1116 source completeness, rate-group, $20,000 exception, limitation and direct-credit cap rows"),
    ("foreignIncomeReturn", "Form 2555 household, Form 1116 general income, AGI add-back and IRC 911(f) stacked-tax rows"),
    ("foreignTaxVintages", "IRC 904(c) ten-year, oldest-first Form 1116 vintage rows"),
    ("dependentCareFacts", "Form 2441 qualifying-person, deemed-earnings, employer-benefit and notice rows"),
    ("statementBoxes", "Form 8949 box A-L and Form 1095-A coverage-month rows"),
)


def credit_carryover_sync_cases() -> dict[str, list[dict]]:
    return {
        "carryoverCredits": carryover_credits_sync_cases(),
        "form1116Resolution": form_1116_resolution_sync_cases(),
        "form5695Credits": form_5695_sync_cases(),
        "householdEstimateParams": household_estimate_params_sync_cases(),
        "foreignCreditInputs": foreign_credit_inputs_sync.cases(),
        "foreignIncomeReturn": foreign_income_return_sync.cases(),
        "foreignTaxVintages": foreign_tax_vintages_sync.cases(),
        "dependentCareFacts": dependent_care_sync.cases(),
        "statementBoxes": statement_boxes_sync.cases(),
    }


def prove_credit_carryover_sync() -> None:
    prove_household_estimate_params_sync()
    prove_carryover_credits_sync()
    prove_form_1116_resolution_sync()
    prove_form_5695_sync()
    foreign_credit_inputs_sync.proof()
    foreign_income_return_sync.proof()
    foreign_tax_vintages_sync.proof()
    dependent_care_sync.proof()
    statement_boxes_sync.proof()
