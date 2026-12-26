"""Dispatcher for business deductions, safe harbors, SE benefits, and depreciation Z3 proofs and evaluators."""

from __future__ import annotations

import self_employment_sync
from form_8582_depreciation_sync import (
    form_8582_depreciation_sync_cases, form_8582_depreciation_sync_expected, prove_form_8582_depreciation_sync,
)
from occupation_rules_sync import (
    occupation_rules_sync_cases, occupation_rules_sync_expected, prove_occupation_rules_sync,
)
from rental_safe_harbors_sync import (
    prove_rental_safe_harbors_sync, rental_safe_harbors_sync_cases, rental_safe_harbors_sync_expected,
)
from schedule_c_breaks_sync import (
    prove_schedule_c_breaks_sync, schedule_c_breaks_sync_cases, schedule_c_breaks_sync_expected,
)
from schedule_c_safe_harbors_sync import (
    prove_schedule_c_safe_harbors_sync, schedule_c_safe_harbors_sync_cases, schedule_c_safe_harbors_sync_expected,
)
from se_benefits_sync import (
    prove_se_benefits_sync, se_benefits_sync_cases, se_benefits_sync_expected,
)

BUSINESS_DEDUCTIONS_SYNC_EVALUATORS = {
    "occupationRules": occupation_rules_sync_expected,
    "rentalSafeHarbors": rental_safe_harbors_sync_expected,
    "form8582DepreciationFull": form_8582_depreciation_sync_expected,
    "seBenefits": se_benefits_sync_expected,
    "scheduleCSafeHarbors": schedule_c_safe_harbors_sync_expected,
    "scheduleCBreaks": schedule_c_breaks_sync_expected,
    "seIncomeByOwner": self_employment_sync.expected,
}

BUSINESS_DEDUCTIONS_SYNC_SPECS = (
    ("occupationRules", "IRC 402(l) public safety officer exclusion and IRC 107/1402(e) clergy housing rows"),
    ("rentalSafeHarbors", "short-term rental non-passive and Reg. 1.263(a)-3(h) small landlord safe harbor rows"),
    ("form8582DepreciationFull", "Form 4562 Schedule E depreciation routing and EIC investment income rows"),
    ("seBenefits", "self-employed SEP IRA, Solo 401(k), SE health insurance, and PTC coordination rows"),
    ("scheduleCSafeHarbors", "Schedule C business travel, de minimis, phone/internet, work clothes, and Augusta rule rows"),
    ("scheduleCBreaks", "Schedule C standard mileage, meals, IRC 195 startup cost, and 263A(h) summary rows"),
    ("seIncomeByOwner", "Schedule C, 1099-NEC, 1099-K and 1099-MISC income by owner on joint and separate return rows"),
)


def business_deductions_sync_cases() -> dict[str, list[dict]]:
    return {
        "occupationRules": occupation_rules_sync_cases(),
        "rentalSafeHarbors": rental_safe_harbors_sync_cases(),
        "form8582DepreciationFull": form_8582_depreciation_sync_cases(),
        "seBenefits": se_benefits_sync_cases(),
        "scheduleCSafeHarbors": schedule_c_safe_harbors_sync_cases(),
        "scheduleCBreaks": schedule_c_breaks_sync_cases(),
        "seIncomeByOwner": self_employment_sync.cases(),
    }


def prove_business_deductions_sync() -> None:
    prove_occupation_rules_sync()
    prove_rental_safe_harbors_sync()
    prove_form_8582_depreciation_sync()
    prove_se_benefits_sync()
    prove_schedule_c_safe_harbors_sync()
    prove_schedule_c_breaks_sync()
    self_employment_sync.proof()
