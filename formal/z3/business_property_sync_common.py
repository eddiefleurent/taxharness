"""Shared concrete-row adapters for the business-property Z3 sync models."""

from __future__ import annotations

from fractions import Fraction

from z3 import IntVal

from capital_assets_sync_common import scalar
from common import _alloc_prop_exact_z3, _line_signed, z3_apply


def line(cents: int, mode: str) -> int:
    """Round one entered amount to the return's cents or whole-dollar mode."""
    return scalar(_line_signed(IntVal(cents), mode))


def rated(cents: int, num: int, den: int, mode: str) -> int:
    """Half-up product of cents and an exact rational rate in the return's rounding mode."""
    return scalar(z3_apply(IntVal(cents), num, den, mode))


def decimal_rate(rate: float) -> tuple[int, int]:
    """Exact rational value of the shortest decimal that denotes a float rate."""
    exact = Fraction(repr(rate))
    return exact.numerator, exact.denominator


def allocate(total: int, weights: list[int], mode: str) -> list[int]:
    """Cumulative proportional allocation that conserves the total on the last positive weight."""
    shares, _ = _alloc_prop_exact_z3(IntVal(total), [IntVal(weight) for weight in weights], mode)
    return [scalar(share) for share in shares]

