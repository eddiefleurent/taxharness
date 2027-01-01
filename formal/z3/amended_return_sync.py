"""Form 1040-X as a whole: lines 1-15 in three columns, the Part I settlement and refundable credit sources."""

from __future__ import annotations

from z3 import And, Bools, BoolVal, If, IntVal, Ints, Not, Or, Sum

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


def settle_state(next_tax, next_refund, next_owed, paid, overpayment, mode, *, round_prior=True):
    """State amendment settlement: corrected payments plus rounded prior paid minus rounded prior overpayment."""
    prior_paid = _line_nonneg(paid, mode) if round_prior else paid
    prior_over = _line_nonneg(overpayment, mode) if round_prior else overpayment
    corrected_payments = next_tax + next_refund - next_owed
    net_payments = corrected_payments + prior_paid - prior_over
    net = net_payments - next_tax
    return {
        "correctedTaxCents": next_tax,
        "correctedPaymentsCents": corrected_payments,
        "priorPaidCents": prior_paid,
        "priorOverpaymentCents": prior_over,
        "netPaymentsCents": net_payments,
        "additionalOwedCents": _max0(-net),
        "additionalRefundCents": _max0(net),
    }


def state_missing_payment(changed, has_tax_or_refund, has_entry, *, is_added=BoolVal(False)):
    """A calculated state requires payment history iff not added, changed, has nonzero tax/refund/owed, and has no entry."""
    return And(Not(is_added), changed, has_tax_or_refund, Not(has_entry))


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


def prove_state_settlement():
    next_tax, next_refund, next_owed, paid, overpayment = Ints("st_tax st_refund st_owed st_paid st_over")
    domain = [next_tax >= 0, next_refund >= 0, next_owed >= 0, paid >= 0, overpayment >= 0]
    for mode in ROUNDING_MODES:
        s = settle_state(next_tax, next_refund, next_owed, paid, overpayment, mode)
        wd_check = [s["priorPaidCents"] % 100 == 0, s["priorOverpaymentCents"] % 100 == 0] if mode == "wholeDollar" else []
        prove(f"state amendment settlement conserves cash and rounds prior payments {mode}", [*domain, Not(And(
            s["additionalOwedCents"] >= 0,
            s["additionalRefundCents"] >= 0,
            Or(s["additionalOwedCents"] == 0, s["additionalRefundCents"] == 0),
            s["additionalRefundCents"] - s["additionalOwedCents"] == s["netPaymentsCents"] - s["correctedTaxCents"],
            s["additionalRefundCents"] - s["additionalOwedCents"] == next_refund - next_owed + s["priorPaidCents"] - s["priorOverpaymentCents"],
            *wd_check,
        ))])
    unrounded = settle_state(next_tax, next_refund, next_owed, paid, overpayment, "wholeDollar", round_prior=False)
    expect_counterexample("state settlement omitting wholeDollar rounding leaves fractional prior payment cents", [
        *domain, Not(And(unrounded["priorPaidCents"] % 100 == 0, unrounded["priorOverpaymentCents"] % 100 == 0)),
    ])
    changed, has_tax_or_refund, has_entry, is_added = Bools("st_changed st_has_tax st_has_entry st_is_added")
    gate = state_missing_payment(changed, has_tax_or_refund, has_entry, is_added=is_added)
    prove("missing state payment flag holds iff not added, changed, nonzero tax/refund/owed, and omitted entry", [
        gate != And(Not(is_added), changed, has_tax_or_refund, Not(has_entry)),
    ])
    expect_counterexample("dropping has_tax_or_refund warns on zero-tax changed state", [
        Not(is_added), changed, Not(has_tax_or_refund), Not(has_entry), And(changed, Not(has_entry)) != gate,
    ])
    expect_counterexample("dropping Not(is_added) blocks newly added state without prior payment history", [
        is_added, changed, has_tax_or_refund, Not(has_entry), And(changed, has_tax_or_refund, Not(has_entry)) != gate,
    ])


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
    prove_state_settlement()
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


def diff_state_lines(before_lines, after_lines):
    order, before_map, after_map = [], {}, {}
    for target, items in ((before_map, before_lines), (after_map, after_lines)):
        counts = {}
        for item in items:
            base = f"{item['line']}::{item['label']}"
            seen = counts.get(base, 0)
            counts[base] = seen + 1
            key = f"{base}#{seen}"
            target[key] = item
            if key not in order:
                order.append(key)
    rows = []
    for key in order:
        prev, nxt = before_map.get(key), after_map.get(key)
        orig = prev["amountCents"] if prev else 0
        corr = nxt["amountCents"] if nxt else 0
        rows.append({
            "line": (nxt or prev)["line"],
            "label": (nxt or prev)["label"],
            "originalCents": orig,
            "changeCents": corr - orig,
            "correctedCents": corr,
        })
    return rows


