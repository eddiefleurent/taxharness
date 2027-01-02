"""Synthetic filer entries for Schedule 1-A, Schedule R, Form 4952, Form 8582 income, and K-1 gifts, at each presence and age edge."""

from __future__ import annotations

from common import ROUNDING_MODES


def row(kind, status="single", year=2025, **fields):
    return {"kind": kind, "status": status, "year": year, **fields}


def schedule_one_a_rows():
    def entries(**fields):
        base = {"tips": 0, "overtime": 0, "autoLoan": 0, "charity": 0}
        return {**base, **fields}

    def filing(status="single", year=2025, agi=5_000_000, **fields):
        return row("scheduleOneA", status, year, agi=agi, **fields)

    return [
        *[filing(primaryAge=age) for age in (64, 65, 66)],
        *[filing("mfj", primaryAge=primary, spouseAge=spouse) for primary, spouse in ((65, 40), (40, 65), (65, 65), (64, 64))],
        filing("qss", primaryAge=40, spouseAge=65), filing("qss", agi=15_500_000, primaryAge=65, entries=entries(tips=1_000_000)),
        filing(year=2024, primaryAge=65), filing(year=2024, entries=entries(tips=100)),
        *[filing(year=year, scheduleACharity=10_000) for year in (2025, 2026)],
        *[filing(year=2026, k1Charity=cents) for cents in (0, 1, 50_050)], filing(year=2026), filing(year=2026, scheduleACharity=0),
        filing(year=2026, scheduleACharity=40_000, k1Charity=20_050), filing("mfj", 2026, scheduleACharity=190_000, k1Charity=20_050),
        filing(year=2026, scheduleACharity=40_000, entries=entries(charity=5_050)), filing(year=2026, scheduleACharity=40_000, entries=entries()),
        *[filing(year=2026, agi=agi, entries=entries(charity=10_000)) for agi in (-100, 0, 1, 1_000, 16_666, 16_667, 5_000_000)],
        filing(year=2026, itemized=True, entries=entries(charity=10_000)),
        *[filing(entries=entries(tips=cents)) for cents in (0, 1, 2_500_001)],
        *[filing(agi=agi, entries=entries(autoLoan=1_000_000)) for agi in (10_000_000, 10_000_001, 10_100_000, 10_100_001)],
        *[filing(agi=agi, entries=entries(tips=500_050, overtime=300_050, autoLoan=1)) for agi in (15_000_000, 15_099_999, 15_100_000)],
        *[filing("mfs", entries=entries(**fields)) for fields in ({}, {"tips": 1}, {"overtime": 1}, {"autoLoan": 50_050}, {"tips": 1, "overtime": 1})],
        *[filing("mfs", primaryAge=age, entries=entries()) for age in (64, 65, 66)], filing("mfs", primaryAge=65),
        filing(primaryAge=65, entries=entries(tips=100, overtime=100)),
        *[filing(status, entries=entries(primaryOvertime=400_000, spouseOvertime=300_000)) for status in ("mfj", "single")],
        filing("mfj", entries=entries(overtime=100_000, primaryOvertime=400_000, spouseOvertime=300_000)),
    ]


def schedule_r_rows():
    def filer(status="single", agi=500_000, limit=500_000, **fields):
        return row("scheduleR", status, agi=agi, limit=limit, **fields)

    joint = {"primaryAge": 65, "spouseAge": 65}
    return [
        *[filer(primaryAge=age) for age in (64, 65, 66)], filer(), filer(primaryAge=70, noForm=True),
        *[filer("mfj", agi=agi, **joint) for agi in (999_999, 1_000_000, 1_000_001, 1_500_050, 9_000_000)],
        *[filer("mfj", limit=limit, **joint) for limit in (-100, 0, 1, 112_499, 112_500)],
        filer("mfj", primaryAge=65, spouseAge=40), filer("mfj", primaryAge=40, spouseAge=65), filer("qss", **joint), filer("hoh", primaryAge=65),
        filer("mfj", primaryAge=65, spouseAge=40, spouseDisabled=True, spousePension=100_050),
        filer("mfj", primaryAge=65, spouseAge=40, spouseDisabled=True, spousePension=900_000),
        filer("mfj", primaryAge=50, spouseAge=40, primaryDisabled=True, spouseDisabled=True, primaryPension=300_000, spousePension=200_050),
        filer("mfj", primaryAge=50, spouseAge=40, primaryDisabled=True, spouseDisabled=True, primaryPension=800_000, spousePension=200_050),
        filer(primaryAge=40, primaryDisabled=True, primaryPension=100_000), filer(primaryAge=40, primaryDisabled=True),
        filer(primaryAge=40, primaryDisabled=True, primaryPension=100_000, agi=5_000_000, limit=-100), filer(primaryDisabled=True, primaryPension=100_000),
        filer(primaryAge=65, nontaxableSs=100_050, nontaxablePension=50_050), filer(primaryAge=65, nontaxableSs=500_000), filer(primaryAge=65, nontaxableSs=499_999),
        *[filer(primaryAge=65, agi=agi) for agi in (750_000, 750_001, 750_002)],
        *[filer("mfs", primaryAge=65, agi=600_000, apart=apart) for apart in (True, False)],
    ]


