"""Form 1116 resolution replay cases: routing gates, cap sharing, vintages, carryback, and review notices."""

from __future__ import annotations

from common import ROUNDING_MODES

# IRC 904(j)(2)(B) direct-credit caps and Rev. Proc. 2024-40 2025 thresholds.
DIRECT_CAP = {"single": 30_000, "mfj": 60_000}
BRACKET_24_TOP = {"single": 19_730_000, "mfj": 39_460_000}
LTCG_TOPS = {"single": (4_835_000, 53_340_000), "mfj": (9_670_000, 60_005_000)}

_CTX = {
    "foreignTaxPaidCents": 0, "totalIncomeCents": 10_000_000, "deductionCents": 1_500_000,
    "taxableIncomeBeforeFloorCents": 8_500_000, "incomeTaxCents": 1_500_000,
}
_SMALL = (0, 1, 49, 50, 100)
_PRIOR = "priorForeignTaxCreditCarryforwardCents"
_GENERAL_PRIOR = "priorForeignGeneralTaxCreditCarryforwardCents"
_BRANCH_PRIOR = "priorForeignBranchTaxCreditCarryforwardCents"
_MIXED = {
    "foreignPassiveIncomeCents": 2_000_050, "foreignPassiveExpensesCents": 100_051,
    "foreignGeneralIncomeCents": 3_000_050, "foreignGeneralExpensesCents": 200_051, "foreignGeneralTaxPaidCents": 350_051,
}
_RARER = {
    "foreignBranchIncomeCents": 1_500_051, "foreignBranchExpensesCents": 90_049, "foreignBranchTaxPaidCents": 220_051,
    "foreignSection951aIncomeCents": 1_200_049, "foreignSection951aTaxPaidCents": 260_051,
}


def _vintage(basket: str, year: int, cents: int) -> dict:
    return {"basket": basket, "taxYear": year, "amountCents": cents}


def _routing_specs() -> list[dict]:
    specs: list[dict] = [{"input": {}}]
    for cents in (0, 1, 29_999, 30_000, 30_001, 30_100, 60_000, 60_001):
        specs += [
            {"input": {}, "ctx": {"foreignTaxPaidCents": cents}},
            {"input": {"foreignPassiveIncomeCents": 0}, "ctx": {"foreignTaxPaidCents": cents}},
            {"input": {"foreignPassiveIncomeCents": 400_000}, "ctx": {"foreignTaxPaidCents": cents}},
        ]
    for cents in _SMALL:
        specs += [
            {"input": {"foreignPassiveIncomeCents": cents}, "ctx": {"foreignTaxPaidCents": 10_000}},
            {"input": {_PRIOR: cents}, "ctx": {"foreignTaxPaidCents": 10_000, "priorCarryforwardCents": cents}},
            {"input": {"foreignGeneralTaxPaidCents": cents}},
            {"input": {_GENERAL_PRIOR: cents}},
            {"input": {"foreignGeneralIncomeCents": cents}},
            {"input": {"foreignGeneralIncomeCents": 500_000}, "ctx": {"foreignTaxPaidCents": cents}},
            {"input": {"foreignGeneralIncomeCents": 500_000, _PRIOR: cents}, "ctx": {"priorCarryforwardCents": cents}},
            {"input": {"foreignBranchTaxPaidCents": cents}},
            {"input": {_BRANCH_PRIOR: cents}},
            {"input": {"foreignBranchIncomeCents": cents}},
            {"input": {"foreignSection951aTaxPaidCents": cents}},
            {"input": {"foreignSection951aIncomeCents": cents}},
            {"input": {"foreignSection951aIncomeCents": 500_000}, "ctx": {"foreignTaxPaidCents": cents}},
            {"input": {"foreignSection951aIncomeCents": 500_000, _PRIOR: cents}, "ctx": {"priorCarryforwardCents": cents}},
            {"input": {"foreignSection951aIncomeCents": 500_000, "foreignGeneralTaxPaidCents": cents}},
            {"input": {"foreignSection951aIncomeCents": 500_000, _GENERAL_PRIOR: cents}},
            {"input": {"foreignSection951aIncomeCents": 500_000, "foreignGeneralIncomeCents": cents}},
            {"input": {"foreignSection951aIncomeCents": 500_000, "foreignBranchTaxPaidCents": cents}},
            {"input": {"foreignSection951aIncomeCents": 500_000, _BRANCH_PRIOR: cents}},
        ]
    specs += [
        {"input": given, "ctx": {"foreignTaxPaidCents": paid, "incomeTaxCents": tax}}
        for given in ({}, {_PRIOR: 500}) for paid in (10_000, 30_000, 30_100) for tax in (0, 100, 9_900, 9_999, 10_000)
    ]
    specs += [
        {"input": {"foreignPassiveIncomeCents": 0, "foreignSection951aIncomeCents": 500_000}},
        {"input": {"foreignPassiveIncomeCents": 0, "foreignGeneralIncomeCents": 500_000}},
        {"input": {"foreignGeneralIncomeCents": 500_000}, "ctx": {"foreignTaxPaidCents": 9_000}},
    ]
    return specs


