"""Supplemental PTET ledger and filing-scope replay beyond the worksheet vectors."""

import state_ptet
import state_ptet_out_of_state as oos
from state_ostc_model import floor0, least, line

REFUND_CODES = {"Balance due": "Refund", "Owed": "Refund", "owed": "refund",
                "CA": {"114": "115", "121": "125"}, "AZ": {"89": "88", "87": "86"}, "MO": {"20": "21"}}


def balance_cases():
    rows = []
    for state, codes in [("CA", ["114", "121", "Owed", "Balance due"]), ("AZ", ["89", "87"]), ("MO", ["20", "owed"]),
                         ("NY", ["114", "121", "89", "87", "20", "99"])]:
        for code in codes:
            rows.append(dict(kind="balance", state=state, code=code, balance=0, insert=True, changed=True))
    for balance, changed, insert, merge in [(-10, True, False, 0), (10, False, True, 1), (3, True, True, 0)]:
        rows.append(dict(kind="balance", state="NY", code="99", balance=balance, insert=insert,
                         changed=changed, merge=merge))
    rows.append(dict(kind="balance", state="NY", code=None, balance=100, insert=True, changed=True))
    return rows


def balance_expected(r):
    result = []
    if "merge" in r:
        merge = r["merge"]
        label = "Other refundable credits (STAR adjustment & Form IT-653 PTET credit)" if merge else "STAR"
        result = [["0", "Prior refund", 5], ["71", label, 9+merge], ["76", "Total payments", 8+merge], ["76", "Other", 8]]
    if r["insert"]:
        result.append(["PTET-CR", "Credit", 2])
    if r["code"]:
        code, value = r["code"], r["balance"] if r["changed"] else -7
        if value >= 0:
            code = REFUND_CODES.get(code, REFUND_CODES.get(r["state"], {}).get(code, code))
        result.append([code, "State refund" if value >= 0 else "State amount owed", abs(value)])
    return dict(lines=result, paymentChanged=bool(r.get("merge")))


def out_cases():
    rows = [dict(kind="oos", **v) for v in oos._oos_vectors()] + [dict(kind="reconcile", **v) for v in oos._reconcile_vectors()] + balance_cases()
    for local, away, applied, lines, state in [
        (1, 1, None, [["PTET-ADD", 2]], "CA"), (0, 1, 1, [["X", 1], ["PTET-ADD", 1], ["Y", 3]], "CA"),
        (0, 1, 1, [["PTET-ADD", 1]], "none"), (1, 0, 1, [["PTET-ADD", 1]], "CA"),
        (1, 1, None, [["PTET-ADD", 1], ["PTET-OOS-ADD", 1]], "CA"), (0, 1, 1, [["PTET-ADD", 1], ["PTET-OOS-ADD", 1]], "CA"),
        (1, 1, 2, [["PTET-ADD", 1], ["X", 2]], "CA"), (1, 1, None, [], "CA"),
        (1, 1, 0, [["PTET-ADD", 2]], "CA"),
    ]:
        rows.append(dict(kind="lines", local=local, away=away, applied=applied, lines=lines, state=state))
    for state, filing, parts, mode in [
        ("CA", "mfj", None, "cents"), ("CA", "mfj", [], "cents"), ("CA", "single", None, "cents"),
        ("NY", "mfj", None, "cents"), ("TX", "mfj", None, "cents"), ("CA", "qss", None, "cents"),
        ("CA", "mfj", [1, 18, 1], "cents"), ("CA", "mfj", [0, 18, 0], "cents"),
        ("CA", "mfj", [None, 1, None], "cents"), ("CA", "mfj", [1, 1, 1], "wholeDollar"),
    ]:
        rows.append(dict(kind="sources", state=state, filing=filing, parts=parts, mode=mode))
    rows.append(dict(kind="missing"))
    return rows


