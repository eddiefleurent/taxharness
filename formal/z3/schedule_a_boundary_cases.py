"""Schedule A and Social Security replay rows on the edges of each statutory limit.

Rows are inputs only. `worksheet_expected("scheduleA")` and `social_security_expected`
compute every answer, so no expected value is typed in here.
"""

from __future__ import annotations

from common import ROUNDING_MODES, SCHEDULE_A_EXPENSES

__all__ = ["schedule_a_boundary_rows", "social_security_boundary_rows"]
INTEREST = 1_000_000
RATIO_EDGE = {"new": 75_037_518, "legacy": 100_050_025}
BASES = {"single": (2_500_000, 3_400_000), "hoh": (2_500_000, 3_400_000), "qss": (2_500_000, 3_400_000), "mfj": (3_200_000, 4_400_000), "mfs": (0, 0)}


def _boat(**fields) -> dict:
    return {"secondHomeBoatOrRv": {
        "hasSleepingSpace": True, "hasCookingFacilities": True, "hasToiletFacilities": True, "rentedDuringYear": False,
        "rentalDays": 0, "personalUseDays": 0, "interestCents": 0, "preDec2017Grandfathered": False, **fields,
    }}


def _easement(value: int, farmer: bool = False, carry: int = 0) -> dict:
    return {"conservationEasement": {"fairMarketValueCents": value, "qualifiedFarmerOrRancher": farmer, "priorYearCarryforwardCents": carry}}


def _life(value: int) -> dict:
    return {"lifeInsuranceGift": {"fairMarketValueCents": value, "costBasisCents": value, "charityIsOwnerAndBeneficiary": True}}


def _tax_specs() -> list[dict]:
    return [{"stateAndLocalTaxesCents": income, "stateAndLocalGeneralSalesTaxCents": sales, "niitAllocableStateTaxCents": 50_000}
            for income, sales in ((100_000, 100_000), (100_000, 100_100), (100_100, 100_000))]


def _mortgage_specs() -> list[dict]:
    pre, post, average = "mortgagePreDec2017AverageBalanceCents", "mortgagePostDec2017AverageBalanceCents", "mortgageAverageBalanceCents"
    new, legacy = RATIO_EDGE["new"], RATIO_EDGE["legacy"]
    balances = [
        {post: 1}, {post: 75_000_000}, {post: new}, {average: new}, {average: new, post: 1}, {post: new, average: 1},
        {pre: 120_000_000}, {pre: 120_000_000, post: 1}, {pre: 50_000_000, post: 1}, {pre: 50_000_000, post: 50_000_000},
        {pre: legacy}, {pre: legacy, post: 1}, {"mortgagePreDec2017Grandfathered": True, post: new}, {"mortgagePreDec2017Grandfathered": True},
        {average: new, **_boat()}, {average: legacy, **_boat(preDec2017Grandfathered=True, averageBalanceCents=1)},
        _boat(averageBalanceCents=100_000_000), _boat(averageBalanceCents=100_000_000, hasToiletFacilities=False),
        _boat(averageBalanceCents=120_000_000, preDec2017Grandfathered=True), _boat(averageBalanceCents=1, preDec2017Grandfathered=True),
    ]
    return [{"mortgageInterestCents": INTEREST, **held} for held in balances] + [{"mortgageInterestCents": 1, average: 750_000_000}]


def _boat_use_specs() -> list[dict]:
    loan = {"interestCents": 500_000}
    missing = [{key: False} for key in ("hasSleepingSpace", "hasCookingFacilities", "hasToiletFacilities")]
    rented = [{"rentedDuringYear": during, "rentalDays": days, "personalUseDays": personal} for during, days, personal in (
        (False, 1, 0), (True, 0, 0), (True, 100, 14), (True, 100, 15), (True, 149, 15), (True, 150, 15), (True, 151, 15), (True, 160, 15), (True, 200, 20), (True, 199, 20),
    )]
    return [_boat(**loan, **facts) for facts in (*missing, *rented)]


def _charity_specs() -> list[dict]:
    cash = "charitableCashCents"
    return [
        _easement(6_000_000), {cash: 6_000_000, **_easement(1_000_000)}, {cash: 100_000, **_easement(20_000)}, {cash: 10_000, **_easement(20_000)},
        {cash: 100_000, **_easement(100_000)}, _easement(50_000), _easement(50_100), {cash: 20_000, **_easement(100_000, True)},
        {cash: 100_000, **_easement(100_000, True)}, {cash: 10_000, **_easement(20_000, True)}, _life(100_000), _life(50_000), _life(6_000_000),
        {cash: 6_000_000, **_life(1_000_000)}, {"charitableNonCashCents": 2_000_000, **_life(4_000_000)},
        _easement(0, False, 5_000_000), _easement(2_000_000, False, 4_000_000), _easement(6_000_000, False, 1_000_000),
        {cash: 6_050_000, **_easement(4_000_000, True)}, {cash: 5_000_000, **_life(1_000_000), **_easement(5_000_000, True)},
    ]


def schedule_a_boundary_rows(tables: list[dict]) -> list[dict]:
    rows = []
    for table in tables:
        if table["status"] != "single" or table["year"] not in (2025, 2026):
            continue
        premiums = [(agi, paid) for agi in (9_999_999, 10_000_000, 10_000_001, 10_100_000, 10_100_001, 10_900_000, 10_900_001) for paid in (0, 1, 100_000)]
        specs = [(10_000_000, spec) for spec in (*_tax_specs(), *_mortgage_specs(), *_boat_use_specs(), *_charity_specs())]
        specs += [(agi, {"mortgageInsurancePremiumsCents": paid}) for agi, paid in premiums]
        rows += [{
            "year": table["year"], "status": "single", "mode": mode, "agi": agi, "incomeBeforeItemizing": agi, "ordinary": table["ordinary"],
            "expenses": {**dict.fromkeys(SCHEDULE_A_EXPENSES, 0), **spec},
        } for mode in ROUNDING_MODES for agi, spec in specs]
    return rows


def social_security_boundary_rows() -> list[dict]:
    rows = []
    for mode in ROUNDING_MODES:
        for status, (base, adjusted) in BASES.items():
            row = {"year": 2025, "taxExemptInt": 0, "mode": mode, "status": status}
            rows += [{**row, "gross": gross, "magiExSs": 500_050, "mfsLivedApart": None} for gross in (-100, -1, 0, 1, 2_400_050)]
            for living_apart in (True, False) if status == "mfs" else (None,):
                edges = (2_500_000, 3_400_000) if living_apart else (base, adjusted)
                rows += [{**row, "gross": 2_000_000, "magiExSs": edge - 1_000_000 + step, "mfsLivedApart": living_apart} for edge in edges for step in range(7)]
    return rows
