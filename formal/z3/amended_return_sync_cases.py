"""Synthetic original, adjusted, filed and corrected return amounts for Form 1040-X."""

from __future__ import annotations

from common import ROUNDING_MODES

CREDITS = ("childTax", "education", "premium", "adoption", "claimOfRight")
RETURN = {
    "agi": 6_000_000, "deduction": 1_575_000, "qbi": 0, "schedule1a": 0, "tax": 500_049, "amt": 0, "credits": 0, "otherTax": 0,
    "withheld": 0, "estimated": 0, "earned": 0, "otherPayments": 0, "warned": False,
}


def amounts(**changes):
    return {**RETURN, **changes}


def row(original=None, corrected=None, *, year=2025, status="single", mode="cents", surviving=False, paid=0, refunded=0, reason="income", **extra):
    return {
        "year": year, "status": status, "mode": mode, "survivingSpouse": surviving, "paid": paid, "refunded": refunded, "reason": reason,
        "original": amounts(**(original or {})), "corrected": amounts(**(corrected or {})), **extra,
    }


def settlement_rows():
    held = {"withheld": 10_050, "estimated": 3_050, "earned": 2_049, "otherPayments": 1_050}
    many = {"tax": 20_049, "otherTax": 30_050, **held}
    rows = [
        row(corrected=changes, paid=paid, refunded=refunded, mode=mode)
        for mode in ROUNDING_MODES
        for changes, paid, refunded in (
            (many, 7_050, 1_049), (many, 0, 0), (many, 90_050, 10_050), (many, 33_900, 0), ({"tax": 16_199, **held}, 0, 0), ({"tax": 16_200, **held}, 0, 0),
            ({"tax": 16_198, **held}, 0, 0), ({"tax": 0, "agi": 0}, 0, 0), ({"tax": 0}, 50, 0), ({"tax": 0}, 0, 50), ({"tax": 50}, 0, 0),
        )
    ]
    return rows + [row(corrected={**dict.fromkeys(held, 0), "tax": 100, key: 50}, mode=mode) for mode in ROUNDING_MODES for key in held]


def credit_rows():
    rows = [row(), row(dict.fromkeys(CREDITS, 1), dict.fromkeys(CREDITS, 2))]
    for key in CREDITS:
        rows += [row({key: 1}), row(corrected={key: 1}), row(filed=amounts(**{key: 1})), row(filed=amounts(), corrected={key: 1})]
    return rows


def balance_rows():
    low, high = {"agi": 1_000_000}, {"agi": 9_000_000, "qbi": 20_000, "schedule1a": 10_000}
    pairs = [
        (low, high), (high, low), (low, {"agi": 1_100_000}), (low, {**low, "deduction": 900_000}), ({"agi": 1_600_000, "qbi": 30_000}, {"agi": 1_600_000}),
        ({"agi": 1_600_000, "schedule1a": 30_000}, {"agi": 1_600_000}), ({}, {"tax": 400_000, "credits": 1_000, "amt": 7}), ({"withheld": 5}, {"estimated": 5}),
        ({"earned": 5}, {"otherPayments": 5}), ({"credits": 900_000}, {"credits": 900_000, "otherTax": 3}), ({"agi": 1_575_000}, {"agi": 1_575_001}), (low, {"agi": 9_000_000}), (low, {"agi": 1_575_001}),
    ]
    return [row(*pair, year=year, mode=mode) for mode in ROUNDING_MODES for year in (2024, 2025) for pair in pairs]


def basis_rows():
    filed, adjusted = amounts(agi=5_500_000, tax=450_000), amounts(agi=5_800_000, tax=480_000)
    rows = [
        row(filed=filed), row(adjusted=adjusted), row(adjusted=adjusted, filed=filed), row(adjusted=amounts()), row(filed=amounts()),
        row({"agi": 5_000_000}, adjusted=adjusted),
    ]
    rows += [row(reason=reason) for reason in ("deductions", "credits", "payments", "other")]
    rows += [row({"warned": old}, {"warned": new}) for old in (True, False) for new in (True, False)]
    rows += [row(status=status, surviving=surviving) for status, surviving in (("mfj", True), ("mfj", False), ("mfs", False), ("hoh", False))]
    return rows + [row(corrected={"agi": agi, "tax": tax}, mode=mode) for mode in ROUNDING_MODES for agi, tax in ((11_574_999, 5), (11_575_000, 5), (0, 0), (0, 5))]