def _amount_specs() -> list[dict]:
    paid = {"foreignTaxPaidCents": 250_051}
    general_income = {"foreignIncomeCents": 2_500_050, "relatedExpensesCents": 70_051, "grossForeignIncomeCents": 2_900_049}
    specs = [{"input": {"foreignBranchIncomeCents": 250_049, "foreignSection951aIncomeCents": 250_049, "foreignBranchTaxPaidCents": 50_000}}]
    for base in (_MIXED, {**_MIXED, **_RARER}, _RARER, {**_RARER, "foreignPassiveIncomeCents": 900_000}):
        priors = {_PRIOR: 40_051, _GENERAL_PRIOR: 30_049, **({_BRANCH_PRIOR: 20_051} if "foreignBranchIncomeCents" in base else {})}
        specs += [
            {"input": base, "ctx": paid},
            {"input": {**base, **priors}, "ctx": {**paid, "priorCarryforwardCents": 40_051, "worldwideGrossIncomeCents": 13_000_050}},
            {"input": {**base, **priors}, "ctx": {**paid, "priorCarryforwardCents": 40_051, "seniorDeductionCents": 600_000}},
            {"input": base, "ctx": {**paid, "generalIncome": general_income}},
        ]
        specs += [{"input": base, "ctx": {**paid, "incomeTaxCents": tax}} for tax in (-5, 0, 1, 100, 250_000)]
        specs += [{"input": base, "ctx": {**paid, "taxableIncomeBeforeFloorCents": ti}} for ti in (-100, 0, 1, 3_000_000)]
    return specs


def _cap_specs() -> list[dict]:
    """Income shares exceed the tax base, so the combined credits must be cut back to regular tax."""
    def scene(passive: int, general: int | None, branch: int | None, minimum: int | None, tax: int) -> dict:
        given: dict = {"foreignPassiveIncomeCents": passive * 25} if passive else {}
        for prefix, cents in (("foreignGeneral", general), ("foreignBranch", branch), ("foreignSection951a", minimum)):
            if cents is not None:
                given |= {f"{prefix}IncomeCents": cents * 25, f"{prefix}TaxPaidCents": cents}
        return {"input": given, "ctx": {"foreignTaxPaidCents": passive, "deductionCents": 0, "taxableIncomeBeforeFloorCents": 5_000_000, "incomeTaxCents": tax}}

    specs = [
        scene(300_100, 200_200, None, None, 400_000), scene(0, 700_100, None, None, 400_000),
        scene(300_100, 200_200, 150_300, 100_400, 500_000), scene(300_100, 200_200, 150_300, 100_400, 500_001),
        scene(0, 200_200, 350_300, None, 400_000), scene(0, None, 350_300, 200_400, 400_000),
        scene(300_100, None, None, 200_400, 400_000), scene(300_100, None, 200_400, None, 400_000), scene(0, 300_100, None, 200_300, 400_000),
        scene(200_000, 200_000, None, None, 400_000), scene(200_001, 200_000, None, None, 400_000), scene(200_000, 200_001, None, None, 400_000),
        scene(200_000, 200_000, None, None, 399_999), scene(200_000, 200_000, None, None, 399_900), scene(200_000, 100_000, 100_000, None, 399_999),
        scene(200_000, 100_000, 100_000, None, 400_000), scene(200_000, 100_000, 100_000, None, 399_900), scene(0, 0, 200_000, 200_000, 399_999),
    ]
    carryback = {"priorTaxYear": 2024, "eligible": True, "priorExcessLimitationCents": 50_000}
    return specs + [{**spec, "input": {**spec["input"], "foreignGeneralCarryback": carryback}} for spec in specs[:4]]


