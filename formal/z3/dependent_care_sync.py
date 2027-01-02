"""Form 2441 rows that start from each dependent's facts: who qualifies, what stays unconfirmed and which notices appear."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Int, Ints, IntVal, Not, Or, Sum

from common import concrete_values, expect_counterexample, prove
from form_2441 import FORM_2441_OUTPUT_KEYS, form_2441_cfg, form_2441_model

AGE_LIMIT = 13
MODES = ("cents", "wholeDollar")
PERSON = {"box1": 0, "se": 0, "halfSe": 0, "pension": 0, "excluded": 0, "months": 0}
NOTICES = ("ageUnconfirmed", "noQualifyingPersons", "separateFilerIneligible", "overlappingMonths", "taxableBenefits")


def qualifying_child_or_dependent(disabled, age_known, age, *, limit=AGE_LIMIT):
    """IRC 21(b)(1): a dependent under 13, or one who cannot care for themselves at any age."""
    return Or(disabled, And(age_known, age < limit))


def age_unconfirmed(disabled, age_known):
    return And(Not(disabled), Not(age_known))


def qualifying_count(people, spouse_incapable, joint):
    qualifying = [*(qualifying_child_or_dependent(*person) for person in people), And(joint, spouse_incapable)]
    return Sum([IntVal(0), *(If(flag, IntVal(1), IntVal(0)) for flag in qualifying)])


def _person_terms(dependent: dict, year: int):
    birth_year = dependent.get("birthYear")
    age = dependent.get("age", None if birth_year is None else year - birth_year)
    disabled = dependent.get("isDisabled", False) or dependent.get("eicDisabled", False)
    return BoolVal(disabled), BoolVal(age is not None), IntVal(age if age is not None else 0)


def expected(case: dict) -> dict:
    people = [_person_terms(dependent, case["year"]) for dependent in case["dependents"]]
    joint = case["status"] == "mfj" and not case["survivingSpouse"]
    entered = case["entered"]
    persons = qualifying_count(people, BoolVal(case["spouseIncapable"]), BoolVal(joint)) if entered is None else IntVal(entered)
    unconfirmed = BoolVal(entered is None and bool(people)) if not people or entered is not None else Or(*(age_unconfirmed(d, k) for d, k, _ in people))
    cfg = form_2441_cfg(case["year"], case["status"])
    primary, spouse = case["primary"], case["spouse"]
    benefits = [max(0, box10 - (taxed or 0)) for box10, taxed in case["box10"]]
    model = form_2441_model(
        IntVal(case["expenses"]), IntVal(case["benefits"]), IntVal(sum(benefits)), persons, BoolVal(case["mfsException"]),
        IntVal(primary["box1"]), IntVal(primary["se"] + primary["pension"]), IntVal(primary["halfSe"]), IntVal(primary["months"]),
        IntVal(spouse["box1"]), IntVal(spouse["se"] + spouse["pension"]), IntVal(spouse["halfSe"]), IntVal(spouse["months"]),
        IntVal(case["agi"]), IntVal(case["taxLimit"]), joint, cfg["exclLimit"], cfg["maxRate"], cfg["mfsNeedsEx"], cfg["stages"], case["mode"],
        p_feie=IntVal(primary["excluded"]), s_feie=IntVal(spouse["excluded"]), unmarried_excl_limit=cfg["singleExclLimit"],
    )
    claimed = Or(model["qualifyingExpensesCents"] > 0, model["employerDependentCareBenefitsCents"] > 0)
    months = primary["months"] + (spouse["months"] if joint else 0)
    out = concrete_values({
        **{key: model[key] for key in FORM_2441_OUTPUT_KEYS},
        "claimed": claimed,
        "ageUnconfirmed": And(claimed, unconfirmed),
        "noQualifyingPersons": And(claimed, persons == 0),
        "separateFilerIneligible": And(claimed, model["mfsIneligible"], model["qualifyingExpensesCents"] > 0),
        "overlappingMonths": And(claimed, IntVal(months) > 12, persons > 0),
        "taxableBenefits": And(claimed, model["taxableEmployerBenefitsCents"] > 0),
    })
    notices = {key: out[key] for key in NOTICES}
    return {"result": {key: out[key] for key in FORM_2441_OUTPUT_KEYS} if out["claimed"] else None, "notices": notices}


def _row(**fields) -> dict:
    people = {owner: {**PERSON, **fields.pop(owner, {})} for owner in ("primary", "spouse")}
    base = {
        "year": 2025, "status": "single", "mode": "cents", "survivingSpouse": False, "dependents": [], "entered": None,
        "spouseIncapable": False, "expenses": 400_000, "benefits": 0, "box10": [], "mfsException": False, "agi": 5_000_000, "taxLimit": 500_000,
    }
    return {**base, **fields, **people}


def _dependent_rows() -> list[dict]:
    wages = {"primary": {"box1": 5_000_000}}
    single = [
        {}, {"age": 0}, {"age": 12}, {"age": 13}, {"age": 14, "isDisabled": False}, {"age": 13, "isDisabled": True},
        {"isDisabled": True}, {"age": 25, "eicDisabled": True}, {"eicDisabled": True}, {"eicDisabled": False},
        {"birthYear": 2013}, {"birthYear": 2012}, {"birthYear": 2015, "age": 13}, {"birthYear": 2012, "age": 12},
    ]
    groups = [[person] for person in single] + [[single[2], single[3], single[6], single[7], single[10], single[0]], [single[2], single[2]], [single[0], single[2]], []]
    rows = [_row(dependents=group, **wages) for group in groups]
    rows += [_row(year=2026, dependents=[{"birthYear": year}], **wages) for year in (2013, 2014)]
    rows += [_row(dependents=group, entered=count, **wages) for group in ([single[0]], [single[2]], []) for count in (0, 1, 2)]
    joint = {"status": "mfj", "primary": {"box1": 5_000_000}, "spouse": {"box1": 500_000}}
    for incapable in (False, True):
        rows += [
            _row(**joint, spouseIncapable=incapable),
            _row(**joint, spouseIncapable=incapable, dependents=[single[2]]),
            _row(**joint, spouseIncapable=incapable, survivingSpouse=True, dependents=[single[2]]),
            _row(**wages, spouseIncapable=incapable),
        ]
    return rows


def _notice_rows(mode: str) -> list[dict]:
    earner = {"box1": 5_000_000}
    rows = [
        _row(mode=mode, status="mfs", expenses=amount, benefits=benefit, entered=1, mfsException=exception, primary=earner)
        for amount in (0, 1, 49, 50, 100_000) for benefit in (0, 100) for exception in (False, True)
    ]
    rows += [
        _row(mode=mode, expenses=200_000, box10=box10, entered=persons, primary=earner)
        for box10 in ([], [(1, 0)], [(0, 1)], [(100_000, 0)], [(100_000, 40_000), (30_000, 50_000)], [(100_000, None)], [(200_001, 0)], [(200_100, 0)])
        for persons in (0, 1, 2)
    ]
    rows += [
        _row(mode=mode, status="mfj", entered=persons, expenses=600_000, primary={"months": p, "box1": pw}, spouse={"months": s, "box1": sw})
        for persons in (0, 1, 2) for p, s in ((6, 6), (7, 6), (8, 5), (12, 12), (12, 0)) for pw, sw in ((0, 0), (0, 500_000), (190_000, 0))
    ]
    rows += [_row(mode=mode, entered=persons, primary={"months": 3}, taxLimit=0, benefits=100_000, expenses=100_000) for persons in (0, 1)]
    rows += [_row(mode=mode, entered=1, primary=earner, taxLimit=limit) for limit in (-50, 0, 1, 80_000)]
    rows += [
        _row(mode=mode, entered=1, status=status, primary=facts, spouse=facts)
        for status in ("single", "mfj")
        for facts in ({"halfSe": 100}, {"se": 30_000, "halfSe": 2_119}, {"pension": 40_000}, {"box1": 90_000, "excluded": 60_000}, {"excluded": 1})
    ]
    return rows


def _rate_rows() -> list[dict]:
    edges = {2025: (1_500_000, 1_700_000, 4_300_000), 2026: (1_500_000, 1_700_000, 4_500_000, 7_500_000, 7_700_000, 15_000_000, 15_400_000)}
    return [
        _row(year=year, status=status, entered=1, agi=edge + step, primary={"box1": 5_000_000}, spouse={"box1": 5_000_000})
        for year, points in edges.items() for status in ("single", "mfj") for edge in points for step in (0, 1)
    ]


def cases() -> list[dict]:
    return [*_dependent_rows(), *(row for mode in MODES for row in _notice_rows(mode)), *_rate_rows()]


def proof() -> None:
    d1, k1, d2, k2, incapable, joint = (Bool(f"care_{name}") for name in ("d1", "k1", "d2", "k2", "incapable", "joint"))
    a1, a2 = Ints("care_a1 care_a2")
    people = [(d1, k1, a1), (d2, k2, a2)]
    count = qualifying_count(people, incapable, joint)
    ages = [a1 >= 0, a2 >= 0]
    prove("dependent care count is bounded by the household and ignores an unmarried filer's spouse", [*ages, Not(And(
        count >= 0, count <= 2 + If(And(joint, incapable), 1, 0),
        *(Not(And(qualifying_child_or_dependent(*person), age_unconfirmed(person[0], person[1]))) for person in people),
        *(Or(qualifying_child_or_dependent(d, k, a), age_unconfirmed(d, k), a >= AGE_LIMIT) for d, k, a in people),
    ))])
    age = Int("care_age")
    expect_counterexample("dependent care counts a child who has turned 13", [
        age >= 0, qualifying_child_or_dependent(BoolVal(False), BoolVal(True), age, limit=AGE_LIMIT + 1), age >= AGE_LIMIT,
    ])
    expect_counterexample("dependent care counts a spouse on a separate or single return", [
        Not(joint), qualifying_count(people, incapable, BoolVal(True)) != count,
    ])
