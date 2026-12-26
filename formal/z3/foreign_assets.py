"""Bounded Z3 proofs and concrete evaluator for Form 8938 and FBAR thresholds and Schedule B Part III answers."""

from __future__ import annotations

from z3 import And, Ints, IntVal, Not, Or

from common import concrete_values

FORM_8938_CENTS = {
    (False, False): (5_000_000, 7_500_000),
    (False, True): (10_000_000, 15_000_000),
    (True, False): (20_000_000, 30_000_000),
    (True, True): (40_000_000, 60_000_000),
}
FBAR_CENTS = 1_000_000


def _share(asset: dict, value: int, status: str) -> int:
    return (value + 1) // 2 if asset["owner"] == "joint" and status == "mfs" else value


def foreign_assets_model(
    year_end,
    max_value,
    primary_fbar,
    spouse_fbar,
    abroad: bool,
    joint: bool,
    *,
    strict: bool = True,
):
    year_end_cap, any_time_cap = FORM_8938_CENTS[(abroad, joint)]
    over = (lambda v, cap: v > cap) if strict else (lambda v, cap: v >= cap)
    return {
        "form8938": Or(
            over(year_end, IntVal(year_end_cap)), over(max_value, IntVal(any_time_cap))
        ),
        "fbar": Or(
            over(primary_fbar, IntVal(FBAR_CENTS)),
            over(spouse_fbar, IntVal(FBAR_CENTS)),
        ),
    }


def foreign_assets_expected(case: dict) -> dict:
    status = case["status"]
    includes_spouse = status == "mfj"
    assets = [a for a in case["assets"] if includes_spouse or a["owner"] != "spouse"]
    specified = [a for a in assets if a["interest"] == "financial_interest"]
    accounts = [a for a in assets if a["kind"] == "financial_account"]
    year_end = sum(_share(a, a["yearEnd"], status) for a in specified)
    max_value = sum(_share(a, a["max"], status) for a in specified)
    primary = sum(a["max"] for a in accounts if a["owner"] in ("primary", "joint"))
    spouse = (
        sum(a["max"] for a in accounts if a["owner"] in ("spouse", "joint"))
        if includes_spouse
        else 0
    )
    abroad = case["qualifiesAbroad"] if case["abroad"] is None else case["abroad"]
    m = foreign_assets_model(
        IntVal(year_end),
        IntVal(max_value),
        IntVal(primary),
        IntVal(spouse),
        abroad,
        status == "mfj",
    )
    v = concrete_values(m)
    countries = (
        sorted({a["country"] for a in accounts if a.get("country")})
        if v["fbar"]
        else []
    )
    return {
        "form8938": [bool(v["form8938"]), year_end, max_value],
        "thresholds": [abroad, *FORM_8938_CENTS[(abroad, status == "mfj")]],
        "fbar": [
            primary,
            spouse,
            bool(v["fbar"]),
            primary > FBAR_CENTS,
            spouse > FBAR_CENTS,
        ],
        "scheduleB": [len(accounts) > 0, countries],
        "income": sum(a["income"] for a in specified),
    }


