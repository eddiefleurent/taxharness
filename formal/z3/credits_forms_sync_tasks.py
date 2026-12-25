"""Dispatcher for credits-forms Z3 sync proofs, cases, and single-AST evaluators."""

from __future__ import annotations

from form_1099q_sync import form_1099q_sync_cases, form_1099q_sync_expected, prove_form_1099q_sync
from form_4137_8919_sync import form_4137_8919_sync_cases, form_4137_8919_sync_expected, prove_form_4137_8919_sync
from form_8815_sync import form_8815_sync_cases, form_8815_sync_expected, prove_form_8815_sync
from form_8958_sync import form_8958_sync_cases, form_8958_sync_expected, prove_form_8958_sync
from irc_1341_sync import irc_1341_sync_cases, irc_1341_sync_expected, prove_irc_1341_sync
from schedule_h_sync import prove_schedule_h_sync, schedule_h_sync_cases, schedule_h_sync_expected

CREDITS_FORMS_SYNC_EVALUATORS = {
    "form1099q": form_1099q_sync_expected,
    "form4137_8919": form_4137_8919_sync_expected,
    "form8815": form_8815_sync_expected,
    "form8958": form_8958_sync_expected,
    "irc1341": irc_1341_sync_expected,
    "scheduleH": schedule_h_sync_expected,
}

CREDITS_FORMS_SYNC_SPECS = (
    ("form1099q", "Form 1099-Q 529/Coverdell education distribution and SECURE 2.0 Roth rollover rows across both modes"),
    ("form4137_8919", "Forms 4137 and 8919 unreported tips and misclassified wage FICA coordination rows across both modes"),
    ("form8815", "Form 8815 education savings bond exclusion, age-24, QSS phaseout, and interest-cap rows across both modes"),
    ("form8958", "Form 8958 community property allocation, reconciliation, and engine integration rows"),
    ("irc1341", "IRC 1341 claim-of-right repayment, deduction resolution, Schedule J tax, and special-case field rows across both modes"),
    ("scheduleH", "Schedule H household employment FICA, aggregate/multi-employee FUTA, and credit-rate rows across both modes"),
)


def credits_forms_sync_cases() -> dict[str, list[dict]]:
    return {
        "form1099q": form_1099q_sync_cases(),
        "form4137_8919": form_4137_8919_sync_cases(),
        "form8815": form_8815_sync_cases(),
        "form8958": form_8958_sync_cases(),
        "irc1341": irc_1341_sync_cases(),
        "scheduleH": schedule_h_sync_cases(),
    }


def prove_credits_forms_sync() -> None:
    prove_form_1099q_sync()
    prove_form_4137_8919_sync()
    prove_form_8815_sync()
    prove_form_8958_sync()
    prove_irc_1341_sync()
    prove_schedule_h_sync()
