"""Decision kernels for apportionment credit callbacks, warnings and NC lines."""

from z3 import And, BoolVal, Bools, If, Implies, Ints, IntVal, Not, Or

from common import concrete_values, expect_counterexample, prove, z3_abs, z3_line, zmax
from state_apportionment_summary_amounts import MISSING, optional

SURTAX = "IA_LOCAL_SURTAX_NOT_INCLUDED"
W2_MISMATCH = "STATE_W2_STATE_MISMATCH"
OSTC_ESTIMATE = "STATE_OTHER_STATE_TAX_CREDIT_ESTIMATE"
NC_PAYMENT_LINES = frozenset(("18", "20", "27", "28", "29", "30", "31", "32", "33", "34"))
CONDITIONAL_STATES = frozenset(("IA", "CO"))
CLAIMED_STATES = frozenset(("DC",))


def _ptet_item(credit, amount, fallback=0, require_paid=BoolVal(True)):
    return And(credit > 0, Or(Not(require_paid), If(amount == MISSING, fallback > 0, amount > 0)))


def _ptet_confirm(nonresident, conditional, resident, claims, addback, mutant=None):
    return And(conditional, resident, claims, addback > 0, Or(Not(nonresident), mutant == "admits_nonresident"))


def _callback(credit, callback):
    return And(credit > 0, callback)


def _post_active(nonresident, credit, callback):
    return And(Not(nonresident), _callback(credit, callback))


def _adjust_local(local, override, delta, statutory, mutant=None):
    changed = delta >= 0 if mutant == "includes_zero" else delta > 0
    reduction = If(And(local != MISSING, changed), optional(override, zmax(IntVal(0), local - delta)), local)
    return reduction if statutory else optional(override, reduction)


def _keep_warning(ia, full, eligible, is_surtax, base, mismatch, excluded):
    return And(
        Or(Not(is_surtax), Not(ia), eligible > 0),
        Or(Not(base), And(Not(mismatch), Not(excluded), Or(Not(is_surtax), Not(ia), full))),
    )


def _append_ostc_estimate(credit, has_estimate):
    return And(credit > 0, Not(has_estimate))


def _nc(balance, credit):
    return dict(refund=balance >= 0, amount=z3_abs(balance), credit=credit > 0)


def prove_presentation():
    nonresident, conditional, resident, callback = Bools("summary_nonresident summary_conditional summary_resident summary_callback")
    tax, ptet, addback, local, delta, override = Ints("summary_tax summary_ptet summary_addback summary_local summary_delta summary_override")
    claimed = _ptet_item(tax, ptet)
    confirm = _ptet_confirm(nonresident, conditional, resident, claimed, addback)
    prove("apportionment PTET confirmation requires residency, credit, paid PTET and positive addback", [
        Or(nonresident, Not(conditional), Not(resident), tax <= 0, ptet <= 0, addback <= 0), confirm,
    ])
    expect_counterexample("apportionment PTET mutant admits nonresidents", [
        _ptet_confirm(nonresident, conditional, resident, claimed, addback, "admits_nonresident") != confirm,
    ])
    prove("apportionment PTET defaults and undefined both fail the positive-paid check", [
        _ptet_item(tax, ptet) != _ptet_item(tax, ptet, MISSING),
    ])
    prove("apportionment credit callbacks cannot run without positive credit and the supplied callback", [
        Or(tax <= 0, Not(callback)), Or(_callback(tax, callback), _post_active(nonresident, tax, callback)),
    ])
    for statutory in (False, True):
        after = _adjust_local(local, override, delta, statutory)
        prove(f"apportionment local tax reduction clamps to the available tax (statutory={statutory})", [
            local >= 0, override == MISSING,
            Not(And(after >= 0, after <= local, Implies(delta <= 0, after == local), Implies(delta >= local, after == 0))),
        ])
    expect_counterexample("apportionment local tax mutant clamps signed values without an adjustment", [
        local < 0, local >= -(2**53 - 1), delta == 0, override == MISSING,
        _adjust_local(local, override, delta, False, "includes_zero") != _adjust_local(local, override, delta, False),
    ])
    ia, full, base, mismatch, excluded, has_estimate = Bools(
        "summary_ia summary_full summary_base summary_mismatch summary_excluded summary_has_estimate"
    )
    keep_surtax = _keep_warning(ia, full, tax, BoolVal(True), base, mismatch, excluded)
    prove("apportionment Iowa surtax warnings respect residency and post-credit eligibility", [
        ia, Or(tax <= 0, And(base, Not(full))), keep_surtax,
    ])
    prove("apportionment OSTC estimate warning is suppressed when already present", [
        Or(tax <= 0, has_estimate), _append_ostc_estimate(tax, has_estimate),
    ])
    expect_counterexample("apportionment OSTC estimate mutant duplicates an existing estimate warning", [
        tax > 0, has_estimate, BoolVal(True) != _append_ostc_estimate(tax, has_estimate),
    ])
    nc = _nc(local, tax)
    prove("apportionment NC prints nonnegative balances and treats zero as overpayment", [
        Not(And(nc["amount"] >= 0, Implies(local == 0, nc["refund"]), Implies(tax <= 0, Not(nc["credit"])))),
    ])


