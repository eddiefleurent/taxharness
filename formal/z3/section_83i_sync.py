"""Full Z3 model, proofs, and certified Bun-sync cases for src/tax/section-83i.ts."""

from __future__ import annotations

from datetime import date

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not, Or

from common import concrete_values, expect_counterexample, prove

PLANS = ("rsu", "espp", "iso", "nso", "83i")
ABSENT = IntVal(-1)
ELECTION_WINDOW_DAYS = 30
EPOCH = date(1970, 1, 1)


def _parse_iso_date(value: str | None) -> tuple[bool, int, int]:
    if not value:
        return False, 0, 0
    try:
        parsed = date.fromisoformat(value)
    except ValueError:
        return False, 0, 0
    return True, (parsed - EPOCH).days, parsed.year


def section_83i_timing_model(
    is_83i,
    is_espp_or_iso,
    fact_acq_valid,
    fact_acq_day,
    fact_acq_year,
    lot_acq_valid,
    lot_acq_day,
    lot_acq_year,
    elec_present,
    elec_valid,
    elec_day,
    incl_valid,
    incl_year,
    sold_year,
    mutant: str | None = None,
):
    acq_valid = Or(fact_acq_valid, lot_acq_valid)
    acq_day = If(fact_acq_valid, fact_acq_day, lot_acq_day)
    acq_year = If(fact_acq_valid, fact_acq_year, lot_acq_year)
    delta = elec_day - acq_day
    min_delta = delta > 0 if mutant == "strict_zero_day" else delta >= 0
    timely = And(elec_valid, acq_valid, min_delta, delta <= ELECTION_WINDOW_DAYS)
    untimely = And(elec_present, Not(timely))
    warn_gate = And(is_83i, untimely)
    if mutant == "warn_non_83i":
        warn_gate = untimely
    election_reason = If(
        Not(warn_gate),
        IntVal(0),
        If(
            Not(elec_valid),
            IntVal(1),
            If(Not(acq_valid), IntVal(2), If(elec_day < acq_day, IntVal(3), IntVal(4))),
        ),
    )
    incl_applies = Not(untimely) if mutant == "require_acq_for_inclusion" else Or(Not(acq_valid), Not(untimely))
    income_this_year = If(
        is_espp_or_iso,
        BoolVal(True),
        If(
            And(is_83i, incl_applies, incl_valid),
            incl_year == sold_year,
            Or(Not(acq_valid), acq_year == sold_year),
        ),
    )
    law = And(
        Implies(Not(is_83i), election_reason == 0),
        Implies(Not(elec_present), election_reason == 0),
        Implies(And(is_83i, elec_present, elec_valid, acq_valid, delta >= 0, delta <= ELECTION_WINDOW_DAYS), election_reason == 0),
        Implies(And(is_83i, elec_present, Not(elec_valid)), election_reason == 1),
        Implies(And(is_83i, elec_present, elec_valid, Not(acq_valid)), election_reason == 2),
        Implies(And(is_83i, elec_present, elec_valid, acq_valid, elec_day < acq_day), election_reason == 3),
        Implies(And(is_83i, elec_present, elec_valid, acq_valid, delta > ELECTION_WINDOW_DAYS), election_reason == 4),
        Implies(is_espp_or_iso, income_this_year),
        Implies(
            And(Not(is_espp_or_iso), is_83i, Not(acq_valid), incl_valid),
            income_this_year == (incl_year == sold_year),
        ),
    )
    return election_reason, income_this_year, law


def section_83i_full_model(box12_gg, box12_hh, has_83i_fact, has_other_fact, shortfalls: list, mutant: str | None = None):
    hh_active = box12_hh >= 0 if mutant == "warn_on_zero_hh" else box12_hh > 0
    if mutant == "any_fact_suppresses_gg":
        suppressed = Or(has_83i_fact, has_other_fact)
    elif mutant == "fact_ignored":
        suppressed = BoolVal(False)
    else:
        suppressed = has_83i_fact
    hh_reported = If(hh_active, box12_hh, ABSENT)
    gg_reported = If(And(box12_gg > 0, Not(suppressed)), box12_gg, ABSENT)
    reported = [If(amount > 0, amount, ABSENT) for amount in shortfalls]
    v_plans = shortfalls if mutant == "gg_plan_uses_code_v" else shortfalls[:-1]
    fields = dict(
        hhReportedCents=hh_reported,
        ggReportedCents=gg_reported,
        **{f"{plan}ShortfallCents": amount for plan, amount in zip(PLANS, reported, strict=True)},
        codeVCount=sum(If(amount > 0, IntVal(1), IntVal(0)) for amount in v_plans),
        codeGGCount=IntVal(0) if mutant == "gg_plan_uses_code_v" else If(shortfalls[-1] > 0, IntVal(1), IntVal(0)),
    )
    law = And(
        (hh_reported == ABSENT) == (box12_hh == 0),
        Implies(box12_hh > 0, hh_reported == box12_hh),
        Implies(has_83i_fact, gg_reported == ABSENT),
        Implies(And(box12_gg > 0, Not(has_83i_fact)), gg_reported == box12_gg),
        Implies(box12_gg == 0, gg_reported == ABSENT),
        And(*[(out == ABSENT) == (amount == 0) for out, amount in zip(reported, shortfalls, strict=True)]),
        (fields["codeGGCount"] == 1) == (shortfalls[-1] > 0),
        fields["codeVCount"] + fields["codeGGCount"] == sum(If(out >= 0, IntVal(1), IntVal(0)) for out in reported),
    )
    return fields, law


