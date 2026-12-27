"""Synthetic Form 4562 rows at recovery-schedule, IRC 179 limit, bonus and routing boundaries."""

from __future__ import annotations

from common import ROUNDING_MODES

LIVES = (3, 5, 7, 10, 15, 20, 27.5, 39)
CONTEXT = {"defaultScheduleCOwner": "primary", "scheduleCNetProfitBefore179Cents": 50_000_000, "w2WagesCents": 10_000_000}
CONFIRMED = {"bonusEligible": True, "acquisitionDate": "2025-03-01"}
TRANSITION = {"bonusEligible": True, "acquisitionDate": "2025-01-10"}


def asset(cost, life=5, placed="2025-06-15", **extra):
    return {
        "activity": "scheduleC", "costBasisCents": cost, "businessUsePercent": 100, "recoveryPeriodYears": life, "bonusEligible": False,
        "section179ElectedCents": 0, "priorDepreciationCents": 0, "priorYearSection179CarryforwardCents": 0,
        **({"placedInServiceDate": placed} if placed else {}), **extra,
    }


def row(assets=(), *, carried=0, year=2025, status="single", mode="cents", wages=True, surviving=False, **context):
    given = {"assets": list(assets), "priorYearSection179CarryforwardCents": carried, "includeW2WagesInSection179Limit": wages}
    return {"year": year, "status": status, "mode": mode, "survivingSpouse": surviving, "input": given, "context": {**CONTEXT, **context}}


def recovery_rows():
    rows = []
    for life in LIVES:
        ages = range(int(life) + 3) if life < 20 else (0, 1, 2, 7, 8, 19, 20, 21, 27, 28, 29, 38, 39, 40)
        for cost in (1, 2, 3, 7, 1_000_033):
            rows.append(row([asset(cost, life, f"{2025 - age}-06-15") for age in ages]))
        rows.append(row([asset(1_000_000, life, f"{2025 - age}-06-15") for age in ages], mode="wholeDollar"))
    for life, method in ((5, "SL"), (5, "150DB"), (15, "200DB"), (20, "SL"), (39, "200DB"), (27.5, "150DB")):
        rows.append(row([asset(1_000_033, life, f"{2025 - age}-09-15", method=method) for age in range(7)]))
    for life, convention in ((5, "MQ"), (20, "MQ"), (5, "MM"), (27.5, "MM"), (39, "HY")):
        for age in (0, 1, 5, 6):
            rows.append(row([asset(1_000_033, life, f"{2025 - age}-{month:02d}-15", convention=convention) for month in range(1, 13)]))
    rows.append(row([asset(1_000_000, 5, None), asset(1_000_000, 5, None, placedInServiceYear=2023), asset(1_000_000, 5, "2026-02-01")]))
    return rows


def basis_rows():
    rows = []
    for mode in ROUNDING_MODES:
        rows += [
            row([asset(1_000_000, businessUsePercent=percent) for percent in (0, 33.3333, 62.5, 80, 100)], mode=mode),
            row([asset(1_000_000, 5, "2021-06-01", priorDepreciationCents=500_000, priorExpensingCents=200_000)], mode=mode),
            row([asset(1_000_000, 5, "2021-06-01", priorDepreciationCents=500_000, priorExpensingCents=123_45)], mode=mode),
            row([asset(1_000_000, 5, "2021-06-01", priorDepreciationCents=100_000, priorExpensingCents=200_000)], mode=mode),
            row([asset(1_000_000, 5, "2024-06-01", priorDepreciationCents=990_000), asset(1_000_000, 3, "2020-03-01", priorDepreciationCents=9_000_000)], mode=mode),
            row([asset(1_000_000, 5, section179ElectedCents=200_000, **TRANSITION)], mode=mode),
            row([asset(1_000_000, 3, priorDepreciationCents=600_000, **TRANSITION)], mode=mode),
            row([asset(1_000_050, 7, section179ElectedCents=333_333, **TRANSITION)], mode=mode),
        ]
    return rows + [
        row([asset(1_000, section179ElectedCents=100, priorDepreciationCents=1_000)]),
        row([asset(1_000, section179ElectedCents=100, priorDepreciationCents=950)]),
        row([asset(1_000, section179ElectedCents=9_000)]),
        row([asset(27_500_000, 27.5, section179ElectedCents=500_000, bonusEligible=True), asset(0, 39, section179ElectedCents=1)]),
        row([asset(500_000, 5, "2026-02-01", section179ElectedCents=100_000, bonusEligible=True)]),
        row([asset(500_000, 5, "2024-02-01", section179ElectedCents=100_000, bonusEligible=True)]),
    ]


def bonus_rows():
    elected = {**CONFIRMED, "bonusElection": "40_percent"}
    pair = [asset(1_000_000, owner="spouse", **elected), asset(1_000_000, owner="primary", **CONFIRMED)]
    rows = [row([asset(1_000_000, 5, f"{year}-06-01", bonusEligible=True)], year=year) for year in (2022, 2023, 2024, 2025, 2026)]
    rows += [row(pair, status=status, surviving=surviving) for status, surviving in (("single", False), ("mfj", False), ("mfj", True), ("mfs", False))]
    return rows + [
        row([asset(cents, bonusEligible=True) for cents in (0, 1)]),
        row([asset(0, bonusEligible=True)]),
        row([asset(1, bonusEligible=True)]),
        row([asset(2, **TRANSITION), asset(1, **TRANSITION)]),
        row([asset(1_000_000, 5, "2024-06-01", bonusEligible=True)]),
    ]