def residency_for(spec, code):
    for entry in spec.get("partYearStates", ()):
        if entry["state"] == code:
            return entry["residency"]
    return "full_year"


def expected_states(baseline_input, before, after, mode, state_payments):
    a_map = {s["code"]: s for s in before.get("states", ()) if s["code"] != "none"}
    c_map = {s["code"]: s for s in after.get("states", ()) if s["code"] != "none"}
    codes = list(dict.fromkeys([*a_map.keys(), *c_map.keys()]))
    states, state_warnings = [], []
    for code in codes:
        old, nxt = a_map.get(code), c_map.get(code)
        corrected_residency = residency_for(after, code)
        prior_residency = residency_for(baseline_input, code)
        old_calc = (old or {}).get("status") == "calculated"
        nxt_calc = (nxt or {}).get("status") == "calculated"
        if not old_calc and not nxt_calc:
            changed = (old or {}).get("status") != (nxt or {}).get("status") or prior_residency != corrected_residency
            states.append({
                "code": code, "residency": corrected_residency, "changed": changed,
                "taxChangeCents": None, "netChangeCents": None, "rows": [], "settlement": None, "missingPaymentHistory": False,
            })
            continue
        change_kind = "added" if not old_calc else "removed" if not nxt_calc else "modified"
        residency = prior_residency if change_kind == "removed" else corrected_residency
        old_tax = old["totalTaxCents"] if old_calc else 0
        old_refund = old["refundCents"] if old_calc else 0
        old_owed = old["amountOwedCents"] if old_calc else 0
        nxt_tax = nxt["totalTaxCents"] if nxt_calc else 0
        nxt_refund = nxt["refundCents"] if nxt_calc else 0
        nxt_owed = nxt["amountOwedCents"] if nxt_calc else 0
        rows = diff_state_lines(old.get("lines", ()) if old_calc else (), nxt.get("lines", ()) if nxt_calc else ())
        tax_change = nxt_tax - old_tax
        net_change = nxt_refund - nxt_owed - old_refund + old_owed
        has_entry = state_payments is not None and code in state_payments
        entry = state_payments[code] if has_entry else {"paidCents": 0, "overpaymentCents": 0}
        settlement = concrete_values(settle_state(
            IntVal(nxt_tax), IntVal(nxt_refund), IntVal(nxt_owed),
            IntVal(entry["paidCents"]), IntVal(entry["overpaymentCents"]), mode,
        ))
        changed = change_kind != "modified" or tax_change != 0 or net_change != 0 or prior_residency != residency or any(r["changeCents"] != 0 for r in rows)
        has_tax_or_refund = any(v != 0 for v in (old_tax, nxt_tax, old_refund, nxt_refund, old_owed, nxt_owed))
        missing = concrete_values({
            "v": state_missing_payment(BoolVal(changed), BoolVal(has_tax_or_refund), BoolVal(has_entry), is_added=BoolVal(change_kind == "added")),
        })["v"]
        if missing:
            state_warnings.append(
                f"Missing amendment.statePayments.{code}: {code} state settlement assumes $0 previously paid and $0 previously refunded. Provide amendment.statePayments.{code} = {{ paidCents, overpaymentCents }} to match the original {code} filing."
            )
        if change_kind == "added":
            state_warnings.append(
                f"State {code} was newly added on the amended return. File an original {code} state return separately from federal Form 1040-X."
            )
        if change_kind == "removed":
            state_warnings.append(
                f"State {code} was removed from the amended return. File a zeroed {code} amended return or withdrawal request separately from federal Form 1040-X if a prior {code} return was submitted."
            )
        states.append({
            "code": code, "residency": residency, "changeKind": change_kind, "changed": changed,
            "taxChangeCents": tax_change, "netChangeCents": net_change,
            "rows": rows, "settlement": settlement, "missingPaymentHistory": missing,
        })
    return states, state_warnings


def expected(case):
    year, mode, status = case["year"], case["mode"], case["status"]
    after = case["corrected"]
    baseline_input = case.get("adjusted", case["original"])
    before = case["filed"] if "filed" in case and "adjusted" not in case else baseline_input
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
    states, state_warnings = expected_states(baseline_input, before, after, mode, case.get("statePayments"))
    base_warnings = concrete_values({"v": If(Or(BoolVal(before["warned"]), BoolVal(after["warned"])), IntVal(4), IntVal(3))})["v"]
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
        "states": states,
        "warnings": base_warnings + len(state_warnings),
        "stateWarnings": state_warnings,
    }
