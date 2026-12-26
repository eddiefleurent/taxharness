"""Full Z3 model, proofs, and certified Bun-sync cases for src/tax/farm-schedule.ts (IRC 175 and 1301)."""

from __future__ import annotations

from z3 import And, If, Implies, Ints, IntVal, Not

from business_property_sync_common import line, rated
from capital_assets_sync_common import bounded, scalar
from common import (
    O_PCT, ROUNDING_MODES, _max0, _min2, _round_nonneg, bracket_num_z3, concrete_values, expect_counterexample, parse_tables, prove, read,
)
from farm_schedule_sync_cases import farm_schedule_sync_cases as farm_schedule_sync_cases
from schedule_d_worksheet import schedule_d_worksheet_expected

HISTORICAL_DOLLARS = {
    (2019, "mfj"): ([19_400, 78_950, 168_400, 321_450, 408_200, 612_350], [78_750, 488_850]),
    (2019, "single"): ([9_700, 39_475, 84_200, 160_725, 204_100, 510_300], [39_375, 434_550]),
    (2019, "hoh"): ([13_850, 52_850, 84_200, 160_700, 204_100, 510_300], [52_750, 461_700]),
    (2019, "mfs"): ([9_700, 39_475, 84_200, 160_725, 204_100, 306_175], [39_375, 244_425]),
    (2020, "mfj"): ([19_750, 80_250, 171_050, 326_600, 414_700, 622_050], [80_000, 496_600]),
    (2020, "single"): ([9_875, 40_125, 85_525, 163_300, 207_350, 518_400], [40_000, 441_450]),
    (2020, "hoh"): ([14_100, 53_700, 85_500, 163_300, 207_350, 518_400], [53_600, 469_050]),
    (2020, "mfs"): ([9_875, 40_125, 85_525, 163_300, 207_350, 311_025], [40_000, 248_300]),
    (2021, "mfj"): ([19_900, 81_050, 172_750, 329_850, 418_850, 628_300], [80_800, 501_600]),
    (2021, "single"): ([9_950, 40_525, 86_375, 164_925, 209_425, 523_600], [40_400, 445_850]),
    (2021, "hoh"): ([14_200, 54_200, 86_350, 164_900, 209_400, 523_600], [54_100, 473_750]),
    (2021, "mfs"): ([9_950, 40_525, 86_375, 164_925, 209_425, 314_150], [40_400, 250_800]),
}
CASH_ROWS = (
    ("line1aResaleSalesCents", "livestockResaleSalesCents"), ("line1bResaleCostCents", "livestockResaleCostCents"), ("line2RaisedSalesCents", "raisedProductsSalesCents"),
    ("line3bCooperativeCents", "cooperativeDistributionsCents"), ("line4bAgProgramsCents", "agProgramPaymentsCents"), ("line8OtherIncomeCents", "otherFarmIncomeCents"),
)
ACCRUAL_INCOME = (
    ("line37SalesCents", "salesCents"), ("line38bCooperativeTaxableCents", "cooperativeDistributionsTaxableCents"), ("line39bAgProgramsTaxableCents", "agProgramPaymentsTaxableCents"),
    ("line40aCccLoansElectionCents", "cccLoansElectionCents"), ("line40cCccLoansForfeitedTaxableCents", "cccLoansForfeitedTaxableCents"),
    ("line41CropInsuranceCents", "cropInsuranceProceedsCents"), ("line42CustomHireCents", "customHireIncomeCents"), ("line43OtherIncomeCents", "otherIncomeCents"),
)
ACCRUAL_GROSS = (
    ("line38aCooperativeTotalCents", "cooperativeDistributionsTotalCents", "line38bCooperativeTaxableCents"),
    ("line39aAgProgramsTotalCents", "agProgramPaymentsTotalCents", "line39bAgProgramsTaxableCents"),
    ("line40bCccLoansForfeitedCents", "cccLoansForfeitedCents", "line40cCccLoansForfeitedTaxableCents"),
)
ELECTION_MUTANTS = ("gain_beyond_income", "drop_minimum_1250")
_TABLES: dict = {}


