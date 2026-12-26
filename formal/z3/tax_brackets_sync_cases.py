"""Published 2022-2026 schedules plus synthetic short-band schedules at every band, table and worksheet edge."""

from __future__ import annotations

from common import ROUNDING_MODES

RATES = ("0.1", "0.12", "0.22", "0.24", "0.32", "0.35", "0.37")
GAIN_RATES = ("0", "0.15", "0.2")
PUBLISHED = (
    ((1_027_500, 4_177_500, 8_907_500, 17_005_000, 21_595_000, 53_990_000), (4_167_500, 45_975_000)),
    ((2_385_000, 9_695_000, 20_670_000, 39_460_000, 50_105_000, 75_160_000), (9_670_000, 60_005_000)),
    ((1_770_000, 6_745_000, 10_570_000, 20_175_000, 25_620_000, 64_060_000), (6_620_000, 57_960_000)),
)
SHORT_BANDS = ((100, "0.6"), (200, "0.125"), (300, "0.3"), (400, "0.35"), (None, "1"))
SHORT_GAINS = ((150, "0"), (350, "0.15"), (None, "0.2"))


def banded(edges, rates):
    return [[edge, rate] for edge, rate in zip((*edges, None), rates, strict=True)]


def row(kind, taxable, ordinary=None, *, mode="cents", **fields):
    base = {"kind": kind, "mode": mode, "taxable": taxable, **fields}
    return base if ordinary is None else {**base, "ordinary": [list(band) for band in ordinary]}


def schedule_rows():
    rows = []
    for edges, gain_edges in PUBLISHED:
        ordinary, gains = banded(edges, RATES), banded(gain_edges, GAIN_RATES)
        incomes = [0, 1, 1_005, *[edge + step for edge in edges for step in (-1, 0, 1)], edges[-1] + 12_345_678]
        rows += [row("marginal", income, ordinary) for income in incomes]
        rows += [row("rateSchedule", income, ordinary, mode=mode) for income in incomes[1::3] for mode in ROUNDING_MODES]
        rows += [row("regularTax", income, ordinary, mode=mode) for income in (*incomes[2::4], 9_999_999, 10_000_000) for mode in ROUNDING_MODES]
        spans = [(0, 50_000), (gain_edges[0] - 1_000, 2_333), (gain_edges[0], 400), (gain_edges[1] - 334, 668), (gain_edges[1] + 1, 3_333)]
        rows += [row("stacked", taxed, gains, offset=offset, mode=mode) for offset, taxed in spans for mode in ROUNDING_MODES]
    return rows


def short_band_rows():
    flat = [(None, "1")]
    rows = [row("marginal", income, SHORT_BANDS) for income in (-5, 0, 1, 99, 100, 101, 104, 200, 201, 304, 400, 401, 1_000)]
    rows += [row("marginal", income, SHORT_BANDS, offset=offset) for income, offset in ((1, 0), (1, 99), (1, 100), (250, 150), (7, 400), (3, 900), (0, 50), (-1, 50))]
    rows += [row("marginal", income, flat) for income in (0, 1, 2)]
    rows += [row("rateSchedule", income, bands, mode=mode) for mode in ROUNDING_MODES for income, bands in ((1, flat), (50, flat), (101, SHORT_BANDS), (1_049, SHORT_BANDS), (1_050, flat))]
    rows += [row("regularTax", income, SHORT_BANDS, mode=mode) for mode in ROUNDING_MODES for income in (499, 500, 2_500, 10_000_049, 10_000_050)]
    rows += [row(kind, 101, ((101, "0.4"), (None, "1"))) for kind in ("marginal", "rateSchedule", "regularTax")]
    rows += [
        row("rateSchedule", 99, ((99, "0.5"), (None, "1")), mode="wholeDollar"),
        row("regularTax", 10_000_099, ((10_000_099, "0.5"), (None, "1")), mode="wholeDollar"),
    ]
    wide = ((10_000, "0.1"), (20_000, "0.15"), (30_000, "0.125"), (None, "0.25"))
    rows += [row("stacked", income, wide, offset=offset, mode=mode) for mode in ROUNDING_MODES for income, offset in ((25_500, 9_500), (500, 0), (20_000, 5_000), (40_000, 0), (-1, 0), (0, 10_000))]
    return rows


def tax_table_rows():
    dollars = (0, 4, 5, 6, 14, 15, 24, 25, 26, 49, 50, 74, 75, 2_974, 2_975, 2_999, 3_000, 3_001, 3_049, 3_050, 3_051, 50_000, 99_949, 99_950, 99_999, 100_000, 100_001)
    incomes = [value for dollar in dollars for value in (dollar * 100, dollar * 100 + 99)]
    return [row("taxTable", income, mode="wholeDollar") for income in incomes] + [row("taxTable", income) for income in (500_000, 9_999_999, 10_000_000)]


