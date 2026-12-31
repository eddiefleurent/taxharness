"""Standard deduction: IRC 63(c)(2) basic amount, 63(c)(5) dependent limit and 63(f) aged or blind amounts."""

from __future__ import annotations

from itertools import product

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not, Or

from common import ROUNDING_MODES, _line_signed, concrete_values, expect_counterexample, prove

__all__ = ["cases", "expected", "proof"]
YEARS = (2022, 2023, 2024, 2025, 2026)
UNMARRIED = ("single", "hoh")
# Published dollars: single or separate basic amount, head of household, married box, unmarried box, dependent floor, earned income add-on.
PUBLISHED = {
    2022: (12_950, 19_400, 1_400, 1_750, 1_150, 400),
    2023: (13_850, 20_800, 1_500, 1_850, 1_250, 400),
    2024: (14_600, 21_900, 1_550, 1_950, 1_300, 450),
    2025: (15_750, 23_625, 1_600, 2_000, 1_350, 450),
    2026: (16_100, 24_150, 1_650, 2_050, 1_350, 450),
}


def published(year, status):
    """Basic amount, box amount, dependent floor and add-on in cents."""
    single, head, married_box, unmarried_box, floor, addon = (dollars * 100 for dollars in PUBLISHED[year])
    basic = {"single": single, "mfs": single, "mfj": 2 * single, "hoh": head}[status]
    return basic, unmarried_box if status in UNMARRIED else married_box, floor, addon


def dependent_amount(basic, floor, addon, earned):
    """IRC 63(c)(5): earned income plus the add-on, held between the floor and the basic amount."""
    supported = earned + addon
    return If(supported <= floor, floor, If(supported >= basic, basic, supported))


def deduction(basic, box, floor, addon, earned, limited, boxes, *, limit_boxes=False):
    additional = box * boxes
    if limit_boxes:
        return If(limited, dependent_amount(basic + additional, floor, addon, earned), basic + additional)
    return additional + If(limited, dependent_amount(basic, floor, addon, earned), basic)


def proof():
    earned, more, boxes = Ints("sd_earned sd_more sd_boxes")
    limited = Bool("sd_limited")
    for year, status in product(YEARS, ("single", "mfj", "hoh", "mfs")):
        basic, box, floor, addon = published(year, status)
        law = [earned >= 0, more >= 0, 0 <= boxes, boxes <= 4]
        amount = deduction(basic, box, floor, addon, earned, limited, boxes)
        raised = deduction(basic, box, floor, addon, earned + more, limited, boxes)
        alone = amount - box * boxes
        label = f"{year} {status}"
        prove(f"a dependent's basic amount stays between the floor and the full amount {label}", [*law, Not(And(
            alone >= floor, alone <= basic, Implies(Not(limited), alone == basic), Implies(earned + addon >= basic, alone == basic),
        ))])
        prove(f"each more dollar of earned income adds at most one dollar of deduction {label}", [*law, Not(And(
            raised >= amount, raised - amount <= more,
            Implies(And(limited, earned + addon >= floor, earned + more + addon <= basic), raised - amount == more),
        ))])
        folded = deduction(basic, box, floor, addon, earned, limited, boxes, limit_boxes=True)
        expect_counterexample(f"the dependent limit also cuts the aged and blind amounts {label}", [*law, limited, folded < amount])


def reaches(person, minimum):
    """An entered age decides. Without one, a 65-or-older answer also proves 55, and an HSA 55-or-older answer proves only 55."""
    if person.get("age") is not None:
        return IntVal(person["age"]) >= minimum
    senior, over55 = (BoolVal(person.get(key) is True) for key in ("senior", "over55"))
    return Or(And(senior, BoolVal(minimum in (55, 65))), And(over55, BoolVal(minimum == 55)))


def count(*conditions):
    return sum((If(condition, 1, 0) for condition in conditions), IntVal(0))


def shares_return(case):
    return case["status"] == "mfj" and not case["survivingSpouse"]


def own_rows(case, field):
    owners = {"primary", "spouse"} if shares_return(case) else {"primary"}
    return [IntVal(row.get("cents", 0)) for row in case.get(field, []) if row.get("owner", "primary") in owners]


def earned_income(case):
    if "earned" in case:
        net = IntVal(case["earned"])
    else:
        pay = IntVal(case["wages"]) if "wages" in case else _line_signed(sum(own_rows(case, "w2s"), IntVal(0)), case.get("mode", "cents"))
        net = sum(own_rows(case, "businesses"), pay + case.get("farm", 0) - case.get("halfSeTax", 0))
    return If(net >= 0, net, IntVal(0))