def conservation_z3(gross, available, mode: str, mutant: str | None = None) -> dict:
    """IRC 175(b): the deduction is limited to 25% of gross farm income and the excess carries forward."""
    cap = _round_nonneg(_max0(gross), 4, mode)
    deduction = available if mutant == "no_cap" else _min2(available, cap)
    return dict(cap=cap, deduction=deduction, carryforward=IntVal(0) if mutant == "drop_carryforward" else available - deduction)


def elected_gain_z3(elected, net_gain, preferential, s1250, wanted_gain, wanted_1250, mutant: str | None = None) -> dict:
    """Schedule J lines 2a-2c: elected gain stays within elected income, and the 25% part cannot be understated."""
    gain = _min2(net_gain, _min2(preferential, wanted_gain))
    gain = gain if mutant == "gain_beyond_income" else _min2(elected, gain)
    at_least = IntVal(0) if mutant == "drop_minimum_1250" else _max0(gain - (net_gain - s1250))
    part = If(wanted_1250 > at_least, wanted_1250, at_least)
    return dict(gain=gain, s1250=_min2(gain, _min2(s1250, part)))


def prove_farm_schedule_sync() -> None:
    gross, available = Ints("farm_gross farm_available")
    dom = [bounded(-500_000_000, 500_000_000, gross), bounded(0, 500_000_000, available), gross % 400 == 0, available % 100 == 0]
    for mode in ROUNDING_MODES:
        def cap_law(mutant: str | None, m_mode: str = mode):
            r = conservation_z3(gross, available, m_mode, mutant)
            return And(r["deduction"] >= 0, 4 * r["deduction"] <= _max0(gross), r["deduction"] + r["carryforward"] == available, r["carryforward"] >= 0)

        prove(f"farm conservation 25% limit conserves the carryforward {mode}", [*dom, Not(cap_law(None))])
        for mutant in ("no_cap", "drop_carryforward"):
            expect_counterexample(f"farm conservation {mode} {mutant}", [*dom, Not(cap_law(mutant))])
    names = elected, net_gain, preferential, s1250, wanted_gain, wanted_1250 = Ints("farm_elected farm_net farm_pref farm_1250 farm_wgain farm_w1250")
    gain_dom = [bounded(0, 500_000_000, *names), s1250 <= net_gain, preferential <= net_gain]

    def gain_law(mutant: str | None):
        r = elected_gain_z3(*names, mutant)
        return And(
            r["gain"] <= elected, r["gain"] <= net_gain, r["s1250"] >= 0, r["s1250"] <= r["gain"], r["s1250"] <= s1250,
            net_gain - r["gain"] >= s1250 - r["s1250"], Implies(wanted_1250 == 0, r["s1250"] == _max0(r["gain"] - (net_gain - s1250))),
        )

    prove("Schedule J elected gain leaves a consistent current-year 25% bucket", [*gain_dom, Not(gain_law(None))])
    for mutant in ELECTION_MUTANTS:
        expect_counterexample(f"Schedule J elected gain {mutant}", [*gain_dom, Not(gain_law(mutant))])


def _brackets(year: int, status: str) -> tuple[list[int], list[int]]:
    if (year, status) in HISTORICAL_DOLLARS:
        ordinary, gains = HISTORICAL_DOLLARS[(year, status)]
        return [edge * 100 for edge in ordinary], [edge * 100 for edge in gains]
    if not _TABLES:
        _TABLES.update({(row["year"], row["status"]): row for row in parse_tables(read("src/tax/core/params-years.ts"))})
    row = _TABLES[(year, status)]
    return row["ordinary"], row["ltcg"]


def _worksheet_tax(taxable: int, gain: int, s1250: int, rate28: int, brackets, mode: str) -> int:
    return schedule_d_worksheet_expected(taxable, gain, s1250, rate28, *brackets, mode)["incomeTaxCents"]