def _vintage_specs() -> list[dict]:
    specs = []
    active = {"passive": (2018, 60_051), "general": (2019, 50_049), "foreign_branch": (2020, 40_051)}
    live = [_vintage(basket, *row) for basket, row in active.items()]
    older = [_vintage(basket, 2016, 30_051) for basket in active]
    expired = [_vintage(basket, 2014, 20_051) for basket in active]
    incomes = ({}, {"foreignPassiveIncomeCents": 0}, {"foreignPassiveIncomeCents": 900_000}, _MIXED, {**_MIXED, **_RARER}, _RARER)
    for income in incomes:
        for index, basket in enumerate(active):
            for rows in ([live[index]], [expired[index]], [live[index], older[index]], [expired[index], live[index], older[index]]):
                specs.append({"input": {**income, "foreignTaxCreditVintages": rows}, "ctx": {"foreignTaxPaidCents": 90_000}})
            specs.append({"input": {**income, "foreignTaxCreditVintages": [_vintage(basket, 2015, 1), _vintage(basket, 2014, 1)]}})
        specs += [
            {"input": {**income, "foreignTaxCreditVintages": [*live, *older, *expired]}, "ctx": {"foreignTaxPaidCents": 90_000, "incomeTaxCents": tax}}
            for tax in (1_500_000, 300_000, 0)
        ]
        specs.append({"input": {**income, "foreignTaxCreditVintages": []}, "ctx": {"foreignTaxPaidCents": 10_000}})
        specs.append({"input": {**income, "foreignTaxCreditVintages": [expired[0], expired[1]]}, "ctx": {"foreignTaxPaidCents": 0}})
    for basket in active:
        for year in (2014, 2015, 2024):
            for cents in (1, 100):
                specs.append({"input": {"foreignTaxCreditVintages": [_vintage(basket, year, cents)]}})
                specs.append({"input": {"foreignSection951aIncomeCents": 100_000, "foreignTaxCreditVintages": [_vintage(basket, year, cents)]}})
    return specs


def _carryback_specs() -> list[dict]:
    specs = []
    rich = {"foreignGeneralIncomeCents": 500_000, "foreignGeneralTaxPaidCents": 300_051, _GENERAL_PRIOR: 45_000}
    for base in (rich, {**rich, "foreignSection951aIncomeCents": 0}):
        for room in (0, 1, 100, 90_051, 5_000_000):
            for year, eligible in ((2024, True), (2023, True), (2025, True), (2024, False)):
                evidence = {"priorTaxYear": year, "eligible": eligible, "priorExcessLimitationCents": room}
                specs.append({"input": {**base, "foreignGeneralCarryback": evidence}})
        evidence = {"priorTaxYear": 2024, "eligible": True, "priorExcessLimitationCents": 80_000}
        no_income = {key: value for key, value in base.items() if key != "foreignGeneralIncomeCents"}
        specs += [
            {"input": {**no_income, "foreignGeneralCarryback": evidence}},
            {"input": {**base, "foreignGeneralTaxPaidCents": 10_000, "foreignGeneralCarryback": evidence}},
            {"input": {**base, _GENERAL_PRIOR: 0, "foreignGeneralTaxPaidCents": 10_000, "foreignGeneralCarryback": evidence}},
        ]
        for unused in (0, 1, 100):
            specs.append({"input": {**no_income, _GENERAL_PRIOR: 0, "foreignGeneralTaxPaidCents": unused}})
    for unused in (0, 1, 100):
        specs += [
            {"input": {"foreignBranchIncomeCents": 0, "foreignBranchTaxPaidCents": unused}},
            {"input": {"foreignSection951aIncomeCents": 0, "foreignSection951aTaxPaidCents": unused}},
            {"input": {"foreignPassiveIncomeCents": 1, "foreignPassiveExpensesCents": 900}, "ctx": {"foreignTaxPaidCents": unused}},
        ]
    return specs


