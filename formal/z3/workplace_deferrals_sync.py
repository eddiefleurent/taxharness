"""IRC 402(g), 408(p) and 414(v) deferral limits, excess allocation and review warnings."""

from __future__ import annotations

from functools import reduce

from z3 import And, BoolVal, Bools, If, Implies, IntVal, Ints, Not, Or, Sum

from break_tables_sync import TABLES
from common import ROUNDING_MODES, _line_nonneg, _max0, _min2, concrete_values, expect_counterexample, prove, zmax
from workplace_deferrals_sync_cases import PRETAX_CODES, ROTH_CODES, workplace_deferrals_sync_cases as cases

__all__ = ["cases", "expected", "proof"]
OWNERS = ("primary", "spouse")
TOTALS = {
    "totalDeferralsCents": "totalDeferralsCents",
    "totalSection501c18dDeferralsCents": "section501c18dDeferralsCents",
    "totalExcessCents": "excessCents",
    "totalTaxableExcessAddBackCents": "taxableExcessAddBackCents",
    "totalSuppressedAddBackCents": "suppressedAddBackCents",
}


def age_catch_up(known, age, regular, enhanced):
    """414(v) catch-up; the 60-to-63 amount applies only in years that publish one."""
    in_enhanced_band = And(age > 59, age < 64, enhanced > 0)
    return If(And(known, age > 49), If(in_enhanced_band, enhanced, regular), IntVal(0))


def ceiling(known, age, base, regular, enhanced):
    """Limit for a known age, or the highest limit any age could reach when the age is missing."""
    return base + If(known, age_catch_up(known, age, regular, enhanced), zmax(regular, enhanced))


def excess_model(pretax, roth, code_h, plans, cap, simple_cap, *, code_h_first=True, enforce_simple=True):
    """Split the larger excess across Code H, then pre-tax, then designated Roth deferrals."""
    total = pretax + roth + code_h
    combined = _max0(total - cap)
    largest_plan = reduce(zmax, plans, IntVal(0))
    simple = _max0(largest_plan - simple_cap) if enforce_simple else IntVal(0)
    excess = zmax(combined, simple)
    from_code_h = _min2(excess - simple, code_h) if code_h_first else IntVal(0)
    from_pretax = _min2(excess - from_code_h, pretax)
    return {
        "total": total,
        "largest": largest_plan,
        "combined": combined,
        "simple": simple,
        "excess": excess,
        "codeH": from_code_h,
        "pretax": from_pretax,
        "roth": excess - from_code_h - from_pretax,
        "simpleBinds": And(simple > 0, simple >= combined),
    }


def missing_age_model(known, split, base, cap, simple_base, simple_cap, pretax):
    """Amounts above the base limits that only an unreported age could permit."""
    over_base = And(Not(known), split["total"] > base)
    over_simple = And(Not(known), split["largest"] > simple_base)
    above = Or(over_base, over_simple)
    within = And(split["total"] <= cap, split["largest"] <= simple_cap)
    possible = zmax(_max0(split["total"] - base), _max0(split["largest"] - simple_base))
    return {
        "above": above,
        "band": And(above, within),
        "possible": If(And(above, within), _min2(possible, pretax), IntVal(0)),
        "simpleOnly": If(within, And(over_simple, Not(over_base)), And(split["largest"] > simple_cap, split["total"] <= cap)),
    }


