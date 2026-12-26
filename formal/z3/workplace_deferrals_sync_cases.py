"""Synthetic Form W-2 Box 12 rows at the published deferral limits."""

from __future__ import annotations

from break_tables_sync import TABLES

PRETAX_CODES = ("D", "E", "F", "S")
ROTH_CODES = ("AA", "BB")
AGES = (None, 49, 50, 59, 60, 63, 64)


def w2(employer, *box12, owner="primary", **extra):
    return {"owner": owner, "employer": employer, "box12": [list(entry) for entry in box12], **extra}


def row(w2s, *, year=2025, status="single", mode="cents", **fields):
    return {"kind": "return", "year": year, "status": status, "mode": mode, "w2s": w2s, **fields}


def boundary_rows():
    rows = []
    for year in (2022, 2024, 2025, 2026):
        _, base, regular, enhanced, simple, simple_regular, simple_enhanced = [v * 100 for v in TABLES[year][5][:7]]
        for age in AGES:
            for code, limit, steps in (("D", base, (0, regular, enhanced)), ("S", simple, (0, simple_regular, simple_enhanced))):
                amounts = sorted({limit + step + extra for step in steps for extra in (0, 1)})
                rows.extend(row([w2("A", (code, cents))], year=year, primaryAge=age) for cents in amounts)
    return rows


def allocation_rows():
    return [
        row([w2("A", ("AA", 2_400_000))], primaryAge=45),
        row([w2("A", ("BB", 2_400_000))], primaryAge=45),
        row([w2("A", ("E", 2_400_000))], primaryAge=45),
        row([w2("A", ("F", 2_400_000))], primaryAge=45),
        row([w2("A", ("F", 2_300_000))], primaryAge=45, year=2022),
        row([w2("A", ("H", 500_000), ("AA", 2_000_000))], primaryAge=45),
        row([w2("A", ("H", 100_000), ("AA", 2_400_000))], primaryAge=45),
        row([w2("A", ("H", 100_000), ("AA", 100_000), ("D", 2_400_000))], primaryAge=45),
        row([w2("A", ("AA", 2_000_000), ("D", 500_000))], primaryAge=45, mode="wholeDollar"),
        row([w2("A", ("AA", 2_400_000), ("D", 40))], primaryAge=45, mode="wholeDollar"),
        row([w2("A", ("S", 1_750_000), ("D", 500_000), ("H", 300_000))], primaryAge=45),
        row([w2("A", ("S", 1_750_000)), w2("B", ("D", 700_000))], primaryAge=45),
        row([w2("A", ("S", 1_700_000)), w2("B", ("D", 800_000))], primaryAge=45),
        row([w2("A", ("S", 1_800_000)), w2("B", ("D", 600_000))], primaryAge=45),
        row([w2("A", ("S", 900_000)), w2(" a ", ("S", 900_000))], primaryAge=45),
        row([w2("Acme  Inc", ("S", 900_000)), w2("ACME inc", ("S", 900_000)), w2("B", ("S", 100))], primaryAge=45),
        row([w2("A", ("S", 1_600_000)), w2("B", ("S", 700_000))], primaryAge=45),
        row([w2("A", ("S", 1_600_000)), w2("B", ("S", 1_600_000))], primaryAge=61),
        row([w2("A", ("d ", 2_400_000), ("DD", 900_000), ("W", 10_000))], primaryAge=45),
        row([w2("A", ("D", 2_400_075))], primaryAge=45, mode="wholeDollar"),
        row([w2("A", ("D", 2_400_075))], primaryAge=45, mode=None),
    ]


def missing_age_rows():
    return [
        row([w2("Zero"), {"owner": "primary", "employer": "None"}, w2("A", ("D", 2_500_050))], mode="wholeDollar"),
        row([w2("A", ("S", 1_800_000)), w2("B", ("D", 1_000_000))]),
        row([w2("A", ("S", 1_800_000)), w2("B", ("D", 550_001))]),
        row([w2("A", ("S", 1_800_000)), w2("B", ("D", 550_000))]),
        row([w2("A", ("S", 1_700_000)), w2("B", ("S", 1_500_000))]),
        row([w2("A", ("S", 2_175_001)), w2("B", ("D", 1_299_999))]),
        row([w2("A", ("S", 2_175_000)), w2("B", ("D", 1_300_001))]),
        row([w2("A", ("S", 2_200_000)), w2("B", ("D", 1_400_000))]),
        row([w2("A", ("AA", 2_400_000), ("D", 20_000))]),
        row([w2("A", ("AA", 2_400_000))]),
        row([w2("A", ("H", 700_000), ("D", 1_700_000))]),
        row([w2("A", ("D", 3_500_000), ownerUncertain=True)]),
        row([w2("A", ("D", 2_400_000), ownerUncertain=True)]),
    ]


