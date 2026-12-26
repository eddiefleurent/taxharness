"""Form 8863 student records: identity, conflicting Forms 1098-T, unique ids and the 20-student limit."""

from __future__ import annotations

from z3 import And, Bools, If, Implies, IntVal, Ints, Not, Or, Sum

from common import _max0, _min2, concrete_values, expect_counterexample, prove
from student_records_sync_cases import student_records_sync_cases as cases

__all__ = ["cases", "expected", "proof"]
LIMIT = 20
FIELDS = ("ssn", "name", "school", "expenses", "credit", "rest")


def same_student(a, b, *, name_alone=False):
    """An SSN decides identity, then a name; records without either must agree in full."""
    if name_alone:
        return And(a["name"] > 0, a["name"] == b["name"])
    return Or(
        And(a["ssn"] > 0, a["ssn"] == b["ssn"]),
        And(a["ssn"] == 0, b["ssn"] == 0, a["name"] > 0, a["name"] == b["name"]),
        And(*[a[key] == 0 for key in ("ssn", "name")], *[a[key] == b[key] for key in FIELDS]),
    )


def disagree(a, b):
    return Or(*[a[key] != b[key] for key in ("expenses", "credit", "school")])


def keeps_namesake(a, b):
    """Two people can share a record, so an identical one with no SSN is kept for review."""
    return And(same_student(a, b), a["ssn"] == 0, Not(disagree(a, b)))


def half_identified(a, b):
    """One name with an SSN on only one record may be one student or two."""
    return And(a["name"] > 0, a["name"] == b["name"], (a["ssn"] == 0) != (b["ssn"] == 0))


def admitted(held, offered, *, limit=LIMIT):
    """Records admitted beside those already on the form, and whether any were left out."""
    return {"added": _min2(offered, _max0(limit - held)), "overflow": And(offered > 0, held + offered > limit)}


def prove_identity():
    a, b, c = ({key: value for key, value in zip(FIELDS, Ints(" ".join(f"sr_{who}_{key}" for key in FIELDS)), strict=True)} for who in "abc")
    domain = [value >= 0 for record in (a, b, c) for value in record.values()]
    prove("student identity is an equivalence, so one key per student decides every match", [*domain, Not(And(
        same_student(a, a), same_student(a, b) == same_student(b, a), Implies(And(same_student(a, b), same_student(b, c)), same_student(a, c)),
    ))])
    prove("only a record without an SSN can be kept beside its match", [*domain, keeps_namesake(a, b), Or(a["ssn"] > 0, disagree(a, b))])
    prove("a half-identified pair is never merged, whichever record comes first", [*domain, half_identified(a, b), Or(same_student(a, b), Not(half_identified(b, a)))])
    expect_counterexample("students matched by name despite different SSNs", [
        *domain, a["ssn"] > 0, b["ssn"] > 0, a["ssn"] != b["ssn"], same_student(a, b, name_alone=True),
    ])


def prove_limit():
    held, offered = Ints("sr_held sr_offered")
    fresh = Bools(" ".join(f"sr_fresh_{index}" for index in range(LIMIT + 2)))
    count = Sum([If(new, IntVal(1), IntVal(0)) for new in fresh])
    result = admitted(held, offered)
    domain = [held >= 0, held <= LIMIT, offered >= 0]
    prove("merged Form 8863 students never exceed 20 and omissions are reported", [*domain, Not(And(
        result["added"] >= 0, held + result["added"] <= LIMIT, result["overflow"] == (result["added"] < offered),
    ))])
    prove("every distinct incoming student is admitted while there is room", [
        held >= 0, offered == count, held + count <= LIMIT, admitted(held, offered)["added"] != count,
    ])
    expect_counterexample("a 21st student admitted", [*domain, held + admitted(held, offered, limit=LIMIT + 1)["added"] > LIMIT])


def proof():
    prove_identity()
    prove_limit()


def tidy(text):
    return " ".join((text or "").split()).lower()


def encoder():
    seen: dict[tuple, int] = {}

    def code(kind, value):
        return IntVal(0 if value in ("", None) else seen.setdefault((kind, value), len(seen) + 1))

    def encode(student):
        details = student.get("details") or {}
        rest = sorted((key, value) for key, value in details.items() if key not in ("ssn", "name", "institution"))
        return {
            "ssn": code("ssn", "".join(ch for ch in details.get("ssn", "") if ch.isdigit())),
            "name": code("name", tidy(details.get("name"))),
            "school": code("school", tidy(details.get("institution"))),
            "expenses": IntVal(student["qualifiedExpensesCents"]),
            "credit": code("credit", student["creditType"]),
            "rest": code("rest", tuple(rest)),
        }

    return encode


def holds(claim):
    return concrete_values({"v": claim})["v"]


def renamed(student, used, counter):
    name = student["id"]
    while name in used:
        name = f"1098t-{counter[0]}"
        counter[0] += 1
    used.add(name)
    return {**student, "id": name}


def merge_expected(case):
    base, incoming = case.get("base"), case.get("incoming")
    if incoming is None:
        return {**({"form8863": base} if base else {}), "added": 0, "skipped": 0, "unchanged": base is not None, "notices": []}
    encode, starting = encoder(), base is None
    held = [] if starting else base["students"]
    known = [(encode(student), student) for student in held]
    offered, skipped, notices = [], 0, []
    for student in incoming["students"]:
        record = encode(student)
        matches = [other for other, _ in known if holds(same_student(record, other))]
        if not matches:
            if any(holds(half_identified(record, other)) for other, _ in known):
                notices.append(["half-identified", student["id"]])
            known.append((record, student))
            offered.append(student)
        elif starting and holds(keeps_namesake(record, matches[0])):
            offered.append(student)
            notices.append(["namesake", student["id"]])
        else:
            skipped += 1
            if holds(disagree(record, matches[-1])):
                notices.append(["conflict", student["id"]])
    room = concrete_values(admitted(IntVal(len(held)), IntVal(len(offered))))
    used, counter = {student["id"] for student in held}, [len(held)]
    kept = offered if starting else [renamed(student, used, counter) for student in offered]
    form = {**(incoming if starting else base), "students": [*held, *kept[: room["added"]]]}
    return {
        "form8863": form, "added": room["added"], "skipped": skipped,
        "unchanged": not starting and room["added"] == 0,
        "notices": [*notices, *([["overflow"]] if room["overflow"] else [])],
    }


def expected(case):
    """The merged students are the same whether or not the caller listens for notices."""
    merged = merge_expected(case)
    return {**merged, **({"withoutNotices": merged["form8863"]} if "form8863" in merged else {})}
