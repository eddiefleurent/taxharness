"""Bounded equity review, partial-lot basis and owner-specific evidence."""

from datetime import date

from z3 import BoolVal, IntVal, Ints, Or

from capital_assets_sync_common import scalar
from common import expect_counterexample, prove
from equity_comp_reconciler import equity_basis_fix_model, equity_ordinary_model, w2_shortfall_model


def scaled(amount, part, whole):
    return (2 * amount * part + whole) / (2 * whole)


def proof():
    n, q = Ints("review_cost review_units")
    share = scaled(n, q, 6)
    prove("six-share equity basis allocation stays within cost", [n >= 0, q >= 0, q <= 6, Or(share < 0, share > n)])
    expect_counterexample("partial basis omits division by quantity", [n >= 0, q >= 0, q <= 6, scaled(n, q, 1) > n])


def cases():
    rows = []
    for plan in ("espp", "iso", "rsu", "nso", "83i"):
        for owner in ("primary", "spouse", "unknown"):
            rows.extend(dict(plan=plan, owner=owner, exclude=x) for x in (True, False))
        rows.extend(
            dict(plan=plan, **v)
            for v in [
                {"part": 2},
                {"part": 3},
                {"part": 7},
                {"noQty": True},
                {"noFmv": True},
                {"basis": 801},
                {"basis": 1000, "espp": 5},
                {"acquired": "2023-01-01"},
                {"missing": True},
                {"duplicate": True},
            ]
        )
    for start in ("2023-06-01", "2023-05-31", "2023-06-02", None):
        for acq in ("2024-06-01", "2024-05-31", "2024-06-02", None):
            rows.append(dict(plan="iso", grant=start, acquired=acq))
    rows.extend(
        dict(plan="espp", grant="2022-01-01", acquired="2023-01-01", **v) for v in [{}, {"noGrant": True}, {"noOption": True}, {"part": 3}, {"proceeds": 202}]
    )
    rows.extend(
        dict(plan="rsu", **v)
        for v in [
            {"unsold": True, "adj": 9, "code": "B", "qsbs": True},
            {"duplicate": True, "missing": True},
            {"duplicate": True, "adj": -2, "code": "B"},
            {"duplicate": True, "qsbs": True},
            {"qsbs": True},
            {"adj": 0},
            {"adj": 0, "code": "B"},
            {"adj": 5},
            {"adj": 1, "code": "BW"},
            {"adj": 4, "code": "W"},
            {"code": "B"},
            {"code": "D"},
            {"code": "W", "basis": 900},
            {"wash": 6, "basis": 900},
            {"wash": 3},
            {"add": 4},
            {"add": 0},
            {"add": 4, "basis": 801},
            {"basis": 801, "espp": 20},
            {"basis": 802},
            {"basis": 800},
            {"acquired": None},
            {"other": "2025-01-31"},
            {"other": "2025-02-01"},
            {"other": "2024-11-01"},
            {"other": "2025-01-01", "different": True},
            {"other": "2025-01-01", "otherCode": True},
            {"other": "2025-01-01", "clean": True},
            {"owner": "spouse", "exclude": True, "adj": 1},
            {"empty": True},
            {"noFacts": True},
            {"part": 6},
            {"part": 1},
            {"basis": 801, "add": 8, "adj": -8},
        ]
    )
    rows.extend(
        dict(plan="rsu", **v)
        for v in [
            {"add": 1, "basis": 800},
            {"add": 1},
            {"basis": 802, "wash": 1},
            {"basis": 801, "espp": 1, "wash": 1},
            {"basis": 810, "espp": 3},
            {"basis": 802, "code": "W"},
            {"owner": "spouse"},
            {"adj": 1, "code": "B", "basis": 803},
            {"wash": 1, "basis": 900, "espp": 1},
            {"basis": 802, "wash": 3},
            {"unscaled": True},
            {"missing": True, "exclude": True},
        ]
    )
    rows.extend(
        dict(plan="iso", grant=g, acquired=a)
        for g, a in [
            ("2023-05-31", "2024-05-31"),
            ("2023-01-01", "2024-05-31"),
            ("2023-05-31", "2024-01-01"),
            ("2023-06-01", "2024-01-01"),
            ("2023-01-01", "2024-06-01"),
        ]
    )
    rows.extend(
        [
            dict(plan="rsu", part=2, noFmv=True),
            dict(plan="rsu", adj=3, exclude=True),
            dict(plan="rsu", adj=2, owner="spouse"),
            dict(plan="iso", acquired="2024-06-01", grant="2023-06-01", sold="2025-06-02"),
        ]
    )
    return rows


