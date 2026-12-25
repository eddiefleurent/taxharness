"""Z3 model, proofs, and certified Bun-sync cases for src/tax/schedule-c-breaks.ts."""

from __future__ import annotations

import re

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not

from common import ROUNDING_MODES, _line_nonneg, _max0, _min2, _round_nonneg, concrete_values, expect_counterexample, prove
from schedule_c_safe_harbors_sync import schedule_c_safe_harbors_sync_expected

MILEAGE_PARAMS = {
    2022: (585, 625),
    2023: (655, None),
    2024: (670, None),
    2025: (700, None),
    2026: (725, 760),
}
SEC195_CAP_CENTS = 500_000
SEC195_PHASEOUT_CENTS = 5_000_000
SEC195_AMORT_MONTHS = 180
ISO_DATE_RE = re.compile(r"^(\d{4})-(\d{2})-(\d{2})$")


def mileage_model(
    use_std, total_miles, second_half_miles, has_second_rate, rate1, rate2, raw_car, raw_parking, mode: str, mutant: str | None = None,
) -> dict:
    """Rev. Proc. 2019-46: standard mileage deduction plus parking and tolls, splitting 2022/2026 mid-year rates."""
    parking = _line_nonneg(raw_parking, mode)
    car = _line_nonneg(raw_car, mode)
    eff_second = If(has_second_rate, second_half_miles, IntVal(0))
    sec_miles = eff_second if mutant == "unclamped_second" else _min2(eff_second, total_miles)
    first_miles = _max0(total_miles - sec_miles)
    first_cents = If(first_miles > 0, _round_nonneg(first_miles * rate1, IntVal(10), mode), IntVal(0))
    second_cents = If(And(sec_miles > 0, has_second_rate), _round_nonneg(sec_miles * rate2, IntVal(10), mode), IntVal(0))
    std_total = first_cents + second_cents + (IntVal(0) if mutant == "drop_parking" else parking)
    actual_total = car + parking
    return {
        "carAndTruckCents": If(use_std, std_total, actual_total),
        "firstMiles": first_miles,
        "secondMiles": sec_miles,
    }


def meals_model(has_gross, raw_gross, raw_ded, apply_cap, is_2022, is_rest_2022, is_dot, mode: str, mutant: str | None = None) -> dict:
    """IRC 274(n): 50% standard meals, 80% DOT hours-of-service meals, 100% 2022 restaurant meals."""
    gross = _line_nonneg(raw_gross, mode)
    ded_direct = _line_nonneg(raw_ded, mode)
    rest_applies = is_rest_2022 if mutant == "rest_all_years" else And(is_2022, is_rest_2022)
    dot_applies = And(is_dot, Not(rest_applies))
    capped = If(
        rest_applies,
        gross,
        If(dot_applies, _round_nonneg(gross * 4, IntVal(5), mode), _round_nonneg(gross, IntVal(2), mode)),
    )
    res = If(Not(has_gross), ded_direct, If(Not(apply_cap), gross, capped))
    return {"deductibleMealsCents": res, "dotApplied": And(has_gross, apply_cap, dot_applies)}