def proof():
    pretax, roth, code_h, one, two, age = Ints("wd_pretax wd_roth wd_code_h wd_plan_one wd_plan_two wd_age")
    known, uncertain = Bools("wd_known wd_uncertain")
    amounts = [pretax >= one + two, roth >= 0, code_h >= 0, one >= 0, two >= 0, age >= 0]
    for year, table in TABLES.items():
        _, base, regular, enhanced, simple_base, simple_regular, simple_enhanced = [IntVal(v * 100) for v in table[5][:7]]
        cap = ceiling(known, age, base, regular, enhanced)
        simple_cap = ceiling(known, age, simple_base, simple_regular, simple_enhanced)
        split = excess_model(pretax, roth, code_h, (one, two), cap, simple_cap)
        prove(
            f"{year} deferral excess is fully allocated within each contribution type and cures both limits",
            [
                *amounts,
                Not(And(
                    split["codeH"] + split["pretax"] + split["roth"] == split["excess"],
                    split["codeH"] >= 0, split["codeH"] <= code_h,
                    split["pretax"] >= split["simple"], split["pretax"] <= pretax,
                    split["roth"] >= 0, split["roth"] <= roth,
                    split["total"] - split["excess"] <= cap,
                    one - split["excess"] <= simple_cap, two - split["excess"] <= simple_cap,
                )),
            ],
        )
        open_split = excess_model(pretax, roth, code_h, (one, two), ceiling(BoolVal(False), age, base, regular, enhanced),
                                  ceiling(BoolVal(False), age, simple_base, simple_regular, simple_enhanced))
        prove(f"{year} missing age never produces more excess than a reported age", [*amounts, open_split["excess"] > split["excess"]])
        gap = missing_age_model(known, split, base, cap, simple_base, simple_cap, pretax)
        prove(
            f"{year} missing-age band has a potential add-back but no confirmed excess",
            [*amounts, gap["band"], Or(split["excess"] != 0, gap["possible"] < 0, And(roth + code_h == 0, gap["possible"] == 0))],
        )
        prove(
            f"{year} SIMPLE-only wording requires the combined limit to hold",
            [*amounts, gap["above"], gap["simpleOnly"], Or(split["combined"] > 0, split["largest"] <= simple_base)],
        )
        for mode in ROUNDING_MODES:
            taxed, held = addback_model(uncertain, split, gap, mode)
            prove(
                f"{year} uncertain ownership moves the {mode} wage add-back to the suppressed line",
                [*amounts, split["excess"] > 0, Not(And(
                    taxed + held == _line_nonneg(split["pretax"], mode),
                    Implies(uncertain, taxed == 0),
                    Implies(Not(uncertain), held == 0),
                ))],
            )
        no_h = excess_model(pretax, roth, code_h, (one, two), cap, simple_cap, code_h_first=False)
        expect_counterexample(f"{year} Code H excess taxed as wages", [*amounts, no_h["pretax"] > split["pretax"]])
        no_simple = excess_model(pretax, roth, code_h, (one, two), cap, simple_cap, enforce_simple=False)
        expect_counterexample(f"{year} SIMPLE plan limit ignored", [*amounts, one - no_simple["excess"] > simple_cap])
    regular, enhanced = Ints("wd_regular wd_enhanced")
    allowed = age_catch_up(known, age, regular, enhanced)
    prove(
        "catch-up starts at 50 and the enhanced amount covers only ages 60 through 63",
        [regular > 0, enhanced >= 0, Not(And(
            (allowed > 0) == And(known, age >= 50),
            Implies(And(known, age >= 50, Or(age <= 59, age >= 64, enhanced == 0)), allowed == regular),
            Implies(And(known, age >= 60, age <= 63, enhanced > 0), allowed == enhanced),
        ))],
    )


def addback_model(uncertain, split, gap, mode):
    pretax = _line_nonneg(split["pretax"], mode)
    held = _line_nonneg(gap["possible"], mode) + If(And(uncertain, split["excess"] > 0), pretax, IntVal(0))
    return If(uncertain, IntVal(0), pretax), held


def limits_for(year, age):
    """Published year limits as closed terms, with the reported or highest possible age-based ceiling."""
    figures = [IntVal(v * 100) for v in TABLES[year][5]]
    _, base, regular, enhanced, simple, simple_regular, simple_enhanced, small, small_regular, small_enhanced, threshold = figures
    known, years = BoolVal(age is not None), IntVal(age or 0)
    return {
        "known": known,
        "years": years,
        "base": base,
        "catchUp": age_catch_up(known, years, regular, enhanced),
        "highest": ceiling(BoolVal(False), years, base, regular, enhanced),
        "cap": ceiling(known, years, base, regular, enhanced),
        "simpleBase": simple,
        "simpleCap": ceiling(known, years, simple, simple_regular, simple_enhanced),
        "smallCap": small + age_catch_up(known, years, small_regular, small_enhanced),
        "threshold": threshold,
    }


