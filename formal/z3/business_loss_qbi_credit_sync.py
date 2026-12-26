"""Certified Bun-sync cases for Form 461 and Schedule 8812 Worksheet B."""

from __future__ import annotations

from z3 import IntVal, Sum

from business_loss_qbi_credit_calculators import (
    DEP_8812_LAW,
    _FORM_461_VECTORS,
    _WORKSHEET_B_CASES,
    _form_461_model,
    _worksheet_b_model,
    k1_nonpassive_net,
)
from common import ROUNDING_MODES, _line_nonneg, _line_signed, _round_nonneg, concrete_values
from form_8839 import form_8839_expected

def form_461_sync_cases() -> list[dict]:
    cases: list[dict] = []
    for year in (2023, 2024, 2025, 2026):
        for status in ("single", "mfj", "qss"):
            for mode in ROUNDING_MODES:
                for vec in _FORM_461_VECTORS:
                    cases.append({"year": year, "status": status, "mode": mode, "values": list(vec)})
    for mode in ROUNDING_MODES:
        cases.append({"year": 2025, "status": "single", "mode": mode, "values": [-40_000_000, 0, 0, 0, 0, 0, 0, 0, 0, 0], "omitCarryforward": True})
        cases.append({"year": 2025, "status": "single", "mode": mode, "values": [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], "omitCarryforward": True})
        cases.append({"year": 2025, "status": "single", "mode": mode, "values": [-40_000_000, 0, 0, 0, 0, 0, 0, 0, 100_000, 200_000], "omitCarryforward": True})
        cases.append({"year": 2025, "status": "single", "mode": mode, "values": [-40_000_000, 0, 0, 0, 0, 0, 0, 0, 0, 0], "omitScheduleEBusiness": True})
        cases.append({"year": 2025, "status": "mfj", "mode": mode, "values": [-16_500_000, 0, 0, 0, 0, 0, 0, 0, 0, 0]})
        cases.append({"year": 2025, "status": "single", "mode": mode, "values": [0, 0, 0, 1, 0, 0, 0, 0, 0, 0]})
        cases.append({"year": 2025, "status": "single", "mode": mode, "values": [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], "omitCapital": True})
        cases.append({"year": 2025, "status": "single", "mode": mode, "values": [0, 0, 0, 0, 1_000_000, 0, 0, 0, 0, 0]})
        cases.append({"year": 2025, "status": "single", "mode": mode, "values": [0, 0, 0, 0, 1_000_000, 0, 0, 0, 0, 0], "omitBusinessCapital": True})
        partner = {"nonpassiveIncomeCents": 100_000, "nonpassiveLossCents": 200_050, "section179Cents": 50_049}
        owner = {"nonpassiveIncomeCents": 90_000_000, "nonpassiveLossCents": 0, "section179Cents": 1_000_000}
        for k1s in ([partner], [owner], [partner, owner], [{"nonpassiveLossCents": 45_000_000}]):
            base = {"year": 2025, "status": "single", "mode": mode, "k1s": k1s}
            cases.append({**base, "values": [0, 0, -300_000, -250_000, 0, 0, 0, 0, 0, 0]})
            cases.append({**base, "values": [0, 0, -300_050, 0, 0, 0, 0, 0, 0, 0], "omitScheduleE": True})
            cases.append({**base, "values": [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], "omitScheduleE": True, "omitScheduleEBusiness": True})
    cases.append({"year": 2025, "status": "single", "mode": "cents", "values": [-15_000_000, -15_000_000, -1_300_001, -1_300_001, 0, 0, 0, 0, 0, 0]})
    return cases


