"""Form 1040-X as a whole: lines 1-15 in three columns, the Part I settlement and refundable credit sources."""

from __future__ import annotations

from z3 import And, BoolVal, If, IntVal, Ints, Not, Or, Sum

from amended_return_sync_cases import CREDITS, amended_return_sync_cases as cases
from common import ROUNDING_MODES, _line_nonneg, _max0, concrete_values, expect_counterexample, prove
from filed_return_lines_sync import amended_lines_z3
from form_1040x import form_1040x_balances_model

__all__ = ["cases", "expected", "proof"]
PAYMENT_LINES = ("12", "13", "14", "15")
FORM_SOURCES = {"schedule8812": "childTax", "form8863": "education", "form8962": "premium"}
OTHER_SOURCES = {"Form 8839": "adoption", "IRC 1341": "claimOfRight"}
UNSUPPORTED = ("form2439", "form4136", "form8885")
SCHEDULE_1A_YEAR = 2025


def settle(payments, paid, refunded, tax, mode, *, round_total=False):
    """Lines 16-23: tax already paid, less refunds already sent, against the corrected tax."""
    credited = _line_nonneg(Sum(payments), mode) if round_total else Sum([_line_nonneg(amount, mode) for amount in payments])
    paid, refunded = _line_nonneg(paid, mode), _line_nonneg(refunded, mode)
    available = credited + paid - refunded
    change = available - _line_nonneg(tax, mode)
    return {
        "16": paid, "17": credited + paid, "18": refunded, "19": available,
        "20": _max0(-change), "21": _max0(change), "22": _max0(change), "23": IntVal(0),
    }


def on_either_return(before, after, *, corrected_only=False):
    """A refundable credit source is disclosed when the original or the corrected return claimed it."""
    return after > 0 if corrected_only else Or(before > 0, after > 0)


def prove_settlement():
    names = ("withheld", "estimated", "earned", "other", "paid", "refunded", "tax")
    amounts = dict(zip(names, Ints(" ".join(f"ar_{name}" for name in names)), strict=True))
    payments = [amounts[name] for name in names[:4]]
    domain = [value >= 0 for value in amounts.values()]
    for mode in ROUNDING_MODES:
        s = settle(payments, amounts["paid"], amounts["refunded"], amounts["tax"], mode)
        exact = Sum(payments) + amounts["paid"] - amounts["refunded"] - amounts["tax"]
        slack = 0 if mode == "cents" else 350
        prove(f"Form 1040-X settles exactly what was paid, refunded and owed {mode}", [*domain, Not(And(
            s["20"] >= 0, s["21"] >= 0, Or(s["20"] == 0, s["21"] == 0), s["21"] == s["22"] + s["23"],
            s["21"] - s["20"] == s["19"] - _line_nonneg(amounts["tax"], mode), s["19"] == s["17"] - s["18"],
            s["21"] - s["20"] - exact <= slack, exact - s["21"] + s["20"] <= slack,
        ))])
        prove(f"money paid with the original return and later refunded cancels {mode}", [
            *domain, amounts["paid"] == amounts["refunded"], s["19"] != s["17"] - s["16"],
        ])
    total = settle(payments, amounts["paid"], amounts["refunded"], amounts["tax"], "wholeDollar", round_total=True)
    lines = settle(payments, amounts["paid"], amounts["refunded"], amounts["tax"], "wholeDollar")
    expect_counterexample("payments added before each line is rounded", [*domain, total["17"] != lines["17"]])


def prove_credit_sources():
    before, after = Ints("ar_before ar_after")
    domain = [before >= 0, after >= 0]
    prove("undoing an amendment discloses the same refundable credit sources", [
        *domain, on_either_return(before, after) != on_either_return(after, before),
    ])
    expect_counterexample("a refundable credit removed by the amendment goes undisclosed", [
        *domain, on_either_return(before, after), Not(on_either_return(before, after, corrected_only=True)),
    ])


def proof():
    prove_settlement()
    prove_credit_sources()


def filed_lines(spec, year):
    paid = {key: IntVal(spec[key]) for key in ("withheld", "estimated", "earned")}
    terms = {
        **paid, "agi": IntVal(spec["agi"]), "deduction": IntVal(spec["deduction"]), "qbi": IntVal(spec["qbi"]), "schedule1a": IntVal(spec["schedule1a"]),
        "tax": IntVal(spec["tax"] + spec["amt"]), "credits": IntVal(spec["credits"]), "other": IntVal(spec["otherTax"]),
        "payments": Sum(list(paid.values())) + spec["otherPayments"],
    }
    return concrete_values(amended_lines_z3(terms, BoolVal(year >= SCHEDULE_1A_YEAR)))


def tax_method(spec, lines, mode):
    regular = ["Tax Table" if mode == "wholeDollar" and lines["5"] < 10_000_000 else "Tax Computation Worksheet"]
    return ", ".join([*(regular if lines["5"] > 0 or spec["tax"] > 0 else []), *(["Form 6251"] if spec["amt"] > 0 else [])])


def expected(case):
    year, mode, status = case["year"], case["mode"], case["status"]
    after = case["corrected"]
    before = case["filed"] if "filed" in case and "adjusted" not in case else case.get("adjusted", case["original"])
    old, new = filed_lines(before, year), filed_lines(after, year)
    balances = form_1040x_balances_model(*[IntVal(lines[key]) for lines in (old, new) for key in ("1", "2", "4a", "4b")])
    old["5"] = concrete_values(balances)["a5"]
    rows = [{"line": key, "originalCents": old[key], "changeCents": new[key] - old[key], "correctedCents": new[key]} for key in new]
    changed = [row["line"] for row in rows if row["changeCents"]]
    disclosed = concrete_values({key: on_either_return(IntVal(before.get(key, 0)), IntVal(after.get(key, 0))) for key in CREDITS})
    other = [label for label, key in OTHER_SOURCES.items() if disclosed[key]]
    change = f"Changed lines: {', '.join(changed)}." if changed else "No net change to lines 1 through 15."
    basis = "previously adjusted return" if "adjusted" in case else "original return"
    unchanged = {"originalCount": 0, "changeCount": 0, "correctedCount": 0}
    return {
        "taxYear": year, "filingStatus": status, "qualifyingSurvivingSpouse": status == "mfj" and case["survivingSpouse"], "roundingMode": mode,
        "taxMethod": tax_method(after, new, mode),
        "refundableCredits": {
            **{form: disclosed[key] for form, key in FORM_SOURCES.items()}, **dict.fromkeys(UNSUPPORTED, False), **({"other": ", ".join(other)} if other else {}),
        },
        "dependents": {"changed": False, "children": unchanged, "other": unchanged, "moreThanFour": False, "line30": []},
        "draft": True,
        "rows": rows,
        "settlement": concrete_values(settle([IntVal(new[key]) for key in PAYMENT_LINES], IntVal(case["paid"]), IntVal(case["refunded"]), IntVal(new["11"]), mode)),
        "explanation": f"Correction category: {case['reason']}. Compared with the {basis}. {change} Provide the specific reason and supporting documents before filing.",
        "states": [],
        "warnings": concrete_values({"v": If(Or(BoolVal(before["warned"]), BoolVal(after["warned"])), IntVal(4), IntVal(3))})["v"],
    }