def state_entry(code="NC", *, status="calculated", tax=0, refund=0, owed=0, lines=()):
    return {
        "code": code,
        "status": status,
        "totalTaxCents": tax,
        "refundCents": refund,
        "amountOwedCents": owed,
        "lines": list(lines),
    }


def py_state(state, residency="part_year"):
    return {"state": state, "residency": residency, "stateIncomeCents": 100_000, "stateWithheldCents": 0}


def state_change_rows():
    nc_old = state_entry("NC", tax=40_000, refund=5_000, owed=0)
    nc_new = state_entry("NC", tax=52_000, refund=0, owed=7_000)
    rows = [
        row(
            {"state": "NC", "states": [nc_old]},
            {"state": "NC", "states": [nc_new]},
            mode=mode,
            **({} if sp is None else {"statePayments": sp}),
        )
        for mode in ROUNDING_MODES
        for sp in (
            None,
            {"CA": {"paidCents": 1_050, "overpaymentCents": 2_049}},
            {"NC": {"paidCents": 0, "overpaymentCents": 0}},
            {"NC": {"paidCents": 10_050, "overpaymentCents": 2_049}},
            {"NC": {"paidCents": 2_049, "overpaymentCents": 15_050}},
            {"NC": {"paidCents": 7_000, "overpaymentCents": 0}},
        )
    ]
    rows += [
        row(
            {"state": "NC", "states": [state_entry("NC", tax=20_000, refund=3_000, owed=1_000)]},
            {"state": "NC", "states": [state_entry("NC", tax=20_000, refund=3_000, owed=1_000)]},
        ),
        row(
            {"state": "NC", "states": [state_entry("NC", tax=10_000, refund=0, owed=0)]},
            {"state": "NC", "states": [state_entry("NC", tax=12_000, refund=0, owed=0)]},
        ),
        row(
            {"state": "NC", "states": [state_entry("NC", tax=10_000, refund=0, owed=0)]},
            {"state": "NC", "states": [state_entry("NC", tax=10_000, refund=500, owed=0)]},
        ),
        row(
            {"state": "NC", "states": [state_entry("NC", tax=10_000, refund=0, owed=0)]},
            {"state": "NC", "states": [state_entry("NC", tax=10_000, refund=0, owed=500)]},
        ),
        row(
            {"state": "NC", "states": [state_entry("NC", tax=10_000, refund=500, owed=0)]},
            {"state": "NC", "states": [state_entry("NC", tax=10_000, refund=0, owed=0)]},
        ),
        row(
            {"state": "NC", "states": [state_entry("NC", tax=10_000, refund=0, owed=500)]},
            {"state": "NC", "states": [state_entry("NC", tax=10_000, refund=0, owed=0)]},
        ),
        row(
            {"state": "NC", "states": [state_entry("NC", tax=10_000, refund=0, owed=0)], "partYearStates": [py_state("CA", "nonresident")]},
            {"state": "NC", "states": [state_entry("NC", tax=10_000, refund=0, owed=0)], "partYearStates": [py_state("CA", "nonresident"), py_state("NC", "part_year")]},
        ),
        row(
            {"state": "NC", "states": [state_entry("NC", tax=10_000, refund=0, owed=0)], "partYearStates": [py_state("CA", "part_year")]},
            {"state": "NC", "states": [state_entry("NC", tax=10_000, refund=0, owed=0)], "partYearStates": [py_state("CA", "part_year")]},
        ),
        row(
            {"state": "NC", "states": [state_entry("NC", tax=10_000, refund=0, owed=0)], "partYearStates": [py_state("NC", "part_year")]},
            {"state": "NC", "states": [state_entry("NC", tax=10_000, refund=0, owed=0)], "partYearStates": [py_state("NC", "nonresident")]},
        ),
        row(
            {"state": "NC", "states": [state_entry("NC", tax=10_000, lines=[{"line": "1", "label": "AGI", "amountCents": 100}])]},
            {"state": "NC", "states": [state_entry("NC", tax=10_000, lines=[{"line": "1", "label": "AGI", "amountCents": 101}])]},
        ),
        row(
            {"state": "NC", "states": [state_entry("NC", tax=0, lines=[{"line": "1", "label": "AGI", "amountCents": 100}])]},
            {"state": "NC", "states": [state_entry("NC", tax=0, lines=[{"line": "1", "label": "AGI", "amountCents": 200}])]},
        ),
        row(
            {"state": "NC", "states": [state_entry("NC", tax=100)]},
            {"state": "NC", "states": [state_entry("NC", tax=0)]},
        ),
        row(
            {"state": "NC", "states": [state_entry("NC", tax=0)]},
            {"state": "NC", "states": [state_entry("NC", tax=100)]},
        ),
        row(
            {"state": "NC", "states": [state_entry("NC", refund=100)]},
            {"state": "NC", "states": [state_entry("NC", refund=0)]},
        ),
        row(
            {"state": "NC", "states": [state_entry("NC", refund=0)]},
            {"state": "NC", "states": [state_entry("NC", refund=100)]},
        ),
        row(
            {"state": "NC", "states": [state_entry("NC", owed=100)]},
            {"state": "NC", "states": [state_entry("NC", owed=0)]},
        ),
        row(
            {"state": "NC", "states": [state_entry("NC", owed=0)]},
            {"state": "NC", "states": [state_entry("NC", owed=100)]},
        ),
        row(
            {"state": "TX", "states": [state_entry("TX", status="no_income_tax")]},
            {"state": "TX", "states": [state_entry("TX", status="no_income_tax")]},
        ),
        row(
            {"state": "TX", "states": [state_entry("TX", status="no_income_tax")]},
            {"state": "TX", "states": [state_entry("TX", status="no_income_tax")], "partYearStates": [py_state("TX", "part_year")]},
        ),
        row(
            {"state": "NC", "states": [state_entry("NC", status="coming_soon")]},
            {"state": "NC", "states": [state_entry("NC", status="calculated", tax=5_000)]},
        ),
        row(
            {"state": "NC", "states": [state_entry("NC", status="calculated", tax=5_000)]},
            {"state": "NC", "states": [state_entry("NC", status="coming_soon")]},
        ),
        row(
            {"state": "NC", "states": [state_entry("NC", status="calculated", tax=5_000, lines=[{"line": "1", "label": "AGI", "amountCents": 100}])]},
            {"state": "none", "states": []},
        ),
        row(
            {"state": "NC", "states": [state_entry("NC", status="calculated", tax=0, refund=0, owed=0)]},
            {"state": "none", "states": []},
        ),
        row(
            {"state": "NC", "states": [state_entry("NC", status="calculated", tax=0, refund=500, owed=0)]},
            {"state": "none", "states": []},
        ),
        row(
            {"state": "NC", "states": [state_entry("NC", status="calculated", tax=0, refund=0, owed=500)]},
            {"state": "none", "states": []},
        ),
        row(
            {"state": "NC", "states": [state_entry("NC", status="calculated", tax=5_000)], "partYearStates": [py_state("NC", "nonresident")]},
            {"state": "none", "states": []},
            statePayments={"NC": {"paidCents": 2_050, "overpaymentCents": 549}},
            mode="wholeDollar",
        ),
        row(
            {"state": "NC", "states": [state_entry("NC", status="calculated", tax=5_000)]},
            {"state": "none", "states": []},
            statePayments={"NC": {"paidCents": 500, "overpaymentCents": 2_000}},
            mode="cents",
        ),
        row(
            {"state": "none", "states": []},
            {"state": "NC", "states": [state_entry("NC", status="calculated", tax=5_000, owed=1_200, lines=[{"line": "1", "label": "AGI", "amountCents": 100}])]},
        ),
        row(
            {"state": "none", "states": []},
            {"state": "NC", "states": [state_entry("NC", status="calculated", tax=0, refund=0, owed=0)]},
        ),
        row(
            {"state": "none", "states": []},
            {"state": "NC", "states": [state_entry("NC", status="calculated", tax=5_000, refund=1_000)], "partYearStates": [py_state("NC", "nonresident")]},
            statePayments={"NC": {"paidCents": 1_050, "overpaymentCents": 549}},
            mode="wholeDollar",
        ),
    ]
    return rows


def amended_return_sync_cases():
    return [*settlement_rows(), *credit_rows(), *balance_rows(), *basis_rows(), *state_change_rows()]