def ptet_expected(v):
    items = v.get("credits", [])
    claimed_only = v["state"] in CLAIMED_STATES and v.get("taxYear", 2025) >= 2026
    require_paid = BoolVal(not claimed_only)
    codes = list(dict.fromkeys(item["otherState"] for item in items))
    claimed = {
        code: Or(*(_ptet_item(IntVal(item["creditCents"]), IntVal(item.get("entityLevelPtetPaidCents", MISSING)), require_paid=require_paid)
                   for item in items if item["otherState"] == code))
        for code in codes
    }
    addback = sum((If(And(claimed.get(code, BoolVal(False)), code != v["state"]),
                      z3_line(IntVal(amount), v["mode"]), 0) for code, amount in v["elections"].items()), IntVal(0))
    confirm = _ptet_confirm(
        BoolVal(v["residency"] == "nonresident"), BoolVal(v["state"] in CONDITIONAL_STATES or claimed_only), BoolVal(v["inputResident"]),
        Or(*claimed.values()), addback,
    )
    slots = []
    earlier = {}
    for item in items:
        code = item["otherState"]
        qualifies = _ptet_item(IntVal(item["creditCents"]), IntVal(item.get("entityLevelPtetPaidCents", MISSING)), require_paid=require_paid)
        slots.append(And(qualifies, Not(earlier.get(code, BoolVal(False)))))
        earlier[code] = Or(earlier.get(code, BoolVal(False)), qualifies)
    fields = concrete_values({"confirm": confirm, **{str(i): slot for i, slot in enumerate(slots)}})
    return [[v["state"], [item["otherState"] for i, item in enumerate(items) if fields[str(i)]]]] if fields["confirm"] else []


def post_expected(v):
    before, original_stat = v["state"], v.get("statutory")
    callback = v.get("adjusted")
    after = callback or {}
    active = _post_active(BoolVal(v["residency"] == "nonresident"), IntVal(v["credit"]), BoolVal(callback is not None))
    override, delta = IntVal(after.get("localTaxCents", MISSING)), IntVal(after.get("deltaCents", 0))
    fields = concrete_values(dict(
        active=active, delta=If(active, delta, 0),
        adjustedLines=And(active, "lines" in after),
        statutoryLines=And(active, "statutoryLines" in after),
        local=If(active, _adjust_local(IntVal(before.get("localTaxCents", MISSING)), override, delta, False), before.get("localTaxCents", MISSING)),
        statLocal=If(active, _adjust_local(IntVal((original_stat or {}).get("localTaxCents", MISSING)), override, delta, True),
                     (original_stat or {}).get("localTaxCents", MISSING)),
        override=If(active, override, MISSING),
    ))
    state = dict(before)
    statutory = dict(original_stat) if original_stat is not None else None
    if fields["adjustedLines"]:
        state["lines"] = after["lines"]
    if fields["local"] != MISSING:
        state["localTaxCents"] = fields["local"]
    if statutory is not None:
        if fields["statutoryLines"]:
            statutory["lines"] = after["statutoryLines"]
        if fields["statLocal"] != MISSING:
            statutory["localTaxCents"] = fields["statLocal"]
    result = dict(deltaCents=fields["delta"], state=state)
    if statutory is not None:
        result["statutory"] = statutory
    if fields["override"] != MISSING:
        result["localTaxCents"] = fields["override"]
    call = dict(year=2025, residency=v["residency"], state=before, statutory=original_stat is not None,
                otherStateTaxCreditCents=v["credit"], ostcEligibleTaxCents=v["eligible"], wholeDollar=v["mode"] == "wholeDollar")
    if original_stat is not None:
        call["statutoryInput"] = original_stat
    return dict(result=result, calls=[call] if fields["active"] else [])


