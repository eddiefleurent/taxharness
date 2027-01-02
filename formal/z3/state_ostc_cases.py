"""Certified return facts for the shared other-state tax credit kernels.

Each row sits on a boundary of a printed worksheet: an exact cap, one cent past a limit, an
exhausted ledger, or a pair of states with its own rule.
"""

from __future__ import annotations

from common import ROUNDING_MODES
from state_ostc_draft_cases import draft_cases


def _row(state: str, residency: str, ratio=(1, 1), tax: int = 400_000, taxable: int = 8_000_000, income: int = 10_000_000, **fields) -> dict:
    return dict(state=state, residency=residency, ratio=list(ratio), tax=tax, taxable=taxable, income=income, **fields)


def full(state: str, **fields) -> dict:
    return _row(state, "full_year", **fields)


def part(state: str, ratio=(6, 10), **fields) -> dict:
    return _row(state, "part_year", ratio, **{"tax": 240_000, **fields})


def away(state: str, ratio=(4, 10), **fields) -> dict:
    return _row(state, "nonresident", ratio, **{"tax": 150_000, "taxable": 3_500_000, "income": 4_000_000, "source": 4_000_000, **fields})


def _shares() -> list[dict]:
    va, half = full("VA"), part("CA", (1, 2), tax=100_001)
    forms = dict(ruleState="NC", row=full("NC", formBase=True), other=away("NY"))
    owed = dict(kind="liability", entity=0)
    group_row = full("AR", tax=300_000, group=dict(perCent=0, flat={"NY": 90_000, "GA": 0}))
    ny = dict(other=away("NY"), explicit={}, eligiblePtet=0, ptetNet=0, income=4_000_000, overlapRatio=0.4, otherTax=60_000, cap=60_000)
    ga = {**ny, "other": away("GA"), "cap": 40_000, "otherTax": 45_000, "income": 1_000_000, "overlapRatio": 0.1}
    group = dict(kind="group", row=group_row, candidates=[ny, ga], remainingClaim={"AR": 300_000}, remaining={"NY": 60_000, "GA": 45_000})
    aggregate = dict(kind="candidate", ruleState="AR", row=full("AR", formBase=True), other=away("NY"), explicit={}, overlap=[4, 10], remaining={"NY": 150_000}, agi=9_000_000)

    def cap(cents: int) -> dict:
        return full("AR", tax=300_000, group=dict(perCent=0, flat={"NY": cents}))

    def entered(cap_cents: int, state: str, **fields) -> dict:
        return {**ny, "other": away(state), "cap": cap_cents, "otherTax": cap_cents, **fields}

    return [
        *[dict(kind="overlap", row=row, overlap=share) for row in (half, va) for share in ([0, 1], [1, 5], [1, 2], [3, 5], [1, 1])],
        dict(kind="overlap", row=part("CA", (0, 1)), overlap=[0, 1]),
        dict(kind="overlap", row=part("CA", (1, 2), tax=149), overlap=[1, 2]),
        *[
            dict(kind="base", row=row, agi=9_000_000, socialSecurity=120_049)
            for row in (
                va, full("VA", base=1), full("NC"), full("NC", treasury=5_050), full("NC", base=77), part("NC", treasury=5_050),
                part("VA"), part("VA", base=5), part("VA", source=9), part("VA", base=5, source=9),
            )
        ],
        dict(kind="base", row=full("NC"), agi=9_000_000),
        dict(kind="base", row=full("NC", treasury=9_000_001), agi=9_000_000),
        *[
            dict(kind="denominator", row=row, agi=9_000_000, **rule)
            for row in (full("NY"), part("NY"), part("NY", source=123))
            for rule in ({}, dict(ruleState="NY"), dict(ruleState="PA"), dict(ruleState="NY", denominator="federal_agi"))
        ],
        *[
            dict(kind="share", row=full("VA", tax=tax), double=double, total=total, **({"options": options} if options else {}))
            for tax, double, total, options in (
                (0, 5, 10, None), (1, 1, 1, None), (333_333, 0, 900, {"scale": 1_000, "minimum": [1, 1_000]}),
                (333_333, 1, 900_000, {"scale": 1_000, "minimum": [1, 1_000]}), (333_333, 450, 900, {"scale": 1_000, "minimum": [1, 1_000]}),
                (333_333, 100, 0, None), (333_333, 100, 1, None), (333_333, 1, 3, None), (333_333, 2, 3, {"scale": 10_000}),
                (333_333, 2, 3, {"scale": 10_000, "truncates": True}), (333_333, 2, 3, {"scale": 10_000, "truncates": False}),
                (333_333, 900, 900, {"scale": 100}), (333_333, 901, 900, {"scale": 100}), (333_333, 899, 900, {"scale": 10_000}),
                (300_000, 5, 1_000, {"scale": 100, "exactBelow": [5, 1_000]}), (300_000, 4, 1_000, {"scale": 100, "exactBelow": [5, 1_000]}),
                (300_000, 6, 1_000, {"scale": 100, "exactBelow": [5, 1_000]}), (300_000, 14, 1_000, {"scale": 100, "exactBelow": [5, 1_000]}),
            )
        ],
        *[
            dict(kind="claiming", row=row, otherState=other, double=2_345_678, ruleState=state, year=year)
            for state, year in (("VA", 2025), ("MO", 2025), ("MO", 2026), ("OH", 2025), ("NC", 2025), ("WA", 2025))
            for row in (full(state), full(state, ownForm=dict(perCent=0, flat={"NY": 12_345, "GA": -3, "SC": 999_999})))
            for other in ("NY", "GA", "SC")
        ],
        dict(kind="claiming", row=full("MO"), otherState="NY", double=30_000, ruleState="MO"),
        dict(kind="claiming", row=full("WA"), otherState="OR", double=0, ruleState="WA"),
        dict(kind="claiming", row=full("WA"), otherState="OR", double=1, ruleState="WA"),
        dict(kind="claiming", row=full("WA", tax=0), otherState="OR", double=1, ruleState="WA"),
        dict(kind="formIncome", **forms),
        *[
            dict(kind="formIncome", **{**forms, **change})
            for change in (
                dict(row=full("NC")), dict(row=full("NC", formBase=False)), dict(row=part("NC", formBase=True)),
                dict(row=full("NC", ownForm=dict(perCent=0, flat={}))), dict(row=full("VA"), ruleState="VA"), dict(row=full("PA"), ruleState="PA"),
                dict(row=full("IN"), ruleState="IN"), dict(row=part("IN"), ruleState="IN"),
                dict(row=full("IN", worldwide=14_600_000), other=away("CA", source=7_500_000, worldwide=15_000_000, flatBase={"IN": {"w2AddbackCents": 400_000, "w2Box1Cents": 7_100_000, "unattributable": False}}), ruleState="IN"),
                dict(row=full("IN", worldwide=14_600_000), other=away("CA", source=7_100_000, worldwide=15_000_000, flatBase={"IN": {"w2AddbackCents": 400_000, "w2Box1Cents": 7_100_000, "unattributable": False}}), ruleState="IN"),
                dict(row=full("IN", worldwide=14_600_000), other=away("CA", source=7_300_000, worldwide=15_000_000, flatBase={"IN": {"w2AddbackCents": 400_000, "w2Box1Cents": 7_100_000, "unattributable": False}}), ruleState="IN"),
                dict(row=full("IN", worldwide=14_600_000), other=away("CA", source=300_000, worldwide=15_000_000, flatBase={"IN": {"w2AddbackCents": 400_000, "w2Box1Cents": 0, "unattributable": False}}), ruleState="IN"),
                dict(row=full("IN", worldwide=14_600_000), other=away("CA", source=7_500_000, worldwide=15_000_000, flatBase={"IN": {"w2AddbackCents": 400_000, "w2Box1Cents": 7_100_000, "unattributable": True}}), ruleState="IN"),
                dict(row=full("IN", worldwide=14_600_000), other=away("CA", source=7_500_000, worldwide=15_000_001, flatBase={"IN": {"w2AddbackCents": 400_000, "w2Box1Cents": 7_100_000, "unattributable": False}}), ruleState="IN"),
                dict(row=full("IN", worldwide=14_600_000), other=away("CA", source=7_500_000, worldwide=14_600_001), ruleState="IN"),
                dict(row=full("IN", worldwide=14_600_000), other=away("CA", source=7_500_000, worldwide=14_600_000), ruleState="IN"),
                dict(row=full("IN", worldwide=14_600_000), other=away("NC", source=0, worldwide=10_600_000, ptetExclusion=4_000_000, preExclusionSource=4_000_000), ruleState="IN", eligiblePtet=180_000),
                dict(row=full("IN", worldwide=14_600_000), other=away("NC", source=0, worldwide=10_600_001, ptetExclusion=4_000_000, preExclusionSource=4_000_000), ruleState="IN", eligiblePtet=180_000),
                dict(row=full("IN", worldwide=14_600_000), other=away("NC", source=0, worldwide=14_600_000, preExclusionSource=4_000_000), ruleState="IN", eligiblePtet=180_000),
                dict(row=full("IN"), other=away("CA", source=7_500_000, worldwide=15_000_000), ruleState="IN"),
                dict(row=full("IN", worldwide=14_600_000), other=away("CA", source=7_500_000, flatBase={"IN": {"w2AddbackCents": 0, "w2Box1Cents": 0, "unattributable": False}}), ruleState="IN"),
                dict(other=away("NY", exempt=True)), dict(other=away("NY", exempt=False)), dict(other=part("NY")), dict(ruleState="WI"), dict(ruleState="WA"), dict(ruleState="TX"),
                dict(other=away("NY", enteredRatio=0.4, enteredShare=3_900_000)), dict(other=away("NY", enteredRatio=0.4)),
                dict(ruleState="OH"), dict(ruleState="OH", other=away("NY", enteredRatio=0.4, enteredShare=3_900_000)),
                *[
                    dict(ruleState="MD", other=away("NY", taxable=taxable, **extra))
                    for taxable, extra in (
                        (3_999_999, {}), (4_000_000, {}), (4_000_001, {}), (20_000_000, {}), (3_500_000, dict(status="no_income_tax")),
                    )
                ],
                dict(other=away("NC", source=0, preExclusionSource=4_000_000)),
                dict(other=away("NC", source=0, preExclusionSource=4_000_000), eligiblePtet=1),
                dict(ruleState="MD", other=away("NC", taxable=0, source=0, ratio=(0, 1), ptetExclusion=4_000_000, preExclusionSource=4_000_000, preExclusionRatio=(1, 2)), eligiblePtet=180_000),
                dict(ruleState="MD", other=away("NC", taxable=6_000_000, source=0, ratio=(1, 2), preExclusionSource=4_000_000), eligiblePtet=180_000),
                dict(ruleState="MD", other=away("NC", taxable=6_000_000, source=4_000_000, ratio=(1, 2), ptetExclusion=4_000_000, preExclusionSource=4_000_000, preExclusionRatio=(1, 3)), eligiblePtet=180_000),
                dict(ruleState="MD", other=away("NC", taxable=6_000_000, source=4_000_000, ratio=(1, 2), ptetExclusion=4_000_000, preExclusionSource=4_000_000, preExclusionRatio=(1, 3)), eligiblePtet=0),
            )
        ],
        *[
            dict(kind="prorate", cents=cents, double=double, total=total, **({"scale": scale} if scale is not None else {}))
            for cents, double, total, scale in (
                (0, 5, 10, 1_000), (-500, 5, 10, 1_000), (100_000, 0, 10, 1_000), (100_000, -5, 10, 1_000), (100_000, 5, 0, 1_000), (100_000, 5, -10, 1_000),
                (100_000, 1, 1, 1_000), (100_000, 10, 10, 1_000), (100_000, 11, 10, 1_000), (100_000, 1, 3, 10_000), (199, 2, 3, 10), (149, 10, 10, 1_000),
                (812_715, 1_000_000, 10_000_000, None), (2_000_000, 50_000_000, 100_000_000, None),
            )
        ],
        *[
            dict(owed, other=other, **fields)
            for other, fields in (
                (away("NY"), {}), (away("NY", tax=0), {}), (away("NY", tax=1), {}), (away("NY", ratio=(0, 1)), {}), (away("NY", ratio=(1, 1)), {}),
                (away("NY", status="unsupported"), {}), (away("NY", tax=0), dict(paid=0)), (away("NY", tax=0), dict(entity=1)),
            )
        ],
        *[
            dict(kind="ptet", claimant=claimant, other=other, **fields)
            for claimant, other, fields in (
                ("NC", away("NY"), {}), ("NC", away("NY"), dict(entity=20_050)), ("CA", away("NY"), dict(entity=20_050)), ("AR", away("NY"), dict(entity=20_050)),
                ("NC", away("NY"), dict(elections=[["NY", 30_000, 12_049], ["GA", 5_000, 4_000]])),
                ("NC", away("NY", status="unsupported"), dict(elections=[["NY", 30_000, 12_000]])),
                ("NC", away("MO", tax=9_000), dict(elections=[["MO", 30_000, 12_000]])),
                ("NC", away("GA"), dict(elections=[["GA", 30_000, 12_000]])),
            )
        ],
        aggregate,
        *[
            {**aggregate, **change}
            for change in (
                dict(other=away("WA"), remaining={"WA": 150_000}), dict(ruleState="VA", other=away("DC"), remaining={"DC": 150_000}), dict(other=away("NY", taxPaid=20_000)), dict(other=away("NY", tax=0)),
                dict(overlap=[0, 1]), dict(overlap=[0, 1], explicit=dict(paid=12_349)), dict(overlap=[1, 10]), dict(row=full("AR")), dict(remaining={}), dict(remaining={"NY": 1}), dict(remaining={"NY": 700}),
                dict(explicit=dict(double=0, paid=5_000)), dict(explicit=dict(double=1, paid=5_000)), dict(explicit=dict(double=2_000_000)),
                dict(explicit=dict(double=2_000_000, paid=12_349)), dict(explicit=dict(paid=12_349)), dict(explicit=dict(paid=0)),
                dict(explicit=dict(double=12_000_000)), dict(explicit=dict(double=10_000_000)),
                dict(row=full("AR", income=0), explicit=dict(double=5_000, paid=700)), dict(row=full("AR", income=1), explicit=dict(double=5_000, paid=700)),
                dict(ruleState="NC", row=full("NC", formBase=True), explicit=dict(entity=7_000)),
                dict(ruleState="NC", row=full("NC", formBase=True), explicit=dict(paid=9_000, entity=7_000)),
                dict(ruleState="NC", row=full("NC", formBase=True), explicit=dict(double=2_000_000, entity=7_000), elections=[["NY", 1, 2_000]]),
                dict(ruleState="NC", row=full("NC", formBase=True), remaining={"NY": 100_000}, elections=[["NY", 1_000, 90_000]]),
                dict(ruleState="NC", row=full("NC", formBase=True), overlap=[1, 10], elections=[["NY", 1_000, 90_000]]),
                dict(ruleState="NC", row=full("NC", formBase=True), explicit=dict(double=500_000), elections=[["NY", 1_000, 90_000]]),
                dict(ruleState="NC", row=full("NC", formBase=True), remaining={"NY": 80_000}, elections=[["NY", 1_000, 90_000]]),
            )
        ],
        group,
        *[
            {**group, **change}
            for change in (
                dict(remainingClaim={}), dict(remainingClaim={"AR": 0}), dict(remainingClaim={"AR": 1}), dict(remainingClaim={"AR": 100}), dict(remainingClaim={"AR": 50_000}),
                dict(row={**group_row, "status": "unsupported"}), dict(row={**group_row, "ratio": [0, 1]}), dict(row=full("AR")), dict(remaining={}),
                dict(row=cap(0)), dict(row=cap(-500)), dict(row=cap(1)), dict(row=cap(100_000)), dict(row=cap(100_001)), dict(row=cap(150_000)), dict(row=cap(900_000)),
                dict(row=full("AR", tax=70_000, group=dict(perCent=0, flat={"NY": 90_000}))), dict(row=full("AR", tax=300_000, group=dict(perCent=1, flat={}))),
                dict(row=cap(300), candidates=[entered(150, "NY"), entered(150, "GA")]),
                dict(row=cap(300), candidates=[entered(1_000, "NY"), entered(1_000, "GA"), entered(1_000, "SC"), entered(1_000, "NC")]),
                dict(row=cap(500), candidates=[entered(1_000, "NY"), entered(1_100, "GA"), entered(900, "SC"), entered(1_050, "NC")]),
                dict(row=cap(700), candidates=[entered(100, "NY"), entered(100_000, "GA")]),
                dict(row=cap(19_972), candidates=[entered(190, "NY"), entered(190, "GA"), entered(20_000, "SC")]),
                dict(row=cap(10_400), candidates=[entered(190, "NY"), entered(190, "GA"), entered(10_100, "SC")]),
                dict(row=cap(29_000), candidates=[entered(190, "NY"), entered(190, "GA"), entered(190, "NC"), entered(29_000, "SC")]),
                dict(row=cap(5), candidates=[entered(3, "NY"), entered(3, "GA"), entered(3, "SC")]),
                dict(row=cap(12), candidates=[entered(3, "NY"), entered(3, "GA"), entered(4, "SC")]),
                dict(candidates=[{**ny, "explicitTaxPaid": 60_000, "explicit": dict(double=3_000_000)}, ga]),
                dict(candidates=[{**ny, "eligiblePtet": 1, "ptetNet": 1}, {**ga, "eligiblePtet": 50_000, "ptetNet": 50_000}]),
                dict(candidates=[{**ny, "eligiblePtet": 70_000, "ptetNet": 70_000}], remaining={}),
                dict(candidates=[{**ny, "ptetNet": -5_000}, {**ga, "eligiblePtet": 20_000, "ptetNet": 20_000}]),
            )
        ],
    ]