def investment_interest_rows():
    def filer(**fields):
        return row("investmentInterest", **fields)

    income = {"interest": 100, "dividends": 100, "qualified": 50, "gains": 200, "longTerm": 100}
    schedule = {"expense": 500_000, "carry": 0, "election": 0, "costs": 100_000}
    return [
        filer(), filer(**income), filer(expense=0, carry=0, election=0, **income), filer(expense=1, **income), filer(carry=1, **income), filer(election=1, **income),
        filer(carry=1, interest=-100, gains=-50, longTerm=100), filer(carry=1, interest=0), filer(expense=500, election=100, gains=-50, longTerm=100),
        filer(expense=500, election=1, dividends=10, qualified=10, gains=1, longTerm=1),
        filer(expense=500, election=500, dividends=100, qualified=100, gains=50, longTerm=200), filer(expense=500, election=70, dividends=100, qualified=100, gains=50, longTerm=20),
        *[filer(expense=900, election=900, gains=gains, longTerm=long_term) for gains, long_term in ((300, 0), (300, -100), (0, 100), (1, 100), (100, 1), (300, 200))],
        filer(scheduleA=schedule, interest=300_000), filer(scheduleA={**schedule, "carry": 20_050, "election": 70_050}, interest=300_000, gains=90_000, longTerm=60_000),
        filer(scheduleA={**schedule, "costs": 400_000}, interest=300_000), filer(scheduleA={"expense": 0, "carry": 0, "election": 0, "costs": 0}, interest=300_000),
        filer(expense=100_050, carry=30_050, election=10_050, scheduleA=schedule, interest=900_050, dividends=50_050, qualified=20_050, gains=40_000, longTerm=30_000),
        filer(expense=2_000_000, royalties=2_000_000),
        filer(expense=2_000_000, interest=1_000_000, royalties=300_000, royaltyExpenses=1_000_000, paired=True),
        filer(expense=2_000_000, interest=500_000, royalties=0, royaltyExpenses=700_000),
        filer(scheduleA=schedule, interest=300_000, royalties=500_000, royaltyExpenses=200_000),
        filer(scheduleA={**schedule, "costs": 1}, interest=300_000, royaltyExpenses=1),
        filer(scheduleA={"expense": 0, "carry": 0, "election": 0, "costs": 50_000}, interest=300_000, royaltyExpenses=100_000),
        filer(scheduleA={"expense": 0, "carry": 0, "election": 100_000, "costs": 50_000}, dividends=100_000, qualified=100_000, royaltyExpenses=100_000),
        filer(scheduleA={"expense": 1, "carry": 0, "election": 0, "costs": 1}, interest=300_000, royaltyExpenses=1),
        filer(scheduleA={"expense": 0, "carry": 0, "election": 1, "costs": 1}, dividends=100_000, qualified=100_000, royaltyExpenses=1),
    ]


def rental_magi_rows():
    def filer(year=2025, income=5_000_000, **fields):
        return row("rentalMagi", year=year, income=income, **fields)

    groups = ("foreignEarnedIncomeExclusionCents", "foreignHousingExclusionCents", "foreignHousingDeductionCents", "possessionIncomeExclusionCents")
    return [
        filer(), *[filer(scheduleAForeign={group: 100}) for group in groups], *[filer(rental={"foreign": {group: 100}}) for group in groups],
        filer(ira={"interest": 400, "adoption": 700}, rental={"interest": 150, "adoption": 200}), filer(ira={"interest": 150, "adoption": 200}, rental={"interest": 400, "adoption": 700}),
        filer(form8815={"adoption": 900}, ira={"interest": 250}, rental={"other": 50}),
        filer(bond8815=200, form8815={"adoption": 300}, ira={"interest": 200}, rental={"interest": 150, "other": 50}),
        filer(income=0, adjustments=50_000), filer(income=50_000, adjustments=50_000), filer(income=50_001, adjustments=50_000),
        *[filer(year, royalties=10_050, scheduleE=-20_050, adjustments=5_050, halfSe=7_050) for year in (2024, 2025, 2026)],
    ]


def k1_charity_rows():
    return [
        *[row("k1Charity", year=2026, lumpSum=500, **entered, gift=gift) for entered in ({}, {"scheduleACharity": 0}, {"scheduleACharity": 70}) for gift in (0, 1, 100)],
        *[row("k1Charity", year=2026, gift=gift, **entered) for entered in ({}, {"scheduleACharity": 70}) for gift in (0, 1, 100)],
        row("k1Charity", year=2026, lumpSum=500), row("k1Charity", year=2026), row("k1Charity", year=2026, lumpSum=1, gift=100),
    ]


def filer_facts_cases():
    rows = [
        *schedule_one_a_rows(), *schedule_r_rows(), *investment_interest_rows(), *rental_magi_rows(), *k1_charity_rows(),
    ]
    return [{**case, "mode": mode} for mode in ROUNDING_MODES for case in rows]
