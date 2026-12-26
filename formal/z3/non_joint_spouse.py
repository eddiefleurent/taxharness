"""Certified review of spouse income that a non-joint return excludes: which categories count, how many, and the first row to open."""

from __future__ import annotations

from z3 import And, BoolVal, Bools, If, Implies, Int, IntVal, Not, Or, Sum

from common import concrete_values, zmax

TECH = {"section": "review-section-tech"}
CATEGORIES = (
    ("form1099Ints", "Form 1099-INT", None), ("form1099Divs", "Form 1099-DIV", None), ("form1099Necs", "Form 1099-NEC", TECH),
    ("form1099Miscs", "Form 1099-MISC", TECH), ("form1099Gs", "Form 1099-G", None), ("form1099Ks", "Form 1099-K", None),
    ("formW2Gs", "Form W-2G", None), ("ssa1099s", "SSA-1099", {"section": "review-group-ssa1099s"}), ("capitalLots", "capital lot", None),
    ("scheduleK1", "Schedule K-1", TECH), ("form1099SAs", "Form 1099-SA", TECH), ("form1099Qs", "Form 1099-Q", TECH),
    ("form1098Es", "Form 1098-E", TECH), ("form4137", "Form 4137", TECH), ("form8919", "Form 8919", TECH),
    ("scheduleF", "Schedule F", TECH), ("clergyTax", "Clergy housing allowance", TECH), ("form2106", "Form 2106", TECH),
    ("foreignEarnedIncome", "Form 2555", TECH), ("foreignAssets", "foreign asset", TECH),
)


def spouse_rows(flags, *, last=False):
    """Count the spouse's rows and find the first one; the index is -1 when there is none."""
    index = IntVal(-1)
    for position, flag in enumerate(flags) if last else reversed(list(enumerate(flags))):
        index = If(flag, IntVal(position), index)
    return Sum([IntVal(0), *(If(flag, 1, 0) for flag in flags)]), index


def spouse_schedule_c(owner_is_spouse, net_profit, spouse_profit, businesses):
    count, _ = spouse_rows(businesses)
    active = Or(And(owner_is_spouse, net_profit != 0), spouse_profit != 0, count > 0)
    return If(active, zmax(IntVal(1), count), 0)


def prove_non_joint_spouse(prove, expect_counterexample) -> None:
    flags = Bools("njRow0 njRow1 njRow2 njRow3")
    count, first = spouse_rows(flags)
    prove("non-joint spouse review opens the first excluded row and counts every one", [Not(And(
        count >= 0, count <= 4, (first == -1) == (count == 0),
        *(Implies(first == index, And(flag, *(Not(earlier) for earlier in flags[:index]))) for index, flag in enumerate(flags)),
    ))])
    expect_counterexample("non-joint spouse review that opens the last excluded row", [count > 0, spouse_rows(flags, last=True)[1] > first])
    owner, business = Bools("njOwner njBusiness")
    net, spouse = Int("njNet"), Int("njSpouse")
    schedule_c = spouse_schedule_c(owner, net, spouse, [business])
    prove("non-joint Schedule C review names one business at least, and only for spouse activity", [Not(And(
        Implies(spouse != 0, schedule_c == 1), Implies(And(owner, net != 0), schedule_c == 1), Implies(business, schedule_c == 1),
        Implies(And(Not(owner), spouse == 0, Not(business)), schedule_c == 0),
    ))])


SINGULAR_KEYS = ("scheduleF", "clergyTax", "form2106")


def _owned(rows, default="primary", key="owner"):
    return [BoolVal(row.get(key, default) == "spouse") for row in rows or []]


def _form4137_flags(form):
    if not form:
        return []
    flags = _owned(form.get("employers"))
    tips = sum(form.get(k, 0) for k in ("cashTipsReceivedCents", "tipsReportedToEmployerCents", "tipsUnder20MonthlyCents", "allocatedTipsCents"))
    if form.get("owner") == "spouse" and tips > 0:
        flags.append(BoolVal(True))
    return flags


def _form8919_flags(form):
    if not form:
        return []
    employers = form.get("employers")
    rows = employers if employers else form.get("entries")
    flags = _owned(rows)
    if form.get("owner") == "spouse" and form.get("totalWagesCents") is not None and form.get("reasonCode") is not None:
        flags.append(BoolVal(True))
    return flags


def non_joint_spouse_expected(case: dict) -> dict | None:
    given = case["input"]
    if given.get("filingStatus") == "mfj" and not given.get("qualifyingSurvivingSpouse"):
        return None
    owner = given.get("scheduleCOwner", "primary")
    rows = {key: _owned(given.get(key)) if isinstance(given.get(key), list) else [] for key, _, _ in CATEGORIES}
    rows["form1099Miscs"] = [flag for row in given.get("form1099Miscs", []) for flag in _owned([row], default=owner if row.get("subjectToSeTax") else "primary")]
    rows["ssa1099s"] = _owned(given.get("ssa1099s"), key="recipient")
    rows["scheduleK1"] = [*_owned(given.get("k1s")), *_owned(given.get("scheduleK1s"))]
    rows["form4137"] = _form4137_flags(given.get("form4137"))
    rows["form8919"] = _form8919_flags(given.get("form8919"))
    for key in SINGULAR_KEYS:
        rows[key] = [BoolVal((given.get(key) or {}).get("owner") == "spouse")]
    rows["foreignAssets"] = _owned((given.get("foreignAssets") or {}).get("assets"))
    schedule_c = spouse_schedule_c(
        BoolVal(owner == "spouse"), IntVal(given.get("scheduleCNetProfitCents", 0)), IntVal(given.get("spouseScheduleCNetProfitCents", 0)),
        _owned(given.get("scheduleCBusinesses")),
    )
    terms = {"w2": spouse_rows(_owned(given.get("w2s")))[1], "scheduleC": schedule_c}
    for key, flags in rows.items():
        terms[f"{key}Count"], terms[f"{key}Index"] = spouse_rows(flags)
    v = concrete_values(terms)
    found = []
    if case["excludedW2Count"] > 0:
        found.append(("W-2", case["excludedW2Count"], {"group": "w2s", "index": v["w2"], "field": "owner"} if v["w2"] >= 0 else TECH, False))
    if v["scheduleC"] > 0:
        found.append(("Schedule C", v["scheduleC"], TECH, False))
    for key, label, section in CATEGORIES:
        if v[f"{key}Count"] > 0:
            found.append((label, v[f"{key}Count"], section or {"group": key, "index": v[f"{key}Index"], "field": "owner"}, key in SINGULAR_KEYS))
    if not found:
        return None
    excluded = [item for item in found if not item[3]]
    included = [item for item in found if item[3]]
    clauses = []
    if excluded:
        clauses.append(f"Excluded spouse income on this non-joint return: {', '.join(f'{label} ({count})' for label, count, _, _ in excluded)}.")
    if included:
        clauses.append(
            f"Spouse-tagged records still included on this non-joint return: {', '.join(f'{label} ({count})' for label, count, _, _ in included)}."
        )
    return {
        "code": "SPOUSE_INCOME_ON_NON_JOINT_RETURN",
        "message": f"{' '.join(clauses)} Check the owners or recipients in Review & Fix. "
                   "Community property allocation requires separate review.",
        "target": found[0][2],
    }
