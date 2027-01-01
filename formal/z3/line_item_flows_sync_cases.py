"""Synthetic rows for credit vintages, exclusions, pre-NOL income, unit shares and partner earnings at their edges."""

from __future__ import annotations

from common import ROUNDING_MODES


def row(kind, mode="cents", **fields):
    return {"kind": kind, "mode": mode, **fields}


def mortgage_credit_rows():
    vintages = {"three": 10_000, "two": 20_000, "one": 30_000}
    empty = {"three": 0, "two": 0, "one": 0}
    specs = [
        {"interest": 1_000_000, "rate": 25, "share": share, **vintages, "limit": limit}
        for share in (50, 100)
        for limit in (0, 99_999, 105_000, 110_000, 125_000, 140_000, 160_000, 205_000, 215_000, 240_000, 260_000, 300_000)
    ]
    specs += [
        {"interest": 1_000_000, "rate": 25, **empty, "limit": 500_000},
        {"interest": 1_000_000, "rate": 20, **vintages, "limit": 250_000},
        {"interest": 1_000_000, "rate": 21, **vintages, "limit": 250_000},
        {"interest": 800_050, "rate": 25, "share": 33, **vintages, "limit": 90_000},
        {"interest": 0, "rate": 25, **vintages, "limit": 45_000},
        {"interest": 100_000, "rate": 10, **empty, "limit": -5_000},
        {"interest": 100_000, "rate": 10, **empty, "limit": 10_000},
        {"interest": 1, "rate": 50, **empty, "limit": 1},
        {"interest": 1_000, "rate": 1, **empty, "limit": 9},
        {"interest": 0, "rate": 25, "three": 100, "two": 0, "one": 0, "limit": 99},
        *[{"interest": 1_000_000, "rate": 20, **vintages, "limit": 250_000, "missing": missing} for missing in ("form", "currentYear")],
        {"interest": 50, "rate": 10, "three": 149, "two": 151, "one": 250, "limit": 300},
    ]
    return [row("mortgageCredit", mode, **spec) for mode in ROUNDING_MODES for spec in specs]


def child_credit_rows():
    specs = [
        {},
        {"puertoRico": 0}, {"form2555": 0}, {"form4563": 0},
        {"section911": 0, "territory": 0}, {"section911": 1}, {"section911": 0, "territory": 1},
        {"form2555": 100_050}, {"form2555": 100_050, "section911": 90_000}, {"form2555": 90_000, "section911": 100_050},
        {"puertoRico": 30_050, "form4563": 20_049}, {"puertoRico": 30_050, "form4563": 20_049, "section911": 7_000, "territory": 40_000},
        {"puertoRico": 30_050, "form4563": 20_049, "section911": 7_000, "territory": 60_000},
    ]
    return [row("childCreditExclusions", mode, **spec) for mode in ROUNDING_MODES for spec in specs]


def schedule_one_a_rows():
    parts = {"tips": 10_000, "overtime": 20_000, "auto": 5_000, "senior": 30_000, "charity": 40_000}
    return [
        row("scheduleOneALines", total=0),
        row("scheduleOneALines", total=12_300),
        row("scheduleOneALines", total=100_000, parts=parts),
        row("scheduleOneALines", total=1, parts={key: 0 for key in parts}),
        *[row("scheduleOneALines", total=100_000, parts={**{key: 0 for key in parts}, name: 7}) for name in parts],
    ]


def investment_gain_rows():
    sale = {"short": 50_000, "long": 200_000}
    residence = {"type": "principal_residence", "recognized": 40_000, "recognizedLong": 30_000}
    gains = {"combined": 500_000, "longTerm": 450_000}
    sec1231_6252 = {"propertyType": "section1231", "short": 15_000, "long": 60_000}
    cap_6252 = {"propertyType": "capital", "short": 15_000, "long": 60_000}
    sec1231_8824 = {"propertyType": "section1231", "short": 10_000, "long": 35_000}
    cap_8824 = {"propertyType": "capital", "short": 10_000, "long": 35_000}
    unspec_8824 = {"short": 0, "long": 50_000}
    return [
        row("investmentGains", **gains),
        row("investmentGains", **gains, homeSale=sale),
        row("investmentGains", **gains, scheduleD=sale),
        row("investmentGains", **gains, scheduleD=sale, homeSale={"short": 1, "long": 2}),
        row("investmentGains", **gains, scheduleD={}, homeSale=sale),
        row("investmentGains", **gains, homeSale=sale, conversion=residence),
        row("investmentGains", **gains, conversion=residence),
        row("investmentGains", **gains, conversion={**residence, "type": "business"}),
        row("investmentGains", combined=100_000, longTerm=-50_000, homeSale={"short": 0, "long": 200_000}),
        row("investmentGains", **gains, scheduleD={"section1231": 120_000}),
        row("investmentGains", **gains, scheduleD={"section1231": -120_000}),
        row("investmentGains", combined=20_000, longTerm=50_000, scheduleD={"section1231": 50_000}),
        row("investmentGains", **gains, form6252=sec1231_6252),
        row("investmentGains", **gains, form6252=cap_6252),
        row("investmentGains", **gains, form8824=sec1231_8824),
        row("investmentGains", **gains, form8824=cap_8824),
        row("investmentGains", combined=50_000, longTerm=50_000, form8824=unspec_8824),
        *[row("investmentGains", **gains, form8824={"short": short, "long": long}) for short, long in ((0, 0), (1, 0), (0, 1))],
        row("investmentGains", **gains, scheduleD={**sale, "section1231": 80_000}, conversion=residence, form6252=sec1231_6252, form8824=sec1231_8824),
    ]