def _schedule_tax(taxable: int, brackets, mode: str) -> int:
    numerator = bracket_num_z3(IntVal(taxable), IntVal(0), [IntVal(edge) for edge in brackets[0]], O_PCT, False)
    return scalar(_round_nonneg(numerator, 100, mode))


def _accrual(part: dict, mode: str) -> dict:
    income = {row: line(part[key], mode) for row, key in ACCRUAL_INCOME}
    totals = {row: line(part[key], mode) if part.get(key) is not None else income[taxable] for row, key, taxable in ACCRUAL_GROSS}
    begin, bought, end = (line(part[key], mode) for key in ("beginningInventoryCents", "costOfPurchasesCents", "endingInventoryCents"))
    subtotal, sold = sum(income.values()), begin + bought - end
    return {
        **income, **totals, "line44SubtotalIncomeCents": subtotal, "line45BeginningInventoryCents": begin, "line46CostOfPurchasesCents": bought,
        "line47TotalInventoryCents": begin + bought, "line48EndingInventoryCents": end, "line49CostOfProductsSoldCents": sold, "line50GrossIncomeCents": subtotal - sold,
    }


def _schedule_f(case: dict) -> dict | None:
    entry, mode = case["input"], case["mode"]
    if entry is None:
        return None
    part = _accrual(entry["accrualPartIII"], mode) if entry["accountingMethod"] == "accrual" and entry.get("accrualPartIII") else None
    cash = {row: 0 if part else line(entry[key], mode) for row, key in CASH_ROWS}
    active = any(part[key] for key in ("line44SubtotalIncomeCents", "line45BeginningInventoryCents", "line46CostOfPurchasesCents", "line48EndingInventoryCents")) if part else any(cash.values())
    entered, prior, other = (line(entry[key], mode) for key in ("conservationExpensesCents", "priorConservationCarryforwardCents", "otherFarmExpensesCents"))
    if not (active or entered + prior or other):
        return None
    gross = part["line50GrossIncomeCents"] if part else sum(cash.values()) - 2 * cash["line1bResaleCostCents"]
    limit = concrete_values(conservation_z3(IntVal(gross), IntVal(entered + prior), mode))
    expenses = limit["deduction"] + other
    warnings = [{"code": "SCHEDULE_F_CONSERVATION_CARRYFORWARD", "cents": [limit["cap"], limit["carryforward"]]}] if limit["carryforward"] > 0 else []
    return {
        "result": {
            "owner": "spouse" if entry["owner"] == "spouse" and case["joint"] else "primary",
            "principalCropOrActivity": (entry.get("principalCropOrActivity") or "").strip() or "Farming", "activityCode": (entry.get("activityCode") or "").strip() or "111998",
            **{key: entry[key] for key in ("accountingMethod", "materialParticipation", "allInvestmentAtRisk")}, **cash,
            "line1cResaleProfitCents": cash["line1aResaleSalesCents"] - cash["line1bResaleCostCents"], "line9GrossIncomeCents": gross, **({"partIII": part} if part else {}),
            "conservationEnteredCents": entered, "priorConservationCarryforwardCents": prior, "conservationCapCents": limit["cap"],
            "line12ConservationDeductionCents": limit["deduction"], "conservationCarryforwardOutCents": limit["carryforward"],
            "otherFarmExpensesCents": other, "line33TotalExpensesCents": expenses, "line34NetFarmProfitCents": gross - expenses,
        },
        "warnings": warnings,
    }