def _gain_specs() -> list[dict]:
    specs = []
    all_gains = {
        "foreignQualifiedDividendsAndLtcgCents": 900_050, "foreignGeneralQdcgCents": 700_050,
        "foreignBranchQdcgCents": 600_050, "foreignSection951aQdcgCents": 500_050,
    }
    big = {"netCapitalGainCents": 4_000_000, "foreignTaxPaidCents": 250_051, "taxableIncomeBeforeFloorCents": 30_000_000, "incomeTaxCents": 6_000_000}
    for base in ({"foreignPassiveIncomeCents": 2_500_050}, _MIXED, {**_MIXED, **_RARER}):
        specs += [{"input": {**base, **all_gains}, "ctx": big}, {"input": {**base, **all_gains}, "ctx": {**big, "netCapitalGainCents": 0}}]
        specs += [{"input": {**base, field: cents}, "ctx": big} for field, cents in all_gains.items()]
    top = BRACKET_24_TOP["single"]

    def notice(income=2_500_000, ti=30_000_000, gain=4_000_000, paid=200_000, extra=None, **case) -> None:
        ctx = {**big, "taxableIncomeBeforeFloorCents": ti, "netCapitalGainCents": gain, "foreignTaxPaidCents": paid}
        specs.append({"input": {"foreignPassiveIncomeCents": income, **(extra or {})}, "ctx": ctx, **case})

    for gain in (0, 1, 1_999_999, 2_000_000, 2_000_001):
        notice(gain=gain)
        notice(gain=gain, ti=9_000_000)
    for income in (1_999_900, 1_999_999, 2_000_000):
        notice(income=income, ti=9_000_000)
        notice(income=income, ti=9_000_000, lots=1)
    for ti in (-1, 0, 1, top + 3_999_999, top + 4_000_000, top + 4_000_001, top + 4_000_100):
        notice(ti=ti, income=1_000_000)
    for paid in (0, 1, 49, 50, 100):
        notice(paid=paid)
    for ti in (0, 1, 2):
        notice(ti=ti)
    for ceiling in (0, 1):
        notice(ti=900_000, gain=1_000_000, top24Cents=ceiling)
    for field in ("form4797Section1231GainCents", "k1LongTermCapitalGainCents"):
        for cents in (-1, 0, 1, 2):
            notice(ti=9_000_000, income=1_000_000, extra={field: cents})
            notice(ti=9_000_000, gain=1_000_000, extra={field: cents})
            notice(ti=9_000_000, gain=1_000_000, extra={field: cents, "scheduleDRateGainConfirmed": True})
            notice(ti=9_000_000, gain=1_000_000, extra={field: cents, "scheduleDRateGainConfirmed": False})
    notice(ti=9_000_000, income=1_000_000, withoutParams=True)
    notice(ti=9_000_000, income=0, paid=0, withoutParams=True)
    notice(ti=9_000_000, income=1_000_000, extra={"foreignQualifiedDividendsAndLtcgCents": 0})
    notice(extra={"foreignQualifiedDividendsAndLtcgCents": 0})
    return specs