def section195_model(raw_cost, tax_year, placed_year, placed_month, raw_prior_amort, mode: str, mutant: str | None = None) -> dict:
    """IRC 195(b): $5,000 immediate startup cap phasing out dollar-for-dollar above $50,000, remainder over 180 months."""
    cost = _line_nonneg(raw_cost, mode)
    phaseout = IntVal(0) if mutant == "no_phaseout" else _max0(cost - IntVal(SEC195_PHASEOUT_CENTS))
    reduced_cap = _max0(IntVal(SEC195_CAP_CENTS) - phaseout)
    first_cap = _min2(cost, reduced_cap)
    amort_basis = _max0(cost - first_cap)
    prior_amort = _line_nonneg(raw_prior_amort, mode)
    rem_basis = _max0(amort_basis - prior_amort)

    same_year = tax_year == placed_year
    later_year = tax_year > placed_year
    m_first = _max0(IntVal(13) - placed_month)
    prior_months = (IntVal(13) - placed_month) + (tax_year - placed_year - IntVal(1)) * IntVal(12)
    rem_months = _max0(IntVal(SEC195_AMORT_MONTHS) - prior_months)
    m_later = _min2(IntVal(12), rem_months)
    months = If(same_year, m_first, If(later_year, m_later, IntVal(0)))
    raw_amort_first = _round_nonneg(amort_basis * m_first, IntVal(SEC195_AMORT_MONTHS), mode)
    raw_amort_later = _round_nonneg(amort_basis * m_later, IntVal(SEC195_AMORT_MONTHS), mode)
    amort_first = If(And(amort_basis > 0, m_first > 0), _min2(amort_basis, raw_amort_first), IntVal(0))
    amort_later = If(
        And(m_later > 0, rem_basis > 0),
        raw_amort_later if mutant == "uncapped_rem_basis" else _min2(rem_basis, raw_amort_later),
        IntVal(0),
    )
    immediate = If(same_year, first_cap, IntVal(0))
    amort = If(same_year, amort_first, If(later_year, amort_later, IntVal(0)))
    return {
        "totalCostCents": cost,
        "phaseoutReductionCents": phaseout,
        "immediateDeductionCents": immediate,
        "amortizableBasisCents": amort_basis,
        "monthsInCurrentYear": months,
        "currentYearAmortizationCents": amort,
        "totalCurrentYearDeductionCents": immediate + amort,
        "beganInCurrentYear": same_year,
    }


def prove_schedule_c_breaks_sync() -> None:
    tm, sm, r1, r2, car, park, gm, dm = Ints("scb_tm scb_sm scb_r1 scb_r2 scb_car scb_park scb_gm scb_dm")
    use_std, has_r2, has_g, app_cap, is22, is_rest, is_dot = Bool("scb_std"), Bool("scb_hr2"), Bool("scb_hg"), Bool("scb_cap"), Bool("scb_22"), Bool("scb_rest"), Bool("scb_dot")
    dom_m = [tm >= 0, sm >= 0, r1 > 0, r2 > 0, car >= 0, park >= 0]

    for mode in ROUNDING_MODES:
        def mile_law(mutant, m_mode=mode):
            r = mileage_model(use_std, tm, sm, has_r2, r1, r2, car, park, m_mode, mutant)
            return And(
                r["firstMiles"] + r["secondMiles"] == tm,
                r["carAndTruckCents"] >= _line_nonneg(park, m_mode),
            )

        prove(f"schedule_c_breaks mileage {mode}", [*dom_m, Not(mile_law(None))])
        for mut in ("unclamped_second", "drop_parking"):
            expect_counterexample(f"schedule_c_breaks mileage {mode} {mut}", [*dom_m, Not(mile_law(mut))])

        dom_meal = [gm >= 0, dm >= 0]

        def meal_law(mutant, m_mode=mode):
            r = meals_model(has_g, gm, dm, app_cap, is22, is_rest, is_dot, m_mode, mutant)
            return And(
                Implies(And(has_g, app_cap, Not(is22), Not(is_dot)), r["deductibleMealsCents"] == _round_nonneg(_line_nonneg(gm, m_mode), IntVal(2), m_mode)),
                Implies(has_g, r["deductibleMealsCents"] <= _line_nonneg(gm, m_mode)),
            )

        prove(f"schedule_c_breaks meals {mode}", [*dom_meal, Not(meal_law(None))])
        expect_counterexample(f"schedule_c_breaks meals {mode} rest_all_years", [*dom_meal, Not(meal_law("rest_all_years"))])

        cost, ty, py, pm, pam = Ints("scb_cost scb_ty scb_py scb_pm scb_pam")
        dom_195 = [cost >= 0, ty >= 2022, ty <= 2026, py >= 2005, py <= 2028, pm >= 1, pm <= 12, pam >= 0]

        def s195_law(mutant, m_mode=mode):
            r = section195_model(cost, ty, py, pm, pam, m_mode, mutant)
            return And(
                r["immediateDeductionCents"] <= SEC195_CAP_CENTS,
                r["totalCurrentYearDeductionCents"] <= r["totalCostCents"],
                Implies(_line_nonneg(cost, m_mode) >= SEC195_PHASEOUT_CENTS + SEC195_CAP_CENTS, r["immediateDeductionCents"] == 0),
                Implies(ty > py, r["currentYearAmortizationCents"] <= _max0(r["amortizableBasisCents"] - _line_nonneg(pam, m_mode))),
            )

        prove(f"schedule_c_breaks section195 {mode}", [*dom_195, Not(s195_law(None))])
        for mut in ("no_phaseout", "uncapped_rem_basis"):
            expect_counterexample(f"schedule_c_breaks section195 {mode} {mut}", [*dom_195, Not(s195_law(mut))])


