"""Replay rows for the self-employed health deduction and premium tax credit agreement."""

from __future__ import annotations


def _shape(shape: str, premiums: int, limit: int, **credit) -> dict:
    return {"shape": shape, "premiums": premiums, "limit": limit, **credit}


def _shape_rows() -> list[dict]:
    rows = [_shape("steady", premiums, limit, credit=credit) for premiums, limit in ((900_000, 900_000), (900_000, 400_000), (400_000, 900_000), (900_000, 0), (0, 0)) for credit in (0, 1, 350_000, 600_000, 900_000, 950_000)]
    rows += [_shape("swing", 900_000, 900_000, at=899_999, above=above, below=0) for above in (98, 99, 100, 101, 600_000, 700_000)]
    rows += [_shape("swing", 900_000, 800_000, at=799_999, above=above, below=below) for above, below in ((100_050, 0), (100_099, 100_000), (100_099, 99_999), (100_100, 100_000), (500_000, 100_000))]
    rows += [_shape("shrink", 550_000 + base, 500_000 + gap, agreed=500_000, base=base) for base, gap in ((0, 1), (0, 10), (0, 1_000), (0, 10_000), (400_000, 1), (400_000, 100_000))]
    return rows + [_shape("slide", 9_000_000, 8_000_000, step=step, jump=jump) for step in (50, 98, 99, 100, 101, 20_000) for jump in (0, -step, 99 - step, 100 - step, -step - 99, -step - 100, -step - 500)]


def _policy(premium: int, benchmark: int, advance: int = 0, size: int = 1) -> dict:
    return {"familySize": size, "annual": {"enrollmentPremiumsCents": premium, "slcspCents": benchmark, "aptcCents": advance}}


def _monthly(premium: int, benchmark: int, advance: int = 0, count: int = 12, last: dict | None = None) -> dict:
    month = {"enrollmentPremiumsCents": premium, "slcspCents": benchmark, "aptcCents": advance}
    return {"familySize": 1, "months": [month] * (count - 1) + [{**month, **(last or {})}]}


def _home(profit: int, form: dict | None, paid: int | None, year: int = 2025, mode: str = "cents", **rest) -> dict:
    health = {} if paid is None else {"health": {"premiumsPaidCents": paid, **rest.pop("health", {})}}
    return {"taxYear": year, "status": "single", "mode": mode, "profit": profit, "interest": 0, "sep": 0, "form8962": form, **health, **rest}


def _steady_credit_rows(modes: tuple[str, ...]) -> list[dict]:
    """Income low enough, or high enough, that the credit does not move with the deduction."""
    rows = [_home(2_300_000, _policy(500_050, benchmark), 500_050, mode=mode) for benchmark in (0, 300_049, 500_050, 550_000) for mode in modes]
    rows += [_home(2_300_000, _policy(900_000, 600_000), 900_000, status="mfj", sep=100_000, interest=30_000), _home(18_000_000, _policy(900_000, 600_000), 900_000)]
    rows += [_home(2_300_000, _monthly(70_050, 50_049), 840_600, mode=mode) for mode in modes] + [_home(2_300_000, _monthly(70_049, 50_049), 840_588, mode=mode) for mode in modes]
    rows += [_home(2_300_000, _policy(900_000, 600_000), 900_000, year=year) for year in (2022, 2023, 2024)] + [_home(20_000_000, _policy(900_000, 600_000), 900_000, year=2026)]
    return rows


def _moving_credit_rows(modes: tuple[str, ...]) -> list[dict]:
    """Income where every dollar deducted also raises the credit, so the two amounts must be found together."""
    rows = [_home(profit, _policy(1_400_000, 1_400_000, size=size), 1_400_000, year=year, mode=mode, sloped=True) for profit in (4_520_000, 9_000_000) for size in (1, 3) for year in (2022, 2024, 2025) for mode in modes]
    return rows + [_home(4_600_000, _policy(960_000, 900_000, 240_000), paid, sloped=True) for paid in (960_000, 720_000)]


def _advance_rows(modes: tuple[str, ...]) -> list[dict]:
    """Advance credits: Worksheet X limits what the filer can still be asked to repay, and so what can be deducted."""
    rows = [_home(2_300_000, _policy(900_050, 600_049, advance), paid, mode=mode) for advance in (1, 400_020, 600_049, 800_010, 900_050) for paid in (900_050, 900_050 - advance) for mode in modes]
    rows += [_home(profit, _policy(900_000, benchmark, 700_000), 900_000, year=year, status=status, sloped=(profit, benchmark, year) == (2_300_000, 200_000, 2026)) for profit in (2_300_000, 9_000_000) for benchmark in (0, 200_000) for year in (2022, 2024, 2025, 2026) for status in ("single", "mfj")]
    rows += [_home(2_300_000, _monthly(70_050, 50_049, 20_050), paid, mode=mode) for paid in (840_600, 600_000) for mode in modes]
    rows += [_home(2_300_000, _policy(300_000, 200_000, 400_000), 300_000), _home(2_300_000, _policy(1, 1, 1), 0), _home(2_300_000, _policy(1, 0, 1), 0), _home(150_000, _policy(900_000, 0, 500_000), 900_000)]
    return rows


