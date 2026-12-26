"""Shared concrete-row adapters and published rate tables for the individual-return Z3 sync models."""

from __future__ import annotations

from fractions import Fraction

from z3 import IntVal

from capital_assets_sync_common import scalar
from common import O_PCT, _line_signed, bracket_num_z3, z3_apply

STATUSES = ("single", "mfj", "hoh", "mfs")
STANDARD_DEDUCTION = {
    (2024, "single"): 1_460_000, (2024, "mfj"): 2_920_000, (2024, "hoh"): 2_190_000, (2024, "mfs"): 1_460_000,
    (2025, "single"): 1_575_000, (2025, "mfj"): 3_150_000, (2025, "hoh"): 2_362_500, (2025, "mfs"): 1_575_000,
    (2026, "single"): 1_610_000, (2026, "mfj"): 3_220_000, (2026, "hoh"): 2_415_000, (2026, "mfs"): 1_610_000,
}
ORDINARY_EDGES = {
    (2025, "single"): (1_192_500, 4_847_500, 10_335_000, 19_730_000, 25_052_500, 62_635_000),
    (2025, "mfj"): (2_385_000, 9_695_000, 20_670_000, 39_460_000, 50_105_000, 75_160_000),
    (2025, "hoh"): (1_700_000, 6_485_000, 10_335_000, 19_730_000, 25_050_000, 62_635_000),
    (2025, "mfs"): (1_192_500, 4_847_500, 10_335_000, 19_730_000, 25_052_500, 37_580_000),
    (2026, "single"): (1_240_000, 5_040_000, 10_570_000, 20_177_500, 25_622_500, 64_060_000),
    (2026, "mfj"): (2_480_000, 10_080_000, 21_140_000, 40_355_000, 51_245_000, 76_870_000),
    (2026, "hoh"): (1_770_000, 6_745_000, 10_570_000, 20_175_000, 25_620_000, 64_060_000),
    (2026, "mfs"): (1_240_000, 5_040_000, 10_570_000, 20_177_500, 25_622_500, 38_435_000),
}
CAPITAL_GAIN_EDGES = {
    (2025, "single"): (4_835_000, 53_340_000), (2025, "mfj"): (9_670_000, 60_005_000),
    (2025, "hoh"): (6_475_000, 56_670_000), (2025, "mfs"): (4_835_000, 30_000_000),
    (2026, "single"): (4_945_000, 54_550_000), (2026, "mfj"): (9_890_000, 61_370_000),
    (2026, "hoh"): (6_620_000, 57_960_000), (2026, "mfs"): (4_945_000, 30_685_000),
}


def line(cents: int, mode: str) -> int:
    """Round one entered amount to the return's cents or whole-dollar mode."""
    return scalar(_line_signed(IntVal(cents), mode))


def rated(cents: int, num: int, den: int, mode: str) -> int:
    """Half-up product of cents and an exact rational rate in the return's rounding mode."""
    return scalar(z3_apply(IntVal(cents), num, den, mode))


def rounded(amount: Fraction, mode: str) -> int:
    """Half-up rounding of one exact nonnegative rational amount."""
    return rated(amount.numerator, 1, amount.denominator, mode)


def schedule_tax(taxable: int, year: int, status: str, mode: str) -> int:
    """Tax Rate Schedule tax, without the Tax Table midpoint used on Form 1040 line 16."""
    edges = [IntVal(edge) for edge in ORDINARY_EDGES[(year, status)]]
    return rated(scalar(bracket_num_z3(IntVal(taxable), IntVal(0), edges, O_PCT, False)), 1, 100, mode)