def out_expected(r):
    if r["kind"] == "missing":
        return dict(owners=[], outOfStateAddbackCents=0, spouseOutOfStateAddbackCents=0, ostcOnlyStates=[])
    if r["kind"] == "balance":
        return balance_expected(r)
    if r["kind"] == "sources":
        joint, parts = r["filing"] == "mfj", r["parts"]
        eligible = ["primary", "spouse"] if joint else ["primary"]
        amounts = {}
        if parts:
            amounts = dict(OR=parts[0] or parts[1], WA=parts[2] or 0)
        paid = {k: line(v, r["mode"]) for k, v in amounts.items()}
        spouse = line(505, r["mode"])*joint if r["state"] == "CA" else 0
        total = sum(paid.values())+spouse if r["state"] == "CA" else 0
        return dict(owners=eligible, outOfStateAddbackCents=total, spouseOutOfStateAddbackCents=spouse, ostcOnlyStates=sorted(k for k, v in paid.items() if v))
    if r["kind"] != "lines":
        return oos._expected_oos(r) if r["kind"] == "oos" else oos._expected_reconcile(r)
    lines = r["lines"]
    applied = r["applied"] if r["applied"] is not None else sum(v for k, v in lines if k.startswith("PTET-"))
    local = least(applied, r["local"])
    away = least(applied-local, r["away"])
    fields = dict(ptetAddbackCents=applied, inStatePtetAddbackCents=local, outOfStatePtetAddbackCents=away)
    warning = r["state"] != "none" and away > 0
    if warning and not any(k == "PTET-OOS-ADD" for k, _ in lines):
        split = [["PTET-ADD", local]] if local else []
        split.append(["PTET-OOS-ADD", away])
        lines = [item for pair in lines for item in (split if pair == ["PTET-ADD", local+away] else [pair])]
    return dict(fields={k: v for k, v in fields.items() if v}, lines=lines, warning=warning)


def settlement_cases():
    rows = state_ptet.cases()
    for st in ("CA", "NY", "GA", "TX", "AL", "HI"):
        for has, year, residency, source in [(True, 2025, "part_year", "both"), (False, 2025, "nonresident", "income"),
                                              (True, 2022, "full_year", "both"), (True, 2025, "nonresident", "agi"),
                                              (True, 2025, "part_year", "none")]:
            rows.append(dict(kind="summary", state=st, has=has, year=year, residency=residency, source=source))
    for year in (2025, 2026):
        rows.append(dict(kind="summary", state="DC", has=False, year=year, residency="full_year", source="none"))
    for st, year, confirm, many in [("CA", None, False, False), ("TX", 2025, False, False), ("CA", 2025, True, False),
                                     ("CA", 2025, False, True), ("HI", 2022, False, False), ("none", 2025, False, False)]:
        rows.append(dict(kind="scope", state=st, year=year, confirm=confirm, many=many))
    for st in ("CA", "MI", "NC"):
        rows.append(dict(kind="warnings", state=st))
    for st, credit, tax, eligible, absorbed in [
        ("CA", 11, 10, None, None), ("CA", 12, 10, 14, 1), ("CA", 11, 10, 14, None),
        ("CA", 1, 10, 0, None), ("CA", 4, 2, 3, 0), ("CA", 5, 3, 4, 3),
        ("HI", 30, 10, 20, 3), ("MO", 11, 10, None, None),
        ("NY", 11, 10, 15, 2), ("NY", 1, 1, 1, 0), ("NY", 20, 10, 5, 0),
        ("AL", 11, 10, 10, None), ("GA", 15, 0, None, None), ("NY", 0, 20, None, None), ("NY", 1, 10, None, None),
    ]:
        for existing, star in [(False, False), (True, True), (True, False)]:
            rows.append(dict(kind="credit", state=st, credit=credit, tax=tax, eligible=eligible, absorbed=absorbed,
                             existing=existing, hasStar=star))
    rows.append(dict(kind="missing"))
    rows.append(dict(kind="excluded"))
    rows.append(dict(kind="single", state="CA", cap=2))
    for state in ("CA", "NC", "none"):
        rows.append(dict(kind="single", state=state))
    for status in ("calculated", "unsupported", "none", "empty", "noElection"):
        rows.append(dict(kind="status", status=status))
    return rows


