"""Excess social security withholding: IRC 31(b) and 6413(c) credit across employers, with one employer's over-collection left to that employer."""

from __future__ import annotations

from itertools import product

from z3 import And, If, Implies, Int, IntVal, Not, Sum

from common import OASDI_BASES, _max0, concrete_values, expect_counterexample, prove

__all__ = ["cases", "expected", "proof"]
OWNERS = ("primary", "spouse")


def yearly_maximum(year):
    """The employee pays 6.2 percent of the contribution and benefit base."""
    return OASDI_BASES[year] * 62 // 1_000


def total(values):
    return Sum([IntVal(0), *values])


def settle(withheld, maximum):
    """Withholding past the maximum at one employer is that employer's to return. Only the rest of the excess is a credit."""
    over = total([_max0(amount - maximum) for amount in withheld])
    excess = _max0(total(withheld) - maximum)
    return {"excess": excess, "over": over, "credit": excess - over}


def proof():
    maximum, extra = Int("ss_maximum"), Int("ss_extra")
    withheld = [Int(f"ss_employer_{index}") for index in range(4)]
    law = [maximum > 0, extra >= 0, *[amount >= 0 for amount in withheld]]
    split = settle(withheld, maximum)
    within = total([If(amount < maximum, amount, maximum) for amount in withheld])
    prove("the credit is what employers properly withheld past one yearly maximum", [*law, Not(And(
        split["credit"] == _max0(within - maximum), split["credit"] >= 0, split["over"] >= 0,
        Implies(total(withheld) <= maximum, And(split["credit"] == 0, split["over"] == 0)),
    ))])
    prove("a single employer never produces a credit", [*law, settle(withheld[:1], maximum)["credit"] != 0])
    larger = settle([withheld[0] + extra, *withheld[1:]], maximum)
    prove("withholding past the maximum at one employer adds nothing to the credit", [
        *law, withheld[0] >= maximum, larger["credit"] != split["credit"],
    ])
    prove("joining two employers into one never raises the credit", [
        *law, settle([withheld[0] + withheld[1], *withheld[2:]], maximum)["credit"] > split["credit"],
    ])
    expect_counterexample("the whole excess is credited without looking at each employer", [*law, split["excess"] > split["credit"]])
    couple = settle(withheld[:2], maximum)
    expect_counterexample("a married couple shares one yearly maximum", [
        *law, couple["credit"] > total([settle([amount], maximum)["credit"] for amount in withheld[:2]]),
    ])


def employers(w2s):
    """Employer names match without regard to letter case or spacing."""
    groups = {}
    for w2 in w2s:
        groups.setdefault(" ".join(w2["employer"].lower().split()), []).append(IntVal(w2["cents"]))
    return [total(amounts) for amounts in groups.values()]


def expected(case):
    maximum = IntVal(yearly_maximum(case["year"]))
    rows, credits = [], []
    for owner in OWNERS:
        own = [w2 for w2 in case["w2s"] if w2["owner"] == owner]
        withheld = employers(own)
        split = settle(withheld, maximum)
        unsure = any(w2.get("ownerUncertain", False) for w2 in own)
        credits.append(IntVal(0) if unsure else split["credit"])
        rows.append({"owner": owner, **concrete_values({
            "employerCount": len(withheld), "withheldCents": total(withheld), "excessCents": split["excess"],
            "refundableCents": credits[-1], "suppressedCents": split["credit"] - credits[-1],
            "employerMustRefundCents": split["over"] if len(withheld) == 1 else IntVal(0), "employerOvercollectionCents": split["over"],
            "hasUnconfirmedOwnership": unsure,
        })})
    return {"owners": rows, **concrete_values({"creditCents": total(credits)})}


def _w2(employer, cents, owner="primary", **facts):
    return {"employer": employer, "cents": cents, "owner": owner, **facts}


def cases():
    rows = []
    for year in OASDI_BASES:
        top = yearly_maximum(year)
        amounts = (0, 1, top - 1, top, top + 1, 2 * top)
        jobs = [[], *([_w2("A", cents)] for cents in amounts)]
        jobs += [[_w2("A", first), _w2("B", second)] for first, second in product(amounts, repeat=2)]
        jobs += [
            [_w2("Acme Co", top), _w2("  ACME \t CO ", 700)],
            [_w2("Acme Co", top), _w2("AcmeCo", 700)],
            [_w2("Acme Co", top // 2), _w2("acme  co", top // 2), _w2("Beta", top // 2)],
            [_w2("A", top), _w2("B", 900), _w2("C", 11)],
            [_w2("A", top), _w2("B", top, "spouse")],
            [_w2("A", top, "spouse"), _w2("B", 500, "spouse"), _w2("A", top), _w2("C", 40)],
            [_w2("A", top), _w2("B", 500, ownerUncertain=True)],
            [_w2("A", top, ownerUncertain=True), _w2("B", 500), _w2("A", top, "spouse"), _w2("B", 60, "spouse")],
            [_w2("A", top + 90, ownerUncertain=True), _w2("B", 500, ownerUncertain=False)],
        ]
        rows += [{"year": year, "w2s": w2s} for w2s in jobs]
    return rows