def pre_nol_rows():
    return [
        row("preNolIncome", mode, status=status, wages=wages, tips=tips, overtime=overtime, pre2018=pre, post2017=post)
        for mode in ROUNDING_MODES
        for status in ("single", "mfj")
        for wages, tips, overtime, pre, post in (
            (5_000_000, 500_000, 0, 0, 5_000_000), (5_000_000, 500_000, 300_000, 1_000_000, 5_000_000), (5_000_000, 0, 0, 0, 5_000_000),
            (3_500_000, 500_000, 0, 0, 100_000), (1_600_000, 100_000, 0, 200_000, 200_000), (16_000_000, 500_000, 0, 0, 20_000_000),
            (5_000_000, 0, 0, 0, 0), (5_000_000, 0, 0, 49, 0), (5_000_000, 0, 0, 0, 49),
        )
    ]


def small_foreign_tax_rows():
    returns = (("single", 15_000_000, 20_050), ("single", 15_000_000, 0), ("mfj", 24_000_000, 60_000))
    return [
        row("smallForeignTax", mode, status=status, wages=wages, dividends=100_000, foreignTax=foreign_tax)
        for mode in ROUNDING_MODES for status, wages, foreign_tax in returns
    ]


def unit_share_rows():
    return [
        row("unitShares", total=total, weights=weights)
        for total, weights in ((2, [1, 1]), (3, [1, 1]), (100, [1, 1, 1]), (7, [5, 0, 2]), (0, [1, 2]), (5, [0, 0]), (200, [3, 1]))
    ] + [
        row("unitShares", total=total, weights=weights, unit=100)
        for total, weights in ((200, [1, 1]), (300, [1, 1]), (150, [1, 1]), (1_000, [1, 1, 1]), (1, [1]), (1, [0]))
    ] + [
        row("unitShares", total=total, weights=[1] * len(keys), unit=1, keys=keys)
        for total, keys in ((1, "cba"), (2, "baa"), (1, "aab"), (1, "baac"), (1, "aa"), (2, "cbaa"))
    ] + [
        row("unitShares", total=total, weights=[1, 1, 1], unit=1, keys="aa") for total in (1, 2)
    ]


def partner_rows():
    base = {"form": "1065", "limited": False, "reported": 0, "guaranteed": 0, "services": 0, "capital": 0, "section179": 0}
    specs = [
        {"reported": 500_000, "section179": 100_000}, {"reported": 500_000}, {"reported": 50_000, "section179": 100_000},
        {"reported": -50_000, "section179": 1}, {"guaranteed": 300_000, "section179": 100_000}, {"guaranteed": 1}, {},
        {"limited": True, "reported": 500_000, "guaranteed": 300_000, "section179": 100_000},
        {"limited": True, "reported": 200_000, "guaranteed": 300_000}, {"limited": True, "reported": -5, "guaranteed": 300_000},
        {"limited": True, "reported": 500_000, "guaranteed": 300_000, "services": 200_000, "capital": 100_000},
        {"limited": True, "reported": 500_000, "guaranteed": 300_000, "capital": 1}, {"form": "1120S", "reported": -40_000, "section179": 5},
        {"form": "1041", "reported": 40_000},
    ]
    return [row("partnerEarnings", **{**base, **spec}) for spec in specs]


def line_item_flows_cases():
    return [
        *mortgage_credit_rows(), *child_credit_rows(), *schedule_one_a_rows(), *investment_gain_rows(), *pre_nol_rows(), *small_foreign_tax_rows(), *unit_share_rows(), *partner_rows(),
    ]
