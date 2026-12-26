"""Shared concrete-row adapters for the capital-asset Z3 sync models."""

from __future__ import annotations

import re

from z3 import And, BoolVal, If, Int, Ints, IntVal, Not, Or

from common import concrete_values, expect_counterexample, prove
from sync_dates import ordinal_day_z3, valid_date_z3

_ISO = re.compile(r"(\d{4})-(\d\d)-(\d\d)")
PLACEHOLDER_DATE = (2000, 1, 1)
SHARE_SCALE = 1_000_000


def scalar(expr):
    """Evaluate one closed Z3 term to a Python int or bool."""
    return concrete_values({"v": expr})["v"]


def next_copy_z3(last, taken: list, *, skip_taken: bool = True):
    """The first copy number after `last` that no given row already uses."""
    number = last + len(taken) + 1
    for step in reversed(range(1, len(taken) + 1)):
        number = If(Or(*[last + step == used for used in taken]) if skip_taken else BoolVal(False), number, last + step)
    return number


def prove_copy_numbers() -> None:
    last, other = Ints("copy_last copy_other")
    taken = [Int(f"copy_taken_{index}") for index in range(3)]

    def free(number):
        return And(*[number != used for used in taken])

    number = next_copy_z3(last, taken)
    prove("a shared id takes the first later number that no given row uses", [
        Not(And(number > last, free(number), Not(And(other > last, other < number, free(other)))))
    ])
    expect_counterexample("a shared id takes the next number without looking", [Not(free(next_copy_z3(last, taken, skip_taken=False)))])


def own_ids(rows: list[dict]) -> list[dict]:
    """Rows that share an id keep it once; each later copy gets a number no given row uses."""
    given, numbers, out = {row["id"] for row in rows}, {}, []
    for row in rows:
        name = row["id"]
        if name in numbers:
            suffixes = [other.removeprefix(f"{name}#") for other in given if other.startswith(f"{name}#")]
            numbers[name] = scalar(next_copy_z3(IntVal(numbers[name]), [IntVal(int(text)) for text in suffixes if text.isdigit()]))
            out.append({**row, "id": f"{name}#{numbers[name]}"})
        else:
            numbers[name] = 1
            out.append(row)
    return out


def economic_loss(row: dict) -> int:
    added = row.get("esppOrdinaryIncomeCents", 0) + row.get("washBasisAdjustmentCents", 0)
    return row["costBasisCents"] + added - row.get("basisReductionCents", 0) - row["proceedsCents"]


def date_parts(raw: str | None) -> tuple[int, int, int] | None:
    """Split a calendar-valid ISO date, or return None when the engine must treat it as undated."""
    match = _ISO.fullmatch(raw.strip()) if raw else None
    if match is None:
        return None
    year, month, day = (int(part) for part in match.groups())
    return (year, month, day) if scalar(valid_date_z3(IntVal(year), IntVal(month), IntVal(day))) else None


def date_z3(raw: str | None):
    """Return (is_dated, (year, month, day)) as Z3 terms for a raw engine date string."""
    parts = date_parts(raw)
    return BoolVal(parts is not None), tuple(IntVal(part) for part in (parts or PLACEHOLDER_DATE))


def day_of(raw: str | None) -> int | None:
    """Ordinal day used only for ordering and differences, or None for an undated row."""
    parts = date_parts(raw)
    return None if parts is None else scalar(ordinal_day_z3(*(IntVal(part) for part in parts)))


def bounded(low: int, high: int, *terms):
    return And(*[And(term >= low, term <= high) for term in terms])


def micro_units(quantity: float | None) -> int | None:
    """Scale a decimal share quantity with at most six decimals to exact micro-units."""
    return None if quantity is None else round(quantity * SHARE_SCALE)


def first_text(*values: str | None) -> str:
    """First value that is non-empty after trimming, trimmed and upper-cased."""
    return next((value.strip().upper() for value in values if value and value.strip()), "")