def _return(*drafts: dict, **facts) -> dict:
    return dict(drafts=list(drafts), agi=10_000_000, **facts)


def _listed(other: str, **fields) -> dict:
    return dict(credits=[dict(otherState=other, **fields)])


def _nonresident_returns() -> list[dict]:
    paid = dict(double=3_000_000, paid=90_000)
    border = dict(wages=10_000_000, w2s=[["NC", 10_000_000]])
    arkansas = full("AR", formBase=True, group=dict(perCent=0, flat={"NY": 70_000, "GA": 60_000}))
    return [
        _return(),
        _return(full("CA")),
        _return(away("NY")),
        _return(full("NC"), away("SC")),
        _return(full("NC"), away("SC", taxPaid=20_000)),
        _return(full("NC"), away("SC"), away("GA", (3, 10), tax=90_000)),
        _return(full("NC", tax=60_000), away("SC"), away("GA", (3, 10), tax=90_000), away("NY", (3, 10))),
        _return(full("NC", tax=0), away("NY", **_listed("NC", entity=5_000))),
        _return(full("CA", tax=0), away("NY", **_listed("CA", entity=5_000))),
        _return(full("CA", tax=1), away("NY", **_listed("CA", entity=5_000))),
        _return(full("CA", status="unsupported"), away("NY", **_listed("CA", double=2_000_000, paid=5_000))),
        _return(part("CA", (0, 1)), away("NY", **_listed("CA", double=2_000_000, paid=5_000))),
        _return(part("CA", (0, 1), source=4_000_000), away("NY", **_listed("CA", double=2_000_000, paid=5_000))),
        _return(part("CA", (1, 1)), away("NY", **_listed("CA", double=2_000_000, paid=5_000))),
        _return(full("CA"), away("NY", tax=0)),
        _return(full("CA"), away("NY", (0, 1), paid=70_000)),
        _return(full("NC", formBase=True), away("NY", (0, 1), paid=70_000)),
        _return(full("CA"), away("NY", (1, 1), paid=70_000)),
        _return(full("CA"), away("NY", (1, 1))),
        _return(full("CA"), away("NY", **paid)),
        _return(full("CA", **paid), away("NY")),
        _return(full("CA", double=1_000_000, paid=5_000), away("NY", **paid)),
        _return(full("CA", **paid), away("NY"), away("GA", (3, 10))),
        _return(part("CA", **paid), part("NC", (4, 10)), away("NY")),
        _return(part("CA"), part("NC", (4, 10)), away("NY", **paid)),
        _return(full("CA", **paid), away("NY"), away("WA", (3, 10))),
        _return(full("CA", **_listed("NY", double=2_000_000)), away("NY", double=1_000_000, paid=6_000, **_listed("CA", double=1_500_000, paid=7_000, entity=3_000))),
        _return(full("CA", **_listed("NY", paid=8_000, entity=4_000)), away("NY", double=1_000_000, **_listed("CA", paid=7_000, entity=3_000))),
        _return(full("CA", **_listed("GA", paid=8_000)), away("NY", **_listed("NC", paid=7_000))),
        _return(full("CA", tax=500_000, income=0, ownForm=dict(perCent=0, flat={"NY": 40_000})), away("NY", double=3_000_000)),
        _return(full("CA", tax=500_000, income=1, ownForm=dict(perCent=0, flat={"NY": 40_000})), away("NY", double=3_000_000)),
        _return(full("CA", income=2_000_000), away("NY", **paid)),
        _return(full("NC"), away("SC", double=0, **_listed("NC", entity=5_000))),
        _return(full("NC"), away("SC", double=3_000_000, **_listed("NC", entity=5_000))),
        _return(full("NC"), away("SC", double=3_000_000, paid=9_000, **_listed("NC", entity=5_000))),
        _return(full("NC"), away("SC", paid=9_000, **_listed("NC", entity=5_000))),
        _return(full("NC"), away("NY", (1, 20)), elections=[["NY", 1_000, 90_000]]),
        _return(part("NC", (7, 10)), away("NY"), elections=[["NY", 1_000, 90_000]]),
        _return(part("NC", **_listed("NY", double=4_000_000)), part("SC", **_listed("NY", double=4_000_000)), away("NY")),
        _return(part("NC", (1, 10), tax=1_000, **_listed("NY", double=4_000_000)), part("SC", tax=900_000, **_listed("NY", double=4_000_000)), away("NY", tax=60_000), elections=[["NY", 9_000, 0]]),
        _return(full("CA"), away("NY", double=3_000_000, paid=1)),
        _return(full("CA"), away("NY", **_listed("CA", entity=1))),
        _return(full("NC"), away("NY", double=300_000), elections=[["NY", 1_000, 90_000]]),
        _return(full("NC"), away("NY"), elections=[["NY", 1_000, 200_000]]),
        _return(part("NC", (7, 10)), part("SC", (6, 10)), away("NY", (9, 10), tax=60_000), elections=[["NY", 5_000, 25_000]]),
        _return(part("NC", (7, 10)), part("SC", (6, 10)), away("NY", (9, 10), tax=60_000)),
        _return(part("NC", (1, 10), tax=1_000), part("SC", (9, 10), tax=900_000), away("NY", (9, 10), tax=60_000), elections=[["NY", 9_000, 0]]),
        _return(full("PA"), away("NY", double=3_000_000), away("GA", (3, 10), double=6_000_000, tax=900_000)),
        _return(full("PA"), *[away(state, (3, 10), tax=900_000, **_listed("PA", double=double)) for state, double in (("GA", 3_000_000), ("NC", 4_500_000), ("NY", 2_000_000))]),
        _return(full("PA"), *[away(state, (3, 10), tax=900_000, **_listed("PA", double=double)) for state, double in (("GA", 9_000_000), ("NC", 4_500_000))]),
        _return(full("PA"), away("NY")),
        _return(full("PA"), away("NY", paid=9_000)),
        _return(full("PA"), away("GA", (5, 10), source=5_000_000, tax=900_000), away("NY", (5, 10), source=5_000_000, tax=900_000)),
        _return(part("PA", (6, 10), taxable=1_000_000), away("NY")),
        *[_return(full("IN"), away("NY", double=3_000_000, tax=900_000), year=year) for year in (2022, 2026)],
        *[_return(full("IN"), away("NY", tax=900_000), year=year) for year in (2022, 2025, 2026)],
        _return(full("IN"), away("GA", (5, 10), source=5_000_000, tax=900_000), away("NY", (5, 10), source=5_000_000, tax=900_000), year=2025),
        _return(part("IN", (6, 10)), away("NY"), year=2025),
        _return(full("IN", worldwide=14_600_000, taxable=14_500_000, tax=435_000), away("CA", (1, 2), source=7_500_000, worldwide=15_000_000, tax=500_000), year=2025),
        _return(full("IN", worldwide=14_600_000, taxable=14_500_000, tax=435_000), away("CA", (1, 2), source=7_500_000, worldwide=15_000_000, tax=500_000, flatBase={"IN": {"w2AddbackCents": 400_000, "w2Box1Cents": 7_100_000, "unattributable": False}}), year=2025),
        _return(full("IN", worldwide=14_600_000, taxable=14_500_000, tax=435_000), away("CA", (1, 2), source=7_500_000, worldwide=15_000_000, tax=0, paid=0), year=2025),
        _return(part("IN", (6, 10), worldwide=14_600_000), away("CA", (6, 10), source=7_500_000, worldwide=15_000_000, tax=500_000), year=2025),
        *[_return(full("WI"), away(state, **fields)) for state in ("IL", "NY") for fields in (dict(double=3_000_000), dict(double=0), paid, dict(paid=80_000), {})],
        _return(full("WI"), away("MN", double=0, **_listed("WI", entity=5_000))),
        _return(full("WI"), away("NY", double=1_234_567)),
        _return(full("WI"), away("NY", double=1_234_567, paid=99_900)),
        _return(full("VA"), away("DC", paid=9_000)),
        _return(full("VA"), away("NC", double=8_000_000, tax=900_000), **border),
        _return(full("VA"), away("NC", double=8_000_000, tax=900_000), wages=9_000_000),
        _return(full("VA"), away("NC", double=8_000_000, tax=900_000), away("NY", (1, 10)), **border),
        _return(part("VA", (9, 10)), part("SC", (1, 10)), away("NC", tax=900_000, **_listed("VA", double=8_000_000)), **border),
        _return(full("VA", taxable=9_000_000, tax=500_000), away("NC", double=4_000_000, tax=900_000), **border),
        _return(full("VA"), away("KY"), wages=10_000_000),
        _return(full("VA"), away("KY"), wages=9_000_000),
        _return(full("VA"), away("KY"), wages=10_000_000, interest=1),
        _return(full("VA"), away("NY"), wages=10_000_000),
        *[_return(full("VA"), away("KY", **_listed("VA", **entry)), wages=10_000_000) for entry in (dict(double=2_000_000), dict(paid=9_000), dict(entity=9_000))],
        _return(full("VA"), away("KY", exempt=True)),
        _return(full("VA"), away("KY", exempt=False)),
        _return(full("NC"), away("KY", exempt=True)),
        _return(full("NC"), away("KY", (3, 10), exempt=True), away("NY")),
        _return(full("VA"), away("CA")),
        _return(full("VA"), away("CA"), wages=10_000_000),
        _return(full("VA"), away("CA", exempt=True)),
        _return(full("VA"), away("CA", double=3_000_000)),
        _return(full("WA"), away("CA")),
        _return(full("WA"), away("CA", **paid)),
        _return(full("WA", tax=1_554_000, income=50_000_000), away("OR", (1, 2), source=100_000_000, double=50_000_000, paid=2_000_000)),
        _return(full("WA", tax=1_554_000, income=50_000_000), away("OR", (1, 5), source=10_000_000, double=10_000_000, paid=800_000)),
        _return(full("WA", tax=1_554_000, income=50_000_000), away("OR", (1, 5), source=10_000_000, double=0, paid=800_000)),
        _return(part("WA", (1, 1), status="no_income_tax", tax=504_000), away("OR", (1, 2), source=35_000_000, double=35_000_000, paid=400_000)),
        _return(part("WA", (1, 1), status="no_income_tax", tax=0), away("OR", (1, 2), source=35_000_000, double=35_000_000, paid=400_000)),
        _return(part("WA", (5, 10)), part("NC", (5, 10)), away("CA")),
        _return(part("WA", (5, 10)), part("NC", (5, 10)), away("CA", **paid)),
        _return(full("CA"), away("WA")),
        _return(full("CA"), away("WA", **paid)),
        _return(full("CA"), away("WA", (3, 10)), away("NY")),
        _return(arkansas, away("NY")),
        _return(arkansas, away("NY"), away("GA", (3, 10), tax=90_000)),
        _return(arkansas, away("NY"), away("GA", (3, 10), tax=0)),
        _return(arkansas, away("WA"), away("DC", (3, 10), tax=0)),
        _return(arkansas, away("NY", **_listed("AR", **paid)), away("GA", (3, 10), tax=90_000), away("NC", (3, 10))),
        _return(full("AR", formBase=True), away("NY"), away("GA", (3, 10), tax=90_000)),
        _return(part("AR", (9, 10), formBase=True, group=arkansas["group"]), away("NY"), away("GA", (3, 10), tax=90_000)),
        _return(full("CA", formBase=True, group=arkansas["group"]), away("NY"), away("GA", (3, 10), tax=90_000)),
        _return(
            full("NY", formBase=True, base=20_500_000),
            away("NC", (0, 1), tax=0, taxable=0, source=0, ptetExclusion=10_000_000, preExclusionRatio=[1, 2], preExclusionSource=10_000_000),
            elections=[["NC", 500_000, 0]],
        ),
        _return(full("NY", formBase=True, base=0, ownForm=dict(perCent=0, flat={"NY": 0, "NC": 40_000})), away("NC", (4, 10))),
        _return(full("NY", formBase=True, base=1, ownForm=dict(perCent=0, flat={"NC": 40_000})), away("NC", (4, 10))),
        _return(full("CO", **_listed("GA", entity=0)), away("GA", (1, 2), preExclusionRatio=[11, 21]), elections=[["GA", 50_000, 0]]),
        _return(full("CO"), away("GA", (0, 1), tax=0, taxable=0, source=0, preExclusionRatio=[4, 10]), elections=[["GA", 1, 0]]),
        _return(
            full("AR", formBase=True),
            away("NC", (0, 1), tax=0, taxable=0, source=0, ptetExclusion=4_000_000, preExclusionRatio=[4, 10], preExclusionSource=4_000_000),
            elections=[["NC", 180_000, 0]],
        ),
    ]


