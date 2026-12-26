"""Synthetic Form 1116 input rows: slips by owner, rate groups, exception thresholds, one-cent limits and category fallbacks."""

from __future__ import annotations

from common import ROUNDING_MODES, parse_tables, read

DIRECT_CAP = {"single": 30_000, "hoh": 30_000, "mfs": 30_000, "mfj": 60_000}
AMT_28_START = {"single": 23_910_000, "hoh": 23_910_000, "mfj": 23_910_000, "mfs": 11_955_000}
STATUSES = (("single", False), ("hoh", False), ("mfj", False), ("mfj", True), ("mfs", False))
SINGLE_EDGES = [4_835_000, 53_340_000]
GAINS = "foreignQualifiedDividendsAndLtcgCents"
_TABLES: dict = {}


def edges_for(year: int, status: str) -> tuple[list[int], list[int]]:
    if not _TABLES:
        _TABLES.update({(t["year"], t["status"]): (t["ordinary"], t["ltcg"]) for t in parse_tables(read("src/tax/core/params-years.ts"))})
    return _TABLES[(year, status)]


def household(kind: str, *, status: str = "single", surviving: bool = False, **facts) -> dict:
    return {"kind": kind, "year": 2025, "status": status, "survivingSpouse": surviving, **facts}


def allowance_rows() -> list[dict]:
    return [
        household("allowance", status=status, surviving=surviving, paid=paid)
        for status, surviving in STATUSES for paid in (0, 1, 29_999, 30_000, 30_001, 59_999, 60_000, 60_001)
    ]


def dividend(tax: int = 0, income: int | None = None, gain: int | None = None, owner: str = "primary") -> dict:
    amounts = {"foreignPassiveIncomeCents": income, GAINS: gain}
    return {"owner": owner, "box7ForeignTaxPaidCents": tax, **{key: cents for key, cents in amounts.items() if cents is not None}}


def interest(tax: int | None = None, owner: str = "primary") -> dict:
    return {"owner": owner, **({} if tax is None else {"box6ForeignTaxPaidCents": tax})}


def sources_rows() -> list[dict]:
    dividends = [
        [], [dividend()], [dividend(1)], [dividend(1, 50_000)], [dividend(0, 40_000)], [dividend(0, 0)], [dividend(500, 0, 0)],
        [dividend(1, 50_000), dividend()], [dividend(1), dividend(0, 50_000)], [dividend(2, 50_000), dividend(0, 30_000)],
        [dividend(500, 50_000), dividend(500, 20_000, owner="spouse")], [dividend(500, 50_000), dividend(500, owner="spouse")],
        [dividend(500, 20_000, 9_000, "spouse")], [dividend(0, None, 50_000), dividend(), dividend(0, None, 25_000, "spouse")],
    ]
    interests = [[], [interest()], [interest(0)], [interest(1)], [interest(100, "spouse")]]
    entered = [{}, {"foreignPassiveIncomeCents": 100_000}, {GAINS: 70_000}, {"foreignPassiveIncomeCents": 0, GAINS: 0}]
    rows = [
        household("sources", status=status, surviving=surviving, input={"form1099Divs": divs, "form1099Ints": ints})
        for status, surviving in STATUSES for divs in dividends for ints in interests
    ]
    return rows + [
        household("sources", status=status, surviving=surviving, input={"form1099Divs": divs, "form1099Ints": interests[3], **given})
        for status, surviving in (("single", False), ("mfj", False)) for divs in dividends for given in entered
    ]


def limitation(mode: str = "cents", gains: dict | None = None, **inputs) -> dict:
    base = {"foreignTaxPaidCents": 200_000, "foreignPassiveIncomeCents": 2_500_000, "worldwideTaxableIncomeCents": 10_000_000, "regularTaxCents": 2_000_000}
    facts = {**base, **inputs}
    if gains is not None:
        facts["qdcg"] = {"foreignQdcgCents": facts["foreignPassiveIncomeCents"], "worldwideNetCapitalGainCents": 2_000_000, "ltcgEdges": SINGLE_EDGES, **gains}
    return {"kind": "limitation", "mode": mode, "inputs": facts}


def exception(ordinary: int = 5_000_000, everywhere: int = 1_000_000, top24: int = 19_730_000, amt: int = 23_910_000) -> dict:
    return {
        "regularOrdinaryIncomeCents": ordinary, "ordinaryTop24CeilingCents": top24, "allBasketForeignQdcgCents": everywhere, "amtOrdinaryCeilingCents": amt,
    }