def _part_one_specs() -> list[dict]:
    good = {"income": 500, "deduction": 100, "adjusted": 500, "paid": 60}
    loss = {"income": 100, "expenses": 300, "adjusted": 100, "paid": 20}
    names = ("passive", "general", "foreignBranch", "section951a")
    specs: list[dict] = [{"baskets": {}, "interest": (5, 5), "businessDeductions": 9, "netOnly": ["Schedule E"]}]
    for name in names:
        for paid, prior in ((0, 0), (1, 0), (0, 1), (1, 1)):
            specs.append({"baskets": {name: {"income": 500, "adjusted": 500, "paid": paid, "prior": prior}}, "netOnly": ["Schedule E", "Schedule K-1"]})
        others = [other for other in names if other != name]
        specs += [
            {"baskets": {name: loss}}, {"baskets": {name: loss, others[0]: good}}, {"baskets": {name: good, others[1]: loss, others[2]: loss}},
        ]
        for net in (-1, 0, 1):
            specs.append({"baskets": {name: {"income": 200 + net, "adjusted": 200 + net, "expenses": 150, "deduction": 50}, others[0]: good}})
            specs.append({"baskets": {name: {"income": 200 + net, "adjusted": 200 + net, "expenses": 150, "deduction": 50, "paid": 5}, others[0]: loss}})
        for income, expenses, deduction in ((0, 0, 5), (1, 0, 5), (0, 1, 0), (0, 1, 5), (1, 1, 5)):
            specs.append({"baskets": {name: {"income": income, "adjusted": income, "expenses": expenses, "deduction": deduction}, others[0]: good}})
    for interest in ((0, 0), (1, 0), (0, 1), (2, 2)):
        specs.append({"baskets": {"passive": good}, "interest": interest})
    for gross, investment, assets in ((500_000, 1, {}), (500_001, 0, {}), (500_001, 1, {}),
                                      (500_001, 1, {"foreignPassiveAssetsCents": 1, "worldwideTotalAssetsCents": 2})):
        specs.append({"baskets": {"passive": {"income": gross, "adjusted": gross, "paid": 1}},
                      "input": assets, "interest": (0, investment)})
    for line in ("line4a", "line4b"):
        specs.append({"baskets": {"passive": {"income": 100, "adjusted": 100, line: 101}, "general": good}})
    for lump in (0, 1, 2):
        for schedule_a in (False, True):
            given = {"itemizedDeductionsCents": lump}
            specs.append({"baskets": {"passive": good}, "interest": (0, 0), "scheduleA": schedule_a, "input": given})
        specs.append({"baskets": {"passive": good}, "input": {"itemizedDeductionsCents": lump}})
    for prefix in ("foreignGeneral", "foreignBranch"):
        for income in (0, 1, 2):
            for expenses in ({}, {f"{prefix}ExpensesCents": 0}, {f"{prefix}ExpensesCents": 7}):
                for deductions in (0, 1, 2):
                    specs.append({"baskets": {"general": good}, "input": {f"{prefix}IncomeCents": income, **expenses}, "businessDeductions": deductions})
    specs.append({"baskets": {"general": good}, "businessDeductions": 5})
    specs += [{"baskets": {"general": good}, "netOnly": sources} for sources in ([], ["Schedule E"], ["Schedule E", "Schedule F"])]
    return [{"businessDeductions": 0, "netOnly": [], "input": {}, **spec} for spec in specs]


def _line16_cases() -> list[dict]:
    def b(adj, exp=0, ded=0, l4a=0, l4b=0, wti=10_000_000, reg=2_000_000, paid=500_000, prior=100_000):
        return {"adjusted": adj, "expenses": exp, "deduction": ded, "line4a": l4a, "line4b": l4b, "wti": wti, "regTax": reg, "paid": paid, "prior": prior}

    rows = []
    for mode in ROUNDING_MODES:
        rows += [
            {"kind": "line16", "mode": mode, "year": 2025, "status": "single", "baskets": {"passive": b(100_000, 400_051), "general": b(600_051), "foreignBranch": b(400_049), "section951a": b(200_000, 0, 0, 0, 0, 10_000_000, 2_000_000, 300_000, 0)}, "accounts": None},
            {"kind": "line16", "mode": mode, "year": 2025, "status": "single", "baskets": {"passive": b(100_000, 900_000, 10_000, 5_000, 3_000), "general": b(300_000)}, "accounts": {"usSourceTaxableIncomeCents": 1_000_000, "priorOflByBasket": {"general": 200_000, "passive": -50}, "oflRecapturePercent": 49}},
            {"kind": "line16", "mode": mode, "year": 2025, "status": "single", "baskets": {"general": b(200_000)}, "accounts": {"priorOflByBasket": {"general": 200_000}, "oflRecapturePercent": 49}},
            {"kind": "line16", "mode": mode, "year": 2025, "status": "single", "baskets": {"passive": b(200_000), "general": b(800_000), "foreignBranch": b(500_000), "section951a": b(300_000)}, "accounts": {
                "usSourceTaxableIncomeCents": 400_000,
                "priorSllMatrix": {"passive": {"general": 80_000}, "general": {"general": 999_999, "passive": 300_000, "foreignBranch": 200_051, "section951a": -10}, "foreignBranch": {"passive": 100_000}},
                "priorOflByBasket": {"general": 400_000, "foreignBranch": 150_000, "section951a": 50_000}, "oflRecapturePercent": 50,
                "priorOdlByBasket": {"passive": 200_000, "general": 300_000}, "odlRecapturePercent": 120,
            }},
            {"kind": "line16", "mode": mode, "year": 2025, "status": "single", "baskets": {"passive": b(500_000), "general": b(400_000)}, "accounts": {"usSourceTaxableIncomeCents": -300_000, "priorOflByBasket": {"general": 50_000}, "oflRecapturePercent": 100, "odlRecapturePercent": 49}},
            {"kind": "line16", "mode": mode, "year": 2025, "status": "single", "baskets": {"passive": b(100, 500), "general": b(100, 0, 0, 0, 0, 1, 100, 100, 0)}, "accounts": {"usSourceTaxableIncomeCents": -100, "priorOdlByBasket": {"general": 100}, "odlRecapturePercent": 100}},
            {"kind": "line16", "mode": mode, "year": 2025, "status": "single", "baskets": {"passive": b(100, 500), "general": b(200_000)}, "accounts": {"priorOflByBasket": {"general": 150_000}, "priorOdlByBasket": {"general": 100}, "odlRecapturePercent": 100}},
            {"kind": "line16", "mode": mode, "year": 2025, "status": "single", "baskets": {"passive": b(200_000, 0, 0, 0, 0, 0, 100_000), "general": b(1, 0, 0, 0, 0, 1, 100, 100, 0), "foreignBranch": b(0, 0, 0, 0, 0, 100_000, 50_000)}, "accounts": {"usSourceTaxableIncomeCents": 100_000, "priorOdlByBasket": {"general": 100_000}}},
        ]
    return rows


