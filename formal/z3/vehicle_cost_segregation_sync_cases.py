"""Certified Bun-sync cases for src/tax/form-4562-vehicles-costseg.ts."""

from __future__ import annotations

from common import ROUNDING_MODES


def _asset(cost: int, segments: tuple[int, int, int] | None, completed: bool = True, **extra) -> dict:
    study = {"costSegregation": dict(zip(("fiveYearCents", "sevenYearCents", "fifteenYearCents"), segments, strict=True), studyCompleted=completed)} if segments else {}
    return {
        "activity": "scheduleC", "businessUsePercent": 100, "placedInServiceYear": 2025, "recoveryPeriodYears": 39, "bonusEligible": True,
        "costBasisCents": cost, "section179ElectedCents": 0, "priorDepreciationCents": 0, "priorYearSection179CarryforwardCents": 0, **study, **extra,
    }


def _expand_cases() -> list[dict]:
    rich = {
        "description": " Shop ", "convention": "MM", "method": "SL", "section179ElectedCents": 1_234_567, "priorDepreciationCents": 987_654,
        "priorExpensingCents": 345_678, "priorYearSection179CarryforwardCents": 222_333,
    }
    rows: list[dict] = []
    for mode in ROUNDING_MODES:
        groups = [
            [_asset(5_000_000, None, description="Plain")], [_asset(5_000_000, (0, 0, 0))], [_asset(0, (10_000, 0, 0))],
            [_asset(5_000_000, (10_000, 20_050, 0), False, description="  ")], [_asset(5_000_000, (10_000, 20_050, 0), False, description="Mill")],
            [_asset(50_000_000, (4_000_033, 2_500_051, 1_700_077), **rich), _asset(9_000_000, None), _asset(8_000_000, (100_000, 0, 0))],
            [_asset(50_000_000, (4_000_033, 2_500_051, 1_700_077), **rich, businessUsePercent=percent) for percent in (33.3333, 62.5, 0.01)],
            [_asset(6_000_000, (4_000_033, 2_500_051, 1_700_077), **rich)], [_asset(8_200_161, (4_000_033, 2_500_051, 1_700_077), **rich)],
            [_asset(9_000_000, (4_000_000, 0, 0), **{**rich, "section179ElectedCents": 90_000_000})], [_asset(9_000_000, (0, 4_000_000, 0), **rich)],
            [_asset(9_000_000, (0, 0, 4_000_000), **rich, bonusEligible=False)], [_asset(4_000_000, (0, 0, 4_000_000), **rich)],
            [_asset(9_000_000, (400_000, 300_000, 200_000), businessUsePercent=0, section179ElectedCents=50_000, priorYearSection179CarryforwardCents=70_000)],
            [_asset(9_000_000, (400_000, 300_000, 200_000), priorExpensingCents=0)],
        ]
        rows += [{"kind": "expand", "mode": mode, "assets": group} for group in groups]
    tiny = [
        [_asset(1, (1, 0, 0))], [_asset(900, (1, 0, 0))], [_asset(900, (0, 1, 0))], [_asset(900, (0, 0, 1))], [_asset(900, (899, 0, 0))],
        [_asset(900, (500, 200, 0), priorDepreciationCents=1)], [_asset(900, (500, 200, 0), priorExpensingCents=1)],
        [_asset(900, (500, 200, 0), section179ElectedCents=1)], [_asset(900, (500, 200, 0), priorYearSection179CarryforwardCents=1)],
        [_asset(900, (1, 0, 0), section179ElectedCents=700, priorYearSection179CarryforwardCents=5)],
        [_asset(900, (3, 0, 0), section179ElectedCents=700, priorYearSection179CarryforwardCents=9_000)],
        [_asset(7, (3, 3, 3), section179ElectedCents=4, priorDepreciationCents=5, priorExpensingCents=2)],
    ]
    return rows + [{"kind": "expand", "mode": "cents", "assets": group} for group in tiny]