def schedule_c_breaks_sync_cases() -> list[dict]:
    cases: list[dict] = []
    for mode in ROUNDING_MODES:
        cases.extend([
            {"kind": "startupDirect", "mode": mode, "year": 2025, "startup": None},
            {"kind": "startupDirect", "mode": mode, "year": 2025, "startup": {"totalCostCents": 0, "priorAmortizationCents": 0}},
            {"kind": "startupDirect", "mode": mode, "year": 2025, "startup": {"description": "  Launch ", "totalCostCents": 5_200_050, "placedInServiceDate": "2025-00-01", "priorAmortizationCents": 0}},
            {"kind": "startupDirect", "mode": mode, "year": 2025, "startup": {"description": "   ", "totalCostCents": 5_600_000, "placedInServiceDate": "2025-13-15", "priorAmortizationCents": 0}},
            {"kind": "startupDirect", "mode": mode, "year": 2025, "startup": {"totalCostCents": 300_050, "placedInServiceYear": 2025, "priorAmortizationCents": 0}},
            {"kind": "startupDirect", "mode": mode, "year": 2025, "startup": {"totalCostCents": 2_000_000, "priorAmortizationCents": 0}},
            {"kind": "startupDirect", "mode": mode, "year": 2025, "startup": {"totalCostCents": 2_000_000, "placedInServiceDate": "2026-03-01", "priorAmortizationCents": 0}},
            {"kind": "startupDirect", "mode": mode, "year": 2025, "startup": {"totalCostCents": 2_000_000, "placedInServiceDate": "2023-07-01", "priorAmortizationCents": 1_450_000}},
            {"kind": "startupDirect", "mode": mode, "year": 2025, "startup": {"totalCostCents": 2_000_000, "placedInServiceDate": "2010-01-01", "priorAmortizationCents": 0}},
            {"kind": "startupDirect", "mode": mode, "year": 2025, "startup": {"totalCostCents": 2_000_000, "placedInServiceDate": "2010-07-01", "priorAmortizationCents": 0}},
            {"kind": "startupDirect", "mode": mode, "year": 2025, "startup": {"totalCostCents": 1, "placedInServiceDate": "2025-05-01", "priorAmortizationCents": 0}},
            {"kind": "startupDirect", "mode": mode, "year": 2025, "startup": {"totalCostCents": 2_000_000, "placedInServiceDate": "2023-07-01", "priorAmortizationCents": 1_499_999}},
            {"kind": "startupDirect", "mode": mode, "year": 2025, "startup": {"totalCostCents": 2_000_000, "placedInServiceDate": "2023-07-01", "priorAmortizationCents": 1_500_000}},
            {"kind": "startupDirect", "mode": mode, "year": 2025, "startup": {"totalCostCents": 2_000_000, "placedInServiceDate": "2010-02-01", "priorAmortizationCents": 0}},
            {"kind": "resolveDirect", "mode": mode, "year": 2025, "omitCreative": True, "business": {"owner": "primary", "grossReceiptsCents": 100_000, "carAndTruckCents": 0, "deductibleMealsCents": 0}},
            {"kind": "summarize", "mode": mode, "year": 2025, "businesses": []},
            {"kind": "summarize", "mode": mode, "year": 2025, "businesses": [
                {"owner": "primary", "grossReceiptsCents": 500_000, "carAndTruckCents": 10_000, "deductibleMealsCents": 5_000},
            ]},
            {"kind": "summarize", "mode": mode, "year": 2022, "businesses": [
                {"owner": "primary", "businessName": "  Delivery ", "grossReceiptsCents": 1_000_000, "businessMiles": 1001, "businessMilesSecondHalf2022": 401, "parkingAndTollsCents": 15_050, "grossMealsCents": 40_050, "restaurantMeals2022": True, "dotHoursOfServiceMeals": True},
                {"owner": "spouse", "vehicleMethod": "standard_mileage", "grossReceiptsCents": 800_000, "carAndTruckCents": 50_000, "businessMiles": 200, "businessMilesSecondHalf2022": 300, "grossMealsCents": 25_050, "dotHoursOfServiceMeals": True},
                {"owner": "primary", "vehicleMethod": "actual", "grossReceiptsCents": 600_000, "carAndTruckCents": 30_000, "parkingAndTollsCents": 5_000, "businessMiles": 500, "grossMealsCents": 20_050, "applyMealsFiftyPercentCap": False},
            ]},
            {"kind": "summarize", "mode": mode, "year": 2023, "businesses": [
                {"owner": "primary", "grossReceiptsCents": 900_000, "businessMiles": 301, "businessMilesSecondHalf2022": 100, "grossMealsCents": 30_050, "restaurantMeals2022": True, "creativeExpenses263AhCents": 45_050, "otherExpenses": [{"description": "Zero", "amountCents": 0}, {"description": "Tools", "amountCents": 12_050}]},
            ]},
            {"kind": "summarize", "mode": mode, "year": 2026, "businesses": [
                {"owner": "primary", "grossReceiptsCents": 2_000_000, "businessMilesSecondHalf2022": 250, "parkingAndTollsCents": 0, "travelCents": 10_000, "utilitiesCents": 5_000, "rentOtherPropertyCents": 2_000, "grossMealsCents": 30_050, "dotHoursOfServiceMeals": False, "startupCosts": {"description": "Studio", "totalCostCents": 1_200_000, "placedInServiceDate": "2026-04-01", "priorAmortizationCents": 0}, "businessTravel": {"airfareCents": 20_000, "lodgingCents": 0, "groundTransportCents": 0, "otherTravelCents": 0, "awayFromTaxHome": True, "primarilyBusiness": True}, "deMinimisSafeHarbor": {"hasApplicableFinancialStatement": False, "electSafeHarbor": True, "items": [{"unitCostCents": 100_000, "quantity": 1}]}, "phoneInternet": {"phoneAnnualCents": 10_000, "phoneBusinessUsePercent": 50, "internetAnnualCents": 0, "internetBusinessUsePercent": 0}, "workClothes": {"costCents": 15_000, "upkeepCents": 0, "requiredForWork": True, "notSuitableForEverydayWear": True}, "augustaRule": {"daysRented": 5, "dailyFairMarketRentCents": 40_000, "fairMarketRateDocumented": True, "bonaFideBusinessMeetings": True}},
            ]},
            {"kind": "summarize", "mode": mode, "year": 2024, "businesses": [
                {"owner": "primary", "grossReceiptsCents": 400_000, "carAndTruckCents": 0, "businessMiles": 0, "deductibleMealsCents": 10_000, "creativeExpenses263AhCents": 15_000},
            ]},
            {"kind": "summarize", "mode": mode, "year": 2025, "businesses": [
                {"owner": "primary", "grossReceiptsCents": 400_000, "businessMiles": 150, "carAndTruckCents": 10_000, "startupCosts": {"totalCostCents": 400_000, "placedInServiceDate": "2025-05-01", "priorAmortizationCents": 0}},
                {"owner": "primary", "grossReceiptsCents": 300_000, "businessMiles": 100, "carAndTruckCents": 0},
            ]},
            {"kind": "summarize", "mode": mode, "year": 2022, "businesses": [
                {"owner": "primary", "grossReceiptsCents": 200_000, "businessMiles": 100, "carAndTruckCents": 0},
                {"owner": "primary", "grossReceiptsCents": 200_000, "businessMiles": 1, "businessMilesSecondHalf2022": 1, "carAndTruckCents": 0},
            ]},
            {"kind": "summarize", "mode": mode, "year": 2025, "businesses": [
                {"owner": "primary", "grossReceiptsCents": 200_000, "businessMiles": 1, "carAndTruckCents": 0},
            ]},
            {"kind": "summarize", "mode": mode, "year": 2025, "businesses": [
                {"owner": "primary", "grossReceiptsCents": 200_000, "grossMealsCents": 20_000, "applyMealsFiftyPercentCap": True, "dotHoursOfServiceMeals": True},
            ]},
            {"kind": "summarize", "mode": mode, "year": 2025, "businesses": [
                {"owner": "primary", "grossReceiptsCents": 200_000, "businessTravel": {"airfareCents": 20_000, "lodgingCents": 0, "groundTransportCents": 0, "otherTravelCents": 0, "awayFromTaxHome": True, "primarilyBusiness": True}},
            ]},
            {"kind": "summarize", "mode": mode, "year": 2025, "businesses": [
                {"owner": "primary", "grossReceiptsCents": 200_000, "phoneInternet": {"phoneAnnualCents": 20_000, "phoneBusinessUsePercent": 50, "internetAnnualCents": 0, "internetBusinessUsePercent": 0}},
            ]},
            {"kind": "summarize", "mode": mode, "year": 2025, "businesses": [
                {"owner": "primary", "grossReceiptsCents": 200_000, "creativeExpenses263AhCents": 1, "otherExpenses": [{"description": "Penny", "amountCents": 1}]},
            ]},
            {"kind": "summarize", "mode": mode, "year": 2025, "businesses": [
                {"owner": "primary", "grossReceiptsCents": 200_000, "startupCosts": {"totalCostCents": 1, "placedInServiceDate": "2025-05-01", "priorAmortizationCents": 0}},
            ]},
            {"kind": "summarize", "mode": mode, "year": 2025, "businesses": [
                {"owner": "primary", "grossReceiptsCents": 200_000, "startupCosts": {"totalCostCents": 2_000_000, "placedInServiceDate": "2023-07-01", "priorAmortizationCents": 1_499_999}},
            ]},
            {"kind": "summarize", "mode": mode, "year": 2025, "businesses": [
                {"owner": "primary", "grossReceiptsCents": 200_000, "vehicleMethod": "standard_mileage", "businessMiles": 100, "parkingAndTollsCents": 1, "carAndTruckCents": 7_001},
                {"owner": "primary", "grossReceiptsCents": 200_000, "vehicleMethod": "standard_mileage", "businessMiles": 10, "carAndTruckCents": 1},
            ]},
        ])
    return cases


