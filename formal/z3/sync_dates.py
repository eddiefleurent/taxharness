"""Symbolic proleptic-Gregorian date helpers for capital-deferral sync proofs."""

from __future__ import annotations

from z3 import And, If, IntVal, Or

_DAYS_BEFORE_MONTH = (0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334)
_DAYS_IN_MONTH = (31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31)


def is_leap_z3(year):
    return Or(And(year % 4 == 0, year % 100 != 0), year % 400 == 0)


def _month_table(month, values):
    out = IntVal(values[-1])
    for index in range(len(values) - 2, -1, -1):
        out = If(month == index + 1, IntVal(values[index]), out)
    return out


def valid_date_z3(year, month, day):
    length = _month_table(month, _DAYS_IN_MONTH) + If(And(month == 2, is_leap_z3(year)), IntVal(1), IntVal(0))
    return And(month >= 1, month <= 12, day >= 1, day <= length)


def ordinal_day_z3(year, month, day):
    """Days since 0000-12-31, counted from whole years plus the day of the year."""
    prior = year - 1
    whole_years = prior * 365 + prior / 4 - prior / 100 + prior / 400
    leap_shift = If(And(month > 2, is_leap_z3(year)), IntVal(1), IntVal(0))
    return whole_years + _month_table(month, _DAYS_BEFORE_MONTH) + leap_shift + day


def date_before_z3(left, right):
    (ly, lm, ld), (ry, rm, rd) = left, right
    return Or(ly < ry, And(ly == ry, Or(lm < rm, And(lm == rm, ld < rd))))


def date_key_z3(date):
    year, month, day = date
    return year * 10_000 + month * 100 + day


def add_months_z3(date, months: int):
    """Shift by a number of months in 1..11, leaving the day of the month unclamped."""
    year, month, day = date
    wraps = month + months > 12
    return If(wraps, year + 1, year), If(wraps, month + months - 12, month + months), day
