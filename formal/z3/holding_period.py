"""Z3 proofs, mutant counterexamples, and Bun sync replay for src/tax/holding-period.ts."""

from __future__ import annotations

import json
import re
import subprocess
from pathlib import Path

from z3 import And, Bool, BoolVal, If, Implies, Int, IntVal, Not, Or

from common import ROOT, CheckError, concrete_values, expect_counterexample, prove

ISO_DATE_RE = re.compile(r"^(\d{4})-(\d{1,2})-(\d{1,2})$")
US_DATE_RE = re.compile(r"^(\d{1,2})[/-](\d{1,2})[/-](\d{2}|\d{4})$")
INHERITED_RE = re.compile(r"^inherited$", re.IGNORECASE)
DAYS_IN_MONTH = (0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31)


def _is_leap_year_z3(year, mutant: str | None = None):
    if mutant == "drop_century_rule":
        return year % 4 == 0
    return Or(And(year % 4 == 0, year % 100 != 0), year % 400 == 0)


def _max_day_z3(year, month, mutant: str | None = None):
    expr = IntVal(0)
    for m in range(12, 0, -1):
        d = If(_is_leap_year_z3(year, mutant), IntVal(29), IntVal(28)) if m == 2 else IntVal(DAYS_IN_MONTH[m])
        expr = If(month == m, d, expr)
    return expr


def _civil_day_z3(year, month, day, mutant: str | None = None):
    y = If(month <= 2, year - 1, year)
    era = y / 400
    yoe = y - era * 400
    m_shift = If(month > 2, month - 3, month + 9)
    doy = (153 * m_shift + 2) / 5 + day - 1
    doe = yoe * 365 + yoe / 4 - yoe / 100 + doy
    offset = 719467 if mutant == "wrong_epoch_offset" else 719468
    return era * 146097 + doe - offset


def _holding_period_model(is_inherited, sy, sm, sd, ey, em, ed, mutant: str | None = None):
    skey = sy * 10_000 + sm * 100 + sd
    ekey = ey * 10_000 + em * 100 + ed
    anniv = (sy + 1) * 10_000 + sm * 100 + sd
    is_long = ekey >= anniv if mutant == "ge_instead_of_gt" else ekey > anniv
    # 0 = undefined, 1 = short, 2 = long
    code = If(is_inherited, IntVal(2), If(ekey < skey, IntVal(0), If(is_long, IntVal(2), IntVal(1))))
    law = And(
        Implies(is_inherited, code == 2),
        Implies(And(Not(is_inherited), ekey < skey), code == 0),
        Implies(And(Not(is_inherited), ekey >= skey, ekey <= anniv), code == 1),
        Implies(And(Not(is_inherited), ekey > anniv), code == 2),
    )
    return dict(code=code), law


def prove_holding_period() -> None:
    y, m, d = Int("hp_y"), Int("hp_m"), Int("hp_d")
    pre = [y >= 100, y <= 2500, m >= 1, m <= 12, d >= 1, d <= _max_day_z3(y, m)]
    prove("Holding-period epoch 1970-01-01 == 0", [Not(_civil_day_z3(IntVal(1970), IntVal(1), IntVal(1)) == 0)])
    prove(
        "Holding-period consecutive day increments by 1",
        [*pre, d < _max_day_z3(y, m), Not(_civil_day_z3(y, m, d + 1) - _civil_day_z3(y, m, d) == 1)],
    )
    prove(
        "Holding-period month rollover increments by 1",
        [y >= 100, y <= 2500, m >= 1, m <= 11, Not(_civil_day_z3(y, m + 1, IntVal(1)) - _civil_day_z3(y, m, _max_day_z3(y, m)) == 1)],
    )
    prove(
        "Holding-period year rollover increments by 1",
        [y >= 100, y <= 2500, Not(_civil_day_z3(y + 1, IntVal(1), IntVal(1)) - _civil_day_z3(y, IntVal(12), IntVal(31)) == 1)],
    )
    expect_counterexample(
        "Holding-period civilDayNumber wrong_epoch_offset",
        [Not(_civil_day_z3(IntVal(1970), IntVal(1), IntVal(1), "wrong_epoch_offset") == 0)],
    )
    expect_counterexample(
        "Holding-period leap year drop_century_rule",
        [y >= 1800, y <= 2200, Not(_max_day_z3(y, IntVal(2), "drop_century_rule") == _max_day_z3(y, IntVal(2)))],
    )

    inh = Bool("hp_inh")
    sy, sm, sd, ey, em, ed = Int("hp_sy"), Int("hp_sm"), Int("hp_sd"), Int("hp_ey"), Int("hp_em"), Int("hp_ed")
    pre_hp = [sy >= 1900, sy <= 2100, sm >= 1, sm <= 12, sd >= 1, sd <= 31, ey >= 1900, ey <= 2100, em >= 1, em <= 12, ed >= 1, ed <= 31]
    _, hp_law = _holding_period_model(inh, sy, sm, sd, ey, em, ed)
    prove("Holding-period IRC 1222(3) classifier", [*pre_hp, Not(hp_law)])
    _, hp_mut = _holding_period_model(inh, sy, sm, sd, ey, em, ed, "ge_instead_of_gt")
    expect_counterexample("Holding-period IRC 1222(3) ge_instead_of_gt", [*pre_hp, Not(hp_mut)])