def prove_section_83i_sync() -> None:
    gg, hh, *shortfalls = Ints("s83_gg s83_hh s83_rsu s83_espp s83_iso s83_nso s83_i83")
    has_83i, has_other = Bool("s83_fact"), Bool("s83_other")
    dom = [And(x >= 0, x <= 100_000_000) for x in (gg, hh, *shortfalls)]
    _, law = section_83i_full_model(gg, hh, has_83i, has_other, shortfalls)
    prove("section-83i warning gates and code routing", [*dom, Not(law)])
    for mutant in ("warn_on_zero_hh", "any_fact_suppresses_gg", "fact_ignored", "gg_plan_uses_code_v"):
        _, broken = section_83i_full_model(gg, hh, has_83i, has_other, shortfalls, mutant)
        expect_counterexample(f"section-83i {mutant}", [*dom, Not(broken)])

    is_83i, is_espp_or_iso = Bool("s83_is83i"), Bool("s83_espp_iso")
    fact_v, lot_v, elec_p, elec_v, incl_v = (
        Bool("s83_fv"), Bool("s83_lv"), Bool("s83_ep"), Bool("s83_ev"), Bool("s83_iv"),
    )
    fact_d, fact_y, lot_d, lot_y, elec_d, incl_y, sold_y = Ints(
        "s83_fd s83_fy s83_ld s83_ly s83_ed s83_iy s83_sy"
    )
    tdom = [
        Not(And(is_83i, is_espp_or_iso)),
        Implies(elec_v, elec_p),
        *[And(d >= 0, d <= 30_000) for d in (fact_d, lot_d, elec_d)],
        *[And(y >= 2020, y <= 2030) for y in (fact_y, lot_y, incl_y, sold_y)],
    ]
    _, _, tlaw = section_83i_timing_model(
        is_83i, is_espp_or_iso, fact_v, fact_d, fact_y, lot_v, lot_d, lot_y, elec_p, elec_v, elec_d, incl_v, incl_y, sold_y
    )
    prove("section-83i election window and inclusion year routing", [*tdom, Not(tlaw)])
    for mutant in ("strict_zero_day", "warn_non_83i", "require_acq_for_inclusion"):
        _, _, tbroken = section_83i_timing_model(
            is_83i, is_espp_or_iso, fact_v, fact_d, fact_y, lot_v, lot_d, lot_y, elec_p, elec_v, elec_d, incl_v, incl_y, sold_y, mutant
        )
        expect_counterexample(f"section-83i timing {mutant}", [*tdom, Not(tbroken)])