def _entry_rows() -> list[dict]:
    """How the premiums entered for the deduction match, or do not match, the Marketplace statement."""
    flat, advanced = _policy(900_000, 600_000), _policy(900_000, 600_000, 400_000)
    rows = [_home(2_300_000, form, paid) for form in (flat, advanced) for paid in (899_999, 500_000, 400_000, 950_000, 0, 1)]
    rows += [_home(2_300_000, _policy(0, 0), paid) for paid in (0, 50_000)] + [_home(2_300_000, _policy(1, benchmark), 1) for benchmark in (0, 1)]
    rows += [_home(2_300_000, None, 900_000), _home(2_300_000, flat, None), _home(2_300_000, None, None), _home(2_300_000, flat, 900_000, claimedByOther=True)]
    rows += [_home(2_300_000, flat, 900_000, health=health) for health in ({"employerSubsidizedPlanEligible": True}, {"eligibleMonths": 0})] + [_home(profit, form, 900_000) for profit in (0, -50_000) for form in (flat, _policy(900_000, 600_000, 900_000))]
    rows += [_home(2_300_000, _monthly(80_000, 60_000, advance), paid, sharedBps=5_000) for advance in (0, 30_000) for paid in (480_000, 480_001, 300_000, 700_000)]
    old_loss = {"loss": 9_000_000, "itemized": 3_000_000, "medical": 0}
    return rows + [_home(6_000_000, None, None, carryover=old_loss), _home(6_000_000, _policy(500_000, 0), 500_000, carryover={**old_loss, "itemized": 0, "medical": 4_000_000})]


def _partial_year_rows(modes: tuple[str, ...]) -> list[dict]:
    """Self-employed coverage for part of the year takes that part of the premiums and of the credit."""
    uneven, cheaper = _monthly(70_000, 50_000, last={"enrollmentPremiumsCents": 80_000}), _monthly(70_000, 50_000, last={"slcspCents": 60_000})
    rows = [_home(2_300_000, _policy(600_050, 500_049), 600_050, health={"eligibleMonths": months}, mode=mode) for months in (4, 11, 12) for mode in modes]
    rows += [_home(2_300_000, _policy(900_000, 600_000, advance), 900_000, health={"eligibleMonths": months}) for advance in (1, 400_000) for months in (4, 11, 12)]
    rows += [_home(2_300_000, form, sum(month["enrollmentPremiumsCents"] for month in form["months"]), health={"eligibleMonths": 4}) for form in (_monthly(70_000, 50_000), uneven, cheaper, _monthly(70_000, 50_000, count=11), _monthly(70_000, 50_000, count=1))]
    both = {**_monthly(900_000, 600_000, count=1), "annual": _policy(900_000, 600_000)["annual"]}
    rows += [_home(2_300_000, both, 900_000, health={"eligibleMonths": 4}), _home(2_300_000, _policy(900_000, 600_000), 900_000, health={"eligibleMonths": 4}, noMonthRows=True)]
    rows += [_home(2_300_000, _monthly(70_000, 50_000), 840_000, health={"eligibleMonths": 4}, newlyMarried=True, status="mfj"), _home(2_300_000, _monthly(80_000, 60_000), 480_000, health={"eligibleMonths": 4}, sharedBps=5_000)]
    return rows


def _other_premium_rows(modes: tuple[str, ...]) -> list[dict]:
    """Long-term care and other private premiums are deducted first and never earn a credit."""
    form = _policy(300_050, 200_049)
    rows = [_home(2_300_000, form, paid, health={"ltcPremiumsPaidCents": 30_050}, mode=mode) for paid in (300_050, 400_050) for mode in modes]
    rows += [_home(profit, form, paid, health={"ltcPremiumsPaidCents": ltc}) for profit in (50_000, 100_000, 120_000, 350_000) for paid in (300_050, 400_050) for ltc in (0, 30_050)]
    return rows + [_home(2_300_000, _policy(300_000, 200_000, 100_000), paid, health={"ltcPremiumsPaidCents": 30_000}) for paid in (200_000, 300_000, 400_000)]


def _income_line_rows() -> list[dict]:
    """Income just around a poverty-line percentage where the credit, or the most that can be repaid, changes."""
    edges = {199: 3_481_070, 200: 3_497_275, 299: 5_166_114, 300: 5_182_319, 399: 6_856_539, 400: 6_871_991}
    rows = [_home(profit, _policy(900_000, 0, 700_000), 900_000) for profit in edges.values()]
    rows += [_home(2_582_444, _policy(900_000, 600_000), 900_000), _home(1_620_484, _policy(1, 1), 1), _home(1_400_000, _policy(900_000, 600_000), 900_000)]
    return rows + [_home(7_800_000, _policy(1_400_000, 1_400_000), 1_400_000, year=2026), _home(profit := 3_582_101, _policy(919_250, 1_476_151, size=3), 919_250, year=2024), _home(profit, _policy(1, 1, size=3), 1, year=2024)]


def _rounding_rows() -> list[dict]:
    """A deduction and a credit that each round up are together more than the premiums, so the deduction gives way."""
    rows = [_home(2_300_000, _policy(500_000, 300_050), 500_000, mode="wholeDollar"), _home(2_300_000, _monthly(40_050, 60_000), 480_600, mode="wholeDollar")]
    return rows + [_home(9_684_171, _policy(1, 765_001), 1)]


def premium_deduction_cases(modes: tuple[str, ...]) -> list[dict]:
    return [*_shape_rows(), *_steady_credit_rows(modes), *_moving_credit_rows(modes), *_advance_rows(modes), *_entry_rows(), *_partial_year_rows(modes), *_other_premium_rows(modes), *_income_line_rows(), *_rounding_rows()]