def _eval_startup(startup: dict | None, year: int, mode: str) -> dict | None:
    if not startup or startup.get("totalCostCents", 0) <= 0:
        return None
    raw_date = startup.get("placedInServiceDate")
    m = ISO_DATE_RE.match(raw_date) if raw_date else None
    if m:
        py = int(m.group(1))
        pm = max(1, min(12, int(m.group(2))))
        iso = f"{m.group(2)}/{m.group(1)}"
    else:
        py = startup.get("placedInServiceYear") if startup.get("placedInServiceYear") is not None else year
        pm = 1
        iso = f"01/{py}"
    vals = concrete_values(section195_model(
        IntVal(startup["totalCostCents"]), IntVal(year), IntVal(py), IntVal(pm),
        IntVal(startup.get("priorAmortizationCents", 0)), mode,
    ))
    return {
        "description": (startup.get("description") or "").strip() or "IRC 195 startup costs",
        "placedInServiceDate": iso,
        "placedInServiceYear": py,
        "placedInServiceMonth": pm,
        **vals,
    }


def schedule_c_breaks_sync_expected(case: dict) -> dict:
    mode = case["mode"]
    year = case["year"]
    if case["kind"] == "startupDirect":
        return {"startup": _eval_startup(case["startup"], year, mode)}
    if case["kind"] == "resolveDirect":
        b = case["business"]
        gross_rec = concrete_values({"v": _line_nonneg(IntVal(b.get("grossReceiptsCents", 0)), mode)})["v"]
        return {"row": {"businessIndex": 0, "businessName": "Business 1", "creativeExpenses263AhCents": 0, "netProfitCents": gross_rec}}
    businesses = case["businesses"]
    if not businesses:
        return {"summary": None}
    r1, r2 = MILEAGE_PARAMS[year]
    resolved = []
    warnings: list[dict] = []
    for idx, b in enumerate(businesses):
        sh_miles = (b.get("businessMilesSecondHalf2022") or 0) if r2 is not None else 0
        tot_miles = b["businessMiles"] if b.get("businessMiles") is not None else sh_miles
        vm_explicit = b.get("vehicleMethod")
        use_std = (vm_explicit == "standard_mileage") if vm_explicit is not None else (tot_miles > 0 and b.get("carAndTruckCents", 0) == 0)
        mile_v = concrete_values(mileage_model(
            BoolVal(use_std), IntVal(tot_miles), IntVal(sh_miles), BoolVal(r2 is not None),
            IntVal(r1), IntVal(r2 or 0), IntVal(b.get("carAndTruckCents", 0)), IntVal(b.get("parkingAndTollsCents", 0)), mode,
        ))
        has_gm = b.get("grossMealsCents") is not None
        app_cap = b.get("applyMealsFiftyPercentCap", True) is not False
        meal_v = concrete_values(meals_model(
            BoolVal(has_gm), IntVal(b.get("grossMealsCents") or 0), IntVal(b.get("deductibleMealsCents", 0)),
            BoolVal(app_cap), BoolVal(year == 2022), BoolVal(bool(b.get("restaurantMeals2022"))),
            BoolVal(bool(b.get("dotHoursOfServiceMeals"))), mode,
        ))
        startup = _eval_startup(b.get("startupCosts"), year, mode)
        creative = concrete_values({"v": _line_nonneg(IntVal(b.get("creativeExpenses263AhCents", 0)), mode)})["v"]
        sh_eval = schedule_c_safe_harbors_sync_expected({"mode": mode, "business": b})
        travel = concrete_values({"v": _line_nonneg(IntVal(b.get("travelCents", 0)), mode)})["v"] + sh_eval["travelDeltaCents"]
        util = concrete_values({"v": _line_nonneg(IntVal(b.get("utilitiesCents", 0)), mode)})["v"] + sh_eval["utilitiesDeltaCents"]
        rent = concrete_values({"v": _line_nonneg(IntVal(b.get("rentOtherPropertyCents", 0)), mode)})["v"] + sh_eval["rentOtherPropertyDeltaCents"]
        extra_other = []
        if creative > 0:
            extra_other.append({"description": "Qualified creative expenses (IRC 263A(h))", "amountCents": creative})
        if startup and startup["immediateDeductionCents"] > 0:
            extra_other.append({"description": f"{startup['description']} (IRC 195 first-year deduction)", "amountCents": startup["immediateDeductionCents"]})
        if startup and startup["currentYearAmortizationCents"] > 0:
            extra_other.append({"description": f"{startup['description']} (IRC 195 amortization, Form 4562 Part VI)", "amountCents": startup["currentYearAmortizationCents"]})
        extra_other.extend(sh_eval["otherExpenses"])
        orig_other = [
            {"description": it["description"], "amountCents": concrete_values({"v": _line_nonneg(IntVal(it["amountCents"]), mode)})["v"]}
            for it in (b.get("otherExpenses") or [])
        ]
        part_v = [it for it in orig_other if it["amountCents"] > 0] + [it for it in extra_other if it["amountCents"] > 0]
        gross_rec = concrete_values({"v": _line_nonneg(IntVal(b.get("grossReceiptsCents", 0)), mode)})["v"]
        tot_exp = mile_v["carAndTruckCents"] + meal_v["deductibleMealsCents"] + travel + util + rent + sum(it["amountCents"] for it in part_v)
        row = {
            "businessIndex": idx,
            "owner": b.get("owner", "primary"),
            "businessName": (b.get("businessName") or "").strip() or f"Business {idx + 1}",
            "vehicleMethod": "standard_mileage" if use_std else "actual",
            "businessMiles": tot_miles,
            "carAndTruckCents": mile_v["carAndTruckCents"],
            **({"grossMealsCents": concrete_values({"v": _line_nonneg(IntVal(b["grossMealsCents"]), mode)})["v"]} if has_gm else {}),
            "mealsCapApplied": has_gm and app_cap,
            "dotMealsRateApplied": meal_v["dotApplied"],
            "deductibleMealsCents": meal_v["deductibleMealsCents"],
            "rentOtherPropertyCents": rent,
            "travelCents": travel,
            "utilitiesCents": util,
            "partVExpenses": part_v,
            "creativeExpenses263AhCents": creative,
            **({"startup": startup} if startup else {}),
            "hasSafeHarbors": sh_eval["hasAnyStructured"],
            "netProfitCents": gross_rec - tot_exp,
            "totalExpensesCents": tot_exp,
            "_sh": sh_eval,
            "_shMiles": sh_miles,
            "_origCar": b.get("carAndTruckCents", 0),
        }
        resolved.append(row)
    if not any(r["vehicleMethod"] == "standard_mileage" or "grossMealsCents" in r or r["creativeExpenses263AhCents"] > 0 or "startup" in r or r["hasSafeHarbors"] for r in resolved):
        return {"summary": None}
    tot_creative = sum(r["creativeExpenses263AhCents"] for r in resolved)
    if tot_creative > 0:
        warnings.append({"code": "IRC_263AH_CREATIVE_COSTS_EXPENSED", "cents": tot_creative})
    tot_amort = sum(r["startup"]["currentYearAmortizationCents"] if "startup" in r else 0 for r in resolved)
    if tot_amort > 0:
        warnings.append({"code": "SECTION_195_AMORTIZATION_FORM_4562", "cents": tot_amort})
    for r in resolved:
        if r["vehicleMethod"] != "standard_mileage":
            continue
        if r["_origCar"] > 0:
            warnings.append({"code": "SCHEDULE_C_CAR_AND_TRUCK_IGNORED_WITH_STANDARD_MILEAGE", "name": r["businessName"], "cents": concrete_values({"v": _line_nonneg(IntVal(r["_origCar"]), mode)})["v"]})
        if r["_shMiles"] > r["businessMiles"]:
            warnings.append({"code": "SCHEDULE_C_SECOND_HALF_MILES_EXCEED_TOTAL", "name": r["businessName"], "second": r["_shMiles"], "total": r["businessMiles"]})
    for r in resolved:
        if r["hasSafeHarbors"]:
            warnings.extend(r["_sh"]["warnings"])
    clean_rows = [{k: v for k, v in r.items() if not k.startswith("_")} for r in resolved]
    return {
        "summary": {
            "businesses": clean_rows,
            "totalMileageDeductionCents": sum(r["carAndTruckCents"] for r in resolved if r["vehicleMethod"] == "standard_mileage"),
            "totalMealsDeductionCents": sum(r["deductibleMealsCents"] for r in resolved),
            "totalCreativeExpenses263AhCents": tot_creative,
            "totalStartupImmediateCents": sum(r["startup"]["immediateDeductionCents"] if "startup" in r else 0 for r in resolved),
            "totalStartupAmortizationCents": tot_amort,
            "totalStartupDeductionCents": sum(r["startup"]["totalCurrentYearDeductionCents"] if "startup" in r else 0 for r in resolved),
            "totalBusinessTravelDeductionCents": sum(r["_sh"].get("businessTravel", {}).get("deductibleCents", 0) for r in resolved if r["hasSafeHarbors"]),
            "totalDeMinimisDeductionCents": sum(r["_sh"].get("deMinimis", {}).get("deductibleCents", 0) for r in resolved if r["hasSafeHarbors"]),
            "totalPhoneInternetDeductionCents": sum(r["_sh"].get("phoneInternet", {}).get("totalDeductibleCents", 0) for r in resolved if r["hasSafeHarbors"]),
            "totalWorkClothesDeductionCents": sum(r["_sh"].get("workClothes", {}).get("deductibleCents", 0) for r in resolved if r["hasSafeHarbors"]),
            "totalAugustaRuleDeductionCents": sum(r["_sh"].get("augustaRule", {}).get("deductibleCents", 0) for r in resolved if r["hasSafeHarbors"]),
            "warnings": warnings,
        },
    }
