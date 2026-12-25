"""Dispatcher for capital-gain deferral Z3 sync proofs, cases, and single-AST evaluators."""

from __future__ import annotations

from capital_loss_special_sync import capital_loss_special_sync_cases, capital_loss_special_sync_expected, prove_capital_loss_special_sync
from form_6252_sync import form_6252_sync_cases, form_6252_sync_expected, prove_form_6252_sync
from form_8824_sync import form_8824_sync_cases, form_8824_sync_expected, prove_form_8824_sync
from involuntary_conversion_sync import (
    involuntary_conversion_sync_cases, involuntary_conversion_sync_expected, prove_involuntary_conversion_sync,
)
from section_1045_sync import prove_section_1045_sync, section_1045_sync_cases, section_1045_sync_expected
from section_83i_sync import prove_section_83i_sync, section_83i_sync_cases, section_83i_sync_expected

CAPITAL_DEFERRAL_SYNC_EVALUATORS = {
    "capitalLossSpecial": capital_loss_special_sync_expected,
    "form6252": form_6252_sync_expected,
    "form8824": form_8824_sync_expected,
    "involuntaryConversion": involuntary_conversion_sync_expected,
    "section1045": section_1045_sync_expected,
    "section83i": section_83i_sync_expected,
}

CAPITAL_DEFERRAL_SYNC_SPECS = (
    ("capitalLossSpecial", "IRC 165(g) worthless security and IRC 166(d) nonbusiness bad debt rows across both modes"),
    ("form6252", "Form 6252 installment gain, prior-ratio override, and 1250/28% character rows across both modes"),
    ("form8824", "Form 8824 like-kind exchange boot, basis, and section 121 coordination rows across both modes"),
    ("involuntaryConversion", "IRC 1033 involuntary conversion deferral and Form 4684 gain-offset rows across both modes"),
    ("section1045", "IRC 1045 QSBS rollover eligibility, deferral, and Form 8949 code R rows"),
    ("section83i", "IRC 83(i) W-2 Box 12 GG/HH and equity compensation shortfall warning rows"),
)


def capital_deferral_sync_cases() -> dict[str, list[dict]]:
    return {
        "capitalLossSpecial": capital_loss_special_sync_cases(),
        "form6252": form_6252_sync_cases(),
        "form8824": form_8824_sync_cases(),
        "involuntaryConversion": involuntary_conversion_sync_cases(),
        "section1045": section_1045_sync_cases(),
        "section83i": section_83i_sync_cases(),
    }


def prove_capital_deferral_sync() -> None:
    prove_section_83i_sync()
    prove_capital_loss_special_sync()
    prove_involuntary_conversion_sync()
    prove_form_6252_sync()
    prove_section_1045_sync()
    prove_form_8824_sync()
