"""Z3 proofs and Bun replay for state move-date calendar and leap-year proration.

Anchored on `src/tax/states/move-dates.ts`:
- `daysInTaxYear`: Gregorian leap-year rules (4 / 100 / 400)
- `dayOfYear` and `isoDateFromDayOfYear`: exact calendar bijection and clamping
- `computeMoveDateProration`: resident-day bounds, full-year identity, monotonicity, partition additivity
- `residentMonthsAtLeast15Days`: [0, 12] bounds, short-stay zero, monotonicity, complementary partition bounds
- `validatePartYearMoveDates`: interval overlap symmetry, point-existence equivalence, and boundary semantics
"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from z3 import And, If, Implies, Ints, IntVal, Not, Or

from anchors import AnchorDrift, check_snippets
from common import (
    ROOT,
    CheckError,
    concrete_values,
    expect_counterexample,
    prove,
    read,
    z3_round_half_up_nonneg,
    zmax,
    zmin,
)
from state_anchor_definitions import STATE_MOVE_DATES_ANCHORS

DAYS_IN_MONTH = (31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31)


def _is_leap(year, mutant: str | None = None):
    if mutant == "skip_century_leap_rule":
        return year % 4 == 0
    return Or(And(year % 4 == 0, year % 100 != 0), year % 400 == 0)


def _days_in_year(year, mutant: str | None = None):
    return If(_is_leap(year, mutant=mutant), IntVal(366), IntVal(365))


def _days_in_month(year, month_idx: int, mutant: str | None = None):
    if month_idx == 2:
        return If(_is_leap(year, mutant=mutant), IntVal(29), IntVal(28))
    return IntVal(DAYS_IN_MONTH[month_idx - 1])


def _month_starts_and_lens(year, mutant: str | None = None):
    starts = []
    lens = []
    cur = IntVal(1)
    for m in range(1, 13):
        dim = _days_in_month(year, m, mutant=mutant)
        starts.append(cur)
        lens.append(dim)
        cur = cur + dim
    return starts, lens


def _day_of_year(year, month, day, mutant: str | None = None):
    starts, _ = _month_starts_and_lens(year, mutant=mutant)
    expr = starts[11] - 1 + day
    for m in range(11, 0, -1):
        expr = If(month == m, starts[m - 1] - 1 + day, expr)
    return expr


def _month_day_from_doy(year, doy, mutant: str | None = None):
    total = _days_in_year(year, mutant=mutant)
    rem = zmin(total, zmax(IntVal(1), doy))
    month_expr = IntVal(12)
    day_expr = rem
    cur_rem = rem
    # Fold backward from December to January using cumulative starts.
    starts, lens = _month_starts_and_lens(year, mutant=mutant)
    month_expr = IntVal(12)
    day_expr = cur_rem - (starts[11] - 1)
    for m in range(11, 0, -1):
        end_m = starts[m - 1] + lens[m - 1] - 1
        month_expr = If(cur_rem <= end_m, IntVal(m), month_expr)
        day_expr = If(cur_rem <= end_m, cur_rem - (starts[m - 1] - 1), day_expr)
    return month_expr, day_expr


def _proration(start_doy, end_doy, year, mutant: str | None = None):
    total = _days_in_year(year, mutant=mutant)
    ok = end_doy >= start_doy
    res_days = (end_doy - start_doy) if mutant == "off_by_one_resident_days" else (end_doy - start_doy + 1)
    ratio_m = z3_round_half_up_nonneg(res_days * 1_000_000, total)
    return dict(
        ok=If(ok, IntVal(1), IntVal(0)),
        residentDays=If(ok, res_days, IntVal(0)),
        totalDays=total,
        ratioMillionths=If(ok, ratio_m, IntVal(0)),
    )


def _resident_months_min(start_doy, end_doy, year, min_days: int, mutant: str | None = None):
    starts, lens = _month_starts_and_lens(year, mutant=mutant)
    months = IntVal(0)
    for m in range(12):
        m_start = starts[m]
        m_end = m_start + lens[m] - 1
        ov = zmin(end_doy, m_end) - zmax(start_doy, m_start) + 1
        months = months + If(ov >= min_days, IntVal(1), IntVal(0))
    return months


def _resident_months_15(start_doy, end_doy, year, mutant: str | None = None):
    return _resident_months_min(start_doy, end_doy, year, 15, mutant=mutant)


def _resident_months_16(start_doy, end_doy, year, mutant: str | None = None):
    return _resident_months_min(start_doy, end_doy, year, 16, mutant=mutant)


def _overlaps(a1, a2, b1, b2, mutant: str | None = None):
    if mutant == "strict_overlap_check":
        return And(a1 < b2, b1 < a2)
    return And(a1 <= b2, b1 <= a2)


def prove_state_move_dates() -> None:
    try:
        check_snippets(
            STATE_MOVE_DATES_ANCHORS,
            {path: read(path) for path in STATE_MOVE_DATES_ANCHORS},
        )
    except AnchorDrift as exc:
        raise CheckError(3, str(exc)) from exc

    year, month, day, doy = Ints("md_year md_month md_day md_doy")
    total = _days_in_year(year)
    _, lens = _month_starts_and_lens(year)

    # 1. Gregorian leap-year rules and month-sum identity.
    prove(
        "state move-dates Gregorian leap-year rules and month sum",
        [
            year >= 1,
            Not(
                And(
                    Or(total == 365, total == 366),
                    sum(lens) == total,
                    Implies(year % 400 == 0, total == 366),
                    Implies(And(year % 100 == 0, year % 400 != 0), total == 365),
                    Implies(And(year % 4 == 0, year % 100 != 0), total == 366),
                    Implies(year % 4 != 0, total == 365),
                )
            ),
        ],
    )

    # 2. Exact bijection between dayOfYear and isoDateFromDayOfYear + clamping.
    max_day = IntVal(31)
    for m in range(1, 13):
        max_day = If(month == m, _days_in_month(year, m), max_day)
    computed_doy = _day_of_year(year, month, day)
    rt_m, rt_d = _month_day_from_doy(year, computed_doy)
    inv_m, inv_d = _month_day_from_doy(year, doy)
    inv_doy = _day_of_year(year, inv_m, inv_d)
    prove(
        "state move-dates dayOfYear and isoDateFromDayOfYear bijection",
        [
            year >= 1,
            month >= 1,
            month <= 12,
            day >= 1,
            day <= max_day,
            Not(And(computed_doy >= 1, computed_doy <= total, rt_m == month, rt_d == day)),
        ],
    )
    prove(
        "state move-dates isoDateFromDayOfYear right-inverse and clamping",
        [
            year >= 1,
            Not(
                And(
                    Implies(And(doy >= 1, doy <= total), inv_doy == doy),
                    Implies(doy <= 1, And(inv_m == 1, inv_d == 1)),
                    Implies(doy >= total, And(inv_m == 12, inv_d == 31)),
                )
            ),
        ],
    )

    # 3. computeMoveDateProration bounds, full-year identity, monotonicity, and partition additivity.
    s1, e1, s2, e2 = Ints("md_s1 md_e1 md_s2 md_e2")
    p1 = _proration(s1, e1, year)
    p2 = _proration(s2, e2, year)
    prove(
        "state move-dates computeMoveDateProration bounds, monotonicity, and partition additivity",
        [
            year >= 1,
            s1 >= 1,
            e1 >= s1,
            e1 <= total,
            s2 >= 1,
            e2 >= s2,
            e2 <= total,
            Not(
                And(
                    p1["ok"] == 1,
                    p1["residentDays"] >= 1,
                    p1["residentDays"] <= total,
                    p1["ratioMillionths"] > 0,
                    p1["ratioMillionths"] <= 1_000_000,
                    Implies(And(s1 == 1, e1 == total), And(p1["residentDays"] == total, p1["ratioMillionths"] == 1_000_000)),
                    Implies(p1["residentDays"] <= p2["residentDays"], p1["ratioMillionths"] <= p2["ratioMillionths"]),
                    Implies(
                        And(s1 == 1, e1 + 1 == s2, e2 == total),
                        And(
                            p1["residentDays"] + p2["residentDays"] == total,
                            p1["ratioMillionths"] + p2["ratioMillionths"] >= 999_999,
                            p1["ratioMillionths"] + p2["ratioMillionths"] <= 1_000_001,
                        ),
                    ),
                )
            ),
        ],
    )

    # 4. residentMonthsAtLeast15Days and residentMonthsMoreThan15Days bounds, short-stay zero, monotonicity, and partition bounds.
    m1 = _resident_months_15(s1, e1, year)
    m2 = _resident_months_15(s2, e2, year)
    m16_1 = _resident_months_16(s1, e1, year)
    m16_2 = _resident_months_16(s2, e2, year)
    prove(
        "state move-dates residentMonthsAtLeast15Days and residentMonthsMoreThan15Days bounds, monotonicity, and partition bounds",
        [
            year >= 1,
            s1 >= 1,
            e1 >= s1,
            e1 <= total,
            s2 >= 1,
            e2 >= s2,
            e2 <= total,
            Not(
                And(
                    m1 >= 0,
                    m1 <= 12,
                    m16_1 >= 0,
                    m16_1 <= m1,
                    Implies(And(s1 == 1, e1 == total), And(m1 == 12, m16_1 == 12)),
                    Implies(e1 - s1 + 1 < 15, m1 == 0),
                    Implies(e1 - s1 + 1 <= 15, m16_1 == 0),
                    Implies(And(s2 <= s1, e1 <= e2), And(m1 <= m2, m16_1 <= m16_2)),
                    Implies(And(s1 == 1, e1 + 1 == s2, e2 == total), And(m1 + m2 >= 11, m1 + m2 <= 13)),
                    Implies(And(s1 == 1, e1 + 1 == s2, e2 == total), And(m16_1 + m16_2 >= 11, m16_1 + m16_2 <= 12)),
                )
            ),
        ],
    )

    # 5. validatePartYearMoveDates overlap symmetry, witness equivalence, and adjacent/same-day rules.
    w = zmax(s1, s2)
    ov_ab = _overlaps(s1, e1, s2, e2)
    ov_ba = _overlaps(s2, e2, s1, e1)
    witness_in_both = And(s1 <= w, w <= e1, s2 <= w, w <= e2)
    prove(
        "state move-dates validatePartYearMoveDates overlap equivalence and boundaries",
        [
            year >= 1,
            s1 >= 1,
            e1 >= s1,
            e1 <= total,
            s2 >= 1,
            e2 >= s2,
            e2 <= total,
            Not(
                And(
                    ov_ab == ov_ba,
                    ov_ab == witness_in_both,
                    Implies(e1 + 1 == s2, Not(ov_ab)),
                    Implies(e1 == s2, ov_ab),
                )
            ),
        ],
    )

    # 6. Mutants
    expect_counterexample(
        "state move-dates skips century leap-year rule",
        [year >= 1, year % 100 == 0, year % 400 != 0, Not(_days_in_year(year, mutant="skip_century_leap_rule") == 365)],
    )
    expect_counterexample(
        "state move-dates off-by-one residentDays",
        [year == 2025, s1 == 1, e1 == 365, Not(_proration(s1, e1, year, mutant="off_by_one_resident_days")["residentDays"] == 365)],
    )
    expect_counterexample(
        "state move-dates strict overlap misses same-day boundary",
        [s1 == 1, e1 == 100, s2 == 100, e2 == 200, Not(_overlaps(s1, e1, s2, e2, mutant="strict_overlap_check"))],
    )


def _expected_row(vec: dict, mutant: str | None = None) -> dict[str, int]:
    year = IntVal(vec["year"])
    sdoy = _day_of_year(year, IntVal(vec["sMonth"]), IntVal(vec["sDay"]), mutant=mutant)
    edoy = _day_of_year(year, IntVal(vec["eMonth"]), IntVal(vec["eDay"]), mutant=mutant)
    pr = _proration(sdoy, edoy, year, mutant=mutant)
    rt_m, rt_d = _month_day_from_doy(year, IntVal(vec["probeDoy"]), mutant=mutant)
    months = If(edoy >= sdoy, _resident_months_15(sdoy, edoy, year, mutant=mutant), IntVal(-1))
    months16 = If(edoy >= sdoy, _resident_months_16(sdoy, edoy, year, mutant=mutant), IntVal(-1))
    ov = If(
        vec["hasSecond"],
        If(
            _overlaps(
                sdoy,
                edoy,
                _day_of_year(year, IntVal(vec["bStartMonth"]), IntVal(vec["bStartDay"]), mutant=mutant),
                _day_of_year(year, IntVal(vec["bEndMonth"]), IntVal(vec["bEndDay"]), mutant=mutant),
                mutant=mutant,
            ),
            IntVal(1),
            IntVal(0),
        ),
        IntVal(0),
    )
    return concrete_values(
        dict(
            daysInYear=_days_in_year(year, mutant=mutant),
            startDoy=sdoy,
            endDoy=edoy,
            probeMonth=rt_m,
            probeDay=rt_d,
            ok=pr["ok"],
            residentDays=pr["residentDays"],
            ratioMillionths=pr["ratioMillionths"],
            months15=months,
            months16=months16,
            overlap=ov,
            hasErrors=ov,
        )
    )


def _bun(payload: dict) -> object:
    try:
        completed = subprocess.run(
            ["bun", str(Path(__file__).with_name("bun_sync_state_move_dates.js"))],
            input=json.dumps(payload),
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=60,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise CheckError(3, f"State move-dates Bun invocation failed: {exc}") from exc
    if completed.returncode:
        raise CheckError(3, f"State move-dates Bun replay failed: {completed.stderr}")
    return json.loads(completed.stdout)


def cases() -> list[dict]:
    vectors = [
        dict(label="leap_2024_full", year=2024, sMonth=1, sDay=1, eMonth=12, eDay=31, probeDoy=60, hasSecond=False, bStartMonth=1, bStartDay=1, bEndMonth=1, bEndDay=1),
        dict(label="nonleap_2025_full", year=2025, sMonth=1, sDay=1, eMonth=12, eDay=31, probeDoy=60, hasSecond=False, bStartMonth=1, bStartDay=1, bEndMonth=1, bEndDay=1),
        dict(label="century_1900_nonleap", year=1900, sMonth=2, sDay=1, eMonth=3, eDay=15, probeDoy=59, hasSecond=False, bStartMonth=1, bStartDay=1, bEndMonth=1, bEndDay=1),
        dict(label="century_2000_leap", year=2000, sMonth=2, sDay=15, eMonth=2, eDay=29, probeDoy=60, hasSecond=False, bStartMonth=1, bStartDay=1, bEndMonth=1, bEndDay=1),
        dict(label="clamp_low_high_doy", year=2025, sMonth=6, sDay=1, eMonth=6, eDay=14, probeDoy=0, hasSecond=False, bStartMonth=1, bStartDay=1, bEndMonth=1, bEndDay=1),
        dict(label="clamp_above_365", year=2025, sMonth=6, sDay=1, eMonth=6, eDay=15, probeDoy=400, hasSecond=False, bStartMonth=1, bStartDay=1, bEndMonth=1, bEndDay=1),
        dict(label="sixteen_day_boundary", year=2025, sMonth=6, sDay=1, eMonth=6, eDay=16, probeDoy=167, hasSecond=False, bStartMonth=1, bStartDay=1, bEndMonth=1, bEndDay=1),
        dict(label="adjacent_no_overlap", year=2025, sMonth=1, sDay=1, eMonth=6, eDay=30, probeDoy=181, hasSecond=True, bStartMonth=7, bStartDay=1, bEndMonth=12, bEndDay=31),
        dict(label="same_day_overlap", year=2025, sMonth=1, sDay=1, eMonth=6, eDay=30, probeDoy=181, hasSecond=True, bStartMonth=6, bStartDay=30, bEndMonth=12, bEndDay=31),
        dict(label="reversed_dates", year=2025, sMonth=8, sDay=10, eMonth=8, eDay=5, probeDoy=220, hasSecond=False, bStartMonth=1, bStartDay=1, bEndMonth=1, bEndDay=1),
    ]
    return vectors


def replay_state_move_dates() -> None:
    vectors = cases()
    rows = [dict(vector=v, expected=_expected_row(v)) for v in vectors]

    for mutant in ("skip_century_leap_rule", "off_by_one_resident_days", "strict_overlap_check"):
        if not any(_expected_row(v, mutant) != row["expected"] for v, row in zip(vectors, rows, strict=True)):
            raise CheckError(3, f"State move-dates replay does not distinguish {mutant} mutant")

    checked = _bun(dict(rows=rows))
    if checked != [row["expected"] for row in rows]:
        raise CheckError(3, f"State move-dates incomplete replay: {checked}")
    print(f"  State move-dates replay: {len(rows)} calendar/overlap cases")
