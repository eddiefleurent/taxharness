"""Closed integer preimages for independent and joint broker rounding."""

from z3 import And, BoolVal, If, Ints, IntVal, Not, simplify

from common import expect_counterexample, prove
from pipeline_crossfoot import printed_interval_z3

KEYS = ("proceedsCents", "basisCents", "washSaleCents")


def proof():
    a, b, x = Ints("left right exact")
    lo, hi = printed_interval_z3(a, True, False)
    expect_counterexample(
        "symmetric half-dollar endpoints admit the next printed dollar",
        [a > 0, a % 100 == 0, x >= a - 50, x <= a + 50, Not(And(lo <= x, x <= hi))],
    )
    rounded = If(x < 0, -((-x + 50) / 100), (x + 50) / 100) * 100
    prove("exact signed rounding preimage", [a % 100 == 0, (rounded == a) != And(lo <= x, x <= hi)])
    c, d = Ints("c d")
    prove(
        "shared integer witness",
        [a <= b, c <= d, And(a <= d, c <= b), Not(And(a <= If(a > c, a, c), If(a > c, a, c) <= b, If(a > c, a, c) <= d))],
    )


def interval(v, rounded=True, positive=False):
    if v is None:
        return 0, 0
    return tuple(simplify(n).as_long() for n in printed_interval_z3(IntVal(v), BoolVal(rounded), BoolVal(positive)))


def feasible(terms):
    ranges = [interval(v, r, p) if sign == 1 else tuple(-x for x in reversed(interval(v, r, p))) for v, sign, r, p in terms]
    return sum(v[0] for v in ranges) <= 0 <= sum(v[1] for v in ranges)


def cases():
    rows = []
    for a, b in [
        (100, 50),
        (100, 149),
        (100, 150),
        (100, 49),
        (0, -49),
        (0, -50),
        (-100, -150),
        (-100, -51),
        (101, 100),
        (1, 0),
        (0, 1),
        (0, 0),
        (None, 0),
        (100, None),
        (200, 100),
    ]:
        for key in KEYS:
            for rounded in (True, False):

                def sale(n, flag):
                    row = dict(proceedsCents=0, basisCents=0, wholeDollar=flag)
                    if n is None:
                        row.pop(key, None)
                    else:
                        row[key] = n
                    return row

                terms = [dict(sign=sign, nonnegative=key == KEYS[2], **({} if v is None else dict(value=v))) for v, sign in ((a, 1), (b, -1))]
                rows.append(dict(summary=sale(a, rounded), lots=[sale(b, not rounded)], terms=terms, rounded=rounded))
    for a, amounts in [(100, [0, 0]), (100, [100, 100]), (200, [100, 0, 0]), (0, []), (100, []), (100, [0, 1]), (0, [-100, 0])]:
        for independent in (True, False):
            rows.append(
                dict(
                    summary=dict(proceedsCents=a, rowCount=2, wholeDollar=True),
                    lots=[dict(proceedsCents=v, scope=i % 2) for i, v in enumerate(amounts)],
                    terms=[dict(value=a, sign=1), dict(value=49, sign=-1)],
                    independent=independent,
                )
            )
    rows.extend(
        dict(summary=a, lots=[b], terms=[])
        for a, b in [
            (dict(washSaleCents=1), dict(washSaleCents=1)),
            ({}, {}),
            (dict(basisCents=1), dict(basisCents=1)),
            (dict(proceedsCents=100, wholeDollar=True), dict(proceedsCents=50)),
        ]
    )
    rows.append(dict(summary=dict(proceedsCents=100, wholeDollar=True), lots=[dict(proceedsCents=0)] * 2, terms=[]))
    rows.append(dict(summary=dict(proceedsCents=-1), lots=[dict(proceedsCents=0, wholeDollar=True)], terms=[]))
    return rows


def expected(c):
    a, lots = c["summary"], c["lots"]
    rounded = c.get("rounded", True)
    terms = [(t.get("value"), t["sign"], rounded, t.get("nonnegative", False)) for t in c["terms"]]
    issues = ["row count"] if a.get("rowCount", len(lots)) != len(lots) else []
    rounding = []

    def overlaps(k, rows):
        return feasible([(r.get(k), 1 if i == 0 else -1, r.get("wholeDollar", False), k == KEYS[2]) for i, r in enumerate([a, *rows])])

    for k in KEYS:
        wash = k == KEYS[2]
        if not wash and k not in a:
            continue
        values = [r.get(k, 0) for r in lots]
        exact = a.get(k, 0) == sum(values)
        flag = a.get("wholeDollar", False) and k in a and a[k] % 100 == 0
        detail = c.get("independent", True) and all(v % 100 == 0 for v in values)
        if not wash and any(k not in r for r in lots):
            issues.append(k[:-5])
        elif not exact:
            ok = flag and lots and feasible([(a[k], 1, True, wash)] + [(v, -1, detail, wash) for v in values])
            (rounding if ok else issues).append(k[:-5])
    shared = []
    for r in lots:
        common = set(a) & set(r) & set(KEYS)
        shared.append(bool(common & set(KEYS[:2])) and all(overlaps(k, [r]) for k in common))
    groups = {r.get("scope"): [v for v in lots if v.get("scope") == r.get("scope")] for r in lots}
    return dict(
        bounds=[list(interval(v, r, p)) for v, _, r, p in terms],
        possible=feasible(terms),
        issues=issues,
        rounding=rounding,
        conserve=all(set(KEYS[:2]) <= set(r) for r in [a, *lots]) and all(overlaps(k, lots) for k in KEYS),
        shared=shared,
        buckets=[v for group in groups.values() if len(group) > 1 for v in group],
    )