def vehicle_rows():
    study = {"fiveYearCents": 2_000_000, "sevenYearCents": 300_000, "fifteenYearCents": 100_000, "studyCompleted": True}
    rows = []
    for mode in ROUNDING_MODES:
        rows += [
            row([asset(9_000_000, vehicleCategory="passenger_auto", section179ElectedCents=900_000, **CONFIRMED), asset(400_000, section179ElectedCents=400_000)], mode=mode),
            row([asset(9_000_000, 5, "2023-06-15", gvwrLbs=5_000)], mode=mode),
            row([asset(9_000_000, gvwrLbs=7_000, section179ElectedCents=9_000_000)], mode=mode),
            row([asset(9_000_000, gvwrLbs=7_000, section179ElectedCents=9_000_000, businessUsePercent=50, **CONFIRMED)], mode=mode),
            row([asset(10_000_000, 27.5, activity="scheduleE", description="Rental", section179ElectedCents=500_000, costSegregation=study, bonusEligible=True)], mode=mode),
            row([asset(10_000_000, 39, costSegregation={**study, "studyCompleted": False}, priorYearSection179CarryforwardCents=70_000)], mode=mode),
        ]
    return rows


def limit_rows():
    big = asset(450_000_000, 7, "2025-03-01", section179ElectedCents=200_000_000, bonusEligible=True, priorYearSection179CarryforwardCents=50_000)
    pair = [asset(150_000_000, section179ElectedCents=150_000_000), asset(150_000_000, section179ElectedCents=150_000_000)]
    rows = []
    for status in ("single", "hoh", "mfj", "mfs"):
        rows += [
            row([big], carried=100_000, status=status, scheduleCNetProfitBefore179Cents=900_000_000, k1Section179Cents=[50_000_000, 50_000_000]),
            row(pair, status=status, scheduleCNetProfitBefore179Cents=300_000_000),
            row([asset(1_000_000)], status=status),
            row([asset(1_000_000, section179ElectedCents=1)], status=status),
            row(status=status, k1Section179Cents=[1]),
            row(status=status, carried=1),
            row([asset(1_000_000, priorYearSection179CarryforwardCents=1)], status=status),
        ]
    for year, threshold, ceiling in ((2022, 270_000_000, 108_000_000), (2024, 305_000_000, 122_000_000), (2025, 400_000_000, 250_000_000), (2026, 409_000_000, 256_000_000)):
        for cost in (threshold, threshold + 1, threshold + ceiling - 1, threshold + ceiling, threshold + ceiling + 5):
            for status in ("single", "mfs"):
                rows.append(row([asset(cost, 5, f"{year}-06-01")], year=year, status=status, scheduleCNetProfitBefore179Cents=900_000_000, k1Section179Cents=[1]))
    return rows


def income_rows():
    machine = asset(1_000_000, section179ElectedCents=400_000, description="Press", activityIndex=3)
    rental = asset(1_000_000, activity="scheduleE", section179ElectedCents=300_000)
    rows = []
    for mode in ROUNDING_MODES:
        for profit in (-5_000_000, 0, 1, 520_000, 519_999, 520_100, 800_000):
            for wages in (True, False):
                rows.append(row([machine, rental], mode=mode, wages=wages, scheduleCNetProfitBefore179Cents=profit, w2WagesCents=100_000))
        rows += [
            row([machine], carried=250_000, mode=mode, scheduleCNetProfitBefore179Cents=700_000, w2WagesCents=0, k1Section179Cents=[100_000, 0, 30_000]),
            row([machine], carried=99_999, mode=mode, scheduleCNetProfitBefore179Cents=0, w2WagesCents=0, scheduleFNetProfitCents=200_000, activeK1BusinessIncomeCents=333_300),
            row([machine], mode=mode, scheduleCNetProfitBefore179Cents=900_000, w2WagesCents=0, scheduleFNetProfitCents=-200_000, activeK1BusinessIncomeCents=-50_000),
        ]
    bare = {"defaultScheduleCOwner": "primary", "scheduleCNetProfitBefore179Cents": 0, "w2WagesCents": 500_000}
    empty = {"year": 2025, "status": "single", "mode": "cents"}
    return rows + [
        {**empty, "context": bare},
        {**empty, "context": {**bare, "k1Section179Cents": []}},
        {**empty, "context": {**bare, "k1Section179Cents": [0, -100]}},
        {**empty, "context": {**bare, "k1Section179Cents": [-100, 200_000]}},
        {**empty, "context": {**bare, "k1Section179Cents": [700_000, 200_049]}, "mode": "wholeDollar"},
        row(),
        row(carried=100_000, wages=False, w2WagesCents=500_000, scheduleCNetProfitBefore179Cents=99_999),
        row(k1Section179Cents=[250_000_000], scheduleCNetProfitBefore179Cents=900_000_000),
        row(k1Section179Cents=[250_000_001], scheduleCNetProfitBefore179Cents=900_000_000),
    ]


def routing_rows():
    rentals = [asset(1_000_000, activity="scheduleE", **extra) for extra in ({}, {"activityIndex": 0}, {"activityIndex": 2}, {"activityIndex": 2}, {"activityIndex": 1})]
    owned = [asset(1_000_000), asset(2_000_000, owner="spouse"), asset(4_000_000, owner="primary")]
    return [row(rentals), row(rentals, carried=5_000), row([*owned, *rentals], carried=7_000)] + [
        row(owned, carried=30_000, status=status, surviving=surviving, defaultScheduleCOwner=owner)
        for owner in ("primary", "spouse")
        for status, surviving in (("single", False), ("mfj", False), ("mfj", True), ("mfs", False))
    ]


def macrs_section179_sync_cases():
    return [*recovery_rows(), *basis_rows(), *bonus_rows(), *vehicle_rows(), *limit_rows(), *income_rows(), *routing_rows()]
