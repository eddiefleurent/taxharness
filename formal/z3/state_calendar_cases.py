"""Independent Gregorian calendar and exact fraction oracles for shared state replay."""

from calendar import isleap, monthrange
from datetime import date, timedelta
from fractions import Fraction
from itertools import combinations

import state_apportionment_ratio as ratios
import state_move_dates as moves


def half_up(value: Fraction) -> int:
    return int(value + Fraction(1, 2))


def ratio_cases():
    rows = ratios.cases()+[dict(zeroDenominator=True)]
    for a, b in [((3, 8), (5, 12)), ((6, 7), (1, 3)), ((-7, 6), (2, 3)), ((2, 4), (1, 2)), ((4, 3), (1, 4)),
                 ((0, 3), (2, 7)), ((7, 7), (1, 1)), ((1, 20_000), (1, 10))]:
        rows.append(dict(a=a, b=b))
    for state, residency, source, denom in [
        ("VA", "part_year", 2, 7), ("VA", "nonresident", 2, 7), ("CA", "part_year", 2, 7),
        ("CA", "part_year", 1, 0), ("CA", "part_year", 0, 0), ("CA", "part_year", 1, 1),
        ("NY", "part_year", 0, 7),
    ]:
        rows.append(dict(state=state, residency=residency, source=source,
                         federalSource=3, denominator=denom, allowsAboveOne=True, scale=None,
                         explicitRatio=None, expNum=0, expDen=1, noBase=True))
    rows.append(dict(state="NY", residency="part_year", source=0, allowsAboveOne=True, denominator=7,
                     scale=None, explicitRatio=None, expNum=0, expDen=1))
    return rows


def ratio_expected(row):
    if row.get("zeroDenominator"):
        return [0, 1]
    if "a" not in row:
        if row.get("noBase") and row["state"] == "VA" and row["residency"] == "part_year":
            row = dict(row, source=row["federalSource"])
        return ratios._expected_row(row)
    a, b = Fraction(*row["a"]), Fraction(*row["b"])
    unit = max(0, min(1, a))
    def pair(r):
        return [r.numerator, r.denominator]
    return dict(add=pair(a+b), sub=pair(a-b), mul=pair(a*b), div=pair(a/b), cmp=(a>b)-(a<b),
                minimum=list(row["a" if a <= b else "b"]), maximum=list(row["a" if a >= b else "b"]),
                clamp=pair(unit), canonicalOne=a >= 1, rounded=[half_up(unit*10_000), 10_000],
                custom=[half_up(unit*100), 100], truncated=[int(a*10_000), 10_000])


def move_cases():
    rows = moves.cases()
    def entry(start=None, end=None, **kwargs):
        return dict(residency="part_year", **kwargs, **({"startDate": start} if start else {}), **({"endDate": end} if end else {}))

    day = "2024-02-29"
    for start, end in [(day, day), (None, day), (day, None), ("bad", day), (day, "bad"),
                       ("2023-11-01", day), (day, "2025-01-01"), (day, "2024-01-01"),
                       ("2024-02-30", day), ("2024-00-01", day), ("2024-13-01", day), ("2024-01-00", day)]:
        rows.append(dict(year=2024, entries=[entry(start, end)]))
    rows.append(dict(year=2024, entries=[entry("2024-12-32", "2024-12-31")]))
    for m in range(1, 13):
        last = monthrange(2024, m)[1]
        start = date(2024, m, last-15)
        rows.append(dict(year=2024, entries=[entry(start.isoformat(), date(2024, m, last).isoformat(), residentDays=80,
                                                   apportionmentRatio=0.12345)], probe=start.timetuple().tm_yday))
    for days in (-1, 0, 1, 183, 365, 366, 500):
        rows.append(dict(year=2024, entries=[entry(residentDays=days)]))
    for months in (-1, 0, 1, 2.5, 13):
        rows.append(dict(year=2024, entries=[entry(residentMonths=months, residentDays=100)]))
    for ratio in (0.5, 0.4999, 0.5001, 0.51, 0.49):
        rows.append(dict(year=2024, entries=[
            entry(day, "2024-08-31", residentDays=185, apportionmentRatio=ratio),
            entry("2024-01-01", day, residentDays=60, apportionmentRatio=0.5),
            dict(residency="nonresident", startDate=day, endDate=day, apportionmentRatio=1),
            dict(residency="full_year", startDate=day)]))
    rows.extend([dict(year=2024, entries=[]), dict(year=2024, entries=[entry(), entry(residentDays=1)]),
                 dict(year=2024, entries=[entry(day, day), entry(day, day), entry(day, day)])])
    for row in rows:
        for state, item in zip(["ID", "CA", "NY", "OR"], row.get("entries", []), strict=False):
            item["state"] = state
    return rows