def _section911_cases() -> list[dict]:
    base = {"genGross": 12_000_051, "genExp": 500_049, "genTax": 2_000_000, "branchGross": 9_000_049, "branchExp": 300_051, "branchTax": 1_800_000,
            "genEarned": 10_000_000, "branchEarned": 8_000_000, "housingExcl": 1_500_000, "feie": 13_000_000, "disallowedDed": 600_000, "housingDed": 900_000, "taxOnEarned": 3_000_000}
    rows = []
    for mode in ROUNDING_MODES:
        rows += [
            {"kind": "section911Branch", "mode": mode, "year": 2025, "status": "single", "inputs": {**base, "genSe": 2_000_000, "branchSe": 8_000_000}},
            {"kind": "section911Branch", "mode": mode, "year": 2025, "status": "single", "inputs": {**base, "genSe": None, "branchSe": None, "housingExcl": 12_000_000, "disallowedDed": 900_000, "taxOnEarned": None}},
            {"kind": "section911Branch", "mode": mode, "year": 2025, "status": "single", "inputs": {**base, "genEarned": 0, "branchEarned": 0, "genTax": 100, "branchTax": 100, "taxOnEarned": 100_000, "genSe": 0, "branchSe": 0}},
            {"kind": "section911Branch", "mode": mode, "year": 2025, "status": "single", "inputs": {**base, "genEarned": 1, "branchEarned": 0, "feie": 1, "housingExcl": 0, "genTax": 100, "branchTax": 0, "taxOnEarned": 100, "genSe": 0, "branchSe": 0}},
            {"kind": "section911Branch", "mode": mode, "year": 2025, "status": "single", "inputs": {**base, "genGross": -50, "genExp": -10, "genTax": 10_000, "branchTax": 10_000, "taxOnEarned": 5_000_000, "genSe": -10, "branchSe": 500_000}},
        ]
    return rows