def custom_expected(v):
    values = concrete_values(dict(
        active=_callback(IntVal(v["credit"]), BoolVal(v["formatter"])),
        local=IntVal(v.get("localTax", MISSING)),
    ))
    if not values["active"]:
        return dict(calls=[])
    call = dict(residency=v["residency"], formName=v["formName"], baseLines=v["lines"], creditCents=v["credit"],
                creditStatesLabel=", ".join(item["otherState"] for item in v["credits"]), hasLocalTax=values["local"] != MISSING)
    if values["local"] != MISSING:
        call["localTaxCents"] = values["local"]
    return dict(presentation=v["result"], calls=[call])


def warnings_expected(v):
    state = v["entry"]["state"]
    items = [(w, True) for w in v["state"]["warnings"]] + [
        (w, False) for w in v.get("statutory", []) + v.get("ptet", [])]
    eligible = IntVal(v["eligible"])
    picks = {
        str(i): _keep_warning(BoolVal(state == "IA"), BoolVal(v["entry"]["residency"] == "full_year"), eligible,
                              BoolVal(w["code"] == SURTAX), BoolVal(base), BoolVal(w["code"] == W2_MISMATCH),
                              BoolVal(w["code"] in v.get("excluded", [])))
        for i, (w, base) in enumerate(items)
    }
    has_estimate = Or(*(And(picks[str(i)], BoolVal(w["code"] == OSTC_ESTIMATE)) for i, (w, _) in enumerate(items)))
    values = concrete_values(dict(
        **picks, withholding=And(v["state"]["status"] == "no_income_tax", IntVal(v["withholding"]) > 0),
        credit=_append_ostc_estimate(IntVal(v["credit"]), has_estimate),
        reverse=Or(*(BoolVal(item.get("reverseCredit", False)) for item in v["credits"])),
    ))
    warnings = [warning for i, (warning, _) in enumerate(items) if values[str(i)]]
    if values["withholding"]:
        warnings.append(dict(code="STATE_WITHHOLDING_NO_INCOME_TAX",
                             message=f"Verify {state} W-2 Box 17 withholding and confirm how to recover it."))
    if values["credit"]:
        sources = ", ".join(item["otherState"] for item in v["credits"])
        message = (f"Estimated {state} reverse credit for income tax paid to {sources}. Verify nonresident reverse-credit forms before filing."
                   if values["reverse"] else
                   f"Estimated {state} credit for income tax paid to {sources}. Verify resident-credit forms and state reciprocity rules before filing.")
        warnings.append(dict(code="STATE_OTHER_STATE_TAX_CREDIT_ESTIMATE", message=message))
    return warnings


def nc_expected(v):
    row = v["row"]
    statutory = row.get("statutory")
    candidates = statutory["lines"] if statutory is not None else row["state"]["lines"]
    values = concrete_values(dict(
        **_nc(IntVal(v["balance"]), IntVal(v["credit"])),
        **{str(i): BoolVal(statutory is not None or item["line"] not in NC_PAYMENT_LINES) for i, item in enumerate(candidates)},
        tax=IntVal(v["tax"]), payments=IntVal(row["totalPaymentsCents"]), creditAmount=IntVal(v["credit"]),
    ))
    lines = [item for i, item in enumerate(candidates) if values[str(i)]]
    if values["credit"]:
        label = ", ".join(item["otherState"] for item in v["credits"])
        lines += [
            dict(line="16", label=f"Credit for income tax paid to other state ({label})", amountCents=values["creditAmount"]),
            dict(line="17", label="Net NC income tax after credits", amountCents=values["tax"]),
        ]
    lines.append(dict(line="20", label="NC withholding & estimated payments", amountCents=values["payments"]))
    line, label = ("28", "NC overpayment before optional fund contributions") if values["refund"] else ("27", "NC amount owed")
    return [*lines, dict(line=line, label=label, amountCents=values["amount"])]