def parse(s):
    try:
        return date.fromisoformat(s) if s else None
    except ValueError:
        return None


def period(e, year):
    first, last = parse(e.get("startDate")), parse(e.get("endDate"))
    if not e.get("startDate") or not e.get("endDate"):
        return "Enter both start and end dates."
    if not first or not last:
        return "Enter valid YYYY-MM-DD dates."
    if first.year != year or last.year != year:
        return f"Dates must fall within tax year {year}."
    if first > last:
        return "End date must be on or after start date."
    return first, last


def move_expected(row):
    if "entries" not in row:
        return moves._expected_row(row)
    entries, year = row["entries"], row["year"]
    total = 366 if isleap(year) else 365
    e = entries[0] if entries else {}
    span = period(e, year)
    days, months = e.get("residentDays"), e.get("residentMonths")
    estimated = False
    m15 = m16 = None
    if isinstance(span, str):
        result = dict(ok=False, error=span)
        if months is None and days is not None:
            months = Fraction(days*12, total)
            estimated = 0 < days < total
    else:
        start, end = span
        n = (end-start).days+1
        counts = [0]*12
        for i in range(n):
            counts[(start+timedelta(days=i)).month-1] += 1
        m15, m16 = (sum(c >= limit for c in counts) for limit in (15, 16))
        if months is None:
            months = m16
        result = dict(ok=True, totalDays=total, residentDays=n, apportionmentRatio=half_up(Fraction(n*10**6, total))/10**6)
    if months is not None:
        months = half_up(Fraction(max(0, min(12, months))))
    errors, ranges, overlaps = {}, {}, []
    parts = [item for item in entries if item["residency"] == "part_year"]
    for item in entries:
        if item["residency"] == "full_year" or not ("startDate" in item or "endDate" in item):
            continue
        interval = period(item, year)
        if isinstance(interval, str):
            errors[item["state"]] = interval
        elif item in parts:
            ranges[item["state"]] = interval
    for a, b in combinations(ranges, 2):
        if max(ranges[a][0], ranges[b][0]) <= min(ranges[a][1], ranges[b][1]):
            overlaps.append(dict(first=a, second=b, message=f"Part-year dates for {a} and {b} overlap."))
            errors.setdefault(a, f"Date range overlaps with {b}.")
            errors.setdefault(b, f"Date range overlaps with {a}.")
    pct = half_up(sum(Fraction(str(item.get("apportionmentRatio", 0))) for item in parts)*10_000)
    resident = sum(item["residentDays"] for item in parts) if parts and all("residentDays" in item for item in parts) else None
    allocation = dict(partYearCount=len(parts), totalPercent=pct/100, remainingPercent=(10000-pct)/100,
                      totalResidentDays=resident, daysInYear=total, isBalanced=pct == 10000)
    start = parse(e.get("startDate"))
    resolved_days = None
    if entries:
        if days is not None:
            resolved_days = days
        elif not isinstance(span, str):
            resolved_days = (span[1] - span[0]).days + 1
    return dict(proration=result, resolvedResidentDays=resolved_days, months=months, estimated=estimated, m15=m15, m16=m16,
                doy=start.timetuple().tm_yday if start else None,
                iso=(date(year, 1, 1)+timedelta(days=row.get("probe", 1)-1)).isoformat(),
                validation=dict(byState=errors, overlaps=overlaps, hasErrors=bool(errors)), allocation=allocation)