def _vehicle_cases() -> list[dict]:
    rows: list[dict] = [{"kind": "classify", "asset": asset} for asset in (
        {}, *({"vehicleCategory": name, "gvwrLbs": 9_000} for name in ("none", "passenger_auto", "heavy_suv", "heavy_non_suv")),
        *({"gvwrLbs": weight} for weight in (0, 1, 6_000, 6_001, 14_000, 14_001)),
    )]
    for year, cap in ((2022, 2_700_000), (2023, 2_890_000), (2024, 3_050_000), (2025, 3_130_000), (2026, 3_200_000)):
        rows += [
            {"kind": "preRules", "asset": {"businessUsePercent": percent, **label}, "category": category, "eligible": eligible, "method": "200DB", "taxYear": year}
            for percent, label, category, eligible in (
                (80, {}, "none", 9_000_000), (20, {}, "none", 9_000_000), (50, {}, "heavy_suv", 9_000_000), (51, {"description": "Truck"}, "heavy_suv", 9_000_000),
                (49, {"description": "Van"}, "passenger_auto", 10), (50.5, {}, "passenger_auto", 9_000_000), (100, {}, "heavy_suv", cap), (100, {}, "heavy_suv", cap + 1), (100, {}, "heavy_non_suv", cap + 1),
            )
        ]

    def auto(placed: int, year: int, percent: float = 100, bonus_now: bool = True, amounts: tuple[int, int, int] = (900_000, 800_000, 3_000_000), mode: str = "cents", category: str = "passenger_auto", params_year: int | None = None) -> dict:
        return {
            "kind": "autoCap", "category": category, "placedYear": placed, "taxYear": year, "paramsYear": params_year or min(year, 2026), "businessUsePercent": percent,
            "bonusNow": bonus_now, "section179": amounts[0], "bonus": amounts[1], "macrs": amounts[2], "mode": mode,
        }

    rows += [auto(placed, year, bonus_now=flag) for placed in (2020, 2021, 2022, 2023, 2024, 2025, 2026) for year in (2022, 2023, 2024, 2025, 2026) for flag in (True, False)]
    rows += [auto(2025, 2025, percent, amounts=amounts, mode=mode) for mode in ROUNDING_MODES for percent in (50, 50.5, 51, 66.6667, 100) for amounts in ((0, 0, 9_000_000), (9_000_000, 5, 5), (100_000, 9_000_000, 5), (100_000, 200_000, 5_000))]
    rows += [auto(2025, 2025, amounts=(0, 0, macrs)) for macrs in (2_019_999, 2_020_000, 2_020_001)]
    rows += [auto(2025, 2025, category="heavy_suv"), auto(2027, 2027, params_year=2026), auto(2027, 2028, params_year=2025)]
    return rows


def _bonus_cases() -> list[dict]:
    dates = (None, "2024-06-01", "2025-01-19", "2025-01-20", "2025-06-01", "2025-12-31", "2026-01-01", "2026-12-31", "2027-01-01")
    rows: list[dict] = [
        {"kind": "bonus", "taxYear": year, "asset": {**({"acquisitionDate": acquired} if acquired else {}), **({"placedInServiceDate": placed} if placed else {}), **election}}
        for year in (2022, 2023, 2024, 2025, 2026) for acquired in dates for placed in (None, "2025-01-19", "2025-01-20", "2025-06-01")
        for election in ({}, {"bonusElection": "40_percent", "description": " Press "})
    ]
    rows += [{"kind": "placed", "fallbackYear": 2024, "asset": asset} for asset in (
        {}, {"placedInServiceYear": 2021}, {"placedInServiceDate": "bad", "placedInServiceYear": 2020},
        *({"placedInServiceDate": f"2023-{month}-15", "placedInServiceYear": 2020} for month in ("00", "01", "02", "07", "11", "12", "13", "99")),
    )]
    claims = [
        [], [("primary", False, 100)], [("primary", True, 40)], [("primary", True, 40), ("primary", False, 100)], [("primary", True, 40), ("spouse", False, 100)],
        [("primary", True, 40), ("primary", False, 99)], [("primary", True, 40), ("primary", False, 101)], [("spouse", True, 40), ("primary", False, 100), ("spouse", False, 100)],
        [("spouse", True, 40), ("primary", True, 40)],
    ]
    keys = ("owner", "electedForty", "bonusRatePercent")
    return rows + [{"kind": "election", "claims": [dict(zip(keys, claim, strict=True)) for claim in group]} for group in claims]


def vehicle_cost_segregation_sync_cases() -> list[dict]:
    return [*_expand_cases(), *_vehicle_cases(), *_bonus_cases()]
