"""Form 8949 box selection and the months a Form 1095-A can hold."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Int, IntVal, Not, Or, Sum

from common import concrete_values, expect_counterexample, prove

BOXES = "ABCDEFGHIJKL"
MONTHS = 12


def box_index(digital, long_term, reported, covered, *, basis_first: bool = False):
    """Boxes A-C and G-I are short term, D-F and J-L long term. Within three: basis reported, basis not reported, no statement."""
    column = If(covered, 0, If(reported, 1, 2)) if basis_first else If(reported, If(covered, 0, 1), 2)
    return If(digital, 6, 0) + If(long_term, 3, 0) + column


def coverage_accepted(count, months):
    return And(count <= MONTHS, *(And(month >= 1, month <= MONTHS) for month in months))


def expected(case: dict):
    if case["kind"] == "coverage":
        months = case["months"]
        return concrete_values({"accepted": coverage_accepted(IntVal(len(months)), [IntVal(month) for month in months])})["accepted"]
    flags = (case["source"] == "crypto", case["term"] == "long", case["reported"] is not False, case["covered"])
    return BOXES[concrete_values({"box": box_index(*(BoolVal(flag) for flag in flags))})["box"]]


def cases() -> list[dict]:
    boxes = [
        {"kind": "box", "source": source, "term": term, "reported": reported, "covered": covered}
        for source in ("1099-b", "crypto") for term in ("short", "long") for reported in (None, True, False) for covered in (True, False)
    ]
    full_year = list(range(1, MONTHS + 1))
    months = ([], [0], [1], [6], [12], [13], full_year, [*full_year, 12], full_year[:11], [*full_year[:11], 13])
    return [*boxes, *({"kind": "coverage", "months": list(row)} for row in months)]


def proof() -> None:
    digital, long_term, reported, covered = (Bool(f"box_{name}") for name in ("digital", "long", "reported", "covered"))
    other = [Bool(f"box_other_{index}") for index in range(4)]
    first, second = box_index(digital, long_term, reported, covered), box_index(*other)
    prove("Form 8949 boxes separate digital assets, holding period and basis reporting", [Not(And(
        first >= 0, first < len(BOXES),
        Implies(first == second, And(digital == other[0], long_term == other[1], reported == other[2], Or(Not(reported), covered == other[3]))),
    ))])
    expect_counterexample("a sale with no statement placed in a basis-reported box", [
        Not(reported), box_index(digital, long_term, reported, covered, basis_first=True) != first,
    ])
    counts = [Int(f"month_count_{month}") for month in range(1, MONTHS + 1)]
    each_once = [And(count >= 0, count <= 1) for count in counts]
    prove("one row per calendar month always fits a Form 1095-A", [*each_once, Sum(counts) > MONTHS])
    month = Int("month_number")
    expect_counterexample("month zero accepted", [month < 1, Not(coverage_accepted(IntVal(1), [month])), month <= MONTHS])