def _py_is_leap(year: int) -> bool:
    return (year % 4 == 0 and year % 100 != 0) or year % 400 == 0


def _py_max_day(year: int, month: int) -> int:
    return 29 if month == 2 and _py_is_leap(year) else (DAYS_IN_MONTH[month] if 1 <= month <= 12 else 0)


def _py_parse_date(value: str | None) -> dict | None:
    if not value:
        return None
    trimmed = value.strip()
    iso = ISO_DATE_RE.match(trimmed)
    if iso:
        year, month, day = int(iso.group(1)), int(iso.group(2)), int(iso.group(3))
    else:
        us = US_DATE_RE.match(trimmed)
        if not us:
            return None
        us_year = us.group(3)
        year = int(us_year)
        if len(us_year) == 2:
            year += 2000 if year < 70 else 1900
        month, day = int(us.group(1)), int(us.group(2))
    if year < 100 or month < 1 or month > 12 or day < 1 or day > _py_max_day(year, month):
        return None
    return dict(year=year, month=month, day=day)


def _py_parse_holding_period(value: str) -> str | None:
    if INHERITED_RE.match(value.strip()):
        return "long"
    normalized = re.sub(r"[^a-z0-9<>]", "", value.lower())
    if re.match(r"^(?:short(?:$|term)|st$|s$|holdingperiodshort)", normalized):
        return "short"
    if re.match(r"^(?:long(?:$|term)|lt$|l$|holdingperiodlong)", normalized):
        return "long"
    if normalized in ("<1year", "lessthan1year"):
        return "short"
    if normalized in (">1year", "morethan1year"):
        return "long"
    return None


