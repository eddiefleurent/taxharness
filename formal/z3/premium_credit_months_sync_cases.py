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
    alone = (FPL_2025, 1)
    edges_2026 = [(4 * FPL_2026 + 1, 1), (4 * FPL_2026, 1), (FPL_2026 - 1, 1), (FPL_2026, 1), (0, 1), (-100, 1), (3_000_000, 1)]
    return [
        *[couple(12_000_000, even, (3_000_000, 2), (2_000_000, 1), status=status) for status in ("mfj", "qss", "single", "mfs")],
        couple(20_000_000, [[100_000, 120_000, 90_000]] * 2, alone, (10_000_000, 1)),
        couple(12_000_000, [[100_000, 100_000, 50_000]], alone, alone),
        couple(12_000_000, [[100_001, 100_001, 90_001]], alone, (4_000_000, 1)),
        couple(20_000_000, [[10_000, 50_000, 9_000]], alone, alone),
        couple(20_000_000, [[100_000, 50_000, 40_000]], alone, alone),
        couple(20_000_000, [[100_000, 50_000, 60_000]], alone, alone),
        couple(12_000_000, [[100_000, 100_000, 15_000]], (2_000_000, 1), (2_000_000, 1)),
        *[couple(12_000_000, [[100_000, 100_000, 90_000]], (2_000_000, 1), (2_000_000, 1), marriage_month=month) for month in (1, 2, 12)],
        *[couple(12_000_000, [[100_000, 100_000, 90_000]] * 3, (2_000_000, size), (2_500_000, 1), marriage_month=3) for size in (1, 2, 3)],
        couple(3 * PAIR_2025, [[100_000, 130_000, 95_000]] * 4, (2_000_000, 1), (6_000_000, 2), marriage_month=3, shares=[{"month": 2, "bps": 6_000}]),
        *[couple(15_000_000, [[200_000, 200_000, 90_000]], one, two, year=2026) for one in edges_2026 for two in edges_2026[:4]],
        couple(12_000_000, None, alone, alone, annual=[600_000, 600_000, 500_000]),
    ]


def premium_credit_months_cases():
    rows = [*coverage_rows(), *shared_policy_rows(), *marriage_rows()]
    return [{**row, "mode": mode} for mode in ROUNDING_MODES for row in rows]
