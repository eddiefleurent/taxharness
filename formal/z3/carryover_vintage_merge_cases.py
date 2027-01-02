"""Replay cases for carryover-vintage-merge.ts."""
from __future__ import annotations


def _v(basket: str, year: int, cents: int) -> dict:
    return dict(basket=basket, taxYear=year, amountCents=cents)


def carryover_vintage_merge_sync_cases() -> list[dict]:
    cases: list[dict] = []
    cases.append(dict(kind="mergeVintages", existing=None, incoming=None, options=dict(policy="keep_existing")))
    cases.append(dict(kind="mergeVintages", existing=[_v("passive", 2023, 100)], incoming=[], options=dict(policy="keep_existing")))
    cases.append(dict(kind="mergeVintages", existing=[], incoming=[_v("passive", 2023, 100)], options=dict(policy="keep_existing", existingScalars=dict(priorForeignTaxCreditCarryforwardCents=500))))
    cases.append(dict(
        kind="mergeVintages",
        existing=[_v("passive", 2023, 100)],
        incoming=[_v("passive", 2023, 200), _v("general", 2022, 300), _v("foreign_branch", 2021, 400)],
        options=dict(
            policy="keep_existing",
            existingScalars=dict(
                priorForeignTaxCreditCarryforwardCents=0,
                priorForeignGeneralTaxCreditCarryforwardCents=100,
                priorForeignBranchTaxCreditCarryforwardCents=200,
            ),
        ),
    ))
    cases.append(dict(
        kind="mergeVintages",
        existing=[_v("passive", 2023, 100), _v("passive", 2023, 200), _v("general", 2022, 50)],
        incoming=[_v("passive", 2023, 300), _v("general", 2022, 75), _v("foreign_branch", 2024, 90)],
        options=dict(policy="keep_existing"),
    ))
    cases.append(dict(
        kind="mergeVintages",
        existing=[_v("passive", 2023, 100), _v("passive", 2023, 200), _v("general", 2022, 50)],
        incoming=[_v("passive", 2023, 500), _v("passive", 2023, 600), _v("foreign_branch", 2024, 90)],
        options=dict(policy="overwrite_incoming", existingScalars=dict(priorForeignTaxCreditCarryforwardCents=999)),
    ))
    cases.append(dict(
        kind="mergeVintages",
        existing=[_v("passive", 2023, 100)],
        incoming=[_v("passive", 2023, 100)],
        options=dict(policy="overwrite_incoming"),
    ))
    exact_32_ex = [_v("passive", 2000 + i, 100) for i in range(30)]
    cases.append(dict(
        kind="mergeVintages",
        existing=exact_32_ex,
        incoming=[_v("general", 2024, 100), _v("general", 2025, 100)],
        options=dict(policy="keep_existing", taxYear=2025),
    ))
    consolidate_ex = [_v("passive", 2020, 100), _v("passive", 2020, 200)] + [_v("general", 1995 + i, 50) for i in range(29)]
    cases.append(dict(
        kind="mergeVintages",
        existing=consolidate_ex,
        incoming=[_v("foreign_branch", 2024, 10), _v("foreign_branch", 2024, 20), _v("foreign_branch", 2025, 30)],
        options=dict(policy="keep_existing", taxYear=2025),
    ))
    prune_ex = [_v("passive", 2012, 100), _v("general", 2010, 200), _v("foreign_branch", 2015, 300)] + [
        _v(("passive", "general", "foreign_branch")[i % 3], 2016 + (i // 3), 10) for i in range(29)
    ]
    cases.append(dict(
        kind="mergeVintages",
        existing=prune_ex,
        incoming=[_v("passive", 2011, 50), _v("general", 2026, 60), _v("foreign_branch", 2027, 70), _v("passive", 2028, 80)],
        options=dict(policy="keep_existing", taxYear=2025),
    ))
    cases.append(dict(
        kind="mergeVintages",
        existing=[_v(("passive", "general", "foreign_branch")[i % 3], 2016 + (i // 3), 10) for i in range(32)],
        incoming=[_v("passive", 2030, 50)],
        options=dict(policy="keep_existing"),
    ))
    cases.append(dict(
        kind="mergeVintages",
        existing=None,
        incoming=[_v("passive", 2022, 100), _v("general", 2022, 200), _v("foreign_branch", 2022, 300)],
        options=dict(policy="keep_existing", existingScalars=dict()),
    ))
    cases.append(dict(
        kind="mergeVintages",
        existing=[],
        incoming=[_v("passive", 2022, 100), _v("general", 2022, 200), _v("foreign_branch", 2022, 300)],
        options=dict(
            policy="keep_existing",
            existingScalars=dict(
                priorForeignTaxCreditCarryforwardCents=1,
                priorForeignGeneralTaxCreditCarryforwardCents=1,
                priorForeignBranchTaxCreditCarryforwardCents=0,
            ),
        ),
    ))
    cases.append(dict(
        kind="mergeVintages",
        existing=[],
        incoming=[_v("general", 2022, 200), _v("foreign_branch", 2022, 300)],
        options=dict(
            policy="keep_existing",
            existingScalars=dict(
                priorForeignGeneralTaxCreditCarryforwardCents=0,
                priorForeignBranchTaxCreditCarryforwardCents=1,
            ),
        ),
    ))
    cases.append(dict(
        kind="mergeVintages",
        existing=[_v(("passive", "general", "foreign_branch")[i % 3], 2016 + (i // 3), 10) for i in range(33)],
        incoming=[_v("passive", 2030, 50)],
        options=dict(policy="keep_existing"),
    ))
    cases.append(dict(
        kind="mergeVintages",
        existing=(
            [_v("general", 2014, 10), _v("foreign_branch", 2014, 30), _v("passive", 2013, 20)]
            + [_v(("passive", "general", "foreign_branch")[i % 3], 2016 + (i // 3), 10) for i in range(29)]
        ),
        incoming=[_v("passive", 2027, 50), _v("general", 2028, 60)],
        options=dict(policy="keep_existing", taxYear=2025),
    ))
    cases.append(dict(
        kind="mergeVintages",
        existing=(
            [_v("passive", 2013, 20)]
            + [_v(("passive", "general", "foreign_branch")[i % 3], 2016 + (i // 3), 10) for i in range(31)]
        ),
        incoming=[_v("passive", 2027, 50)],
        options=dict(policy="keep_existing", taxYear=2025),
    ))
    cases.append(dict(
        kind="mergeVintages",
        existing=(
            [_v("passive", 2013, 20)]
            + [_v(("passive", "general", "foreign_branch")[i % 3], 2016 + (i // 3), 10) for i in range(31)]
        ),
        incoming=[_v("general", 2012, 50)],
        options=dict(policy="keep_existing", taxYear=2025),
    ))
    cases.append(dict(
        kind="mergeVintages",
        existing=[_v("passive", 2020, 10), _v("passive", 2020, 20)] + [_v(("passive", "general", "foreign_branch")[i % 3], 2016 + (i // 3), 10) for i in range(29)],
        incoming=[_v("general", 2030, 50)],
        options=dict(policy="keep_existing"),
    ))
    cases.append(dict(
        kind="mergeVintages",
        existing=(
            [_v("passive", 2013, 20)]
            + [_v(("passive", "general", "foreign_branch")[i % 3], 2016 + (i // 3), 10) for i in range(32)]
        ),
        incoming=[_v("general", 2012, 50)],
        options=dict(policy="keep_existing", taxYear=2025),
    ))
    cases.append(dict(
        kind="mergeVintages",
        existing=[_v("passive", 2021, 100), _v("general", 2022, 200)],
        incoming=[_v("passive", 2021, 101), _v("general", 2022, 200)],
        options=dict(policy="overwrite_incoming"),
    ))
    cases.append(dict(
        kind="mergeVintages",
        existing=[_v("passive", 2021, 100), _v("general", 2022, 200)],
        incoming=[_v("passive", 2021, 100), _v("general", 2022, 201)],
        options=dict(policy="overwrite_incoming"),
    ))
    cases.append(dict(
        kind="mergeVintages",
        existing=(
            [_v(("passive", "general", "foreign_branch")[i % 3], 2000 + (i // 3), 10) for i in range(30)]
            + [_v("passive", 2020, 100), _v("passive", 2020, 0)]
        ),
        incoming=[_v("general", 2020, 0)],
        options=dict(policy="keep_existing", taxYear=2025),
    ))
    cases.append(dict(
        kind="mergeVintages",
        existing=(
            [_v("general", 2014, 10), _v("passive", 2013, 20), _v("foreign_branch", 2014, 30)]
            + [_v(("passive", "general", "foreign_branch")[i % 3], 2016 + (i // 3), 10) for i in range(29)]
        ),
        incoming=[_v("passive", 2027, 50), _v("general", 2028, 60)],
        options=dict(policy="keep_existing", taxYear=2025),
    ))
    for k in ("ftcPassive", "ftcGeneral", "ftcForeignBranch", "shortTerm", "passive"):
        cases.append(dict(kind="isFtcKind", carryKind=k))
    cases.append(dict(
        kind="mergeDated",
        merged=[
            dict(kind="ftcPassive", originYear=2022, amountCents=100, provenance="calculated"),
            dict(kind="ftcPassive", originYear=2021, amountCents=50, provenance="calculated"),
            dict(kind="ftcGeneral", originYear=2022, amountCents=200, provenance="calculated"),
        ],
        incoming=[
            dict(kind="shortTerm", originYear=2022, amountCents=999, provenance="calculated"),
            dict(kind="ftcPassive", amountCents=888, provenance="user_attested"),
            dict(kind="ftcPassive", originYear=2022, amountCents=150, provenance="calculated"),
            dict(kind="ftcGeneral", originYear=2022, amountCents=250, provenance="calculated"),
            dict(kind="ftcForeignBranch", originYear=2024, amountCents=300, provenance="calculated"),
            dict(kind="ftcForeignBranch", originYear=2024, amountCents=400, provenance="calculated"),
        ],
        policy="overwrite_incoming",
        cap=5,
    ))
    cases.append(dict(
        kind="mergeDated",
        merged=[dict(kind="ftcPassive", originYear=2022, amountCents=100, provenance="calculated")],
        incoming=[
            dict(kind="ftcPassive", originYear=2022, amountCents=300, provenance="calculated"),
            dict(kind="ftcPassive", originYear=2022, amountCents=400, provenance="calculated"),
        ],
        policy="overwrite_incoming",
        cap=1,
    ))
    return cases