def worksheet_rows():
    rows = []
    mixes = [
        {}, {"collectibles": 0}, {"collectibles": 1}, {"collectibles": 90}, {"collectibles": -4}, {"unrecaptured": 1}, {"unrecaptured": 80}, {"unrecaptured": -3},
        {"unrecaptured": 70, "collectibles": 60}, {"unrecaptured": 400, "collectibles": 300}, {"unrecaptured": 90, "collectibles": 80, "line10": 100},
        {"unrecaptured": 90, "collectibles": 80, "line10": 0}, {"unrecaptured": 90, "collectibles": 80, "line10": -7}, {"collectibles": 300, "line10": 120},
    ]
    for taxable, gain in ((1_000, 500), (450, 200), (1_000, 1_000), (300, 700), (1_000, 1), (1, 1), (0, 200), (600, 0), (600, -9), (420, 90), (700, 299)):
        for mix in mixes:
            rows.append(row("scheduleD", taxable, SHORT_BANDS, gains=SHORT_GAINS, gain=gain, **{"unrecaptured": 0, **mix}))
        rows += [row("qualifiedDividends", taxable, SHORT_BANDS, gains=SHORT_GAINS, gain=gain, mode=mode) for mode in ROUNDING_MODES]
    level = [(100, "0.1"), (200, "0.1"), (300, "0.1"), (400, "0.1"), (None, "0.1")]
    rows += [row(kind, 900, level, gains=[[None, "0.1"]], gain=300, unrecaptured=0) for kind in ("qualifiedDividends", "scheduleD")]
    rows += [row("scheduleD", 500_000, banded(PUBLISHED[0][0], RATES), gains=SHORT_GAINS, gain=-900, unrecaptured=held, collectibles=100 - held) for held in (0, 100)]
    for edges, gain_edges in PUBLISHED:
        ordinary, gains = banded(edges, RATES), banded(gain_edges, GAIN_RATES)
        for mode in ROUNDING_MODES:
            for taxable, gain in ((gain_edges[0] + 40_000, 100_000), (gain_edges[1] + 1, 334), (edges[3] + 900_050, 3_000_150), (1_005, 1), (9_000_000, 9_500_000)):
                shared = {"gains": gains, "gain": gain, "mode": mode}
                rows.append(row("qualifiedDividends", taxable, ordinary, **shared))
                rows += [
                    row("scheduleD", taxable, ordinary, unrecaptured=held // 3, **shared, **extra)
                    for held in (0, gain, 6 * gain) for extra in ({}, {"collectibles": gain // 2}, {"collectibles": gain, "line10": gain // 2})
                ]
    return rows


def foreign_credit_rows():
    figures = (
        (1_000, 1_000, 200, 100, 1_000, 100), (0, 1_000, 200, 100, 1_000, 100), (-50, 1_000, 200, 100, 1_000, 100), (1, 5, 2, 2, 5, 0),
        (1_000, 1_000, 200, 100, 0, 100), (1_000, 1_000, 200, 100, 1, 100), (1_000, 1_000, 200, 100, -5, 100), (1_000, 1_000, 500, 100, 300, 100),
        (1_000, 1_000, 0, 100, 1_000, 100), (1_000, 1_000, -1, 1, 1_000, 100), (1_000, 1_000, 200, 0, 1_000, 100), (1_000, 1_000, 1, -1, 1_000, 0),
        (3_000, 1_000, 200, 100, 1_000, 500), (3_000, 1_000, 200, 100, 1_000, 2_150), (3_000, 1_000, 200, 100, 1_000, 2_250), (3_000, 1_000, 200, 100, 1_000, 9_000),
        (1_000, 1_000, 200, 100, 1_000, 0), (1_000, 0, 200, 100, 1_000, 100), (1_000, -5, 200, 100, 1_000, 100), (1_000, 1, 1, 1, 1, 0), (1_000, 2, 1, 1, 2, 0),
        (1_000, 600, 0, 0, 600, 100), (500, 600, 0, 0, 600, 100), (500, 600, 100, 50, 600, 100), (500, 600, 300, 250, 600, 100), (900, 1_000, 300, 250, 1_000, 40),
        (1_000, 900, 600, 600, 900, 50), (1_000, 1, 0, 0, 0, 0), (1_000, 900, 100, 5_000, 700, 150),
    )
    keys = ("gain", "unrecaptured", "collectibles", "line10", "ceiling24")
    return [row("foreignCreditGroups", taxable, **dict(zip(keys, rest, strict=True))) for taxable, *rest in figures]


def tax_brackets_sync_cases() -> list[dict]:
    return [*tax_table_rows(), *foreign_credit_rows(), *short_band_rows(), *schedule_rows(), *worksheet_rows()]