def summary(r):
    state, source = r["state"], r["source"]
    active = state not in ("TX", "DC") and (state != "HI" or r["year"] >= 2023)
    applies = active and r["has"]
    treatment = {"GA": "exclusion", "TX": "none", "AL": "none", "DC": "none"}.get(state, "addback")
    refund = {"CA": "nonrefundable_carryforward", "HI": "nonrefundable_no_carryforward", "NY": "refundable", "AL": "refundable"}.get(state, "none")
    addback = 500 if applies and treatment == "addback" else 0
    exclusion = 300 if applies and treatment == "exclusion" else 0
    oos_treatment = "when_ostc_claimed" if state == "DC" and r["year"] >= 2026 else {"CA": "all_out_of_state", "NY": "when_ostc_creditable"}.get(state, "none")
    result = dict(state=state, hasElections=r["has"], activeInYear=active, addbackTreatment=treatment,
                  outOfStateAddbackTreatment=oos_treatment,
                  creditRefundability=refund, entityPtetPaidCents=500 if applies else 0,
                  ownerCreditCents=400 if applies else 0, inStateAddbackCents=addback, outOfStateAddbackCents=0,
                  addbackCents=addback, exclusionCents=exclusion)
    if state == "CA":
        result["carryforwardYears"] = 5
    entry = dict(state=state, residency=r["residency"])
    delta = addback-exclusion if r["residency"] != "full_year" else 0
    if source in ("both", "income"):
        entry["stateSourceIncomeCents"] = 1000+delta if delta else 1001
    if source in ("both", "agi"):
        entry["stateSourceFederalAgiCents"] = 1200+delta if delta else 1201
    received = 400 if applies and refund == "refundable" else 0
    return dict(summary=result, entry=entry, same=not delta or source == "none", local=addback, exclusion=exclusion,
                paid=500 if r["has"] else 0, received=received, scope=not r["has"] and active)


def credit_expected(r):
    st, tax, credit, previous = r["state"], r["tax"], r["credit"], r["absorbed"] or 0
    refundable = st in ("NY", "AL")
    if st == "GA":
        credit = 0
    room = tax if r["eligible"] is None else r["eligible"]
    if refundable or r["absorbed"] is not None:
        room = least(room, tax if refundable else tax+previous)
    applied = least(credit, room)
    carry = credit-applied if st in ("CA", "MO") else 0
    excess = credit-applied if refundable else 0
    released = floor0(applied-tax)
    absorbed = floor0(previous-released+(applied if refundable else 0))
    balance = applied+excess-10
    existing = r["existing"]
    fields = dict(ptetCreditAppliedCents=applied, ptetCreditRefundableCents=excess, ptetCreditCarryforwardCents=carry,
                  absorbedRefundableCreditsCents=absorbed, refundableCreditsCents=excess+released)
    result = {k: v for k, v in fields.items() if v}
    lines = []
    if r["hasStar"]:
        lines.append(["71", 5+(excess if st == "NY" else 0)])
    if existing:
        lines.append(["PTET-EXCL", int(r["credit"] > 0)])
        if r["credit"]:
            result["ptetExclusionCents"] = 1
    if st == "NY" and excess and not r["hasStar"]:
        lines.append(["71", excess])
    if credit:
        lines.append(["PTET-CR", applied+excess])
    if carry:
        lines.append(["PTET-CF", carry])
    lines.append(["owed" if balance < 0 else "refund", abs(balance)])
    return dict(**result, changed=bool(applied+excess), totalTaxCents=floor0(tax-applied), refundCents=floor0(balance), amountOwedCents=floor0(-balance),
                lines=lines, refundable=bool(credit and refundable), limit=bool(carry and st == "CA"), warningLimit=bool(carry and st == "CA"))


def settlement_expected(r):
    kind, st = r["kind"], r.get("state")
    if kind == "summary":
        return summary(r)
    if kind == "excluded":
        return 0
    if kind == "credit":
        return credit_expected(r)
    if kind == "scope":
        return st == "CA" and not r["confirm"]
    if kind == "warnings":
        return dict(eligible=0 if st == "MI" else 1, repeated=0 if st == "NC" else 1, codes=[] if st == "NC" else
                    ["STATE_OSTC_PTET_DISALLOWED" if st == "MI" else "STATE_OSTC_PTET_SIMILARITY_REVIEW"]*2)
    if kind == "missing":
        return dict(local=0, exclusion=0, received=0)
    if kind == "single":
        if "cap" in r:
            return dict(tax=3, nc=0, balance=0, carry=5)
        return dict(tax=0 if st == "none" else 5 if st == "NC" else 0, nc=5 if st == "NC" else 0,
                    balance=-3 if st == "NC" else 0, carry=2 if st == "CA" else 0)
    if kind == "status":
        return dict(same=r["status"] in ("none", "unsupported", "empty"), away=1 if r["status"] == "noElection" else 0)
    return state_ptet.expected(r)
