"""Full Z3 model, proofs, and certified Bun-sync cases for src/tax/section-83i.ts."""

from __future__ import annotations

from datetime import date

from z3 import And, Bool, BoolVal, If, Implies, Int, Ints, IntVal, Not, Or

from common import concrete_values, expect_counterexample, prove

PLANS = ("rsu", "espp", "iso", "nso", "83i")
ABSENT = IntVal(-1)
WINDOW_DAYS = 30
ELECTION_PLANS = ("rsu", "espp", "iso", "nso", "83i")
DETAIL_NONE, DETAIL_INVALID_ELECTION, DETAIL_NO_ACQUISITION, DETAIL_BEFORE, DETAIL_AFTER = range(5)
ELECTION_INTS = ("plan", "elec_day", "fact_day", "fact_year", "lot_day", "lot_year", "incl_year", "sold_year")
ELECTION_BOOLS = ("has_elec", "elec_valid", "fact_valid", "lot_valid", "incl_valid", "sold_valid")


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


def section_83i_election_model(v: dict, mutant: str | None = None):
    is_83i = v["plan"] == ELECTION_PLANS.index("83i")
    exempt = Or(v["plan"] == ELECTION_PLANS.index("espp"), v["plan"] == ELECTION_PLANS.index("iso"))
    has_acq = Or(v["fact_valid"], v["lot_valid"])
    acq_day = If(v["fact_valid"], v["fact_day"], v["lot_day"])
    acq_year = If(v["fact_valid"], v["fact_year"], v["lot_year"])
    delta = v["elec_day"] - acq_day
    lower = delta > 0 if mutant == "same_day_late" else delta >= 0
    upper = delta < WINDOW_DAYS if mutant == "day_thirty_late" else delta <= WINDOW_DAYS
    timely = And(v["elec_valid"], has_acq, lower, upper)
    untimely = And(v["has_elec"], Not(timely))
    record_applies = Or(Not(has_acq), Not(untimely))
    if mutant == "untimely_election_keeps_inclusion":
        record_applies = BoolVal(True)
    uses_inclusion = And(is_83i, record_applies, v["incl_valid"])
    by_inclusion = And(v["sold_valid"], v["incl_year"] == v["sold_year"])
    by_acquisition = Or(Not(has_acq), And(v["sold_valid"], acq_year == v["sold_year"]))
    income = Or(exempt, If(uses_inclusion, by_inclusion, by_acquisition))
    detail = If(
        Not(And(is_83i, untimely)),
        IntVal(DETAIL_NONE),
        If(
            Not(v["elec_valid"]),
            IntVal(DETAIL_INVALID_ELECTION),
            If(Not(has_acq), IntVal(DETAIL_NO_ACQUISITION), If(delta < 0, IntVal(DETAIL_BEFORE), IntVal(DETAIL_AFTER))),
        ),
    )
    fields = dict(equityIncomeThisYear=income, windowWarningDetail=detail)
    law = And(
        Implies(exempt, income),
        Implies(Or(Not(is_83i), Not(v["has_elec"])), detail == DETAIL_NONE),
        Implies(And(is_83i, v["has_elec"], Not(v["elec_valid"])), detail == DETAIL_INVALID_ELECTION),
        Implies(And(is_83i, v["elec_valid"], v["has_elec"], has_acq, delta >= 0, delta <= WINDOW_DAYS), detail == DETAIL_NONE),
        Implies(And(is_83i, v["elec_valid"], v["has_elec"], has_acq, delta > WINDOW_DAYS), detail == DETAIL_AFTER),
        Implies(And(is_83i, detail != DETAIL_NONE, has_acq, v["sold_valid"]), income == (acq_year == v["sold_year"])),
        Implies(And(is_83i, detail == DETAIL_NONE, v["incl_valid"], v["sold_valid"]), income == (v["incl_year"] == v["sold_year"])),
    )
    return fields, law


def prove_section_83i_election() -> None:
    v = {name: Int(f"s83e_{name}") for name in ELECTION_INTS} | {name: Bool(f"s83e_{name}") for name in ELECTION_BOOLS}
    dom = [v["plan"] >= 0, v["plan"] < len(ELECTION_PLANS), Implies(v["elec_valid"], v["has_elec"])]
    _, law = section_83i_election_model(v)
    prove("section-83i election window and inclusion-year routing", [*dom, Not(law)])
    for mutant in ("same_day_late", "day_thirty_late", "untimely_election_keeps_inclusion"):
        _, broken = section_83i_election_model(v, mutant)
        expect_counterexample(f"section-83i {mutant}", [*dom, Not(broken)])


def _parsed(value: str | None) -> date | None:
    try:
        return None if value is None else date.fromisoformat(value)
    except ValueError:
        return None