def boxes(w2):
    return [(code.strip().upper(), cents) for code, cents in w2.get("box12") or []]


def total_of(entries, codes):
    return Sum([IntVal(0), *[IntVal(cents) for code, cents in entries if code in codes]])


def employer_key(w2):
    return " ".join(w2["employer"].split()).lower()


def warning(code, owner, index, cents, years, *tags):
    return {"code": code, "owner": owner, "index": index, "cents": cents, "years": years, "tags": [t for t, on in tags if on]}


def excess_warning(row, owner, index, employers, entries, v):
    year = row["year"]
    codes = {code for code, _ in entries}
    notes = (
        ("fifteenYear", bool(codes & {"E", "BB"})),
        ("allocation", v["rothIn"] > 0 and v["pretaxIn"] > 0),
        ("sepOrSimple", bool(codes & {"F", "S"}) and year >= 2023),
    )
    years = [year, year + 1]
    if v["pretax"] == 0:
        if v["codeH"] == 0:
            return warning("EXCESS_402G_ROTH_ONLY", owner, index, [v["rothIn"], v["cap"], v["roth"]], years, *notes)
        if v["roth"] == 0:
            shown = [v["total"], v["cap"], v["excess"], v["codeH"], v["codeHIn"]]
            return warning("EXCESS_402G_SECTION501C18D_ONLY", owner, index, shown, years, *notes)
        return warning("EXCESS_402G_INCLUDED_IN_WAGES", owner, index, [v["total"], v["cap"], v["excess"]], years, *notes)
    small = year >= 2024 and v["simple"] > 0 and v["largest"] <= v["smallCap"]
    simple = v["simpleBinds"]
    shown = [v["largest"], v["simpleCap"]] if simple else [v["total"], v["cap"]]
    prefix = "EXCESS_SIMPLE_IRA" if simple else "EXCESS_402G"
    scope = "CROSS_EMPLOYER" if employers > 1 else "SINGLE_EMPLOYER"
    amounts = [*shown, v["excess"], v["taxed"], *([v["smallCap"]] if small else [])]
    return warning(f"{prefix}_{scope}", owner, index, amounts, years, ("simple", simple), *notes)


