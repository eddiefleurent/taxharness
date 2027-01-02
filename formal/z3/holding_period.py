"""Z3 proofs, mutant counterexamples, and Bun sync replay for src/tax/holding-period.ts."""

from __future__ import annotations

import datetime
import re
from pathlib import Path

from z3 import And, If, Implies, Int, IntVal, Not, Or

from common import CheckError, concrete_values, expect_counterexample, prove
from graduated_replay import replay_bun_cases

DAYS_IN_MONTH = (0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31)
ISO_RE = re.compile(r"^(\d{4})-(\d{1,2})-(\d{1,2})$")
US_RE = re.compile(r"^(\d{1,2})[/-](\d{1,2})[/-](\d{2}|\d{4})$")


def _is_leap_z3(year, mutant: str | None = None):
    if mutant == "drop_400_rule":
        return And(year % 4 == 0, year % 100 != 0)
    return Or(And(year % 4 == 0, year % 100 != 0), year % 400 == 0)


def _max_day_z3(year, month):
    base = IntVal(0)
    for m in range(12, 0, -1):
        base = If(month == m, IntVal(DAYS_IN_MONTH[m]), base)
    return If(And(month == 2, _is_leap_z3(year)), IntVal(29), base)


def _civil_day_z3(year, month, day, mutant: str | None = None):
    y = If(month <= 2, year - 1, year)
    era = y / 400
    yoe = y - era * 400
    m_shift = If(month > 2, month - 3, month + 9)
    doy = (153 * m_shift + 2) / 5 + day - 1
    doe = yoe * 365 + yoe / 4 - yoe / 100 + doy
    offset = 719467 if mutant == "wrong_epoch_offset" else 719468
    return era * 146097 + doe - offset


def _holding_period_z3(sy, sm, sd, ey, em, ed, mutant: str | None = None):
    start_key = sy * 10_000 + sm * 100 + sd
    sale_key = ey * 10_000 + em * 100 + ed
    one_year_key = (sy + 1) * 10_000 + sm * 100 + sd
    valid = sale_key >= start_key
    is_long = (sale_key >= one_year_key) if mutant == "exact_one_year_long" else (sale_key > one_year_key)
    law = And(
        Implies(And(ey == sy + 1, em == sm, ed == sd), And(valid, Not(is_long))),
        Implies(And(ey == sy + 1, em == sm, ed == sd + 1, sd < 28), And(valid, is_long)),
        Implies(And(ey == sy, em == sm, ed == sd), And(valid, Not(is_long))),
        Implies(ey < sy, Not(valid)),
    )
    return dict(valid=valid, isLong=is_long), law


