"""Dispatcher for core federal Z3 sync proofs, cases, and single-AST evaluators."""

from __future__ import annotations

import amt_worksheets_sync
import excess_social_security_sync
import federal_deductions_sync
import form_1116_gross_income_sync
import form_2555_magi_sync
import income_fixed_point_sync
import premium_deduction_sync
import standard_deduction_sync
from charitable_gifts_sync import charitable_gifts_sync_cases, charitable_gifts_sync_expected, prove_charitable_gifts_sync
from dependent_credits_sync import dependent_credits_sync_cases, dependent_credits_sync_expected, prove_dependent_credits_sync
from health_exclusions_sync import health_exclusions_sync_cases, health_exclusions_sync_expected, prove_health_exclusions_sync
from qcd_sync import prove_qcd_sync, qcd_sync_cases, qcd_sync_expected
from state_tax_refund_sync import prove_state_tax_refund_sync, state_tax_refund_sync_cases, state_tax_refund_sync_expected
from statutory_exclusions_sync import prove_statutory_exclusions_sync, statutory_exclusions_sync_cases, statutory_exclusions_sync_expected

CORE_FEDERAL_SYNC_EVALUATORS = {
    "statutoryExclusions": statutory_exclusions_sync_expected,
    "healthExclusions": health_exclusions_sync_expected,
    "stateTaxRefund": state_tax_refund_sync_expected,
    "charitableGifts": charitable_gifts_sync_expected,
    "qcd": qcd_sync_expected,
    "dependentCredits": dependent_credits_sync_expected,
    "amtWorksheets": amt_worksheets_sync.expected,
    "standardDeduction": standard_deduction_sync.expected,
    "form2555Magi": form_2555_magi_sync.expected,
    "excessSocialSecurity": excess_social_security_sync.expected,
    "incomeFixedPoint": income_fixed_point_sync.expected,
    "form1116GrossIncome": form_1116_gross_income_sync.expected,
    "federalDeductions": federal_deductions_sync.expected,
    "premiumDeduction": premium_deduction_sync.expected,
}

CORE_FEDERAL_SYNC_SPECS = (
    ("statutoryExclusions", "statutory exclusion rows across both modes"),
    ("healthExclusions", "accelerated death benefit and Schedule A medical addition rows across both modes"),
    ("stateTaxRefund", "prior-year state tax refund taxability and 2026 SALT cap rows"),
    ("charitableGifts", "specialized charitable gift, bargain-sale Schedule D, and Form 8283 warning rows across both modes"),
    ("qcd", "qualified charitable distribution, split-interest, anti-abuse, and Schedule A guard rows across both modes"),
    ("dependentCredits", "Schedule 8812 dependent credit classification, finding, exclusion, and Part II-B rows across both modes"),
    ("amtWorksheets", "Form 6251 Part III, IRC 911(f) AMT worksheet, AMT credit basket and Form 8801 exclusion item rows"),
    ("standardDeduction", "IRC 63 basic, dependent, aged and blind standard deduction rows for 2022-2026 and every filing status"),
    ("form2555Magi", "IRC 911 and territory exclusion MAGI add-back, repeated report and conflict rows across both modes"),
    ("excessSocialSecurity", "IRC 6413(c) excess social security credit rows by owner and employer for 2022-2026"),
    ("incomeFixedPoint", "adjusted gross income lines that depend on each other, their pass limit, and same-year IRA basis rows"),
    ("form1116GrossIncome", "Form 1116 line 3e gross income rows by activity, with receipts kept apart from costs"),
    ("federalDeductions", "net capital gain, Form 4952, 25% gain, itemizing and QBI rows between AGI and taxable income"),
    ("premiumDeduction", "Rev. Proc. 2014-41 self-employed health deduction and premium tax credit agreement rows"),
)


def core_federal_sync_cases() -> dict[str, list[dict]]:
    return {
        "statutoryExclusions": statutory_exclusions_sync_cases(),
        "healthExclusions": health_exclusions_sync_cases(),
        "stateTaxRefund": state_tax_refund_sync_cases(),
        "charitableGifts": charitable_gifts_sync_cases(),
        "qcd": qcd_sync_cases(),
        "dependentCredits": dependent_credits_sync_cases(),
        "amtWorksheets": amt_worksheets_sync.cases(),
        "standardDeduction": standard_deduction_sync.cases(),
        "form2555Magi": form_2555_magi_sync.cases(),
        "excessSocialSecurity": excess_social_security_sync.cases(),
        "incomeFixedPoint": income_fixed_point_sync.cases(),
        "form1116GrossIncome": form_1116_gross_income_sync.cases(),
        "federalDeductions": federal_deductions_sync.cases(),
        "premiumDeduction": premium_deduction_sync.cases(),
    }


def prove_core_federal_sync() -> None:
    prove_statutory_exclusions_sync()
    prove_health_exclusions_sync()
    prove_state_tax_refund_sync()
    prove_charitable_gifts_sync()
    prove_qcd_sync()
    prove_dependent_credits_sync()
    amt_worksheets_sync.proof()
    standard_deduction_sync.proof()
    form_2555_magi_sync.proof()
    excess_social_security_sync.proof()
    income_fixed_point_sync.proof()
    form_1116_gross_income_sync.proof()
    federal_deductions_sync.proof()
    premium_deduction_sync.proof()
