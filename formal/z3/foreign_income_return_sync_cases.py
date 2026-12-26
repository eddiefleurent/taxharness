"""Synthetic Form 2555 households and stacked-tax rows at the IRC 911 boundaries."""

from __future__ import annotations

from common import ROUNDING_MODES

STATUSES = (("single", False), ("hoh", False), ("mfj", False), ("mfj", True), ("mfs", False))


def row(kind: str, given: dict, *, year: int = 2025, status: str = "single", surviving: bool = False, mode: str = "cents", **extra) -> dict:
    return {"kind": kind, "year": year, "status": status, "survivingSpouse": surviving, "mode": mode, "input": given, **extra}


def person(owner: str = "primary", wages: int = 5_000_000, days: int = 365, **fields) -> dict:
    return {"owner": owner, "qualifyingTest": "bona_fide_residence", "qualifyingDays": days, "foreignEarnedWagesCents": wages, **fields}


def household(people: list[dict] | None, *, manual: int = 0, given: dict | None = None, **facts) -> dict:
    earned = {} if people is None else {"foreignEarnedIncome": people}
    return row("household", {**earned, **(given or {})}, manualExclusion=manual, **facts)


COUPLE = [
    person(wages=16_000_050, housingExpensesCents=4_000_050, deductionsAllocableToExcludedIncomeCents=200_050, foreignTaxOnEarnedIncomeCents=900_050),
    person("spouse", 3_000_049, foreignSelfEmploymentIncomeCents=12_000_051, housingExpensesCents=3_500_049, foreignTaxOnEarnedIncomeCents=700_049),
]


def household_rows() -> list[dict]:
    rows = [household(people, status=status, surviving=surviving, mode=mode)
            for status, surviving in STATUSES for mode in ROUNDING_MODES for people in (COUPLE, COUPLE[1:], [], None)]
    rows += [household([person(wages=20_000_000, days=days)], year=year) for year in (2022, 2023, 2024, 2025, 2026) for days in (1, 183, 365, 366)]
    rows += [household([person(wages=20_000_000, qualifyingTest="physical_presence", physicalPresenceFullDays=days)]) for days in (0, 329, 330, 366)]
    return rows


def expanded_rows() -> list[dict]:
    taxed = [person(foreignTaxOnEarnedIncomeCents=500_000, housingExpensesCents=3_000_000)]
    credits = ({}, {"federalDependentCredits": {"dependents": []}}, {"federalDependentCredits": {"dependents": [], "form2555ExclusionCents": 700}})
    rows = [household(people, given=given) for people in (taxed, None) for given in credits]
    return rows + [
        household(taxed, given={"foreignGeneralTaxPaidCents": paid}, mode=mode)
        for mode in ROUNDING_MODES for paid in (0, 1, 100_000, 499_999, 500_000, 500_001, 900_050)
    ]


def general_income_rows() -> list[dict]:
    netted = [person(deductionsAllocableToExcludedIncomeCents=300_000)]
    self_employed = [person(wages=0, foreignSelfEmploymentIncomeCents=16_000_000, housingExpensesCents=5_000_000, deductionsAllocableToExcludedIncomeCents=100_050)]
    amounts = [(0, None), (500_000, None), (1_000_000, 500_000), (6_000_000, 100_000), (6_000_000, 300_000), (6_000_000, 500_000), (6_000_000, 0), (17_000_050, 400_051), (5_000_000, 300_000), (4_700_000, 0)]
    rows = []
    for mode in ROUNDING_MODES:
        for people in (None, netted, self_employed):
            for income, expenses in amounts:
                given = {"foreignGeneralIncomeCents": income, **({} if expenses is None else {"foreignGeneralExpensesCents": expenses})}
                rows.append(household(people, given=given, manual=0 if expenses else 250_000, mode=mode))
    return rows


def agi_rows() -> list[dict]:
    territory = {"federalDependentCredits": {"dependents": [], "puertoRicoExcludedIncomeCents": 300_050, "form4563ExclusionCents": 200_050}}
    return [
        row("agi", {"foreignEarnedIncome": people, **given}, status=status, surviving=surviving, mode=mode)
        for people in (COUPLE, COUPLE[:1], COUPLE[1:], []) for given in ({}, territory)
        for status, surviving in (("mfj", False), ("mfj", True), ("single", False)) for mode in ROUNDING_MODES
    ]


def tax_row(stack: int, ti: int, ncg: int = 0, s1250: int = 0, rate28: int = 0, line10: int | None = None, **facts) -> dict:
    earned = {"foreignEarnedIncome": [person(wages=stack)]} if stack else {}
    return row("tax", earned, ti=ti, ncg=ncg, s1250=s1250, rate28=rate28, line10=line10, **facts)


def tax_rows() -> list[dict]:
    rows = [tax_row(stack, ti) for stack in (0, 1, 2, 5_000_000, 13_000_000) for ti in (0, 1, 1_192_504, 1_192_505, 5_000_000)]
    gains = [
        (4_000_000, 0, 0, None), (2_425_000, 0, 0, None), (2_425_001, 0, 0, None), (2_425_007, 0, 0, None), (9_000_000, 0, 0, None), (2_000_003, 0, 0, None),
        (4_000_000, 1_000_000, 0, None), (4_000_000, 0, 1_000_000, None), (4_000_000, 1_000_000, 1_000_000, None), (4_000_000, 1_000_000, 2_000_000, None),
        (4_000_000, 2_000_000, 1_000_000, 3_500_000), (4_000_000, 3_000_000, 500_000, 3_500_000), (6_000_000, 1_000_000, 1_000_000, 2_500_000),
        (2_425_000, 1_000_002, 0, None), (2_425_000, 1_000_003, 1, None), (2_425_000, 0, 1_000_002, None), (2_425_000, 500_002, 500_001, 1_000_003),
        (2_000_000, 1_000_000, 500_000, 1_200_000), (2_425_001, 1_000_002, 1, None), (2_425_002, 1_000_002, 1, None), (2_425_002, 1_000_001, 1, None),
    ]
    for stack in (0, 13_000_000, 5_000_000):
        rows += [tax_row(stack, 2_425_000, *gain, mode=mode) for gain in gains for mode in ROUNDING_MODES]
    above_24_percent = [
        (30_000_000, 40_000_000, 28_000_000, 10_000_000, None), (30_000_000, 40_000_000, 20_000_000, 18_000_000, None),
        (20_000_000, 22_000_000, 15_000_000, 0, 8_000_000), (20_000_000, 22_000_000, 9_000_000, 6_000_000, 8_000_000), (20_000_000, 22_000_000, 4_000_000, 9_000_000, 8_000_000),
    ]
    rows += [tax_row(stack, *amounts, mode=mode) for stack in (0, 5_000_000, 13_000_000) for amounts in above_24_percent for mode in ROUNDING_MODES]
    for year in (2024, 2025, 2026):
        for status, surviving in STATUSES:
            rows += [
                tax_row(9_000_050, ti, ncg, s1250, rate28, year=year, status=status, surviving=surviving, mode=mode)
                for mode in ROUNDING_MODES for ti, ncg, s1250, rate28 in ((3_000_000, 5_000_000, 0, 0), (30_000_000, 40_000_000, 6_000_000, 7_000_000), (30_000_000, 10_000_000, 2_000_000, 3_000_000))
            ]
    return rows


def foreign_income_return_sync_cases() -> list[dict]:
    return [*household_rows(), *expanded_rows(), *general_income_rows(), *agi_rows(), *tax_rows()]
