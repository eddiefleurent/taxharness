"""Z3 proof and Bun replay for state PTET settlement and OSTC PTET creditability gating.

Models `src/tax/states/ptet-settlement.ts`:
- Credit conservation: applied + excess_refundable + carryforward == owner_credit
- Non-negative post-credit state tax
- Balance conservation across refund/amount-owed sign flips
- Inactive-year / no-election zero-effect invariant
- Resident OSTC entity-level PTET creditability gating (disallowed / substantially_similar / allowed)
"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from z3 import And, BoolVal, If, Implies, Ints, IntVal, Not, Or

from anchors import AnchorDrift, check_snippets
from common import (
    ROOT,
    ROUNDING_MODES,
    CheckError,
    _line_nonneg,
    _max0,
    _min2,
    concrete_values,
    expect_counterexample,
    prove,
    read,
)

from state_anchor_definitions import STATE_PTET_ANCHORS
from state_ptet_out_of_state import prove_state_ptet_out_of_state, replay_state_ptet_out_of_state

# OSTC creditability encoding: 0 = disallowed, 1 = substantially_similar, 2 = allowed
OSTC_DISALLOWED = 0
OSTC_SIMILAR = 1
OSTC_ALLOWED = 2

# Credit refundability encoding: 0 = none, 1 = nonrefundable_carryforward, 2 = nonrefundable_no_carryforward, 3 = refundable
CREDIT_NONE = 0
CREDIT_NONREF_CARRY = 1
CREDIT_NONREF_NO_CARRY = 2
CREDIT_REFUNDABLE = 3


def _ptet_settlement(
    has_elections,
    active,
    credit_mode,
    is_addback,
    pre_tax,
    prev_refund,
    prev_owed,
    prev_ref_credits,
    owner_credit,
    addback_raw,
    mutant: str | None = None,
):
    active_flag = BoolVal(True) if mutant == "ignore_inactive" else And(has_elections == 1, active == 1)

    addback = If(And(active_flag, is_addback == 1), addback_raw, IntVal(0))
    eff_credit = If(And(active_flag, credit_mode != CREDIT_NONE), owner_credit, IntVal(0))
    applied = eff_credit if mutant == "no_tax_floor" else _min2(pre_tax, eff_credit)
    remainder = eff_credit - applied
    if mutant == "no_carryforward_cap":
        excess_refundable = remainder
        carryforward = IntVal(0)
    else:
        excess_refundable = If(credit_mode == CREDIT_REFUNDABLE, remainder, IntVal(0))
        carryforward = If(credit_mode == CREDIT_NONREF_CARRY, remainder, IntVal(0))
    total_benefit = applied if mutant == "drop_balance_benefit" else (applied + excess_refundable)
    new_tax = pre_tax - applied
    new_ref_credits = prev_ref_credits + excess_refundable
    prev_balance = prev_refund - prev_owed
    new_balance = prev_balance + total_benefit
    new_refund = _max0(new_balance)
    new_owed = _max0(-new_balance)
    inactive_warn = If(And(has_elections == 1, active == 0), IntVal(1), IntVal(0))
    carry_warn = If(carryforward > 0, IntVal(1), IntVal(0))
    return dict(
        addbackCents=addback,
        appliedToTaxCents=applied,
        excessRefundableCents=excess_refundable,
        carryforwardCents=carryforward,
        totalBenefitCents=total_benefit,
        newTotalTaxCents=new_tax,
        newRefundableCreditsCents=new_ref_credits,
        newRefundCents=new_refund,
        newAmountOwedCents=new_owed,
        inactiveWarning=inactive_warn,
        carryforwardWarning=carry_warn,
    )


def _ptet_ostc(reported, creditability, mutant: str | None = None):
    has_pos = reported > 0
    if mutant == "skip_ostc_disallow":
        eligible = If(has_pos, reported, IntVal(0))
    else:
        eligible = If(And(has_pos, creditability != OSTC_DISALLOWED), reported, IntVal(0))
    warn_disallowed = If(And(has_pos, creditability == OSTC_DISALLOWED), IntVal(1), IntVal(0))
    warn_similar = If(And(has_pos, creditability == OSTC_SIMILAR), IntVal(1), IntVal(0))
    return dict(
        reportedPtetPaidCents=If(has_pos, reported, IntVal(0)),
        eligiblePtetPaidCents=eligible,
        warnDisallowed=warn_disallowed,
        warnSimilar=warn_similar,
    )


def prove_state_ptet() -> None:
    try:
        check_snippets(STATE_PTET_ANCHORS, {path: read(path) for path in STATE_PTET_ANCHORS})
    except AnchorDrift as exc:
        raise CheckError(3, str(exc)) from exc

    (
        has_el,
        active,
        credit_mode,
        is_add,
        pre_tax,
        prev_refund,
        prev_owed,
        prev_ref_cr,
        owner_cr,
        addback_raw,
        ostc_rep,
        ostc_cred,
    ) = Ints(
        "ptet_has_el ptet_active ptet_credit_mode ptet_is_add ptet_pre_tax "
        "ptet_prev_refund ptet_prev_owed ptet_prev_ref_cr ptet_owner_cr "
        "ptet_addback_raw ptet_ostc_rep ptet_ostc_cred"
    )

    domain = [
        Or(has_el == 0, has_el == 1),
        Or(active == 0, active == 1),
        Or(
            credit_mode == CREDIT_NONE,
            credit_mode == CREDIT_NONREF_CARRY,
            credit_mode == CREDIT_NONREF_NO_CARRY,
            credit_mode == CREDIT_REFUNDABLE,
        ),
        Or(is_add == 0, is_add == 1),
        pre_tax >= 0,
        prev_refund >= 0,
        prev_owed >= 0,
        Or(prev_refund == 0, prev_owed == 0),
        prev_ref_cr >= 0,
        owner_cr >= 0,
        addback_raw >= 0,
    ]
    args = (has_el, active, credit_mode, is_add, pre_tax, prev_refund, prev_owed, prev_ref_cr, owner_cr, addback_raw)

    def settlement_law(m):
        is_eff = And(has_el == 1, active == 1)
        credit_conservation = Implies(
            is_eff,
            And(
                Implies(
                    Or(credit_mode == CREDIT_REFUNDABLE, credit_mode == CREDIT_NONREF_CARRY),
                    m["appliedToTaxCents"] + m["excessRefundableCents"] + m["carryforwardCents"] == owner_cr,
                ),
                Implies(
                    credit_mode == CREDIT_NONREF_NO_CARRY,
                    And(
                        m["appliedToTaxCents"] <= owner_cr,
                        m["excessRefundableCents"] == 0,
                        m["carryforwardCents"] == 0,
                    ),
                ),
                Implies(
                    credit_mode == CREDIT_NONE,
                    And(
                        m["appliedToTaxCents"] == 0,
                        m["excessRefundableCents"] == 0,
                        m["carryforwardCents"] == 0,
                    ),
                ),
                m["appliedToTaxCents"] >= 0,
                m["appliedToTaxCents"] <= pre_tax,
                m["excessRefundableCents"] >= 0,
                m["carryforwardCents"] >= 0,
                Implies(credit_mode == CREDIT_REFUNDABLE, m["carryforwardCents"] == 0),
                Implies(credit_mode != CREDIT_REFUNDABLE, m["excessRefundableCents"] == 0),
            ),
        )
        nonneg_tax = And(m["newTotalTaxCents"] >= 0, m["newTotalTaxCents"] == pre_tax - m["appliedToTaxCents"])
        balance_conservation = And(
            (m["newRefundCents"] - m["newAmountOwedCents"]) - (prev_refund - prev_owed)
            == m["appliedToTaxCents"] + m["excessRefundableCents"],
            m["newRefundCents"] >= 0,
            m["newAmountOwedCents"] >= 0,
            Or(m["newRefundCents"] == 0, m["newAmountOwedCents"] == 0),
        )
        inactive_zero = Implies(
            Not(is_eff),
            And(
                m["addbackCents"] == 0,
                m["appliedToTaxCents"] == 0,
                m["excessRefundableCents"] == 0,
                m["carryforwardCents"] == 0,
                m["newTotalTaxCents"] == pre_tax,
                m["newRefundCents"] == prev_refund,
                m["newAmountOwedCents"] == prev_owed,
            ),
        )
        return And(credit_conservation, nonneg_tax, balance_conservation, inactive_zero)

    prove("PTET settlement conservation, tax floor, balance, and inactive zero-effect", [*domain, Not(settlement_law(_ptet_settlement(*args)))])

    ostc_domain = [
        ostc_rep >= 0,
        Or(ostc_cred == OSTC_DISALLOWED, ostc_cred == OSTC_SIMILAR, ostc_cred == OSTC_ALLOWED),
    ]

    def ostc_law(m):
        return And(
            Implies(ostc_rep == 0, And(m["eligiblePtetPaidCents"] == 0, m["warnDisallowed"] == 0, m["warnSimilar"] == 0)),
            Implies(
                And(ostc_rep > 0, ostc_cred == OSTC_DISALLOWED),
                And(m["eligiblePtetPaidCents"] == 0, m["warnDisallowed"] == 1, m["warnSimilar"] == 0),
            ),
            Implies(
                And(ostc_rep > 0, ostc_cred == OSTC_SIMILAR),
                And(m["eligiblePtetPaidCents"] == ostc_rep, m["warnDisallowed"] == 0, m["warnSimilar"] == 1),
            ),
            Implies(
                And(ostc_rep > 0, ostc_cred == OSTC_ALLOWED),
                And(m["eligiblePtetPaidCents"] == ostc_rep, m["warnDisallowed"] == 0, m["warnSimilar"] == 0),
            ),
        )

    prove("PTET OSTC creditability gating", [*ostc_domain, Not(ostc_law(_ptet_ostc(ostc_rep, ostc_cred)))])

    expect_counterexample(
        "PTET ignores nonrefundable carryforward cap",
        [
            *domain,
            has_el == 1,
            active == 1,
            credit_mode == CREDIT_NONREF_CARRY,
            owner_cr > pre_tax,
            Not(settlement_law(_ptet_settlement(*args, mutant="no_carryforward_cap"))),
        ],
    )
    expect_counterexample(
        "PTET drops non-negative tax floor",
        [
            *domain,
            has_el == 1,
            active == 1,
            credit_mode != CREDIT_NONE,
            owner_cr > pre_tax,
            Not(settlement_law(_ptet_settlement(*args, mutant="no_tax_floor"))),
        ],
    )
    expect_counterexample(
        "PTET drops excess refundable benefit from balance",
        [
            *domain,
            has_el == 1,
            active == 1,
            credit_mode == CREDIT_REFUNDABLE,
            owner_cr > pre_tax,
            Not(settlement_law(_ptet_settlement(*args, mutant="drop_balance_benefit"))),
        ],
    )
    expect_counterexample(
        "PTET applies credit in inactive year",
        [
            *domain,
            has_el == 1,
            active == 0,
            credit_mode != CREDIT_NONE,
            owner_cr > 0,
            Not(settlement_law(_ptet_settlement(*args, mutant="ignore_inactive"))),
        ],
    )
    expect_counterexample(
        "PTET OSTC skips disallowed creditability gate",
        [*ostc_domain, ostc_rep > 0, ostc_cred == OSTC_DISALLOWED, Not(ostc_law(_ptet_ostc(ostc_rep, ostc_cred, mutant="skip_ostc_disallow")))],
    )
    prove_state_ptet_out_of_state()


def _expected_settlement(vec: dict, mutant: str | None = None) -> dict[str, int]:
    mode = vec["mode"]
    owner_cr = _line_nonneg(IntVal(vec["ownerCreditCents"]), mode)
    addback_raw = _line_nonneg(IntVal(vec["addbackRawCents"]), mode)
    fields = _ptet_settlement(
        IntVal(1 if vec["hasElections"] else 0),
        IntVal(1 if vec["activeInYear"] else 0),
        IntVal(vec["creditMode"]),
        IntVal(1 if vec["isAddback"] else 0),
        IntVal(vec["preTaxCents"]),
        IntVal(vec["prevRefundCents"]),
        IntVal(vec["prevOwedCents"]),
        IntVal(vec["prevRefundableCreditsCents"]),
        owner_cr,
        addback_raw,
        mutant=mutant,
    )
    return concrete_values(fields)


def _expected_ostc(vec: dict, mutant: str | None = None) -> dict[str, int]:
    reported = _line_nonneg(IntVal(vec["reportedCents"]), vec["mode"])
    return concrete_values(_ptet_ostc(reported, IntVal(vec["creditability"]), mutant=mutant))


def _bun(payload: dict) -> object:
    try:
        completed = subprocess.run(
            ["bun", str(Path(__file__).with_name("bun_sync_state_ptet.js"))],
            input=json.dumps(payload),
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=60,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise CheckError(3, f"State PTET Bun invocation failed: {exc}") from exc
    if completed.returncode:
        raise CheckError(3, f"State PTET Bun replay failed: {completed.stderr}")
    return json.loads(completed.stdout)


def _vectors() -> tuple[list[dict], list[dict]]:
    settlement_vectors = [
        dict(
            state=state,
            taxYear=year,
            mode=mode,
            hasElections=True,
            activeInYear=active,
            creditMode=cmode,
            isAddback=addb,
            preTaxCents=pre_tax,
            prevRefundCents=prev_ref,
            prevOwedCents=prev_owed,
            prevRefundableCreditsCents=0,
            ownerCreditCents=credit,
            addbackRawCents=addback_raw,
        )
        for state, year, active, cmode, addb, pre_tax, prev_ref, prev_owed, credit, addback_raw in (
            ("NY", 2025, True, CREDIT_REFUNDABLE, True, 200_000, 0, 150_000, 350_050, 360_050),
            ("CA", 2025, True, CREDIT_NONREF_CARRY, True, 200_000, 0, 150_000, 350_050, 360_050),
            ("HI", 2025, True, CREDIT_NONREF_NO_CARRY, True, 200_000, 0, 150_000, 350_050, 360_050),
            ("GA", 2025, True, CREDIT_NONE, False, 500_000, 0, 400_000, 150_049, 150_049),
            ("AL", 2025, True, CREDIT_REFUNDABLE, False, 100_000, 50_000, 0, 250_051, 250_051),
            ("HI", 2022, False, CREDIT_NONREF_NO_CARRY, True, 200_000, 0, 150_000, 300_050, 300_050),
            ("PA", 2025, False, CREDIT_NONE, False, 200_000, 0, 150_000, 300_050, 300_050),
        )
        for mode in ROUNDING_MODES
    ]
    ostc_vectors = [
        dict(claimingState=st, otherState="NY" if st != "NY" else "CA", mode=mode, reportedCents=rep, creditability=cred)
        for st, cred in (("PA", OSTC_ALLOWED), ("NC", OSTC_ALLOWED), ("CA", OSTC_SIMILAR), ("MI", OSTC_DISALLOWED))
        for rep in (0, 250_050)
        for mode in ROUNDING_MODES
    ]

    return settlement_vectors, ostc_vectors


def cases() -> list[dict]:
    a, b = _vectors()
    return [dict(kind="settlement", **v) for v in a] + [dict(kind="ostc", **v) for v in b]


def expected(row: dict) -> dict:
    return _expected_settlement(row) if row["kind"] == "settlement" else _expected_ostc(row)


def replay_state_ptet() -> None:
    settlement_vectors, ostc_vectors = _vectors()
    settlement_rows = [dict(vector=v, expected=_expected_settlement(v)) for v in settlement_vectors]
    ostc_rows = [dict(vector=v, expected=_expected_ostc(v)) for v in ostc_vectors]

    for mutant in ("no_carryforward_cap", "no_tax_floor", "drop_balance_benefit", "ignore_inactive"):
        if not any(_expected_settlement(v, mutant) != row["expected"] for v, row in zip(settlement_vectors, settlement_rows, strict=True)):
            raise CheckError(3, f"State PTET replay does not distinguish {mutant} mutant")
    if not any(_expected_ostc(v, "skip_ostc_disallow") != row["expected"] for v, row in zip(ostc_vectors, ostc_rows, strict=True)):
        raise CheckError(3, "State PTET OSTC replay does not distinguish skip_ostc_disallow mutant")

    checked = _bun(dict(settlementRows=settlement_rows, ostcRows=ostc_rows))
    if checked != [r["expected"] for r in settlement_rows + ostc_rows]:
        raise CheckError(3, f"State PTET incomplete replay: {checked}")
    print(f"  State PTET replay: {len(settlement_rows)} settlement + {len(ostc_rows)} OSTC cases")
    replay_state_ptet_out_of_state()