def ratio_rows() -> list[dict]:
    rows = [
        limitation(mode, foreignTaxPaidCents=paid, foreignPassiveIncomeCents=income, worldwideTaxableIncomeCents=taxable, regularTaxCents=tax, **extra)
        for mode in ROUNDING_MODES for paid, income, taxable, tax, extra in (
            (100, 1, 1, 1, {"grossForeignIncomeCents": 1, "worldwideGrossIncomeCents": 1, "deductionCents": 1}),
            (100, 1, 1, 1, {}), (100, 3, 1, 1, {}), (100, 1, 1, 100, {}), (100, 1, 2, 100, {}), (100, 2, 2, 1, {}), (100, 0, 0, 100, {"deductionCents": 100}),
            (100, 0, 100, 100, {"deductionCents": 100, "worldwideGrossIncomeCents": 0}), (100, 100, 100, 100, {"deductionCents": 0}),
            (50_000, 0, 0, -100, {"relatedExpensesCents": 100, "deductionCents": 1, "worldwideGrossIncomeCents": 1}), (50_000, 700, -900, 100, {}),
            (400_000, 1_000_000, 3_000_000, 600_000, {
                "priorCarryforwardCents": 50_000, "relatedExpensesCents": 100_000, "grossForeignIncomeCents": 1_200_000, "worldwideGrossIncomeCents": 4_000_000, "deductionCents": 800_000,
            }),
            (10_000, 5_000_000, 1_000_000, 200_000, {"worldwideGrossIncomeCents": 2_000_000, "deductionCents": 200_000}),
            (50_000, 1_000_000, 10_000_000, 1_000_000, {
                "vintagePriorCents": 12_300, "priorCarryforwardCents": 99_999, "relatedExpensesCents": -100, "worldwideGrossIncomeCents": -500, "deductionCents": -200,
            }),
            (50_000, 1_000_000, 10_000_000, 1_000_000, {"priorCarryforwardCents": -100}),
        )
    ]
    return rows


def gain_rows() -> list[dict]:
    high = {"worldwideTaxableIncomeCents": 70_000_000, "regularTaxCents": 20_000_000, "foreignPassiveIncomeCents": 3_000_000}
    groups = {"worldwideNetCapitalGainCents": 50_000_000, "worldwide25Cents": 2_000_000, "worldwide28Cents": 1_000_000}
    amt = {"topRatePercent": 28, "worldwideNetCapitalGainCents": 3_000_000}
    specs = [
        ({"foreignQdcgCents": 4_000_000, **groups}, high), ({"worldwideNetCapitalGainCents": 10_000_000}, {**high, "worldwideTaxableIncomeCents": 55_000_000}),
        ({**groups, "stackingBaseCents": 60_000_000, "topRatePercent": 28}, high), ({**groups, "stackingBaseCents": 60_000_000, "topRatePercent": 37}, high),
        ({**groups, "stackingBaseCents": 90_000_000}, high), ({**groups, "topRatePercent": 29}, high), ({**groups, "topRatePercent": 27}, high),
        ({"worldwideNetCapitalGainCents": 1_000_000, "worldwide25Cents": 7_000_000, "worldwide28Cents": 5_000_000, "topRatePercent": 37}, {}),
        ({"worldwideNetCapitalGainCents": 200_050, "worldwide25Cents": 2_000_000, "worldwide28Cents": 1_000_000, "stackingBaseCents": 60_000_000, "topRatePercent": 28}, high),
        ({"worldwideNetCapitalGainCents": 1_000_000, "worldwide25Cents": 7_000_000, "worldwide28Cents": 5_000_000, "topRatePercent": 28}, {}),
        ({"worldwideNetCapitalGainCents": 5_000_000, "worldwide25Cents": 4_000_000, "worldwide28Cents": 3_000_000}, {}),
        ({"worldwideNetCapitalGainCents": 0}, {}), ({"worldwideNetCapitalGainCents": 1}, {}), ({"worldwideNetCapitalGainCents": -100, "worldwide25Cents": -50, "worldwide28Cents": -50}, {}),
        ({"stackingBaseCents": 0}, {}), ({"stackingBaseCents": -10}, {}), ({"foreignQdcgCents": 0}, {}), ({"foreignQdcgCents": -5}, {}), ({"foreignQdcgCents": 2_000_000}, {}), ({"foreignQdcgCents": 1_999_999}, {}),
        ({"foreignQdcgCents": 500_000, "worldwideNetCapitalGainCents": 1_000_000}, {"worldwideTaxableIncomeCents": 53_340_000}),
        ({"foreignQdcgCents": 500_000, "worldwideNetCapitalGainCents": 1_000_000}, {"worldwideTaxableIncomeCents": 53_340_001}),
        *[({**amt, "amtRateGroups": {"line17": line17, "line30": 1_000_000, "line33": 500_000}}, {}) for line17 in (0, 1, 2)],
        *[({**amt, "amtRateGroups": {"line17": 5_000_000, "line30": line30, "line33": line33}}, {}) for line30, line33 in ((0, 0), (0, 700_000), (3, 1))],
    ]
    return [limitation(mode, gains, **inputs) for mode in ROUNDING_MODES for gains, inputs in specs]