def form_461_sync_expected(case: dict) -> dict:
    mode = case["mode"]
    values = [IntVal(v) for v in case["values"]]
    k1_keys = ("nonpassiveIncomeCents", "nonpassiveLossCents", "section179Cents")
    k1_net = Sum([IntVal(0), *(k1_nonpassive_net(*(IntVal(k1.get(key, 0)) for key in k1_keys), mode) for k1 in case.get("k1s", []))])
    if case.get("omitScheduleEBusiness"):
        values[2] = k1_net
    if case.get("omitScheduleE"):
        values[3] = _line_signed(values[2], mode)
    fields, _ = _form_461_model(values, case["year"], case["status"], mode, k1_net=k1_net)
    result = concrete_values(fields)
    pre_nol, post_nol = case["values"][8], case["values"][9]
    ebl = result["excessBusinessLossCents"]
    if case.get("omitCarryforward"):
        base = {
            "pre2018CarryforwardInCents": 0,
            "post2017CarryforwardInCents": 0,
            "totalCarryforwardInCents": 0,
            "taxableIncomeBeforeNolCents": 0,
            "post2017LimitCents": 0,
            "pre2018AllowedCents": 0,
            "post2017AllowedCents": 0,
            "allowedDeductionCents": 0,
            "schedule1Line8aCents": 0,
            "pre2018CarryforwardOutCents": 0,
            "post2017CarryforwardOutCents": 0,
            "carryforwardOutCents": 0,
        }
        merged = None if ebl <= 0 else {
            **base,
            "post2017CarryforwardOutCents": ebl,
            "carryforwardOutCents": ebl,
            "excessBusinessLossCarryforwardCents": ebl,
        }
    else:
        base = {
            "pre2018CarryforwardInCents": pre_nol,
            "post2017CarryforwardInCents": post_nol,
            "totalCarryforwardInCents": pre_nol + post_nol,
            "taxableIncomeBeforeNolCents": 0,
            "post2017LimitCents": 0,
            "pre2018AllowedCents": 0,
            "post2017AllowedCents": 0,
            "allowedDeductionCents": 0,
            "schedule1Line8aCents": 0,
            "pre2018CarryforwardOutCents": pre_nol,
            "post2017CarryforwardOutCents": post_nol,
            "carryforwardOutCents": pre_nol + post_nol,
        }
        merged = base if ebl <= 0 else {
            **base,
            "post2017CarryforwardOutCents": post_nol + ebl,
            "carryforwardOutCents": pre_nol + post_nol + ebl,
            "excessBusinessLossCarryforwardCents": ebl,
        }
    result["mergedPost2017CarryforwardOutCents"] = None if merged is None else merged["post2017CarryforwardOutCents"]
    result["mergedCarryforwardOutCents"] = None if merged is None else merged["carryforwardOutCents"]
    result["merged"] = merged
    result["warningCodes"] = ["EXCESS_BUSINESS_LOSS_LIMITED_FORM_461"] if ebl > 0 else []
    return result


def _worksheet_b_sync_expected(case: dict) -> dict:
    year = case["year"]
    mode = case["mode"]
    children = case.get("children", 0)
    others = case.get("others", 0)
    wages = case.get("wages", 0)
    tax_avail = case.get("taxAvail", 0)
    m_paid = case.get("mPaid", 0)
    m_rate = case.get("mRate", 0)
    adopt_cf = case.get("adoptCf", 0)
    solar_cost = case.get("solarCost", 0)
    ctc_each, odc_each, max_actc = DEP_8812_LAW[year]
    line8 = children * ctc_each + others * odc_each
    threshold = 40_000_000 if case.get("status") in ("mfj", "qss") else 20_000_000
    excess = max(0, wages - threshold)
    steps = (excess + 100_000 - 1) // 100_000
    credit_after_po = max(0, line8 - steps * 5_000)
    earned_above = max(0, wages - 250_000)
    earned_lim = concrete_values({"v": _round_nonneg(IntVal(earned_above) * 15, 100, mode)})["v"]
    tent_actc = min(credit_after_po, children * max_actc, earned_lim) if children > 0 else 0
    f8396_avail = (
        concrete_values({"v": _round_nonneg(_line_nonneg(IntVal(m_paid), mode) * m_rate, 100, mode)})["v"]
        if m_paid > 0
        else 0
    )
    f8839_avail = concrete_values({"v": _line_nonneg(IntVal(adopt_cf), mode)})["v"] if adopt_cf > 0 else 0
    adopt_children_count = case.get("adoptChildren", 0)
    if adopt_children_count > 0:
        children_rows = [
            {"qualifiedExpensesCents": case.get("adoptChildExpensesCents", 0)}
            for _ in range(adopt_children_count)
        ]
        adoption = form_8839_expected({
            "year": year, "status": case.get("status", "single"), "mode": mode, "magi": wages,
            "taxLimit": 0, "children": children_rows, "carryforwards": [],
        })
        f8839_avail = adoption["nonrefundableAvailableCents"]
    f5695_avail = 0
    has_form5695 = False
    if case.get("form5695Field"):
        field = case["form5695Field"]
        amount = case.get("form5695Amount", 0)
        has_form5695 = concrete_values({"v": _line_nonneg(IntVal(amount), mode)})["v"] > 0
        if field == "priorYearCarryforward":
            f5695_avail = concrete_values({"v": _line_nonneg(IntVal(amount), mode)})["v"]
        elif year <= 2025:
            f5695_avail = concrete_values({"v": _round_nonneg(_line_nonneg(IntVal(amount), mode) * 30, 100, mode)})["v"]
    elif solar_cost > 0:
        has_form5695 = True
        f5695_avail = (
            concrete_values({"v": _round_nonneg(_line_nonneg(IntVal(solar_cost), mode) * 30, 100, mode)})["v"]
            if year <= 2025
            else 0
        )
    has_wb = m_paid > 0 or adopt_cf > 0 or case.get("adoptChildren", 0) > 0 or has_form5695
    if not has_wb:
        ctc = min(credit_after_po, tax_avail)
        actc = min(credit_after_po - ctc, tent_actc)
        return {
            "mortgageInterestCreditCents": 0,
            "adoptionTaxLimitCents": tax_avail - ctc if case.get("adoptionEmpty") else None,
            "adoptionNonrefundableCreditCents": 0,
            "form5695PartICreditCents": 0,
            "childTaxCreditAndOdcCents": ctc,
            "additionalChildTaxCreditCents": actc,
        }
    fields, _ = _worksheet_b_model(
        [IntVal(v) for v in (tax_avail, credit_after_po, tent_actc, f8396_avail, f8839_avail, f5695_avail)]
    )
    res = concrete_values(fields)
    return {
        "mortgageInterestCreditCents": res["mortgageInterestCreditCents"],
        "adoptionTaxLimitCents": res["adoptionTaxLimitCents"] if adopt_cf > 0 or adopt_children_count > 0 or case.get("adoptionEmpty") else None,
        "adoptionNonrefundableCreditCents": res["adoptionNonrefundableCreditCents"],
        "form5695PartICreditCents": res["form5695PartICreditCents"],
        "childTaxCreditAndOdcCents": res["childTaxCreditAndOdcCents"],
        "additionalChildTaxCreditCents": res["additionalChildTaxCreditCents"],
    }


