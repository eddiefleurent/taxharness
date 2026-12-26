"""Synthetic Form 8863 student lists around identity, conflict, id and 20-student boundaries."""

from __future__ import annotations


def student(name=None, ssn=None, school="State U", expenses=400_000, credit="aotc", ident="s1", **rest):
    given = {"name": name, "ssn": ssn, "institution": school, **rest}
    details = {key: value for key, value in given.items() if value is not None}
    return {"id": ident, "creditType": credit, "qualifiedExpensesCents": expenses, "meetsAotcEligibility": True, **({"details": details} if details else {})}


def crowd(count, prefix="c", first=0):
    return [student(name=f"{prefix} {index}", ident=f"{prefix}-{index}") for index in range(first, first + count)]


def form(*students, **fields):
    return {"students": list(students), **fields}


def pairs():
    named, numbered = student("Ana Diaz"), student("Ana Diaz", "000-12-3456")
    return [
        (named, student("  ana   DIAZ ", ident="s2")),
        (named, student("Ana Diaz", school=" state  u ", ident="s2")),
        (named, student("Ana Diaz", expenses=400_001, ident="s2")),
        (named, student("Ana Diaz", credit="llc", ident="s2")),
        (named, student("Ana Diaz", school="Tech", ident="s2")),
        (named, student("Ana Diaz", school=None, ident="s2")),
        (named, student("Bo Diaz", ident="s2")),
        (named, numbered),
        (numbered, named),
        (numbered, student("Bo Diaz", "000123456", ident="s2")),
        (numbered, student("Bo Diaz", "000 12 3456", expenses=1, ident="s2")),
        (numbered, student("Ana Diaz", "000-12-3457", ident="s2")),
        (numbered, student("Ana Diaz", "000-12-3456", ident="s2")),
        (student(), student(ident="s2")),
        (student(), student(expenses=1, ident="s2")),
        (student(), student(credit="llc", ident="s2")),
        (student(), student(school="Tech", ident="s2")),
        (student(address="1 Elm St"), student(address="2 Elm St", ident="s2")),
        (student(school=None), student(school=None, ident="s2")),
        (student(school=None), {**student(school=None, ident="s2"), "details": {}}),
        (student(school=" state  U "), student(name=" ", ssn="-", ident="s2")),
        (numbered, student(" ana  DIAZ ", expenses=1, ident="s2")),
        (numbered, student("Bo Diaz", ident="s2")),
        (numbered, student(ident="s2")),
        (student(ssn="000-12-3456"), student(ident="s2")),
        (student(school=None), student(school=None, expenses=1, ident="s2")),
        (student(name="   "), student(name="   ", ident="s2")),
        (student("X"), student("X", ident="s2")),
        (student("X"), student("X", expenses=1, ident="s2")),
        (student("Ana Diaz", "7"), student("Bo Diaz", "7", expenses=1, ident="s2")),
        (student(ein="00-0000001", halfTime=True), student(ein="00-0000001", halfTime=True, ident="s2")),
    ]


def student_records_sync_cases():
    ana, bo = student("Ana Diaz"), student("Bo Diaz", ident="s2")
    rows = [{}, {"base": form(ana)}, {"incoming": form()}, {"base": form(ana), "incoming": form()}, {"base": form(), "incoming": form(ana)}]
    for first, second in pairs():
        rows += [
            {"incoming": form(first, second)}, {"base": form(first), "incoming": form(second)}, {"base": form(first), "incoming": form(bo, second, second)},
            {"incoming": form(first, second, {**first, "id": "s3"}, note="kept")},
        ]
    repeated = [{**ana, "id": "a1"}, {**ana, "id": "a2", "qualifiedExpensesCents": 5}]
    rows += [{"base": form(*repeated), "incoming": form({**ana, "id": "a3", "qualifiedExpensesCents": cents})} for cents in (5, 400_000)]
    taken = [student(f"Kid {index}", ident=name) for index, name in enumerate(("s1", "1098t-2", "1098t-3"))]
    rows += [
        {"base": form(*taken[:1]), "incoming": form(student("New One"), student("New Two"), student("New Three"))},
        {"base": form(*taken[:2]), "incoming": form(student("New One"), student("New Two", ident="fresh"))},
        {"base": form(*taken, keep="yes"), "incoming": form(student("New One"), student("New Two", ident="1098t-4"), drop="no")},
    ]
    for held in (0, 1, 19, 20, 21):
        for offered in (1, 2, 20, 21):
            rows.append({"base": form(*crowd(held, "b")), "incoming": form(*crowd(offered))})
    rows += [{"incoming": form(*crowd(offered))} for offered in (19, 20, 21, 22)]
    rows += [
        {"incoming": form(*crowd(20), {**crowd(1)[0], "id": "again"})}, {"incoming": form(*crowd(20), {**crowd(1)[0], "id": "again", "creditType": "llc"})},
        {"base": form(*crowd(20)), "incoming": form({**crowd(1)[0], "id": "again"})}, {"base": form(*crowd(19)), "incoming": form(*crowd(1), *crowd(1, "n"))},
    ]
    return rows