def ownership_rows():
    return [
        row([w2("A", ("D", 2_350_001), ownerUncertain=True)], primaryAge=45),
        row([w2("A", ("D", 2_350_000), ownerUncertain=True)], primaryAge=45),
        row([w2("A", ("D", 2_400_075), ownerUncertain=True)], primaryAge=45, mode="wholeDollar"),
        row([w2("Z", ("D", 0), ownerUncertain=True), w2("A", ("D", 2_400_000))], primaryAge=45),
        row([w2("A", ("S", 100_000)), w2("B", ("S", 1_700_000), ownerUncertain=True)], primaryAge=45),
        row([w2("A", ("H", 500_000), ("AA", 2_400_000)), w2("B", ("D", 100_000), ownerUncertain=True)], primaryAge=45),
        row([w2("A", ("D", 2_000_000), ownerUncertain=False), w2("B", ("AA", 400_000), ownerUncertain=True)], primaryAge=45),
        row([w2("A", ("S", 1_750_000), ownerUncertain=True), w2("B", ("D", 700_000))], primaryAge=45),
    ]


def household_rows():
    primary, spouse = w2("A", ("D", 2_400_000)), w2("B", ("H", 500_000), ("D", 2_000_000), owner="spouse")
    uncertain = w2("C", ("S", 2_100_000), owner="spouse", ownerUncertain=True)
    return [
        *(row([], status=status) for status in ("single", "mfj")),
        row([w2("A", ("D", 0)), {"owner": "primary", "employer": "None"}]),
        row([w2("A", ("D", 1))], primaryAge=45),
        row([w2("A", ("D", 1)), w2("B", ("D", 1), owner="spouse")], primaryAge=45, spouseAge=45, status="mfj"),
        *(
            row(w2s, status=status, primaryAge=45, spouseAge=52, survivingSpouse=surviving)
            for status, surviving in (("mfj", False), ("mfj", True), ("single", False), ("mfs", False))
            for w2s in ([primary], [spouse], [spouse, primary], [primary, uncertain], [w2("Z", ("D", 0), owner="spouse"), uncertain])
        ),
        row([spouse], status="mfj", primaryAge=45, spouseAge=45),
        row([w2("Acme  Inc", ("E", 1_500_000), ("H", 500_000)), w2("Beta", ("BB", 600_000), ("F", 200_000)), uncertain], status="mfj", primaryAge=45, spouseAge=55),
        row([w2("C", ("D", 2_500_000), owner="spouse")], status="mfj"),
    ]


def roth_review_rows():
    return [
        row([w2("A", ("D", 2_500_000))], year=2026),
        row([w2("A", ("S", 2_500_000))], year=2026, primaryAge=50),
        row([w2("A", ("D", 0), ("S", 2_500_000))], year=2026, primaryAge=50),
        row([w2("A", ("D", 1), ("S", 2_500_000))], year=2026, primaryAge=50),
        row([w2("A", ("S", 1_300_000)), w2("B", ("E", 1_300_000))], year=2026, primaryAge=50),
        row([w2("A", ("AA", 100_000), ("D", 2_400_000))], year=2026, primaryAge=50),
        row([w2("N", ("F", 100)), {"owner": "primary", "employer": "None"}, w2("A", ("D", 2_500_000))], year=2026, primaryAge=64),
    ]


def workplace_deferrals_sync_cases():
    catch_up = [
        {"kind": "catchUp", "regular": regular, "enhanced": enhanced, **({} if age is None else {"age": age})}
        for age in AGES
        for regular, enhanced in ((750_000, 1_125_000), (750_000, 0), (750_000, 1))
    ]
    returns = [
        *boundary_rows(),
        *allocation_rows(),
        *missing_age_rows(),
        *ownership_rows(),
        *household_rows(),
        *roth_review_rows(),
    ]
    return catch_up + [{k: v for k, v in case.items() if v is not None} for case in returns]
