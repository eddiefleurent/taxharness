"""Dispatcher for loss, retirement, and amendment federal Z3 proofs and Bun sync evaluators."""

from __future__ import annotations

from form_1040x import form_1040x_expected, prove_form_1040x
from form_5329 import form_5329_expected, prove_form_5329
from form_5329_part1 import form_5329_part1_expected, prove_form_5329_part1
from form_6781 import form_6781_expected, prove_form_6781
from form_8615_worksheet import form_8615_worksheet_expected, prove_form_8615_worksheet
from form_982 import form_982_expected, prove_form_982
from magi_addbacks import magi_addbacks_expected, prove_magi_addbacks
from nol_carryforward import nol_carryforward_expected, prove_nol_carryforward
from se_benefits_businesses import prove_se_benefits_businesses, se_benefits_businesses_expected
from section_1244 import prove_section_1244, section_1244_expected

import retirement_excise_sync

LOSS_AMENDMENT_EVALUATORS = {
    "form982": form_982_expected,
    "form6781": form_6781_expected,
    "section1244": section_1244_expected,
    "nolCarryforward": nol_carryforward_expected,
    "form8615Worksheet": form_8615_worksheet_expected,
    "form5329Part1": form_5329_part1_expected,
    "form5329": form_5329_expected,
    "form1040x": form_1040x_expected,
    "seBenefitsBusinesses": se_benefits_businesses_expected,
    "magiAddBacks": magi_addbacks_expected,
    "retirementExcise": retirement_excise_sync.expected,
}

LOSS_AMENDMENT_SYNC_SPECS = (
    ("form982", "Form 982 IRC 108 rows across both modes"),
    ("form6781", "Form 6781 IRC 1256 rows across both modes"),
    ("section1244", "Section 1244 small business stock loss rows across both modes"),
    ("nolCarryforward", "IRC 172 NOL carryforward rows across both modes"),
    ("form8615Worksheet", "Form 8615 Pub. 929 worksheet rows across both modes"),
    ("form5329Part1", "Form 5329 Part I IRC 72(t) rows across both modes"),
    ("form5329", "Form 5329 orchestrator and Part IX RMD rows across both modes"),
    ("form1040x", "Form 1040-X Line 5 and settlement rows"),
    ("seBenefitsBusinesses", "SE retirement per-business earnings and half-SE-tax allocation rows across both modes"),
    ("magiAddBacks", "Student-loan MAGI add-back and IRA MAGI Form 8815 overlap rows across both modes"),
    ("retirementExcise", "Form 5329 income measure, IRA excess tax and settlement rows across both modes"),
)


def prove_loss_amendment_federal(prove, expect_counterexample) -> None:
    prove_form_982(prove, expect_counterexample)
    prove_form_6781(prove, expect_counterexample)
    prove_section_1244(prove, expect_counterexample)
    prove_nol_carryforward(prove, expect_counterexample)
    prove_form_8615_worksheet(prove, expect_counterexample)
    prove_form_5329_part1(prove, expect_counterexample)
    prove_form_5329(prove, expect_counterexample)
    prove_form_1040x(prove, expect_counterexample)
    prove_se_benefits_businesses(prove, expect_counterexample)
    prove_magi_addbacks(prove, expect_counterexample)
    retirement_excise_sync.proof()