def expected(c):
    plan = c["plan"]
    owner = c.get("owner", "primary")
    excluded = c.get("exclude", False) and owner == "spouse"
    acq = c.get("acquired", "2025-01-01")
    grant = c.get("grant", "2024-01-01")
    option = plan in ("iso", "espp")
    sale = date.fromisoformat(c.get("sold", "2025-06-01"))
    early = any(start and date.fromisoformat(start) >= sale.replace(year=sale.year - years) for start, years in ((grant, 2), (acq, 1)))
    qual = option and not early
    proceeds, basis = c.get("proceeds", 604), c.get("basis", 100)
    current = c.get("adj", 0) if "adj" in c and c.get("code") != "W" else -c.get("espp", 0) - c.get("add", 0)
    q = c.get("part", 6)

    def amount(n):
        return scaled(IntVal(n), q, 6)

    ordinary = equity_ordinary_model(plan, BoolVal(qual), amount(201), amount(801), IntVal(proceeds), amount(607), amount(302))
    model = equity_basis_fix_model(IntVal(proceeds), IntVal(basis), amount(201), ordinary)
    needed = scalar(model["neededAdjustmentCents"])
    income = scalar(ordinary)
    reason = next(
        (
            r
            for flag, r in [
                (c.get("missing"), "lot_not_found"),
                (c.get("unsold"), "lot_not_sold"),
                (c.get("noQty"), "missing_quantity"),
                (q > 6, "quantity_exceeds_fact"),
                (qual and (not grant or not acq), "missing_dates"),
                (qual and (c.get("noGrant") or c.get("noOption")), "missing_grant_values"),
                (c.get("noFmv"), "missing_acquisition_fmv"),
            ]
            if flag
        ),
        None,
    )
    idx = -1 if c.get("missing") else 0

    def skipped(why):
        reported = basis if idx == 0 else 0
        adj = current if idx == 0 else 0
        return [idx, "skipped", why, None, proceeds if idx == 0 else 0, reported, 201, 0, reported, adj, adj, 0, 0, False, bool(c.get("qsbs"))]

    active = not c.get("noFacts")
    fix = review = False
    if reason:
        entry = skipped(reason)
        income = 0
    else:
        other = c.get("other")
        near = other and not c.get("clean") and not c.get("different") and abs((date.fromisoformat(other) - date.fromisoformat(acq)).days) <= 30
        if c.get("add"):
            reason = "wash_sale_reported"
        elif needed != current:
            if "adj" in c and c.get("code") != "W" and (c["adj"] or c.get("code")):
                reason = "broker_adjusted"
            elif near or (needed > 0 and (c.get("wash") or c.get("code") == "W")):
                reason = "wash_sale_reported"
            else:
                fix = True
        review = bool(reason and needed - current - c.get("add", 0) and not (reason == "broker_adjusted" and "W" in c.get("code", "")))
        disposition = ("qualifying" if qual else "disqualifying") if option else "compensatory"
        entry = [
            idx,
            "fix" if fix else "skipped" if reason else "ok",
            reason,
            disposition,
            proceeds,
            basis,
            scalar(amount(201)),
            income,
            scalar(model["correctBasisCents"]),
            current,
            needed,
            scalar(model["adjustedGainCents"]),
            max(0, current - needed),
            bool(option or not acq or acq.startswith("2025")),
            bool(c.get("qsbs")),
        ]
    counted = income if active and not excluded else 0
    earned = counted if entry[-2] else 0
    ev = {"rsu": 10, "espp": 12, "iso": 14, "nso": 61, "83i": 71}[plan] if not c.get("empty") else 0
    gaps = w2_shortfall_model(*(IntVal(earned if owner == o else 0) for o in ("primary", "spouse", "unknown")), IntVal(ev), IntVal(0))
    warning = bool(active and not excluded and (fix or review))
    changed = fix and active
    code = c.get("code")
    if changed and code == "B":
        code = None
    return {
        "detail": ("broker" if reason == "broker_adjusted" else "wash" if review else "twice" if current > needed else "high") if warning else None,
        "high": needed - current if warning and fix and needed > current else None,
        "code": code,
        "adj": c.get("adj") if not changed or code == "W" else None,
        "hasIncrease": needed < 0 if changed else "espp" in c,
        "gg": not c.get("empty") and (plan != "83i" or excluded),
        "hh": not c.get("empty") and not c.get("exclude"),
        "entries": ([entry] + ([skipped("duplicate_fact")] if c.get("duplicate") else [])) if active else [],
        "total": counted,
        "delta": needed - current if active and fix else 0,
        "gap": scalar(gaps["shortfallCents"]),
        "fixed": changed,
        "allFixed": changed,
        "emptySelection": True,
        "warning": bool(active and not excluded and (fix or review)),
        "increase": max(0, -needed) if active and fix else c.get("espp", 0),
        "reduction": max(0, needed) if active and fix else 0,
    }
