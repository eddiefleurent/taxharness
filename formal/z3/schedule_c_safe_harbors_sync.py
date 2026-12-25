"""Z3 model, proofs, and certified Bun-sync cases for src/tax/schedule-c-safe-harbors.ts."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not, Or

from common import ROUNDING_MODES, _line_nonneg, _round_nonneg, concrete_values, expect_counterexample, prove

DE_MINIMIS_CAP_WITHOUT_AFS_CENTS = 250_000
DE_MINIMIS_CAP_WITH_AFS_CENTS = 500_000
AUGUSTA_RULE_MAX_EXCLUDED_DAYS = 14


def travel_model(air, lodg, ground, other, away, primary_biz, mode: str, mutant: str | None = None) -> dict:
    """IRC 162(a)(2): travel expenses require being away from tax home and primarily for business."""
    gross = _line_nonneg(air, mode) + _line_nonneg(lodg, mode) + _line_nonneg(ground, mode) + _line_nonneg(other, mode)
    ok = Or(away, primary_biz) if mutant == "or_condition" else And(away, primary_biz)
    ded = If(ok, gross, IntVal(0))
    dis = gross - ded
    return {"grossCents": gross, "deductibleCents": ded, "disallowedCents": dis, "warnDisallowed": And(gross > 0, Not(ok))}


def de_minimis_model(has_afs, elect, items: list[tuple], mode: str, mutant: str | None = None) -> dict:
    """Treas. Reg. 1.263(a)-1(f): de minimis safe harbor caps per-item cost at $5,000 (AFS) or $2,500 (no AFS)."""
    cap = IntVal(DE_MINIMIS_CAP_WITHOUT_AFS_CENTS) if mutant == "ignore_afs" else If(has_afs, IntVal(DE_MINIMIS_CAP_WITH_AFS_CENTS), IntVal(DE_MINIMIS_CAP_WITHOUT_AFS_CENTS))
    q_cnt = IntVal(0)
    e_cnt = IntVal(0)
    ded = IntVal(0)
    excl = IntVal(0)
    for raw_unit, qty in items:
        unit = _line_nonneg(raw_unit, mode)
        active = And(unit > 0, qty > 0)
        tot = unit * qty
        qual = And(active, BoolVal(True) if mutant == "ignore_elect" else elect, unit <= cap)
        over = And(active, unit > cap)
        q_cnt = If(qual, q_cnt + qty, q_cnt)
        ded = If(qual, ded + tot, ded)
        e_cnt = If(over, e_cnt + qty, e_cnt)
        excl = If(over, excl + tot, excl)
    return {
        "thresholdCents": cap,
        "qualifyingItemCount": q_cnt,
        "excludedItemCount": e_cnt,
        "deductibleCents": ded,
        "excludedOverThresholdCents": excl,
        "warnElection": ded > 0,
        "warnOver": excl > 0,
    }


def allocate_percent_model(raw_amt, pct_scaled, mode: str, mutant: str | None = None):
    """Allocate an expense by business-use percentage (scaled by 10,000 for 100.0000% = 1,000,000)."""
    amt = _line_nonneg(raw_amt, mode)
    if mutant == "ignore_hundred_cap":
        return If(Or(amt <= 0, pct_scaled <= 0), IntVal(0), _round_nonneg(amt * pct_scaled, IntVal(1_000_000), mode))
    return If(
        Or(amt <= 0, pct_scaled <= 0),
        IntVal(0),
        If(pct_scaled >= 1_000_000, amt, _round_nonneg(amt * pct_scaled, IntVal(1_000_000), mode)),
    )


def work_clothes_model(cost, upkeep, req_work, not_everyday, mode: str, mutant: str | None = None) -> dict:
    """IRC 162: work clothing must be both required for work and unsuitable for everyday wear."""
    gross = _line_nonneg(cost, mode) + _line_nonneg(upkeep, mode)
    ok = Or(req_work, not_everyday) if mutant == "or_condition" else And(req_work, not_everyday)
    ded = If(ok, gross, IntVal(0))
    dis = gross - ded
    return {"grossCents": gross, "deductibleCents": ded, "disallowedCents": dis, "warnDisallowed": And(gross > 0, Not(ok))}


def augusta_rule_model(days, raw_daily, has_linked, linked_days, linked_masters, fmv_doc, meetings, mode: str, mutant: str | None = None) -> dict:
    """IRC 280A(g): Schedule C sole proprietorship cannot deduct self-rental; track 14-day threshold and docs."""
    daily = _line_nonneg(raw_daily, mode)
    gross = If(And(days > 0, daily > 0), days * daily, IntVal(0))
    eff_linked_days = If(has_linked, linked_days, days)
    masters_excl = If(has_linked, linked_masters, And(days >= 1, days <= AUGUSTA_RULE_MAX_EXCLUDED_DAYS))
    exceeds = Or(days > AUGUSTA_RULE_MAX_EXCLUDED_DAYS, eff_linked_days > AUGUSTA_RULE_MAX_EXCLUDED_DAYS)
    documented = Or(fmv_doc, meetings) if mutant == "or_docs" else And(fmv_doc, meetings)
    ded = gross if mutant == "deduct_self_rental" else IntVal(0)
    return {
        "daysRented": days,
        "dailyFairMarketRentCents": daily,
        "grossRentCents": gross,
        "deductibleCents": ded,
        "excludedOnScheduleECents": IntVal(0),
        "linkedScheduleEMastersExcluded": masters_excl,
        "exceedsFourteenDays": exceeds,
        "warnSelfRental": gross > 0,
        "warnDocMissing": And(gross > 0, Not(documented)),
    }


def prove_schedule_c_safe_harbors_sync() -> None:
    a, b, c, d, u, q, days, daily, ldays = Ints("scsh_a scsh_b scsh_c scsh_d scsh_u scsh_q scsh_days scsh_daily scsh_ldays")
    f1, f2, afs, elect, has_l, l_m = Bool("scsh_f1"), Bool("scsh_f2"), Bool("scsh_afs"), Bool("scsh_elect"), Bool("scsh_hl"), Bool("scsh_lm")

    for mode in ROUNDING_MODES:
        dom_t = [a >= 0, b >= 0, c >= 0, d >= 0]

        def travel_law(mutant, m_mode=mode):
            r = travel_model(a, b, c, d, f1, f2, m_mode, mutant)
            return And(
                r["deductibleCents"] + r["disallowedCents"] == r["grossCents"],
                Implies(Not(And(f1, f2)), r["deductibleCents"] == 0),
            )

        prove(f"schedule_c_safe_harbors travel {mode}", [*dom_t, Not(travel_law(None))])
        expect_counterexample(f"schedule_c_safe_harbors travel {mode} or_condition", [*dom_t, Not(travel_law("or_condition"))])

        def clothes_law(mutant, m_mode=mode):
            r = work_clothes_model(a, b, f1, f2, m_mode, mutant)
            return And(
                r["deductibleCents"] + r["disallowedCents"] == r["grossCents"],
                Implies(Not(And(f1, f2)), r["deductibleCents"] == 0),
            )

        prove(f"schedule_c_safe_harbors clothes {mode}", [a >= 0, b >= 0, Not(clothes_law(None))])
        expect_counterexample(f"schedule_c_safe_harbors clothes {mode} or_condition", [a >= 0, b >= 0, Not(clothes_law("or_condition"))])

        dom_dm = [u >= 0, q >= 0, q <= 10]

        def dm_law(mutant, m_mode=mode):
            r = de_minimis_model(afs, elect, [(u, q)], m_mode, mutant)
            return And(
                Implies(Not(elect), r["deductibleCents"] == 0),
                Implies(And(afs, elect, _line_nonneg(u, m_mode) == 400_000, q == 1), r["deductibleCents"] == 400_000),
            )

        prove(f"schedule_c_safe_harbors de_minimis {mode}", [*dom_dm, Not(dm_law(None))])
        for mut in ("ignore_afs", "ignore_elect"):
            expect_counterexample(f"schedule_c_safe_harbors de_minimis {mode} {mut}", [*dom_dm, Not(dm_law(mut))])

        def pct_law(mutant, m_mode=mode):
            res = allocate_percent_model(a, b, m_mode, mutant)
            return And(res >= 0, res <= _line_nonneg(a, m_mode))

        prove(f"schedule_c_safe_harbors allocate_percent {mode}", [a >= 0, b >= 0, Not(pct_law(None))])
        expect_counterexample(f"schedule_c_safe_harbors allocate_percent {mode} ignore_hundred_cap", [a >= 0, b >= 0, Not(pct_law("ignore_hundred_cap"))])

        dom_aug = [days >= 0, daily >= 0, ldays >= 0]

        def aug_law(mutant, m_mode=mode):
            r = augusta_rule_model(days, daily, has_l, ldays, l_m, f1, f2, m_mode, mutant)
            return And(
                r["deductibleCents"] == 0,
                Implies(And(r["grossRentCents"] > 0, Or(Not(f1), Not(f2))), r["warnDocMissing"]),
            )

        prove(f"schedule_c_safe_harbors augusta {mode}", [*dom_aug, Not(aug_law(None))])
        for mut in ("deduct_self_rental", "or_docs"):
            expect_counterexample(f"schedule_c_safe_harbors augusta {mode} {mut}", [*dom_aug, Not(aug_law(mut))])


def _scale_pct(pct: float) -> int:
    if pct <= 0:
        return 0
    if pct >= 100:
        return 1_000_000
    s = f"{pct:.10f}".rstrip("0").rstrip(".")
    if "." in s:
        whole, frac = s.split(".")
        num = int(whole + frac)
        den = 10 ** len(frac)
    else:
        num = int(s)
        den = 1
    return (num * 10_000 * 2 + den) // (den * 2)


def schedule_c_safe_harbors_sync_cases() -> list[dict]:
    cases: list[dict] = []
    for mode in ROUNDING_MODES:
        cases.extend([
            {"mode": mode, "business": {}},
            {"mode": mode, "business": {
                "businessTravel": {"airfareCents": 0, "lodgingCents": 0, "groundTransportCents": 0, "otherTravelCents": 0, "awayFromTaxHome": False, "primarilyBusiness": False},
                "deMinimisSafeHarbor": {"hasApplicableFinancialStatement": False, "electSafeHarbor": False, "items": [{"unitCostCents": 0, "quantity": 2}, {"unitCostCents": 100_000, "quantity": 0}, {"unitCostCents": 250_000, "quantity": 1}, {"unitCostCents": 250_001, "quantity": 1}]},
                "phoneInternet": {"phoneAnnualCents": 0, "phoneBusinessUsePercent": 50, "internetAnnualCents": 100_000, "internetBusinessUsePercent": 0},
                "workClothes": {"costCents": 0, "upkeepCents": 0, "requiredForWork": False, "notSuitableForEverydayWear": False},
                "augustaRule": {"daysRented": 0, "dailyFairMarketRentCents": 50_000, "fairMarketRateDocumented": False, "bonaFideBusinessMeetings": False},
            }},
            {"mode": mode, "business": {
                "businessTravel": {"airfareCents": 100_050, "lodgingCents": 200_050, "groundTransportCents": 50_000, "otherTravelCents": 25_000, "awayFromTaxHome": True, "primarilyBusiness": True},
                "deMinimisSafeHarbor": {"hasApplicableFinancialStatement": False, "electSafeHarbor": True, "items": [{"unitCostCents": 250_000, "quantity": 2}, {"unitCostCents": 250_001, "quantity": 3}]},
                "phoneInternet": {"phoneAnnualCents": 120_050, "phoneBusinessUsePercent": 100, "internetAnnualCents": 90_050, "internetBusinessUsePercent": 33.33335},
                "workClothes": {"costCents": 40_050, "upkeepCents": 10_050, "requiredForWork": True, "notSuitableForEverydayWear": True},
                "augustaRule": {"daysRented": 14, "dailyFairMarketRentCents": 100_050, "fairMarketRateDocumented": True, "bonaFideBusinessMeetings": True},
            }},
            {"mode": mode, "business": {
                "businessTravel": {"airfareCents": 100_000, "lodgingCents": 0, "groundTransportCents": 0, "otherTravelCents": 0, "awayFromTaxHome": False, "primarilyBusiness": True},
                "deMinimisSafeHarbor": {"hasApplicableFinancialStatement": True, "electSafeHarbor": True, "items": [{"unitCostCents": 500_000, "quantity": 1}, {"unitCostCents": 500_001, "quantity": 2}]},
                "phoneInternet": {"phoneAnnualCents": 100_000, "phoneBusinessUsePercent": 99.5, "internetAnnualCents": 100_000, "internetBusinessUsePercent": 100},
                "workClothes": {"costCents": 30_000, "upkeepCents": 5_000, "requiredForWork": False, "notSuitableForEverydayWear": True},
                "augustaRule": {"daysRented": 15, "dailyFairMarketRentCents": 50_000, "fairMarketRateDocumented": False, "bonaFideBusinessMeetings": True},
            }},
            {"mode": mode, "business": {
                "businessTravel": {"airfareCents": 10_000, "lodgingCents": 0, "groundTransportCents": 0, "otherTravelCents": 0, "awayFromTaxHome": True, "primarilyBusiness": False},
                "workClothes": {"costCents": 10_000, "upkeepCents": 0, "requiredForWork": True, "notSuitableForEverydayWear": False},
                "augustaRule": {"daysRented": 1, "dailyFairMarketRentCents": 20_000, "fairMarketRateDocumented": True, "bonaFideBusinessMeetings": False},
            }},
            {"mode": mode, "business": {
                "augustaRule": {"daysRented": 10, "dailyFairMarketRentCents": 80_000, "linkedScheduleEPropertyIndex": 0, "fairMarketRateDocumented": False, "bonaFideBusinessMeetings": False},
            }, "scheduleEProperties": [{"fairRentalDays": 12, "personalUseDays": 20}]},
            {"mode": mode, "business": {
                "augustaRule": {"daysRented": 10, "dailyFairMarketRentCents": 80_000, "linkedScheduleEPropertyIndex": 0, "fairMarketRateDocumented": True, "bonaFideBusinessMeetings": True},
            }, "scheduleEProperties": [{"fairRentalDays": 15, "personalUseDays": 20}]},
            {"mode": mode, "business": {
                "augustaRule": {"daysRented": 10, "dailyFairMarketRentCents": 0, "linkedScheduleEPropertyIndex": 1, "fairMarketRateDocumented": False, "bonaFideBusinessMeetings": False},
            }, "scheduleEProperties": [{"fairRentalDays": 12, "personalUseDays": 20}]},
            {"mode": mode, "business": {
                "deMinimisSafeHarbor": {"hasApplicableFinancialStatement": False, "electSafeHarbor": True, "items": [{"unitCostCents": 100_000, "quantity": 1}]},
            }},
            {"mode": mode, "business": {
                "phoneInternet": {"phoneAnnualCents": 100_000, "phoneBusinessUsePercent": 25, "internetAnnualCents": 0, "internetBusinessUsePercent": 0},
            }},
            {"mode": mode, "business": {
                "workClothes": {"costCents": 10_000, "upkeepCents": 0, "requiredForWork": True, "notSuitableForEverydayWear": True},
            }},
            {"mode": mode, "business": {
                "businessTravel": {"airfareCents": 10_000, "lodgingCents": 0, "groundTransportCents": 0, "otherTravelCents": 0, "awayFromTaxHome": True, "primarilyBusiness": True},
            }},
            {"mode": mode, "business": {
                "deMinimisSafeHarbor": {"hasApplicableFinancialStatement": False, "electSafeHarbor": True, "items": [{"unitCostCents": 0, "quantity": 2}, {"unitCostCents": 1, "quantity": 1}]},
                "phoneInternet": {"phoneAnnualCents": 1, "phoneBusinessUsePercent": 100, "internetAnnualCents": 100_000, "internetBusinessUsePercent": 1},
                "workClothes": {"costCents": 1, "upkeepCents": 0, "requiredForWork": True, "notSuitableForEverydayWear": True},
                "augustaRule": {"daysRented": 1, "dailyFairMarketRentCents": 1, "fairMarketRateDocumented": False, "bonaFideBusinessMeetings": True},
            }},
            {"mode": mode, "business": {
                "phoneInternet": {"phoneAnnualCents": 100_000_000, "phoneBusinessUsePercent": 50, "internetAnnualCents": 0, "internetBusinessUsePercent": 0},
            }},
        ])
    return cases


def _linked_prop_masters(prop: dict) -> bool:
    fair = prop.get("fairRentalDays")
    personal = prop.get("personalUseDays", 0)
    return fair is not None and personal > 14 and personal * 10 > fair and 1 <= fair < 15


def schedule_c_safe_harbors_sync_expected(case: dict) -> dict:
    mode = case["mode"]
    biz = case["business"]
    props = case.get("scheduleEProperties")
    out: dict = {}
    warnings: list[dict] = []
    other_expenses: list[dict] = []

    tr = biz.get("businessTravel")
    tr_ded = 0
    if tr is not None:
        v = concrete_values(travel_model(
            IntVal(tr["airfareCents"]), IntVal(tr["lodgingCents"]), IntVal(tr["groundTransportCents"]), IntVal(tr["otherTravelCents"]),
            BoolVal(tr["awayFromTaxHome"]), BoolVal(tr["primarilyBusiness"]), mode,
        ))
        out["businessTravel"] = {"grossCents": v["grossCents"], "deductibleCents": v["deductibleCents"], "disallowedCents": v["disallowedCents"]}
        tr_ded = v["deductibleCents"]
        if v["warnDisallowed"]:
            warnings.append({"code": "SCHEDULE_C_TRAVEL_DISALLOWED", "cents": v["grossCents"]})

    dm = biz.get("deMinimisSafeHarbor")
    if dm is not None:
        v = concrete_values(de_minimis_model(
            BoolVal(dm["hasApplicableFinancialStatement"]), BoolVal(dm["electSafeHarbor"]),
            [(IntVal(it["unitCostCents"]), IntVal(it["quantity"])) for it in dm["items"]], mode,
        ))
        out["deMinimis"] = {
            "thresholdCents": v["thresholdCents"], "qualifyingItemCount": v["qualifyingItemCount"],
            "excludedItemCount": v["excludedItemCount"], "deductibleCents": v["deductibleCents"],
            "excludedOverThresholdCents": v["excludedOverThresholdCents"],
        }
        if v["warnElection"]:
            warnings.append({"code": "SCHEDULE_C_DE_MINIMIS_ELECTION_STATEMENT", "cents": v["deductibleCents"], "cap": v["thresholdCents"]})
        if v["warnOver"]:
            warnings.append({"code": "SCHEDULE_C_DE_MINIMIS_OVER_THRESHOLD", "cents": v["excludedOverThresholdCents"], "cap": v["thresholdCents"]})
        if v["deductibleCents"] > 0:
            other_expenses.append({"description": "De minimis safe harbor (Reg. 1.263(a)-1(f))", "amountCents": v["deductibleCents"]})

    pi = biz.get("phoneInternet")
    pi_tot = 0
    if pi is not None:
        ph = concrete_values({"v": allocate_percent_model(IntVal(pi["phoneAnnualCents"]), IntVal(_scale_pct(pi["phoneBusinessUsePercent"])), mode)})["v"]
        net = concrete_values({"v": allocate_percent_model(IntVal(pi["internetAnnualCents"]), IntVal(_scale_pct(pi["internetBusinessUsePercent"])), mode)})["v"]
        pi_tot = ph + net
        out["phoneInternet"] = {"phoneDeductibleCents": ph, "internetDeductibleCents": net, "totalDeductibleCents": pi_tot}

    wc = biz.get("workClothes")
    if wc is not None:
        v = concrete_values(work_clothes_model(
            IntVal(wc["costCents"]), IntVal(wc["upkeepCents"]), BoolVal(wc["requiredForWork"]), BoolVal(wc["notSuitableForEverydayWear"]), mode,
        ))
        out["workClothes"] = {"grossCents": v["grossCents"], "deductibleCents": v["deductibleCents"], "disallowedCents": v["disallowedCents"]}
        if v["warnDisallowed"]:
            warnings.append({"code": "SCHEDULE_C_WORK_CLOTHES_EVERYDAY_WEAR", "cents": v["grossCents"]})
        if v["deductibleCents"] > 0:
            other_expenses.append({"description": "Specialized work clothes and uniforms (IRC 162)", "amountCents": v["deductibleCents"]})

    aug = biz.get("augustaRule")
    aug_ded = 0
    if aug is not None:
        idx = aug.get("linkedScheduleEPropertyIndex")
        linked = props[idx] if (idx is not None and props is not None and 0 <= idx < len(props)) else None
        v = concrete_values(augusta_rule_model(
            IntVal(aug["daysRented"]), IntVal(aug["dailyFairMarketRentCents"]),
            BoolVal(linked is not None), IntVal(linked["fairRentalDays"] if linked and "fairRentalDays" in linked else aug["daysRented"]),
            BoolVal(_linked_prop_masters(linked) if linked else False),
            BoolVal(aug["fairMarketRateDocumented"]), BoolVal(aug["bonaFideBusinessMeetings"]), mode,
        ))
        out["augustaRule"] = {
            "daysRented": v["daysRented"], "dailyFairMarketRentCents": v["dailyFairMarketRentCents"],
            "grossRentCents": v["grossRentCents"], "deductibleCents": v["deductibleCents"],
            "excludedOnScheduleECents": v["excludedOnScheduleECents"],
            "linkedScheduleEMastersExcluded": v["linkedScheduleEMastersExcluded"],
            "exceedsFourteenDays": v["exceedsFourteenDays"],
        }
        aug_ded = v["deductibleCents"]
        if v["warnSelfRental"]:
            warnings.append({"code": "AUGUSTA_RULE_SCHEDULE_C_SELF_RENTAL", "cents": v["grossRentCents"], "days": v["daysRented"]})
        if v["warnDocMissing"]:
            warnings.append({"code": "AUGUSTA_RULE_DOCUMENTATION_MISSING", "cents": v["grossRentCents"], "missingFmv": not aug["fairMarketRateDocumented"], "missingMeetings": not aug["bonaFideBusinessMeetings"]})

    has_any = any(biz.get(k) is not None for k in ("businessTravel", "deMinimisSafeHarbor", "phoneInternet", "workClothes", "augustaRule"))
    return {
        **out,
        "travelDeltaCents": tr_ded,
        "utilitiesDeltaCents": pi_tot,
        "rentOtherPropertyDeltaCents": aug_ded,
        "otherExpenses": other_expenses,
        "hasAnyStructured": has_any,
        "warnings": warnings,
    }
