"""Synthetic Form 8962 rows: poverty-line edges, shared policies, and the alternative computation for a year of marriage."""

from __future__ import annotations

from common import ROUNDING_MODES
from form_8962 import FORM_8962_FPL

FPL_2025, FPL_2026 = (FORM_8962_FPL[year]["contiguous"][0] for year in (2025, 2026))
PAIR_2025 = sum(FORM_8962_FPL[2025]["contiguous"])


def household(agi, status="single", size=1, year=2025, **fields):
    return {"year": year, "status": status, "region": "contiguous", "familySize": size, "agi": agi, **fields}


def couple(agi, months, taxpayer, spouse, *, marriage_month=2, status="mfj", **fields):
    marriage = {"month": marriage_month, "taxpayer": taxpayer, "spouse": spouse}
    return household(agi, status, 2, months=months, marriage=marriage, **fields)


def coverage_rows():
    plan = [600_000, 600_000, 500_000]
    return [
        *[household(3_000_000, "mfs", year=year, annual=plan) for year in (2025, 2026)],
        household(3_000_000, "mfs", annual=plan, mfsException=True),
        household(9_000_000, "mfs", annual=plan),
        household(FPL_2025, annual=[600_000, 1, 0]),
        *[household(FPL_2025 - 1, annual=[600_000, 600_000, paid]) for paid in (0, 1)],
        household(FPL_2025 - 1, months=[[10_000, 10_000, 1]]),
        household(FPL_2025 - 1, annual=[100_000, 100_000, 10_000], months=[]),
        household(FPL_2025 - 1), household(3_000_000), household(0), household(-500_000, annual=[100_000, 100_000, 100_000]),
        household(20_000_000, annual=[10_000, 10_000, 10_000]), household(20_000_000, months=[[100_000, 10_000, 0]]),
        household(3_000_000, months=[[0, 100_000, 0], [100_000, 0, 20_000], [60_050, 90_050, 45_050]]),
        household(2_500_000, annual=plan, taxExemptInt=200_050, nontaxableSs=300_050, section911=400_050, depMagi=100_050),
        *[household(4 * FPL_2026 + cents, year=2026, annual=plan) for cents in (0, 1)],
        *[household(3_000_000, annual=[100_000, 100_000, 500_000], repaymentLimit=limit) for limit in (None, 0, 1, 250_000)],
        household(8_000_000, year=2026, months=[[100_000, 100_000, 100_000]], repaymentLimit=40_000),
        household(4 * FPL_2025 * 3, "mfs", annual=plan, repaymentLimit=5_000),
    ]


def shared_policy_rows():
    months = [[100_000, 100_000, 50_000], [200_000, 200_000, 50_000], [33_333, 44_445, 11_111]]
    shares = ([(1, 5_000), (1, 5_000)], [(1, 5_000), (1, 2_500)], [(1, 5_000), (3, 3_333)], [(2, 0)], [(3, 10_000)], [(4, 5_000)], [(3, 1)])
    return [household(2_000_000, months=months, shares=[{"month": number, "bps": bps} for number, bps in entry]) for entry in shares] + [
        household(FPL_2025 - 1, months=[[100_000, 100_000, 50_000]], shares=[{"month": 1, "bps": 0}]),
        household(2_000_000, annual=[600_000, 600_000, 500_000], shares=[{"month": 1, "bps": 5_000}]),
    ]


def marriage_rows():
    even = [[60_000, 120_000, 55_000]] * 2
    example = [[150_000, 126_600, 79_400]] * 7 + [[135_000, 116_700, 57_300]] * 5
    cliffs_2026 = [2 * percent * FPL_2026 // 100 + cents for percent in (50, 100, 133, 400) for cents in (-2, -1, 0, 1, 2)]
    return [
        *[couple(12_000_000, even, 2, 1, status=status) for status in ("mfj", "qss", "single", "mfs")],
        household(11_700_000, "mfj", 4, months=example, marriage={"month": 7, "taxpayer": 1, "spouse": 3}),
        *[couple(20_000_000, [plan], 1, 1) for plan in ([100_000, 120_000, 90_000], [10_000, 50_000, 9_000], [100_000, 50_000, 40_000], [100_000, 50_000, 60_000])],
        *[couple(6_000_000, [plan], 4, 4) for plan in ([10_000, 28_000, 9_000], [100_000, 30_000, 29_000])],
        *[couple(12_000_000, [plan], 1, 1) for plan in ([100_000, 100_000, 50_000], [100_001, 100_001, 90_001], [100_000, 100_000, 15_000])],
        *[couple(12_000_000, [[200_000, 200_000, 180_000]] * 3, 1, 1, marriage_month=month) for month in (1, 2, 3, 12)],
        *[couple(12_000_000, [[200_000, 200_000, 180_000]] * 3, one, two) for one, two in ((1, 4), (4, 1), (3, 3))],
        *[couple(agi, [[200_000, 200_000, 180_000]], 1, 4) for agi in (0, -100, 1, 300, 2 * FPL_2025 - 2, 2 * FPL_2025, 4_518_001, 7_530_150)],
        couple(3 * PAIR_2025, [[200_000, 230_000, 195_000]] * 4, 1, 2, marriage_month=3, shares=[{"month": 2, "bps": 6_000}]),
        *[couple(agi, [[200_000, 200_000, 190_000]] * 2, one, two, year=2026) for agi in cliffs_2026 for one, two in ((1, 2), (2, 1), (1, 1))],
        couple(12_000_000, None, 1, 1, annual=[600_000, 600_000, 500_000]),
    ]


def premium_credit_months_cases():
    rows = [*coverage_rows(), *shared_policy_rows(), *marriage_rows()]
    return [{**row, "mode": mode} for mode in ROUNDING_MODES for row in rows]