def _base_year(entry: dict, index: int, case: dict, thirds: tuple[int, int, int], warned: list[bool]) -> dict:
    mode, year = case["mode"], case["taxYear"] - 4 + index
    rate_year = max(2019, min(2026, year))
    warned.append(rate_year != year)
    status = entry.get(f"baseYear{index}FilingStatus") or case["status"]
    taxable, prior_tax, gain, s1250, rate28 = (
        line(entry[f"baseYear{index}{key}Cents"], mode) for key in ("TaxableIncome", "Tax", "NetCapitalGain", "UnrecapturedSection1250Gain", "Rate28Gain")
    )
    s1250 = min(gain, s1250)
    rate28 = min(gain - s1250, rate28)
    combined, combined_gain, combined_1250 = taxable + thirds[0], gain + thirds[1], min(gain + thirds[1], s1250 + thirds[2])
    brackets = _brackets(rate_year, status)
    if combined <= 0:
        tax = 0
    elif combined_gain > 0:
        tax = _worksheet_tax(combined, combined_gain, combined_1250, min(combined_gain - combined_1250, rate28), brackets, mode)
    else:
        tax = _schedule_tax(combined, brackets, mode)
    return {
        "baseYearNumber": year, "rateYearUsed": rate_year, "filingStatus": status, "baseTaxableIncomeCents": taxable, "oneThirdElectedCents": thirds[0],
        "combinedTaxableIncomeCents": combined, "recomputedTaxCents": tax, "priorYearTaxCents": prior_tax,
    }


def _schedule_j(case: dict) -> dict | None:
    entry, mode = case["input"], case["mode"]
    taxable = max(0, case["taxable"])
    elected = min(line(entry["electedFarmIncomeCents"], mode), taxable) if entry else 0
    if elected <= 0:
        return None
    gains = case.get("gains") or {"netCapitalGainCents": 0, "unrecapturedSection1250GainCents": 0, "rate28GainCents": 0}
    net = max(0, gains["netCapitalGainCents"])
    s1250 = min(net, max(0, gains["unrecapturedSection1250GainCents"]))
    rate28 = min(net - s1250, max(0, gains["rate28GainCents"]))
    preferential = net if gains.get("preferentialCapGainCents") is None else gains["preferentialCapGainCents"]
    wanted = (line(entry[key], mode) for key in ("electedCapitalGainCents", "electedUnrecapturedSection1250GainCents"))
    part = concrete_values(elected_gain_z3(*(IntVal(value) for value in (elected, net, preferential, s1250, *wanted))))
    rest, rest_1250 = net - part["gain"], s1250 - part["s1250"]
    current = _worksheet_tax(taxable - elected, rest, rest_1250, min(rest - rest_1250, rate28), _brackets(case["paramsYear"], case["status"]), mode)
    thirds = (rated(elected, 1, 3, mode), rated(part["gain"], 1, 3, mode), rated(part["s1250"], 1, 3, mode))
    warned: list[bool] = []
    base = [_base_year(entry, index, case, thirds, warned) for index in (1, 2, 3)]
    total, prior = current + sum(row["recomputedTaxCents"] for row in base), sum(row["priorYearTaxCents"] for row in base)
    averaged = max(0, total - prior)
    regular = averaged + case["regularOverAveraged"] if "regularOverAveraged" in case else case["regular"]
    return {
        "result": {
            "line1TaxableIncomeCents": taxable, "line2aElectedFarmIncomeCents": elected, "line2bElectedCapitalGainCents": part["gain"],
            "line2cElectedUnrecapturedSection1250GainCents": part["s1250"], "line3AdjustedTaxableIncomeCents": taxable - elected, "line4CurrentYearTaxCents": current,
            "oneThirdElectedCents": thirds[0], "baseYears": base, "line17TotalTaxCents": total, "line22PriorBaseTaxesCents": prior, "line23ScheduleJTaxCents": averaged,
            "regularIncomeTaxCents": regular, "applied": averaged < regular, "taxSavingsCents": max(0, regular - averaged),
        },
        "warnings": [{"code": "SCHEDULE_J_PRE_2022_BASE_RATE_APPROXIMATED", "cents": []}] if any(warned) else [],
    }


def farm_schedule_sync_expected(case: dict) -> dict | None:
    return _schedule_f(case) if case["kind"] == "scheduleF" else _schedule_j(case)