def exception_rows() -> list[dict]:
    edge = 19_730_000
    specs = [
        *[({"exception": exception(ordinary, everywhere)}, {}) for ordinary in (0, edge - 1, edge, edge + 1) for everywhere in (0, 1_999_949, 1_999_999, 2_000_000)],
        *[
            ({"exception": exception(), "stackingBaseCents": base, "topRatePercent": 28, "foreignQdcgCents": 1_500_000}, {"worldwideTaxableIncomeCents": 30_000_000})
            for base in (25_909_999, 25_910_000, 25_910_001)
        ],
        ({"exception": exception(amt=1_000_000), "foreignQdcgCents": 1_500_000}, {}),
    ]
    return [limitation(mode, gains, **inputs) for mode in ROUNDING_MODES for gains, inputs in specs]


def baskets(given: dict | None = None, *, mode: str = "cents", status: str = "single", surviving: bool = False, passive: int = 3_000_000, vintage: int | None = None, without: bool = False, drop: tuple = (), **ctx) -> dict:
    facts = {
        "foreignTaxPaidCents": 300_000, "priorCarryforwardCents": 50_000, "totalIncomeCents": 25_000_000, "worldwideGrossIncomeCents": 26_000_000,
        "deductionCents": 1_575_000, "taxableIncomeBeforeFloorCents": 30_000_000, "seniorDeductionCents": 100_000, "netCapitalGainCents": 5_000_000,
        "unrecapturedSection1250GainCents": 1_000_000, "rate28GainCents": 500_000, "scheduleDLine10Cents": 2_000_000, "incomeTaxCents": 5_000_000, **ctx,
    }
    return household(
        "baskets", status=status, surviving=surviving, mode=mode, input=given or {}, ctx={key: value for key, value in facts.items() if key not in drop},
        passiveIncome=passive, vintagePrior=vintage, withoutParams=without,
    )


def basket_rows() -> list[dict]:
    every = {GAINS: 500_000, "foreignGeneralQdcgCents": 600_000, "foreignBranchQdcgCents": 400_000, "foreignSection951aQdcgCents": 700_000}
    plain = ("unrecapturedSection1250GainCents", "rate28GainCents", "scheduleDLine10Cents")
    slips = {"form1099Divs": [dividend(500, 900_000, 800_000), dividend(500, 900_000, 700_000, "spouse")]}
    rows = []
    for mode in ROUNDING_MODES:
        for status, surviving in STATUSES:
            rows += [
                baskets(given, mode=mode, status=status, surviving=surviving, without=without)
                for given in ({}, every, slips, {GAINS: 2_500_000, "foreignPassiveExpensesCents": 100_050}) for without in (True, False)
            ]
        for gain in (-1, 0, 1, 2_000_000):
            rows += [baskets(every, mode=mode, netCapitalGainCents=gain), baskets(every, mode=mode, netCapitalGainCents=gain, drop=plain)]
        rows += [
            baskets(every, mode=mode, drop=drop, **ctx)
            for drop in ((), plain, plain[2:], plain[:1], plain[1:2]) for ctx in ({}, {"unrecapturedSection1250GainCents": 1, "rate28GainCents": 1}, {"unrecapturedSection1250GainCents": 1, "rate28GainCents": 0}, {"unrecapturedSection1250GainCents": 0, "rate28GainCents": 1})
        ]
        rows += [
            baskets(every, mode=mode, taxableIncomeBeforeFloorCents=1_000_000, seniorDeductionCents=0, netCapitalGainCents=2_000_000, drop=plain),
            baskets(every, mode=mode, taxableIncomeBeforeFloorCents=-200_000, seniorDeductionCents=50_000), baskets(every, mode=mode, ltcgEdges=[9_670_000, 60_005_000]),
            baskets({**every, "foreignGeneralIncomeCents": 500_000, "foreignGeneralExpensesCents": 50_000}, mode=mode, drop=("worldwideGrossIncomeCents", "priorCarryforwardCents")),
            baskets({"foreignGeneralIncomeCents": 500_000}, mode=mode, generalIncome={"foreignIncomeCents": 700_000, "relatedExpensesCents": 10_000}),
            baskets(every, mode=mode, vintage=25_000), baskets(every, mode=mode, vintage=0), baskets({"foreignGeneralExpensesCents": 10_000}, mode=mode),
        ]
    return rows


def foreign_credit_inputs_sync_cases() -> list[dict]:
    return [*allowance_rows(), *sources_rows(), *ratio_rows(), *gain_rows(), *exception_rows(), *basket_rows()]
