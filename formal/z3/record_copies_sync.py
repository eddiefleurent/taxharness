"""Synthetic copy classes, default field vectors and state supersession."""

from z3 import If, Ints, IntVal, Or, simplify

from common import expect_counterexample, prove


def removed(n):
    return If(n > 0, n - 1, 0)


def proof():
    a, b = Ints("copiesA copiesB")
    n = removed(a) + removed(b)
    prove("one representative per populated identity", [a >= 0, b >= 0, Or(n < 0, n > a + b, a + b - n != If(a > 0, 1, 0) + If(b > 0, 1, 0))])
    expect_counterexample("merging separate owners", [a > 0, b > 0, n != removed(a + b)])


KEYS = {
    "form1099G": ['["",null,null,0,"",null]', None, "", []],
    "formW2G": ['["",null,null,"","",null]', None, "", []],
    "form1099Q": ["", "primary", *([None] * 12), True, 0],
    "form1099Sa": ["", None, None, None, "", None, ""],
    "formSsa1099": ["primary", None, None],
    "form1098": ["test", None, 0, 0, None, None],
    "form1098Record": ['["test",null,0,0,null,null]', '["test","","",""]', False],
    "form3921Record": ['["test",null,null,null,null,null]', '["test","","",""]', False],
}
GROUPS = ["form1099Gs", "form1099Ks", "formW2Gs", "form1098Es", "form1099Qs", "form1099SAs", "ssa1099s"]
BASE = dict(payer="Test", corporation="Test", lender="Test", box7DistributionCode="7")


def cases():
    rows = [dict(key=k + ("Key" if k.endswith("Record") else "DedupKey"), row=BASE) for k in KEYS]
    rows.append(dict(lists={}, direct=True))
    for k in ("form1099Ints", "form1099Divs", "form1099Rs", "form1099Miscs"):
        base = dict(BASE, ownerHint="primary", subjectToSeTax=True)
        rows.append(dict(lists={k: [base, dict(base, owner="primary", box2bTotalDistribution=False)]}))
        rows.append(dict(lists={k: [dict(base, docId="a"), dict(base, owner="primary", state="CA", docId="a")]}))
    for n in range(4):
        rows.append(dict(lists={k: [BASE] * n for k in GROUPS}, direct=True))
        rows.append(
            dict(
                lists={
                    k: [BASE] * n
                    for k in ["form1099Ints", "form1099Divs", "form1099Rs", "form1099Necs", "form1099Miscs", "form1098s", "form3921s", *GROUPS]
                }
            )
        )
    for k in ("form3921s", "form1098s"):
        rows.append(dict(lists={k: [BASE, dict(BASE, corrected=True)]}))
    for k, field in zip(
        ["form1099Ints", "form1099Divs", "form1099Rs", "form1099Necs", "form1099Miscs", "form1099Gs"],
        [
            "box17StateWithholdingCents",
            "box16StateWithholdingCents",
            "stateWithheldCents",
            "stateWithheldCents",
            "stateWithheldCents",
            "box11StateWithholdingCents",
        ],
    ):
        direct = k == "form1099Gs"
        for extra in ({}, dict(state="WA"), dict(additionalStates=[dict(state="WA", withheldCents=0)])):
            rows.append(dict(lists={k: [dict(BASE, state="CA", docId="a", **{field: 7}), dict(BASE, docId="a", **extra)]}, direct=direct))
        rows.append(dict(lists={k: [dict(BASE, state="CA", **{field: 7}), BASE]}, native=True))
        if not direct:
            rows.append(dict(lists={k: [BASE, dict(BASE, **{field: 0})]}))
    return rows


def expected(c):
    if "key" in c:
        return dict(value=KEYS[c["key"].replace("DedupKey", "").removesuffix("Key")])
    groups = {}
    dropped = 0
    for k, rows in c["lists"].items():
        classes = {flag: [r for r in rows if r.get("corrected", False) == flag] for flag in (False, True)}
        dropped += sum(simplify(removed(IntVal(len(group)))).as_long() for group in classes.values())
        more = [dict(state="WA", withheldCents=0)] if any(r.get("state") == "WA" or r.get("additionalStates") for r in rows) else []
        groups[k] = [[next((v["state"] for v in rows if "state" in v), ""), more, True] for group in classes.values() if group]
    return dict(groups=groups, dropped=dropped)