def _part_year_returns() -> list[dict]:
    paid = dict(double=3_000_000, paid=90_000)
    rich = dict(tax=90_000_000)
    return [
        _return(part("CA"), part("NY", (4, 10))),
        _return(part("CA"), part("NY", (6, 10))),
        _return(part("CA", (9, 10)), part("NY", (8, 10))),
        _return(part("CA", (3, 10)), part("NY", (9, 10))),
        _return(part("CA")),
        _return(part("CA"), full("NY")),
        *[_return(part("CA", (1, 2), **rich), part("NY", ratio, **rich)) for ratio in ((501, 1_000), (5_005, 10_000), (1_001, 1_998), (1_003, 2_000), (1_005, 2_000))],
        _return(part("CA"), part("NY", (6, 10)), wageShares={"CA": [1, 2], "NY": [1, 2]}),
        _return(part("CA"), part("NY", (6, 10)), wageShares={"CA": [7, 10]}),
        _return(part("NC"), part("NY", (6, 10)), part("SC", (3, 10))),
        _return(part("NC", **paid), part("NY", (6, 10)), part("SC", (3, 10))),
        _return(part("CA", **paid), part("NY", (6, 10))),
        _return(part("CA"), part("NY", (6, 10), **paid)),
        _return(part("CA", paid=5_000), part("NY", (6, 10), double=2_000_000)),
        _return(part("CA", double=2_000_000), part("NY", (6, 10), paid=5_000)),
        _return(part("CA"), part("NY", (6, 10), double=2_000_000)),
        _return(part("CA"), part("NY", (6, 10), paid=5_000)),
        _return(part("CA", double=1_000_000, paid=4_000), part("NY", (6, 10), **paid)),
        _return(part("CA", **_listed("NY", **paid)), part("NY", (6, 10))),
        _return(part("CA"), part("NY", (6, 10), **_listed("CA", **paid))),
        _return(part("CA", **_listed("NY", **paid)), part("NY", (6, 10), **_listed("CA", double=1_000_000))),
        _return(part("CA", **_listed("SC", **paid)), part("NY", (6, 10), **_listed("SC", **paid))),
        _return(part("CA"), part("VA", (6, 10))),
        _return(part("NC"), part("WA", (6, 10))),
        _return(part("WA"), part("WI", (6, 10))),
        _return(part("NC"), part("NY", (6, 10)), part("WA", (6, 10))),
        _return(part("WA"), part("WI", (6, 10)), part("WV", (6, 10))),
        _return(part("NC", **paid), part("NY", (6, 10)), part("WA", (3, 10))),
        _return(part("OR"), part("WA", (6, 10), **paid)),
        _return(part("WA", (6, 10), **paid), part("WI", (6, 10))),
        _return(part("OR"), part("NY", (4, 10)), part("WA", (6, 10), **paid)),
        _return(
            part("CO", (7, 10), preExclusionRatio=[1, 10]),
            part("GA", (0, 1), tax=0, taxable=0, source=0, preExclusionRatio=[6, 10]),
            elections=[["GA", 30_000, 0]],
        ),
        _return(
            part("CO", (1, 2)),
            part("GA", (0, 1), tax=0, taxable=0, source=0, preExclusionRatio=[1, 4]),
            part("NY", (1, 2)),
            elections=[["GA", 30_000, 0]],
        ),
        _return(
            part("AR", (7, 10), preExclusionRatio=[1, 10]),
            part("GA", (0, 1), tax=0, taxable=0, source=0, preExclusionRatio=[6, 10]),
            elections=[["GA", 30_000, 0]],
        ),
    ]


def _both_modes(rows: list[dict]) -> list[dict]:
    return [{**row, "mode": mode} for mode in ROUNDING_MODES for row in rows]


def cases() -> dict[str, list[dict]]:
    return {
        "stateOstcDrafts": _both_modes(draft_cases()),
        "stateOstcShares": _both_modes(_shares()),
        "stateOstcCredits": _both_modes([*_nonresident_returns(), *_part_year_returns()]),
    }