def _amt_carryover_cases() -> list[dict]:
    vintages = [["passive", 2014, 10_000], ["passive", 2020, 40_000], ["general", 2022, 30_000], ["foreign_branch", 2023, 20_000]]
    rows = []
    for mode in ROUNDING_MODES:
        rows += [
            {"kind": "amtCarryover", "mode": mode, "year": 2025, "status": "single", "inputs": {
                "passive": {"foreignTaxPaidCents": 50_051, "amtAllowedCreditCents": 30_000},
                "general": {"foreignTaxPaidCents": 40_000, "amtAllowedCreditCents": 60_000},
                "foreignBranch": {"foreignTaxPaidCents": 25_000, "amtAllowedCreditCents": 25_000},
                "section951a": {"foreignTaxPaidCents": 15_000, "amtAllowedCreditCents": 10_000},
                "amtVintages": vintages,
            }},
            {"kind": "amtCarryover", "mode": mode, "year": 2025, "status": "single", "inputs": {
                "passive": {"foreignTaxPaidCents": 1, "amtAllowedCreditCents": 0},
                "section951a": {"foreignTaxPaidCents": 1, "amtAllowedCreditCents": 0},
            }},
            {"kind": "amtCarryover", "mode": mode, "year": 2025, "status": "single", "inputs": {
                "passive": {"foreignTaxPaidCents": 10_000, "amtAllowedCreditCents": 50_000, "priorAmtCarryforwardCents": 5_000},
                "section951a": {"foreignTaxPaidCents": 0, "amtAllowedCreditCents": 0},
            }},
            {"kind": "amtCarryover", "mode": mode, "year": 2025, "status": "single", "inputs": {
                "general": {"foreignTaxPaidCents": 10_000, "amtAllowedCreditCents": 10_000},
                "section951a": {"foreignTaxPaidCents": 100, "amtAllowedCreditCents": -50},
            }},
            {"kind": "amtCarryover", "mode": mode, "year": 2025, "status": "single", "inputs": {"general": {"foreignTaxPaidCents": 10_000, "amtAllowedCreditCents": 10_000}}},
        ]
    return rows