def prove_holding_period() -> None:
    yr, mo, dy = Int("hp_y"), Int("hp_m"), Int("hp_d")
    leap_law = And(
        Implies(yr == 2000, _is_leap_z3(yr)),
        Implies(yr == 1900, Not(_is_leap_z3(yr))),
        Implies(yr == 2024, _is_leap_z3(yr)),
        Implies(yr == 2025, Not(_is_leap_z3(yr))),
    )
    prove("Holding period Gregorian leap year", [yr >= 100, yr <= 9999, Not(leap_law)])
    leap_mut = And(
        Implies(yr == 2000, _is_leap_z3(yr, "drop_400_rule")),
        Implies(yr == 1900, Not(_is_leap_z3(yr, "drop_400_rule"))),
    )
    expect_counterexample("Holding period leap year drop_400_rule", [yr >= 100, yr <= 9999, Not(leap_mut)])

    epoch_ok = _civil_day_z3(IntVal(1970), IntVal(1), IntVal(1)) == 0
    step_ok = _civil_day_z3(yr, mo, dy + 1) == _civil_day_z3(yr, mo, dy) + 1
    mar_leap = _civil_day_z3(IntVal(2024), IntVal(3), IntVal(1)) - _civil_day_z3(IntVal(2024), IntVal(2), IntVal(28)) == 2
    mar_norm = _civil_day_z3(IntVal(2025), IntVal(3), IntVal(1)) - _civil_day_z3(IntVal(2025), IntVal(2), IntVal(28)) == 1
    prove(
        "Holding period civil day number",
        [yr >= 100, yr <= 4000, mo >= 1, mo <= 12, dy >= 1, dy < _max_day_z3(yr, mo), Not(And(epoch_ok, step_ok, mar_leap, mar_norm))],
    )
    expect_counterexample(
        "Holding period civil day wrong_epoch_offset",
        [Not(_civil_day_z3(IntVal(1970), IntVal(1), IntVal(1), "wrong_epoch_offset") == 0)],
    )

    sy, sm, sd, ey, em, ed = Int("hp_sy"), Int("hp_sm"), Int("hp_sd"), Int("hp_ey"), Int("hp_em"), Int("hp_ed")
    pre = [sy >= 100, sy <= 3000, sm >= 1, sm <= 12, sd >= 1, sd <= 31, ey >= 100, ey <= 3000, em >= 1, em <= 12, ed >= 1, ed <= 31]
    _, law = _holding_period_z3(sy, sm, sd, ey, em, ed)
    prove("Holding period IRC 1222 one-year threshold", [*pre, Not(law)])
    _, m_law = _holding_period_z3(sy, sm, sd, ey, em, ed, "exact_one_year_long")
    expect_counterexample("Holding period IRC 1222 exact_one_year_long", [*pre, Not(m_law)])


def _is_inherited(value: str) -> bool:
    return value.strip().lower() in ("inherited", "inherit")


def _parse_calendar_date(value: str) -> dict | None:
    trimmed = value.strip()
    m = ISO_RE.match(trimmed)
    if m:
        year, month, day = int(m.group(1)), int(m.group(2)), int(m.group(3))
    else:
        u = US_RE.match(trimmed)
        if not u:
            return None
        us_year = u.group(3)
        year = int(us_year)
        if len(us_year) == 2:
            year += 2000 if year < 70 else 1900
        month, day = int(u.group(1)), int(u.group(2))
    if year < 100 or month < 1 or month > 12 or day < 1:
        return None
    max_d = concrete_values(dict(d=_max_day_z3(IntVal(year), IntVal(month))))["d"]
    if day > max_d:
        return None
    return dict(year=year, month=month, day=day)


def _civil_day_ordinal(value: str | None) -> int | None:
    if not value:
        return None
    parsed = _parse_calendar_date(value)
    if parsed is None:
        return None
    d = datetime.date(parsed["year"], parsed["month"], parsed["day"])
    return (d - datetime.date(1970, 1, 1)).days