def expected(case):
    primary, spouse = case.get("primary", {}), case.get("spouse", {})
    if case["kind"] == "age":
        first, second = reaches(primary, case["minimum"]), reaches(spouse, case["minimum"])
        return concrete_values({"primary": first, "spouse": second, "count": count(first, And(second, BoolVal(case["joint"])))})
    joint = BoolVal(shares_return(case))
    basic, box, *limits = published(case["year"], case["status"])
    floor, addon = case.get("limits", limits)
    claimed, blind = ([BoolVal(person.get(key) is True) for person in (primary, spouse)] for key in ("claimable", "blind"))
    limited = Or(claimed[0], And(joint, claimed[1]))
    boxes = count(reaches(primary, 65), blind[0], And(joint, reaches(spouse, 65)), And(joint, blind[1]))
    return concrete_values({"cents": deduction(basic, box, floor, addon, earned_income(case), limited, boxes)})["cents"]


def _age_cases():
    people = (
        {}, *({"age": age} for age in (0, 49, 50, 54, 55, 56, 64, 65, 66)), {"senior": True}, {"senior": False}, {"over55": True}, {"over55": False},
        {"senior": True, "over55": False}, {"senior": False, "over55": True}, {"age": 40, "senior": True, "over55": True},
    )
    pairs = [(person, {}) for person in people] + [({}, person) for person in people] + [({"age": 70}, {"age": 70})]
    return [
        {"kind": "age", "primary": first, "spouse": second, "minimum": minimum, "joint": joint}
        for (first, second), minimum, joint in product(pairs, (50, 54, 55, 56, 64, 65, 66), (True, False))
    ]


def _deduction_cases():
    filers = [(status, False) for status in ("single", "mfs", "hoh", "mfj")] + [("mfj", True)]
    dependent, rows = {"claimable": True}, []

    def add(year, filer, **facts):
        rows.append({"kind": "deduction", "year": year, "status": filer[0], "survivingSpouse": filer[1], **facts})

    for year, filer in product(YEARS, filers):
        basic, _, floor, addon = published(year, filer[0])
        add(year, filer)
        for first, second in product(({}, {"age": 65}, {"blind": True}, {"age": 80, "blind": True}), repeat=2):
            add(year, filer, primary=first, spouse=second)
        for edge, step in product((floor - addon, basic - addon), (-1, 0, 1)):
            add(year, filer, primary=dependent, earned=edge + step)
        add(year, filer, spouse=dependent, earned=0)
        add(year, filer, primary={"claimable": False}, spouse={"claimable": False}, earned=0)
        add(year, filer, primary={**dependent, "age": 66, "blind": True}, spouse={"age": 66}, earned=-5)
    pay = [{"cents": 200_049}, {"owner": "primary", "cents": 100_002}, {"owner": "spouse", "cents": 70_030}, {"owner": "primary"}]
    trades = [{"owner": "primary", "cents": 31_007}, {"owner": "spouse", "cents": 17_011}]
    earnings = (
        {}, {"w2s": pay}, {"w2s": pay, "businesses": trades, "farm": 13_003, "halfSeTax": 9_005}, {"w2s": pay, "wages": 250_033},
        {"w2s": pay, "wages": 0, "farm": 180_000}, {"businesses": [{"owner": "spouse", "cents": 210_013}]}, {"businesses": [{"cents": 220_017}]},
        {"w2s": pay, "businesses": [{"owner": "primary", "cents": -900_000}]}, {"businesses": trades[:1], "farm": 150_000, "halfSeTax": 20_000},
        {"w2s": pay, "earned": 300_000}, {"w2s": [{"cents": 300_049}, {"owner": "primary"}]},
        {"businesses": [{"owner": "spouse", "cents": 210_013}], "farm": 200_000},
        *({"limits": limits, **facts} for limits, facts in product(((0, 0), (0, 7), (7, 0)), ({"earned": -1}, {"earned": 0}, {"halfSeTax": 1}, {"farm": 9}))),
    )
    for filer, mode, facts in product(filers, ROUNDING_MODES, earnings):
        add(2025, filer, mode=mode, primary=dependent, **facts)
    return rows


def cases():
    return _age_cases() + _deduction_cases()