def holding_period_sync_cases() -> list[dict]:
    cases: list[dict] = []
    date_samples = (
        "1970-01-01", "1969-12-31", "1970-01-02", "2024-02-29", "2024-03-01",
        "2023-02-28", "2023-02-29", "1900-02-28", "1900-02-29", "2000-02-29",
        "2100-03-01", "9999-09-29", "9999-12-31", "0100-1-1", "2024-12-1",
        "2024-1-31", "2024-06-5", " 2025-12-31 ", "0100-01-01", "0099-12-31",
        "2024-06-15x", "2024,06-15", "2024.06-15", "2024-06,15", "2024-06.15",
        "2024-00-15", "2024-13-15", "2024-06-00",
        "2024-01-31", "2024-01-32", "2024-02-30", "2024-03-31", "2024-03-32",
        "2024-04-30", "2024-04-31", "2024-05-31", "2024-05-32", "2024-06-30", "2024-06-31",
        "2024-07-31", "2024-07-32", "2024-08-31", "2024-08-32", "2024-09-30", "2024-09-31",
        "2024-10-31", "2024-10-32", "2024-11-30", "2024-11-31", "2024-12-31", "2024-12-32",
        "/024-06-15", ":024-06-15", "2/24-06-15", "2:24-06-15",
        "20/4-06-15", "20:4-06-15", "202/-06-15", "202:-06-15",
        "2024-/6-15", "2024-:6-15", "2024-0/-15", "2024-0:-15",
        "2024-06-/5", "2024-06-:5", "2024-06-1/", "2024-06-1:",
        "2024/06-15", "2024-06/15", "2024-1-5", "06/15/2024", "6-5-2024",
        "06/15/69", "06/15/70", "06/15/99", "06/15/00", "02/29/2023",
        "04/31/2024", "13/01/2024", "00/15/2024", "06/00/2024", "06/15/0099",
        "not-a-date", "",
    )
    for raw in date_samples:
        cases.append(dict(kind="parseDate", value=raw))
        cases.append(dict(kind="dayNumber", value=raw))
    cases.append(dict(kind="dayNumber", value=None))
    for acq, sold in (
        ("INHERITED", "2025-01-01"),
        ("Inherited", "bad-date"),
        ("bad", "2025-01-01"),
        ("2024-06-15", "bad"),
        ("2024-06-15", "2024-06-14"),
        ("2024-06-15", "2024-06-15"),
        ("2024-06-15", "2025-06-15"),
        ("2024-06-15", "2025-06-16"),
        ("2024-02-29", "2025-02-28"),
        ("2024-02-29", "2025-03-01"),
        ("2024-01-31", "2025-02-01"),
        ("2024-03-01", "2025-02-28"),
        ("06/15/2024", "06/16/2025"),
    ):
        cases.append(dict(kind="infer", acquired=acq, sold=sold))
    for text in (
        "INHERITED", "short", "SHORT-TERM", "ST", "S", "Holding Period: Short",
        "< 1 year", "less than 1 year", "long", "LONG-TERM", "LT", "L",
        "Holding Period: Long", "> 1 year", "more than 1 year", "unknown", "", "shortish", "longish",
    ):
        cases.append(dict(kind="parsePeriod", value=text))
    return cases


def holding_period_sync_expected(case: dict) -> dict:
    kind = case["kind"]
    if kind == "parseDate":
        return dict(date=_py_parse_date(case["value"]))
    if kind == "dayNumber":
        parsed = _py_parse_date(case["value"])
        if parsed is None:
            return dict(day=None)
        day_expr = _civil_day_z3(IntVal(parsed["year"]), IntVal(parsed["month"]), IntVal(parsed["day"]))
        return concrete_values(dict(day=day_expr))
    if kind == "infer":
        is_inh = bool(INHERITED_RE.match(case["acquired"].strip()))
        if is_inh:
            return dict(period="long")
        start = _py_parse_date(case["acquired"])
        end = _py_parse_date(case["sold"])
        if start is None or end is None:
            return dict(period=None)
        fields, _ = _holding_period_model(
            BoolVal(False),
            IntVal(start["year"]), IntVal(start["month"]), IntVal(start["day"]),
            IntVal(end["year"]), IntVal(end["month"]), IntVal(end["day"]),
        )
        code = concrete_values(fields)["code"]
        return dict(period=None if code == 0 else ("short" if code == 1 else "long"))
    if kind == "parsePeriod":
        return dict(period=_py_parse_holding_period(case["value"]))
    raise CheckError(3, f"unknown holding_period case kind {kind}")


def replay_holding_period() -> None:
    cases = holding_period_sync_cases()
    runner = Path(__file__).with_name("bun_sync_holding_period.js")
    try:
        result = subprocess.run(
            ["bun", str(runner)],
            input=json.dumps(cases),
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=120,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise CheckError(3, f"holding-period Bun replay failed: {exc}") from exc
    if result.returncode:
        raise CheckError(3, f"holding-period Bun replay failed: {result.stderr or result.stdout}")
    rows = json.loads(result.stdout)
    if len(rows) != len(cases):
        raise CheckError(3, f"holding-period incomplete replay: {len(rows)} of {len(cases)} rows")
    for case, got in zip(cases, rows, strict=True):
        want = holding_period_sync_expected(case)
        if json.dumps(got, sort_keys=True) != json.dumps(want, sort_keys=True):
            raise CheckError(3, f"holding-period engine drift {case}: engine {got} model {want}")
    print(f"  holding-period replay: {len(cases)} engine cases")