def holding_period_sync_cases() -> list[dict]:
    cases: list[dict] = []
    iso_dates = [
        "1970-01-01", "2024-02-29", "2025-02-29", "2025-02-28", "2024-02-30",
        "2000-02-29", "1900-02-29", "2100-02-29", "2100-03-01", "2400-02-29",
        "2025,05-15", "2025.05-15", "2025-05,15", "2025-05.15", "2025,05,15", "2025.05.15",
        "202-50-515", "20250-5-15", "2025-0-515", "2025-051-5",
        "0100-01-01", "0099-12-31", "0399-12-31", "0400-01-01", "0400-03-01",
        " 2025-04-15 ", "2025-00-15", "2025-13-15", "2025-01-00",
        "2025-01-31", "2025-01-32", "2025-03-31", "2025-03-32",
        "2025-04-30", "2025-04-31", "2025-05-31", "2025-05-32",
        "2025-06-30", "2025-06-31", "2025-07-31", "2025-07-32",
        "2025-08-31", "2025-08-32", "2025-09-30", "2025-09-31",
        "2025-10-31", "2025-10-32", "2025-11-30", "2025-11-31",
        "2025-12-31", "2025-12-32",
        "2025/01-01", "2025-01/01", "2025-1-5", "2025-12-5", "2025-1-15",
        "0099-1-1", "0100-1-1", "2025-0-5", "2025-13-5", "2025-2-0",
        "2025-2-29", "2024-2-29",
        "01/15/2025", "1-5-2025", "12/31/69", "01/01/70", "01/01/00",
        "02/29/24", "02/29/25", "01/01/0099", "01/01/0100",
        "00/01/2025", "13/01/2025", "01/00/2025", "01/32/2025",
        "not-a-date", "2025-01-010", "",
        "1989-09-09", "9000-01-01",
    ]
    base = list("2025-05-15")
    for idx in (0, 1, 2, 3, 5, 6, 8, 9):
        for bad_ch in ("/", ":"):
            s = list(base)
            s[idx] = bad_ch
            iso_dates.append("".join(s))
    for v in iso_dates:
        cases.append(dict(kind="parseDate", value=v))
        cases.append(dict(kind="dayNumber", value=v))
    cases.append(dict(kind="dayNumber", value=None))

    for acq, sold in (
        ("INHERITED", "2025-01-02"),
        ("inherited", "2025-01-02"),
        ("bad", "2025-01-02"),
        ("2024-01-02", "bad"),
        ("2025-05-10", "2025-05-09"),
        ("2025-05-10", "2024-06-01"),
        ("2025-05-10", "2025-05-10"),
        ("2024-05-10", "2025-05-10"),
        ("2024-05-10", "2025-05-11"),
        ("2024-02-29", "2025-02-28"),
        ("2024-02-29", "2025-03-01"),
        ("2024-12-31", "2025-12-31"),
        ("2024-12-31", "2026-01-01"),
        ("01/15/2024", "01/15/2025"),
        ("01/15/2024", "01/16/2025"),
    ):
        cases.append(dict(kind="infer", acquired=acq, sold=sold))

    for v in (
        "inherited", "INHERITED", "short", "SHORT", "Short-Term", "st", "S",
        "holding_period_short", "< 1 year", "less than 1 year",
        "long", "LONG", "Long-Term", "lt", "L",
        "holding_period_long", "> 1 year", "more than 1 year",
        "", "unknown", "shorter", "longer", "stl", "lt2", "1 year",
    ):
        cases.append(dict(kind="parsePeriod", value=v))
    return cases


def holding_period_sync_expected(case: dict) -> dict:
    kind = case["kind"]
    if kind == "parseDate":
        return dict(date=_parse_calendar_date(case["value"]))
    if kind == "dayNumber":
        return dict(dayNumber=_civil_day_ordinal(case["value"]))
    if kind == "infer":
        if _is_inherited(case["acquired"]):
            return dict(period="long")
        start = _parse_calendar_date(case["acquired"])
        end = _parse_calendar_date(case["sold"])
        if not start or not end:
            return dict(period=None)
        m, _ = _holding_period_z3(
            IntVal(start["year"]), IntVal(start["month"]), IntVal(start["day"]),
            IntVal(end["year"]), IntVal(end["month"]), IntVal(end["day"]),
        )
        vals = concrete_values(m)
        if not vals["valid"]:
            return dict(period=None)
        return dict(period="long" if vals["isLong"] else "short")
    if kind == "parsePeriod":
        val = case["value"]
        if _is_inherited(val):
            return dict(period="long")
        norm = re.sub(r"[^a-z0-9<>]", "", val.lower())
        if re.match(r"^(?:short(?:$|term)|st$|s$|holdingperiodshort)", norm):
            return dict(period="short")
        if re.match(r"^(?:long(?:$|term)|lt$|l$|holdingperiodlong)", norm):
            return dict(period="long")
        if norm in ("<1year", "lessthan1year"):
            return dict(period="short")
        if norm in (">1year", "morethan1year"):
            return dict(period="long")
        return dict(period=None)
    raise CheckError(3, f"unknown holding_period case kind {kind}")


def replay_holding_period() -> None:
    replay_bun_cases(
        Path(__file__).with_name("bun_sync_holding_period.js"),
        holding_period_sync_cases(),
        holding_period_sync_expected,
        "holding-period",
    )
