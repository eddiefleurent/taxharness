"""Synthetic rates, half-cent ties, proportional weights and dollar lines at every rounding and tie-break edge."""

from __future__ import annotations

from common import ROUNDING_MODES

RATES = (
    "0", "1", "15", "0.37", "0.0145", "0.009", "0.5", "-0.5", "-12.34", "-7", "1.25", "100", "0.000001", "1e-7", "2.5e-7", "-1.5e-7", "1.2345e-9",
    "1e-21", "1e21", "2.5e21", "-3e21", "1.7e25", "123456.789",
)
LINES = (
    ([], 500), ([0, 0, 0], 0), ([149, 149], 298), ([101, 199], 300), ([199, 101], 300), ([150, 150, 150], 500), ([101, 100], 400), ([1, 100], 300),
    ([-149, -149], -298), ([100, 100], 0), ([50, 150], 0), ([50, 50], -100), ([-149, -149], -500), ([-101, -100], -200), ([150, 150], 100),
    ([101, 199], 100), ([-50, -150], 0), ([-199, -101], -100), ([151, 49], 300), ([0, 50], 200), ([1_234, 5_678, 9_012], 20_000),
    ([-1_234, 5_678, -9_012], 0), ([99, 101, 202], 500), ([100, 200, 300], 400), ([-100, -200, -300], -400), ([149], 149), ([-102, 199], 0),
    ([0, 0], 9_900), ([199, 101], 100), ([0, 200], 0), ([0, 200], -100), ([99], 0), ([99, 100], 0), ([100, 99], 0), ([100, 99], -100),
    ([1, 1, 1], 1_000), ([1, 1, 0], 700), ([0, 0, 0], 500), ([33, 33, 34], 100), ([34, 33, 33], 100), ([-1, 1], 0), ([-1, 1], 300), ([-99, -99, -99], -900),
    ([500, 100, 300], 200), ([500, 100, 300], -1_000), ([550, 120, 330], 100), ([200, 200, 200], 100), ([250, 240, 230], 49), ([250, 240, 230], 50),
    ([250, 240, 230], -50), ([-250, 240, 230], -649), ([-100, 300], -100), ([-100, 300], -550), ([10, 20, 30, 40], 100), ([90, 80, 70, 60], 300), ([700, 0, 1], 200),
)


def row(kind, **fields):
    return {"kind": kind, **fields}


def rounding_rows():
    rows = [row("sum", amounts=amounts) for amounts in ([], [7], [1, -1], [5, -12, 100], [9_007_199_254_740_991, -9_007_199_254_740_990])]
    rows += [row("rate", rate=rate) for rate in RATES]
    fractions = ((0, 1), (1, 1), (1, 2), (1, 3), (2, 3), (1, 10), (3, 2), (10, 1), (49, 1), (50, 1), (51, 1), (150, 1), (149, 1), (99, 2), (100, 2), (5_049, 101), (5_050, 101), (12_345_678_905, 10))
    rows += [row("round", num=str(sign * num), den=str(den), mode=mode) for mode in ROUNDING_MODES for num, den in fractions for sign in (1, -1)]
    rows += [row("round", num=str(sign * 9_007_199_254_740_991), den="1", mode="cents") for sign in (1, -1)]
    rows += [row("round", num=str(sign * 9_007_199_254_740_900), den="1", mode="wholeDollar") for sign in (1, -1)]
    rows += [row("wholeDollars", cents=cents) for cents in (0, 1, 49, 50, 149, 150, -1, -49, -50, -51, -150, 123_456)]
    rows += [row("product", cents=cents, num=num, den=den) for cents, num, den in ((100, 37, 100), (-150, 1, 100), (50, 1, 100), (49, 1, 100), (-1, 1, 3), (7, 3, 2))]
    return rows + [row("usd", cents=cents) for cents in (0, 1, -1, 10, 99, 100, -150, 99_999, 100_000, -123_456_789, 1_234_567_890)]


def proportional_rows():
    weights = ([], [0, 0], [1, 0], [0, 1], [1, 1], [2, 2], [5, 5], [10, 0, 10], [10, 20], [3, 3, 3], [1, 2, 0], [1_000, 1, 0, 499], [150, 250, 350], [0, 10, 0, 0])
    totals = (-5, 0, 1, 2, 5, 7, 10, 50, 149, 150, 333, 10_000)
    rows = []
    for mode in ROUNDING_MODES:
        rows += [row(kind, total=total, weights=given, mode=mode) for kind in ("proportional", "proportionalExact") for given in weights for total in totals]
    return rows


def lookup_rows():
    return [row("lookup", amounts=amounts, index=index) for amounts in ([], [0], [7, 0, -5]) for index in range(4)]


def money_sync_cases() -> list[dict]:
    return [*rounding_rows(), *lookup_rows(), *[row("dollarLines", amounts=amounts, total=total) for amounts, total in LINES], *proportional_rows()]