def foreign_assets_cases() -> list[dict]:
    def a(
        owner="primary",
        kind="financial_account",
        interest="financial_interest",
        mx=0,
        ye=0,
        country=None,
        income=0,
    ):
        asset = {
            "owner": owner,
            "kind": kind,
            "interest": interest,
            "max": mx,
            "yearEnd": ye,
            "income": income,
        }
        if country:
            asset["country"] = country
        return asset

    def c(status, abroad, assets, qualifies_abroad=False):
        return {
            "status": status,
            "abroad": abroad,
            "qualifiesAbroad": qualifies_abroad,
            "assets": assets,
        }

    at_thresholds = [
        c(status, abroad, [a("joint", mx=any_time + 1, ye=0, country="PT")])
        for (abroad, joint), (_, any_time) in FORM_8938_CENTS.items()
        for status in (("mfj",) if joint else ("single", "hoh", "mfs"))
    ] + [
        c(status, abroad, [a("joint", mx=year_end + extra, ye=year_end + extra)])
        for (abroad, joint), (year_end, _) in FORM_8938_CENTS.items()
        for status in (("mfj",) if joint else ("single", "hoh"))
        for extra in (0, 1)
    ]
    from_form_2555 = [
        c(status, abroad, [a(mx=25_000_000, ye=15_000_000)], qualifies)
        for status in ("single", "mfj")
        for abroad in (None, False, True)
        for qualifies in (False, True)
    ]
    return [
        *at_thresholds,
        *from_form_2555,
        c("single", False, [a(mx=7_500_000, ye=5_000_000, country="DE")]),
        c("single", False, [a(mx=7_500_001, ye=1, country="DE")]),
        c("single", False, [a(mx=5_000_001, ye=5_000_001)]),
        c(
            "hoh",
            True,
            [
                a(mx=30_000_000, ye=20_000_000, country="FR"),
                a(interest="signature_authority_only", mx=99_000_000),
            ],
        ),
        c("hoh", True, [a(mx=30_000_001, ye=0, country="FR")]),
        c(
            "mfj",
            False,
            [
                a(mx=10_000_000, ye=8_000_000, country="JP"),
                a("spouse", mx=5_000_001, ye=2_000_001, country="CH"),
            ],
        ),
        c("mfj", True, [a("joint", mx=60_000_000, ye=40_000_000, country="MX")]),
        c("mfj", True, [a("joint", mx=60_000_001, ye=0, country="MX")]),
        c(
            "mfs",
            False,
            [
                a("joint", mx=15_000_001, ye=10_000_001, country="GB"),
                a("spouse", mx=50_000_000),
            ],
        ),
        c("mfs", True, [a("joint", mx=60_000_001, ye=0, country="GB")]),
        c("single", False, [a(mx=1_000_000, ye=1_000_000, country="CA")]),
        c(
            "single",
            False,
            [
                a(mx=600_000),
                a(interest="signature_authority_only", mx=400_001, country="CA"),
            ],
        ),
        c(
            "mfj",
            False,
            [
                a("spouse", mx=1_000_001, country="IT"),
                a(kind="other_specified_asset", mx=80_000_000, ye=80_000_000, income=5),
            ],
        ),
        c(
            "single",
            False,
            [
                a(kind="other_specified_asset", mx=5_000_000, ye=5_000_000, income=100),
                a(mx=0, country="NZ"),
            ],
        ),
        c("single", False, []),
        c(
            "mfj",
            False,
            [a("spouse", mx=1_000_000, country="AU"), a(mx=1_000_000, country="AU")],
        ),
        c(
            "mfj",
            False,
            [a("spouse", mx=1_000_001, country="AU"), a(mx=1_000_000, country="AU")],
        ),
    ]


def prove_foreign_assets(prove, expect_counterexample) -> None:
    year_end, max_value, primary, spouse = Ints("fa8938Ye fa8938Max faFbarP faFbarS")
    domain = And(
        year_end >= 0,
        max_value >= year_end,
        primary >= 0,
        spouse >= 0,
        year_end <= 10**10,
        max_value <= 10**10,
    )
    for abroad in (False, True):
        for joint in (False, True):
            m = foreign_assets_model(
                year_end, max_value, primary, spouse, abroad, joint
            )
            cap_ye, cap_any = FORM_8938_CENTS[(abroad, joint)]
            label = (
                f"{'abroad' if abroad else 'domestic'} {'joint' if joint else 'other'}"
            )
            prove(
                f"Form 8938 {label} required exactly above either threshold",
                [
                    domain,
                    m["form8938"] != Or(year_end > cap_ye, max_value > cap_any),
                ],
            )
            prove(
                f"Form 8938 {label} never required at or below both thresholds",
                [
                    domain,
                    year_end <= cap_ye,
                    max_value <= cap_any,
                    m["form8938"],
                ],
            )
    m = foreign_assets_model(year_end, max_value, primary, spouse, False, False)
    prove(
        "FBAR required exactly when a person's aggregate maximum exceeds $10,000",
        [
            domain,
            m["fbar"] != Or(primary > FBAR_CENTS, spouse > FBAR_CENTS),
        ],
    )
    lax = foreign_assets_model(
        year_end, max_value, primary, spouse, False, False, strict=False
    )
    expect_counterexample(
        "FBAR filed at exactly $10,000", [domain, lax["fbar"], Not(m["fbar"])]
    )
    abroad_joint = foreign_assets_model(
        year_end, max_value, primary, spouse, True, True
    )
    prove(
        "abroad joint Form 8938 thresholds are never stricter than domestic joint",
        [
            domain,
            abroad_joint["form8938"],
            Not(
                foreign_assets_model(year_end, max_value, primary, spouse, False, True)[
                    "form8938"
                ]
            ),
        ],
    )