def form_1116_resolution_sync_cases() -> list[dict]:
    specs = [*_routing_specs(), *_amount_specs(), *_cap_specs(), *_vintage_specs(), *_carryback_specs(), *_gain_specs()]
    assets = {"foreignPassiveAssetsCents": 10, "foreignGeneralAssetsCents": 20, "worldwideTotalAssetsCents": 100}
    specs.extend({"input": {**assets, **fields}, "ctx": {"foreignTaxPaidCents": 80_000,
                  "itemizedInterest": {"mortgageInterestCents": 200_000, "investmentInterestCents": 0}}}
                 for fields in ({"foreignPassiveIncomeCents": 2_000_000}, _MIXED, {**_MIXED, "foreignBranchIncomeCents": 1_500_051}))
    f2555 = {"foreignEarnedIncomeExclusionCents": 13_000_000, "foreignHousingExclusionCents": 500_000, "foreignHousingDeductionCents": 1_200_000, "disallowedDeductionsCents": 200_000}
    fei_se = [{"owner": "primary", "qualifyingTest": "bona_fide_residence", "qualifyingDays": 365, "foreignEarnedWagesCents": 0, "foreignSelfEmploymentIncomeCents": 18_000_000, "foreignTaxOnEarnedIncomeCents": 3_000_000}]
    fei_one = [{"owner": "primary", "qualifyingTest": "bona_fide_residence", "qualifyingDays": 365, "foreignEarnedWagesCents": 0, "foreignSelfEmploymentIncomeCents": 1, "foreignTaxOnEarnedIncomeCents": 100}]
    fei_mix = [
        {"owner": "primary", "qualifyingTest": "bona_fide_residence", "qualifyingDays": 365, "foreignEarnedWagesCents": 8_000_000, "foreignSelfEmploymentIncomeCents": 10_000_000, "foreignTaxOnEarnedIncomeCents": 2_000_000},
        {"owner": "spouse", "qualifyingTest": "bona_fide_residence", "qualifyingDays": 365, "foreignEarnedWagesCents": 0, "foreignSelfEmploymentIncomeCents": 4_000_000, "foreignTaxOnEarnedIncomeCents": 500_000},
    ]
    fei_wages_only = [{"owner": "primary", "qualifyingTest": "bona_fide_residence", "qualifyingDays": 365, "foreignEarnedWagesCents": 16_000_000, "foreignSelfEmploymentIncomeCents": 0, "foreignTaxOnEarnedIncomeCents": 1_000_000}]
    specs += [
        {"input": {"foreignPassiveIncomeCents": 100_000, "foreignPassiveExpensesCents": 400_000, "foreignGeneralIncomeCents": 900_000, "foreignGeneralTaxPaidCents": 200_000}, "ctx": {"foreignTaxPaidCents": 50_000}, "line16Accounts": {"usSourceTaxableIncomeCents": 500_000}},
        {"input": {"foreignPassiveIncomeCents": 100_000, "foreignPassiveExpensesCents": 400_000, "foreignGeneralIncomeCents": 900_000, "foreignGeneralTaxPaidCents": 200_000, "foreignBranchIncomeCents": 600_000, "foreignBranchTaxPaidCents": 150_000}, "ctx": {"foreignTaxPaidCents": 50_000}, "line16Accounts": {"priorOflByBasket": {"general": 100_000}}},
        {"input": {"foreignBranchIncomeCents": 18_000_000, "foreignBranchTaxPaidCents": 3_000_000, "form2555": f2555, "foreignEarnedIncome": fei_se}},
        {"input": {"foreignBranchIncomeCents": 18_000_000, "foreignBranchTaxPaidCents": 3_000_000, "foreignGeneralTaxPaidCents": 50_000, "form2555": f2555, "foreignEarnedIncome": fei_se}},
        {"input": {"foreignBranchIncomeCents": 1, "foreignBranchTaxPaidCents": 100, "form2555": {"foreignEarnedIncomeExclusionCents": 1, "foreignHousingExclusionCents": 0, "foreignHousingDeductionCents": 0, "disallowedDeductionsCents": 0}, "foreignEarnedIncome": fei_one}},
        {"input": {"foreignBranchIncomeCents": 5_000_000, "foreignBranchTaxPaidCents": 100_000, "foreignEarnedIncome": fei_se}},
        {"input": {"foreignBranchIncomeCents": 5_000_000, "foreignBranchTaxPaidCents": 100_000, "form2555": f2555}},
        {"input": {"foreignGeneralIncomeCents": 10_000_000, "foreignGeneralTaxPaidCents": 1_000_000, "foreignBranchIncomeCents": 10_000_000, "foreignBranchTaxPaidCents": 1_500_000, "form2555": f2555, "foreignEarnedIncome": fei_mix}},
        {"input": {"foreignGeneralIncomeCents": 16_000_000, "foreignGeneralTaxPaidCents": 1_000_000, "foreignBranchIncomeCents": 3_000_000, "foreignBranchTaxPaidCents": 500_000, "form2555": f2555, "foreignEarnedIncome": fei_wages_only}},
        {"input": {"foreignBranchIncomeCents": 0, "foreignBranchTaxPaidCents": 100_000, "form2555": f2555, "foreignEarnedIncome": fei_se}},
        {"input": {"foreignBranchIncomeCents": 5_000_000, "foreignBranchTaxPaidCents": 100_000, "form2555": f2555, "foreignEarnedIncome": []}},
    ]
    cases = [
        {"kind": "resolve", "mode": mode, "year": 2025, "status": "single", **spec, "ctx": {**_CTX, **spec.get("ctx", {})}}
        for mode in ROUNDING_MODES for spec in specs
    ]
    joint = [
        {"kind": "resolve", "mode": "cents", "year": 2025, "status": "mfj", "withoutParams": bare, **spec, "ctx": {**_CTX, **spec.get("ctx", {})}}
        for spec in _routing_specs()[:28] for bare in (False, True)
    ]
    joint += [
        {"kind": "resolve", "mode": "cents", "year": 2025, "status": "mfj", "withoutParams": bare, "input": {"foreignBranchIncomeCents": 10_000_000, "foreignBranchTaxPaidCents": 1_500_000, "form2555": f2555, "foreignEarnedIncome": fei_mix}, "ctx": _CTX}
        for bare in (False, True)
    ]
    joint.append({"kind": "untaxed", "mode": "cents", "year": 2025, "status": "single", "incomes": [70_000, 60_000, 50_000], "gross": 900_000})
    joint.append({"kind": "untaxed", "mode": "cents", "year": 2025, "status": "single", "incomes": [70_000, 60_000, 50_000], "gross": 900_000, "amtCarryover": {"general": {"foreignTaxPaidCents": 40_000, "amtAllowedCreditCents": 15_000}}})
    return cases + joint + [{"kind": "partOne", "mode": "cents", "year": 2025, "status": "single", **spec} for spec in _part_one_specs()] + _line16_cases() + _section911_cases() + _amt_carryover_cases()