def worksheet_b_sync_cases() -> list[dict]:
    cases: list[dict] = []
    for row in _WORKSHEET_B_CASES:
        year, status, mode, children, others, wages, tax_avail, m_paid, m_rate, adopt_cf, solar_cost = row
        cases.append({
            "year": year, "status": status, "mode": mode, "children": children, "others": others,
            "wages": wages, "taxAvail": tax_avail, "mPaid": m_paid, "mRate": m_rate,
            "adoptCf": adopt_cf, "solarCost": solar_cost,
        })
    for mode in ROUNDING_MODES:
        base = {
            "year": 2025, "status": "single", "mode": mode, "children": 2, "others": 0,
            "wages": 4_000_000, "taxAvail": 400_000, "mPaid": 0, "mRate": 0, "adoptCf": 0, "solarCost": 0,
        }
        cases.extend([
            {**base, "adoptionEmpty": True},
            {**base, "adoptionEmpty": True, "children": 1, "taxAvail": 500_000},
            {**base, "adoptionEmpty": True, "children": 1, "others": 1, "taxAvail": 500_000, "form5695Zero": True},
            {**base, "adoptionEmpty": True, "mPaid": 500_000, "mRate": 20},
            {**base, "adoptChildren": 1},
            {**base, "adoptChildren": 1, "adoptChildExpensesCents": 1_000_000},
            {**base, "year": 2025, "status": "mfj", "children": 2, "wages": 45_000_000, "solarCost": 100_000},
            {**base, "year": 2025, "status": "mfj", "children": 2, "wages": 45_000_000, "adoptCf": 1_000_000},
            {**base, "form5695Zero": True},
            {**base, "form5695Field": "priorYearCarryforward", "form5695Amount": 1},
            {**base, "form5695Field": "priorYearCarryforward", "form5695Amount": 100_000},
            {**base, "form5695Field": "solarWaterHeating", "form5695Amount": 100_000},
            {**base, "form5695Field": "smallWind", "form5695Amount": 100_000},
            {**base, "form5695Field": "geothermalHeatPump", "form5695Amount": 100_000},
            {**base, "form5695Field": "batteryStorage", "form5695Amount": 100_000},
            {**base, "form5695Field": "fuelCell", "form5695Amount": 100_000},
            *(
                {**base, "adoptionEmpty": True, "children": children, "taxAvail": tax_avail, "form5695Field": field, "form5695Amount": 1}
                for field in ("solarElectric", "solarWaterHeating", "smallWind", "geothermalHeatPump", "batteryStorage", "fuelCell", "priorYearCarryforward")
                for children, tax_avail in ((1, 100_000), (2, 400_000))
            ),
            {**base, "mPaid": 500_000, "mRate": 20},
            {**base, "adoptCf": 100_000},
            {**base, "solarCost": 100_000},
        ])
    return cases