def owner_expected(row, owner, age):
    year, mode = row["year"], row.get("mode") or "cents"
    recognized = (*PRETAX_CODES, *ROTH_CODES, "H")
    held = [
        (index, w2, [(code, cents) for code, cents in boxes(w2) if code in recognized and cents > 0])
        for index, w2 in enumerate(row["w2s"])
        if w2["owner"] == owner
    ]
    held = [entry for entry in held if entry[2]]
    if not held:
        return None, []
    entries = [entry for _, _, found in held for entry in found]
    plans: dict[str, list] = {}
    for _, w2, found in held:
        plans.setdefault(employer_key(w2), []).extend(found)
    limits = limits_for(year, age)
    pretax, roth, code_h = (total_of(entries, codes) for codes in (PRETAX_CODES, ROTH_CODES, ("H",)))
    split = excess_model(pretax, roth, code_h, [total_of(found, ("S",)) for found in plans.values()], limits["cap"], limits["simpleCap"])
    gap = missing_age_model(limits["known"], split, limits["base"], limits["cap"], limits["simpleBase"], limits["simpleCap"], pretax)
    doubtful = [index for index, w2, _ in held if w2.get("ownerUncertain")]
    taxed, suppressed = addback_model(BoolVal(bool(doubtful)), split, gap, mode)
    review = And(limits["known"], limits["years"] > 49, limits["threshold"] > 0, pretax > limits["base"])
    v = concrete_values({
        **split, **limits, "above": gap["above"], "band": gap["band"], "simpleOnly": gap["simpleOnly"],
        "taxed": taxed, "suppressed": suppressed, "review": review, "pretaxIn": pretax, "rothIn": roth, "codeHIn": code_h,
    })
    first = held[0][0]
    unconfirmed = bool(doubtful) and v["excess"] > 0
    warnings = []
    if v["above"]:
        simple = v["simpleOnly"]
        shown = [v["largest"], v["simpleBase"], v["simpleCap"]] if simple else [v["total"], v["base"], v["cap"]]
        shown = shown if v["band"] else [shown[0], shown[2]]
        warnings.append(warning("ELECTIVE_DEFERRAL_AGE_UNCONFIRMED", owner, first, shown, [year], ("simple", simple), ("suppressed", v["band"])))
    if unconfirmed:
        prefix = "EXCESS_SIMPLE_IRA" if v["simpleBinds"] else "EXCESS_402G"
        warnings.append(warning(f"{prefix}_OWNER_UNCONFIRMED", owner, doubtful[0], [v["pretax"]], [], ("simple", v["simpleBinds"])))
    elif v["excess"] > 0:
        warnings.append(excess_warning(row, owner, first, len(plans), entries, v))
    reviewable = [index for index, _, found in held if any(code in ("D", "E") for code, _ in found)]
    if v["review"] and reviewable:
        warnings.append(warning("MANDATORY_ROTH_CATCHUP_414V7_REVIEW", owner, reviewable[0], [v["threshold"]], [year - 1]))
    confirmed = {k: 0 if unconfirmed else v[k] for k in ("excess", "pretax", "roth", "codeH")}
    return {
        "owner": owner,
        "pretaxDeferralsCents": v["pretaxIn"],
        "rothDeferralsCents": v["rothIn"],
        "section501c18dDeferralsCents": v["codeHIn"],
        "totalDeferralsCents": v["total"],
        "baseLimitCents": v["base"],
        "catchUpLimitCents": v["catchUp"],
        "combinedLimitCents": v["cap"],
        "maxPossibleCombinedLimitCents": v["highest"],
        "simpleLimitCents": v["simpleCap"],
        "simpleExcessCents": v["simple"],
        "combinedExcessCents": v["combined"],
        "employerCount": len(plans),
        "excessCents": confirmed["excess"],
        "pretaxExcessCents": confirmed["pretax"],
        "rothExcessCents": confirmed["roth"],
        "section501c18dExcessCents": confirmed["codeH"],
        "taxableExcessAddBackCents": v["taxed"],
        "suppressedAddBackCents": v["suppressed"],
        "ageUnconfirmedSuppressed": v["band"],
        "ownerUncertainSuppressed": unconfirmed,
    }, warnings


def expected(row):
    if row["kind"] == "catchUp":
        age = row.get("age")
        allowed = age_catch_up(BoolVal(age is not None), IntVal(age or 0), IntVal(row["regular"]), IntVal(row["enhanced"]))
        return concrete_values({"cents": allowed})
    joint = row["status"] == "mfj" and not row.get("survivingSpouse")
    found = {owner: owner_expected(row, owner, row.get(f"{owner}Age")) for owner in OWNERS if owner == "primary" or joint}
    owners = {owner: result for owner, (result, _) in found.items() if result}
    recognized = (*PRETAX_CODES, *ROTH_CODES, "H")
    reported = {
        owner: Sum([IntVal(0), *[total_of(boxes(w2), recognized) for w2 in row["w2s"] if w2["owner"] == owner]]) for owner in OWNERS
    }
    totals = {name: Sum([IntVal(0), *[IntVal(result[field]) for result in owners.values()]]) for name, field in TOTALS.items()}
    return {
        "result": {**owners, **concrete_values(totals)} if owners else None,
        "reported": concrete_values(reported),
        "warnings": [entry for _, warnings in found.values() for entry in warnings],
    }