def section_83i_election_case(plan, election=None, fact=None, lot=None, inclusion=None, sold="2025-06-01") -> dict:
    dates = dict(election=election, factAcquired=fact, lotAcquired=lot, inclusion=inclusion, sold=sold)
    return {"plan": plan, "dates": dates}


def section_83i_election_cases() -> list[dict]:
    case = section_83i_election_case
    granted = "2021-04-01"
    return [
        case("rsu", fact=granted, inclusion="2025-02-01"),
        case("espp", fact=granted),
        case("iso", fact=granted),
        case("nso", fact="2025-01-10", lot=granted),
        case("nso", fact="not-a-date", lot=granted),
        case("83i", election=granted, fact=granted, inclusion="2025-02-01"),
        case("83i", election="2021-05-01", fact=granted, inclusion="2024-02-01"),
        case("83i", election="2021-05-01", lot=granted, inclusion="2025-02-01"),
        case("83i", election="2021-05-02", fact=granted, inclusion="2025-02-01"),
        case("83i", election="2021-03-31", fact=granted, inclusion="2025-02-01"),
        case("83i", election="not-a-date", fact=granted, inclusion="2025-02-01"),
        case("83i", election=granted, inclusion="2024-02-01"),
        case("83i", fact=granted, inclusion="2025-02-01"),
        case("83i", election=granted, fact=granted, sold="2021-09-01"),
        case("83i", election=granted, fact=granted),
        case("83i"),
        case("rsu", election="2025-01-01", fact=granted),
    ]


def section_83i_election_expected(case: dict) -> dict:
    dates = case["dates"]
    parsed = {name: _parsed(value) for name, value in dates.items()}
    day = {name: IntVal(value.toordinal() if value else 0) for name, value in parsed.items()}
    year = {name: IntVal(value.year if value else 0) for name, value in parsed.items()}
    valid = {name: BoolVal(value is not None) for name, value in parsed.items()}
    fields, _ = section_83i_election_model(
        dict(
            plan=IntVal(ELECTION_PLANS.index(case["plan"])),
            has_elec=BoolVal(dates["election"] is not None),
            elec_valid=valid["election"],
            elec_day=day["election"],
            fact_valid=valid["factAcquired"],
            fact_day=day["factAcquired"],
            fact_year=year["factAcquired"],
            lot_valid=valid["lotAcquired"],
            lot_day=day["lotAcquired"],
            lot_year=year["lotAcquired"],
            incl_valid=valid["inclusion"],
            incl_year=year["inclusion"],
            sold_valid=valid["sold"],
            sold_year=year["sold"],
        )
    )
    return concrete_values(fields)


def prove_section_83i_sync() -> None:
    prove_section_83i_election()
    gg, hh, *shortfalls = Ints("s83_gg s83_hh s83_rsu s83_espp s83_iso s83_nso s83_i83")
    has_83i, has_other = Bool("s83_fact"), Bool("s83_other")
    dom = [And(x >= 0, x <= 100_000_000) for x in (gg, hh, *shortfalls)]
    _, law = section_83i_full_model(gg, hh, has_83i, has_other, shortfalls)
    prove("section-83i warning gates and code routing", [*dom, Not(law)])
    for mutant in ("warn_on_zero_hh", "any_fact_suppresses_gg", "fact_ignored", "gg_plan_uses_code_v"):
        _, broken = section_83i_full_model(gg, hh, has_83i, has_other, shortfalls, mutant)
        expect_counterexample(f"section-83i {mutant}", [*dom, Not(broken)])


def section_83i_sync_cases() -> list[dict]:
    none = [0, 0, 0, 0, 0]
    return section_83i_election_cases() + [
        {"gg": 0, "hh": 0, "facts": [], "shortfalls": none},
        {"gg": 1, "hh": 1, "facts": [], "shortfalls": [1, 1, 1, 1, 1]},
        {"gg": 2_500_050, "hh": 7_500_025, "facts": ["rsu"], "shortfalls": [100, 0, 300, 0, 0]},
        {"gg": 2_500_050, "hh": 0, "facts": ["83i"], "shortfalls": [0, 200, 0, 400, 0]},
        {"gg": 0, "hh": 5_000, "facts": ["rsu"], "shortfalls": [0, 0, 0, 0, 123_456]},
        {"gg": 900, "hh": 0, "facts": ["rsu", "83i"], "shortfalls": [11, 22, 33, 44, 55]},
        {"gg": 0, "hh": 0, "facts": ["83i"], "shortfalls": [50, 0, 0, 0, 0]},
    ]


def section_83i_sync_expected(case: dict) -> dict:
    if "dates" in case:
        return section_83i_election_expected(case)
    fields, _ = section_83i_full_model(
        IntVal(case["gg"]),
        IntVal(case["hh"]),
        BoolVal("83i" in case["facts"]),
        BoolVal(any(plan != "83i" for plan in case["facts"])),
        [IntVal(amount) for amount in case["shortfalls"]],
    )
    return concrete_values(fields)