def section_83i_sync_cases() -> list[dict]:
    none = [0, 0, 0, 0, 0]
    base_cases = [
        {"gg": 0, "hh": 0, "facts": [], "shortfalls": none},
        {"gg": 1, "hh": 1, "facts": [], "shortfalls": [1, 1, 1, 1, 1]},
        {"gg": 2_500_050, "hh": 7_500_025, "facts": ["rsu"], "shortfalls": [100, 0, 300, 0, 0]},
        {"gg": 2_500_050, "hh": 0, "facts": ["83i"], "shortfalls": [0, 200, 0, 400, 0]},
        {"gg": 0, "hh": 5_000, "facts": ["rsu"], "shortfalls": [0, 0, 0, 0, 123_456]},
        {"gg": 900, "hh": 0, "facts": ["rsu", "83i"], "shortfalls": [11, 22, 33, 44, 55]},
        {"gg": 0, "hh": 0, "facts": ["83i"], "shortfalls": [50, 0, 0, 0, 0]},
    ]
    timing_cases = [
        {
            "gg": 0, "hh": 0, "facts": [], "shortfalls": none,
            "election": {"plan": "83i", "factAcq": "2025-01-10", "elec": "2025-01-10"},
            "income": {"plan": "espp", "factAcq": "2024-01-10", "sold": "2025-06-01"},
        },
        {
            "gg": 0, "hh": 0, "facts": [], "shortfalls": none,
            "election": {"plan": "83i", "factAcq": "2025-01-10", "elec": "2025-02-09"},
            "income": {"plan": "iso", "factAcq": "2024-01-10", "sold": "2025-06-01"},
        },
        {
            "gg": 0, "hh": 0, "facts": [], "shortfalls": none,
            "election": {"plan": "83i", "factAcq": "2025-01-10", "elec": "2025-02-10"},
            "income": {"plan": "rsu", "factAcq": "2024-01-10", "sold": "2025-06-01"},
        },
        {
            "gg": 0, "hh": 0, "facts": [], "shortfalls": none,
            "election": {"plan": "83i", "factAcq": "2025-01-10", "elec": "2025-01-09"},
            "income": {"plan": "rsu", "factAcq": "2025-01-10", "incl": "2026-01-01", "sold": "2025-06-01"},
        },
        {
            "gg": 0, "hh": 0, "facts": [], "shortfalls": none,
            "election": {"plan": "83i", "factAcq": "2025-01-10", "elec": "not-a-date"},
            "income": {"plan": "rsu", "sold": "2025-06-01"},
        },
        {
            "gg": 0, "hh": 0, "facts": [], "shortfalls": none,
            "election": {"plan": "83i", "factAcq": "bad-date", "elec": "2025-01-20"},
            "income": {"plan": "83i", "factAcq": "2025-01-10", "elec": "2025-01-20", "incl": "2026-01-01", "sold": "2025-06-01"},
        },
        {
            "gg": 0, "hh": 0, "facts": [], "shortfalls": none,
            "election": {"plan": "83i", "factAcq": "bad-date", "lotAcq": "2025-01-10", "elec": "2025-01-20"},
            "income": {"plan": "83i", "factAcq": "2024-01-10", "elec": "2024-01-20", "incl": "2025-03-01", "sold": "2025-06-01"},
        },
        {
            "gg": 0, "hh": 0, "facts": [], "shortfalls": none,
            "election": {"plan": "rsu", "factAcq": "2025-01-10", "elec": "2025-05-01"},
            "income": {"plan": "83i", "factAcq": "2025-01-10", "elec": "2025-03-01", "incl": "2026-01-01", "sold": "2025-06-01"},
        },
        {
            "gg": 0, "hh": 0, "facts": [], "shortfalls": none,
            "income": {"plan": "83i", "factAcq": "bad-date", "elec": "2025-01-20", "incl": "2024-01-01", "sold": "2025-06-01"},
        },
        {
            "gg": 0, "hh": 0, "facts": [], "shortfalls": none,
            "income": {"plan": "83i", "factAcq": "2025-01-10", "elec": "2025-01-20", "sold": "2025-06-01"},
        },
    ]
    return [*base_cases, *timing_cases]


def section_83i_sync_expected(case: dict) -> dict:
    election = case.get("election")
    income = case.get("income")
    fact_plans = list(case["facts"])
    if election is not None:
        fact_plans.append(election["plan"])
    fields, _ = section_83i_full_model(
        IntVal(case["gg"]),
        IntVal(case["hh"]),
        BoolVal("83i" in fact_plans),
        BoolVal(any(plan != "83i" for plan in fact_plans)),
        [IntVal(amount) for amount in case["shortfalls"]],
    )
    if election is not None:
        fv, fd, fy = _parse_iso_date(election.get("factAcq"))
        lv, ld, ly = _parse_iso_date(election.get("lotAcq"))
        elec_raw = election.get("elec")
        ev, ed, _ = _parse_iso_date(elec_raw)
        reason, _, _ = section_83i_timing_model(
            BoolVal(election["plan"] == "83i"),
            BoolVal(election["plan"] in ("espp", "iso")),
            BoolVal(fv), IntVal(fd), IntVal(fy),
            BoolVal(lv), IntVal(ld), IntVal(ly),
            BoolVal(elec_raw is not None), BoolVal(ev), IntVal(ed),
            BoolVal(False), IntVal(0), IntVal(2025),
        )
        fields["electionWindowReason"] = reason
    else:
        fields["electionWindowReason"] = IntVal(0)
    if income is not None:
        fv, fd, fy = _parse_iso_date(income.get("factAcq"))
        lv, ld, ly = _parse_iso_date(income.get("lotAcq"))
        elec_raw = income.get("elec")
        ev, ed, _ = _parse_iso_date(elec_raw)
        iv, _, iy = _parse_iso_date(income.get("incl"))
        _, _, sy = _parse_iso_date(income["sold"])
        _, inc_bool, _ = section_83i_timing_model(
            BoolVal(income["plan"] == "83i"),
            BoolVal(income["plan"] in ("espp", "iso")),
            BoolVal(fv), IntVal(fd), IntVal(fy),
            BoolVal(lv), IntVal(ld), IntVal(ly),
            BoolVal(elec_raw is not None), BoolVal(ev), IntVal(ed),
            BoolVal(iv), IntVal(iy), IntVal(sy),
        )
        fields["incomeThisYear"] = If(inc_bool, IntVal(1), IntVal(0))
    else:
        fields["incomeThisYear"] = ABSENT
    return concrete_values(fields)
