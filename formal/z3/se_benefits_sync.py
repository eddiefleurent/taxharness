"""Z3 model, proofs, and certified Bun-sync cases for src/tax/se-benefits.ts."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not, Or

from common import ROUNDING_MODES, _line_nonneg, _max0, _min2, _round_nonneg, concrete_values, expect_counterexample, prove

SE_RETIREMENT_PARAMS = {
    2022: (6_100_000, 2_050_000, 650_000, 0),
    2023: (6_600_000, 2_250_000, 750_000, 0),
    2024: (6_900_000, 2_300_000, 750_000, 0),
    2025: (7_000_000, 2_350_000, 750_000, 1_125_000),
    2026: (7_200_000, 2_450_000, 800_000, 1_125_000),
}

LTC_AGE_CAPS = {
    2022: (45_000, 85_000, 169_000, 451_000, 564_000),
    2023: (48_000, 89_000, 179_000, 477_000, 596_000),
    2024: (47_000, 88_000, 176_000, 471_000, 588_000),
    2025: (48_000, 90_000, 180_000, 481_000, 602_000),
    2026: (50_000, 93_000, 186_000, 496_000, 620_000),
}


def catchup_for_age(age: int | None, c50: int, super60: int) -> int:
    if age is None or age < 50:
        return 0
    if 60 <= age <= 63 and super60 > 0:
        return super60
    return c50


def ltc_cap_for_age(year: int, age: int | None) -> int:
    c40, c50, c60, c70, c71 = LTC_AGE_CAPS[year]
    if age is None or age <= 40:
        return c40
    if age <= 50:
        return c50
    if age <= 60:
        return c60
    if age <= 70:
        return c70
    return c71


def sep_ira_model(profit, half_se, req_emp, req_ee, limit415c, mode: str, mutant: str | None = None) -> dict:
    """IRC 404(h) / 408(k): SEP IRA employer cap is min(20% of net adjusted SE earnings, 415(c) limit)."""
    net_adj = _max0(profit - half_se)
    r_emp = _line_nonneg(req_emp, mode)
    r_ee = _line_nonneg(req_ee, mode)
    rate_cap = _round_nonneg(net_adj, IntVal(5), mode)
    emp_cap = rate_cap if mutant == "uncapped_415c" else _min2(rate_cap, limit415c)
    allowed = _min2(r_emp, emp_cap)
    excess = _max0(r_emp + r_ee - allowed)
    return {
        "netAdjustedSeEarningsCents": net_adj,
        "employerContributionCapCents": emp_cap,
        "allowedEmployerContributionCents": allowed,
        "deductionCents": allowed,
        "excessContributionCents": excess,
    }


def solo_401k_model(
    profit, half_se, req_emp, req_ee, raw_w2_def, limit415c, limit402g, catchup, mode: str, mutant: str | None = None,
) -> dict:
    """IRC 402(g), 414(v), 415(c): Solo 401(k) employee deferral, catch-up, and employer contribution limits."""
    net_adj = _max0(profit - half_se)
    r_emp = _line_nonneg(req_emp, mode)
    r_ee = _line_nonneg(req_ee, mode)
    w2_def = IntVal(0) if mutant == "ignore_w2_def" else _line_nonneg(raw_w2_def, mode)
    rate_cap = _round_nonneg(net_adj, IntVal(5), mode)
    combined_ce = limit402g + catchup
    rem_elective = _max0(combined_ce - w2_def)
    max_ee = _min2(net_adj, rem_elective)
    allowed_ee = _min2(r_ee, max_ee)
    rem_reg = _max0(limit402g - w2_def)
    reg_ee = _min2(allowed_ee, rem_reg)
    catchup_used = allowed_ee - reg_ee
    rem_415c = _max0(limit415c - (allowed_ee if mutant == "catchup_eats_415c" else reg_ee))
    rem_comp = _max0(net_adj - allowed_ee)
    emp_cap = _min2(rate_cap, _min2(rem_415c, rem_comp))
    allowed_emp = _min2(r_emp, emp_cap)
    ded = allowed_ee + allowed_emp
    excess = _max0(r_ee + r_emp - ded)
    return {
        "netAdjustedSeEarningsCents": net_adj,
        "w2ElectiveDeferralsCents": w2_def,
        "allowedEmployeeDeferralCents": allowed_ee,
        "catchUpDeferralCents": catchup_used,
        "employerContributionCapCents": emp_cap,
        "allowedEmployerContributionCents": allowed_emp,
        "deductionCents": ded,
        "excessContributionCents": excess,
    }


def shared_owner_cap_model(requests: list, limit415c, mutant: str | None = None) -> list:
    """IRC 415(c): one owner's SEP deductions across Schedule C businesses share a single annual limit."""
    remaining = limit415c
    allowed = []
    for requested in requests:
        deduction = _min2(requested, limit415c if mutant == "cap_per_business" else remaining)
        remaining = remaining - deduction
        allowed.append(deduction)
    return allowed


def business_sep_expected(case: dict, mode: str) -> dict | None:
    year_limit = SE_RETIREMENT_PARAMS[case["year"]][0]
    owners = ("primary", "spouse") if case["status"] == "mfj" else ("primary",)
    rows, deductions, capacity, contributed = [], [], 0, 0
    for owner in owners:
        owned = [b for b in (case.get("businesses") or []) if b["owner"] == owner]
        sched_c = case[f"{owner}Profit"]
        residual = sched_c - sum(b["profitCents"] for b in owned)
        positive = sum(max(0, b["profitCents"]) for b in owned) + max(0, residual)
        owner_rows = []
        for b in [b for b in owned if b.get("sepContributionCents")]:
            profit = b["profitCents"]
            share = IntVal(0)
            if profit > 0:
                share = _round_nonneg(IntVal(case[f"{owner}HalfSe"] * profit), IntVal(positive), mode)
            half = concrete_values({"v": share})["v"]
            vals = concrete_values(sep_ira_model(IntVal(profit), IntVal(half), IntVal(b["sepContributionCents"]), IntVal(0), IntVal(year_limit), mode))
            names = {key: b[source] for key, source in (("sponsoringBusinessId", "id"), ("sponsoringBusinessName", "businessName")) if source in b}
            owner_rows.append((b, {"planType": "sep_ira", "owner": owner, **names, "businessHalfSeTaxShareCents": half, "netAdjustedSeEarningsCents": vals["netAdjustedSeEarningsCents"], "section415cLimitCents": year_limit, "electiveDeferral402gLimitCents": 0, "catchUpLimitCents": 0, "w2ElectiveDeferralsCents": 0, "allowedEmployeeDeferralCents": 0, "catchUpDeferralCents": 0, "employerContributionCapCents": vals["employerContributionCapCents"], "allowedEmployerContributionCents": vals["allowedEmployerContributionCents"], "deductionCents": vals["deductionCents"], "excessContributionCents": vals["excessContributionCents"]}))
        allowed = shared_owner_cap_model([IntVal(r["deductionCents"]) for _, r in owner_rows], IntVal(year_limit))
        for (b, row), value in zip(owner_rows, allowed):
            deduction = concrete_values({"v": value})["v"]
            deductions.append({"owner": owner, **({"id": b["id"]} if "id" in b else {}), "deductionCents": deduction})
            contributed += row["deductionCents"] + row["excessContributionCents"]
            rows.append(row)
        capacity += min(year_limit, sum(r["employerContributionCapCents"] for _, r in owner_rows))
    if not rows:
        return None
    if len(rows) == 1:
        return rows[0]
    total = sum(d["deductionCents"] for d in deductions)
    summary = {k: v for k, v in rows[0].items() if k not in ("sponsoringBusinessId", "sponsoringBusinessName", "businessHalfSeTaxShareCents")}
    return {**summary, "businessDeductions": deductions, "netAdjustedSeEarningsCents": sum(r["netAdjustedSeEarningsCents"] for r in rows), "employerContributionCapCents": capacity, "allowedEmployerContributionCents": total, "deductionCents": total, "excessContributionCents": contributed - total}


def business_sep_cases(mode: str) -> list[dict]:
    def case(status: str, businesses: list, primary: int, spouse: int = 0, plan: dict | None = None) -> dict:
        return {"kind": "retirement", "mode": mode, "year": 2025, "status": status, "plan": plan, "scheduleCOwner": "primary", "primaryProfit": primary, "primaryHalfSe": 700_003, "spouseProfit": spouse, "spouseHalfSe": 500_001 if spouse else 0, "businesses": businesses}

    def biz(owner: str, profit: int, sep: int, **names: str) -> dict:
        return {"owner": owner, **names, "profitCents": profit, "sepContributionCents": sep}

    return [
        case("single", [biz("primary", 10_000_000, 3_000_000, id="a", businessName="Alpha")], 10_000_000),
        case("mfj", [biz("primary", 6_000_000, 500_050, id="a"), biz("primary", 4_000_000, 300_000, businessName="Beta")], 10_000_000),
        case("mfj", [biz("primary", 30_000_000, 6_000_000, id="a"), biz("primary", 30_000_000, 6_000_000, id="b")], 60_000_000),
        case("mfj", [biz("spouse", 40_000_000, 7_500_000, id="s"), biz("primary", 30_000_000, 2_000_000, id="a"), biz("primary", 5_000_000, 900_000, id="b")], 35_000_000, 40_000_000),
        case("single", [biz("primary", 10_000_000, 400_000, id="a")], 10_000_000, plan={"planType": "solo_401k", "employerContributionCents": 100_000, "employeeDeferralCents": 100_000}),
    ]


def se_health_model(
    profit, half_se, se_ret_ded, raw_reg, raw_ltc, ltc_cap, employer_sub, has_months, months, mode: str, mutant: str | None = None,
) -> dict:
    """IRC 162(l) / Form 7206: SE health insurance deduction with LTC age cap, monthly proration, and net SE limit."""
    reg = _line_nonneg(raw_reg, mode)
    ltc_ent = _line_nonneg(raw_ltc, mode)
    ltc_allowed = _min2(ltc_ent, ltc_cap)
    paid = reg + ltc_allowed
    earned_limit = _max0(profit - half_se - (IntVal(0) if mutant == "ignore_se_ret" else se_ret_ded))
    prorate_active = And(has_months, months < 12)
    elig_reg = If(prorate_active, _round_nonneg(reg * months, IntVal(12), mode), reg)
    elig_paid = If(prorate_active, _round_nonneg(paid * months, IntVal(12), mode), paid)
    sub_block = BoolVal(False) if mutant == "ignore_employer_sub" else employer_sub
    zero_months = And(has_months, months == 0)
    blocked = Or(sub_block, zero_months, earned_limit == 0)
    ded = If(blocked, IntVal(0), _min2(elig_paid, earned_limit))
    non_ltc = If(blocked, IntVal(0), _min2(ded, elig_reg))
    ltc_ded = ded - non_ltc
    excess = paid - ded
    return {
        "premiumsPaidCents": paid,
        "ltcEnteredCents": ltc_ent,
        "ltcAllowedCents": ltc_allowed,
        "eligiblePremiumsCents": If(Or(sub_block, zero_months), IntVal(0), elig_paid),
        "earnedIncomeLimitCents": earned_limit,
        "deductionCents": ded,
        "nonLtcDeductionCents": non_ltc,
        "ltcDeductionCents": ltc_ded,
        "excessPremiumsForScheduleACents": excess,
        "disallowedSub": sub_block,
        "disallowedMonths": And(Not(sub_block), zero_months),
        "disallowedNoSe": And(Not(sub_block), Not(zero_months), earned_limit == 0),
    }


def prove_se_benefits_sync() -> None:
    prof, half, r_emp, r_ee, w2d, l415, l402, cu = Ints("seb_p seb_h seb_re seb_ree seb_w2 seb_415 seb_402 seb_cu")
    dom_ret = [prof >= 0, half >= 0, r_emp >= 0, r_ee >= 0, w2d >= 0, l415 >= l402, l402 > 0, cu >= 0]

    for mode in ROUNDING_MODES:
        def sep_law(mutant, m_mode=mode):
            r = sep_ira_model(prof, half, r_emp, r_ee, l415, m_mode, mutant)
            return And(
                r["deductionCents"] <= l415,
                r["deductionCents"] + r["excessContributionCents"] == _line_nonneg(r_emp, m_mode) + _line_nonneg(r_ee, m_mode),
            )

        prove(f"se_benefits sep_ira {mode}", [*dom_ret, Not(sep_law(None))])
        expect_counterexample(f"se_benefits sep_ira {mode} uncapped_415c", [*dom_ret, Not(sep_law("uncapped_415c"))])

        def solo_law(mutant, m_mode=mode):
            r = solo_401k_model(prof, half, r_emp, r_ee, w2d, l415, l402, cu, m_mode, mutant)
            conserve = r["deductionCents"] + r["excessContributionCents"] == _line_nonneg(r_ee, m_mode) + _line_nonneg(r_emp, m_mode)
            cap_total = r["deductionCents"] <= l415 + cu
            w2_bound = r["allowedEmployeeDeferralCents"] <= _max0(l402 + cu - _line_nonneg(w2d, m_mode))
            cu_above_415 = Implies(
                And(prof - half >= (l415 + cu) * 6, r_ee == l402 + cu, r_emp >= l415, w2d == 0, cu > 0, l415 > l402, _line_nonneg(r_ee, m_mode) == l402 + cu, _line_nonneg(r_emp, m_mode) >= l415),
                r["deductionCents"] == l415 + cu,
            )
            return And(conserve, cap_total, w2_bound, cu_above_415)

        prove(f"se_benefits solo_401k {mode}", [*dom_ret, Not(solo_law(None))])
        for mut in ("ignore_w2_def", "catchup_eats_415c"):
            expect_counterexample(f"se_benefits solo_401k {mode} {mut}", [*dom_ret, Not(solo_law(mut))])

    first_req, second_req, cap = Ints("seb_r1 seb_r2 seb_cap")

    def shared_cap_law(mutant):
        one, two = shared_owner_cap_model([first_req, second_req], cap, mutant)
        return one + two == _min2(first_req + second_req, cap)

    dom_cap = [first_req >= 0, second_req >= 0, cap >= 0]
    prove("se_benefits shared owner 415c", [*dom_cap, Not(shared_cap_law(None))])
    expect_counterexample("se_benefits shared owner 415c cap_per_business", [*dom_cap, Not(shared_cap_law("cap_per_business"))])

    sret, reg, ltc, lcap, mos = Ints("seh_ret seh_reg seh_ltc seh_cap seh_mos")
    sub, hmos = Bool("seh_sub"), Bool("seh_hmos")
    dom_h = [prof >= 0, half >= 0, sret >= 0, reg >= 0, ltc >= 0, lcap >= 0, mos >= 0, mos <= 12]
    for mode in ROUNDING_MODES:
        def health_law(mutant, m_mode=mode):
            r = se_health_model(prof, half, sret, reg, ltc, lcap, sub, hmos, mos, m_mode, mutant)
            return And(
                r["deductionCents"] + r["excessPremiumsForScheduleACents"] == r["premiumsPaidCents"],
                r["deductionCents"] <= _max0(prof - half - sret),
                Implies(sub, r["deductionCents"] == 0),
                r["nonLtcDeductionCents"] + r["ltcDeductionCents"] == r["deductionCents"],
            )

        prove(f"se_benefits se_health {mode}", [*dom_h, Not(health_law(None))])
        for mut in ("ignore_se_ret", "ignore_employer_sub"):
            expect_counterexample(f"se_benefits se_health {mode} {mut}", [*dom_h, Not(health_law(mut))])


def se_benefits_sync_cases() -> list[dict]:
    cases: list[dict] = [
        {"kind": "snapshot", "includesSpouseWages": False, "profits": {"primarySeProfitCents": 100_000, "spouseSeProfitCents": 80_000}, "se": {"primaryDeductibleHalfSeTaxCents": 7_000, "spouseDeductibleHalfSeTaxCents": 5_000}},
        {"kind": "snapshot", "includesSpouseWages": True, "profits": {
            "primarySeProfitCents": 100_000, "spouseSeProfitCents": 80_000, "primaryFarmProfitCents": 20_000, "spouseFarmProfitCents": 10_000,
            "primaryK1SeEarningsCents": 30_000, "spouseK1SeEarningsCents": 15_000, "primaryK1PositiveSeEarningsCents": 35_000, "spouseK1PositiveSeEarningsCents": 18_000,
            "scheduleCBusinessProfits": [{"owner": "primary", "id": "b1", "businessName": "Alpha", "profitCents": 100_000}],
        }, "se": {"primaryDeductibleHalfSeTaxCents": 10_000, "spouseDeductibleHalfSeTaxCents": 6_000}},
        {"kind": "snapshot", "includesSpouseWages": True, "profits": {"primarySeProfitCents": 50_000, "spouseSeProfitCents": 40_000}, "se": {"primaryDeductibleHalfSeTaxCents": 3_000, "spouseDeductibleHalfSeTaxCents": 2_000}, "overrideBusinesses": [{"owner": "spouse", "id": "s1", "profitCents": 40_000}]},
        {"kind": "ptcHelpers", "health": None},
        {"kind": "ptcHelpers", "health": {"deductionCents": 120_000}},
        {"kind": "ptcHelpers", "health": {"deductionCents": 120_000, "nonLtcDeductionCents": 90_000, "ptcCoordination": {"status": "unresolved"}}},
        {"kind": "ptcHelpers", "health": {"deductionCents": 120_000, "nonLtcDeductionCents": 90_000, "ptcCoordination": {"status": "converged", "iterations": 2, "specifiedPremiumsCents": 100_000, "specifiedDeductionCents": 40_000, "nonspecifiedPremiumsCents": 20_000, "nonspecifiedDeductionCents": 20_000, "ptcCoveredPremiumsCents": 60_000}}},
        {"kind": "ptcHelpers", "health": {"deductionCents": -10_000, "nonLtcDeductionCents": -10_000, "ptcCoordination": {"status": "below_poverty_line", "iterations": 1, "specifiedPremiumsCents": 0, "specifiedDeductionCents": 0, "nonspecifiedPremiumsCents": 0, "nonspecifiedDeductionCents": 0, "ptcCoveredPremiumsCents": 0}}},
    ]
    for mode in ROUNDING_MODES:
        cases.extend([
            {"kind": "retirement", "mode": mode, "year": 2025, "status": "single", "plan": None, "scheduleCOwner": "primary", "primaryProfit": 10_000_000, "primaryHalfSe": 500_000, "spouseProfit": 0, "spouseHalfSe": 0},
            {"kind": "retirement", "mode": mode, "year": 2025, "status": "single", "plan": {"planType": "sep_ira", "employerContributionCents": 2_500_050, "employeeDeferralCents": 100_000}, "scheduleCOwner": "primary", "primaryProfit": 10_000_000, "primaryHalfSe": 700_000, "spouseProfit": 0, "spouseHalfSe": 0},
            {"kind": "retirement", "mode": mode, "year": 2025, "status": "single", "plan": {"planType": "sep_ira", "owner": "primary", "scheduleCBusinessId": "b1", "employerContributionCents": 8_000_000, "employeeDeferralCents": 0}, "scheduleCOwner": "primary", "primaryProfit": 45_000_000, "primaryHalfSe": 2_000_000, "spouseProfit": 0, "spouseHalfSe": 0, "businesses": [{"owner": "primary", "id": "b1", "businessName": "Shop", "profitCents": 45_000_000}]},
            {"kind": "retirement", "mode": mode, "year": 2024, "status": "mfj", "plan": {"planType": "solo_401k", "owner": "spouse", "employerContributionCents": 1_000_000, "employeeDeferralCents": 3_500_000}, "scheduleCOwner": "primary", "primaryAge": 45, "spouseAge": 61, "primaryProfit": 0, "primaryHalfSe": 0, "spouseProfit": 12_000_000, "spouseHalfSe": 600_000, "w2s": [{"owner": "spouse", "code": "D", "amount": 1_000_000}]},
            {"kind": "retirement", "mode": mode, "year": 2025, "status": "mfj", "plan": {"planType": "solo_401k", "owner": "spouse", "employerContributionCents": 6_000_000, "employeeDeferralCents": 4_000_000}, "scheduleCOwner": "primary", "primaryAge": 45, "spouseAge": 61, "primaryProfit": 0, "primaryHalfSe": 0, "spouseProfit": 40_000_000, "spouseHalfSe": 1_500_000, "w2s": [{"owner": "spouse", "code": "D", "amount": 500_050}]},
            {"kind": "retirement", "mode": mode, "year": 2026, "status": "single", "plan": {"planType": "solo_401k", "employerContributionCents": 2_000_000, "employeeDeferralCents": 3_000_000}, "scheduleCOwner": "primary", "primaryAge": 52, "primaryProfit": 2_500_000, "primaryHalfSe": 200_000},
            {"kind": "retirement", "mode": mode, "year": 2025, "status": "single", "plan": {"planType": "sep_ira", "employerContributionCents": 500_000, "employeeDeferralCents": 0}, "scheduleCOwner": "primary", "primaryProfit": 10_000_000, "primaryHalfSe": 700_000, "spouseProfit": 0, "spouseHalfSe": 0},
            {"kind": "retirement", "mode": mode, "year": 2025, "status": "single", "plan": {"planType": "sep_ira", "employerContributionCents": 100_000, "employeeDeferralCents": 0}, "scheduleCOwner": "primary", "primaryProfit": 0, "primaryHalfSe": 0, "spouseProfit": 0, "spouseHalfSe": 0},
            {"kind": "retirement", "mode": mode, "year": 2025, "status": "single", "plan": {"planType": "solo_401k", "employerContributionCents": 500_000, "employeeDeferralCents": 500_000}, "scheduleCOwner": "primary", "primaryAge": 45, "primaryProfit": 10_000_000, "primaryHalfSe": 500_000, "w2s": [{"owner": "primary", "code": "D", "amount": 2_500_000}]},
            {"kind": "retirement", "mode": mode, "year": 2025, "status": "single", "plan": {"planType": "solo_401k", "employerContributionCents": 500_000, "employeeDeferralCents": 500_000}, "scheduleCOwner": "primary", "primaryAge": 52, "primaryProfit": 10_000_000, "primaryHalfSe": 500_000, "w2s": [{"owner": "primary", "code": "D", "amount": 2_350_000}]},
            {"kind": "retirement", "mode": mode, "year": 2022, "status": "single", "plan": {"planType": "solo_401k", "scheduleCBusinessId": "SoloBiz", "employerContributionCents": 100_000, "employeeDeferralCents": 100_000}, "scheduleCOwner": "primary", "primaryAge": 40, "primaryProfit": 2_000_000, "primaryHalfSe": 100_000, "businesses": [{"owner": "primary", "businessName": "SoloBiz", "profitCents": 2_000_000}]},
            {"kind": "health", "mode": mode, "year": 2025, "status": "single", "health": None, "scheduleCOwner": "primary", "primaryProfit": 5_000_000, "primaryHalfSe": 300_000, "spouseProfit": 0, "spouseHalfSe": 0},
            {"kind": "health", "mode": mode, "year": 2025, "status": "single", "health": {"premiumsPaidCents": 800_050, "ltcPremiumsPaidCents": 250_050, "employerSubsidizedPlanEligible": True}, "scheduleCOwner": "primary", "primaryAge": 55, "primaryProfit": 5_000_000, "primaryHalfSe": 300_000, "spouseProfit": 0, "spouseHalfSe": 0},
            {"kind": "health", "mode": mode, "year": 2025, "status": "single", "health": {"premiumsPaidCents": 800_050, "eligibleMonths": 0}, "scheduleCOwner": "primary", "primaryAge": 55, "primaryProfit": 5_000_000, "primaryHalfSe": 300_000, "spouseProfit": 0, "spouseHalfSe": 0},
            {"kind": "health", "mode": mode, "year": 2025, "status": "single", "health": {"premiumsPaidCents": 800_050, "eligibleMonths": 7}, "scheduleCOwner": "primary", "primaryAge": 55, "primaryProfit": 1_000_000, "primaryHalfSe": 200_000, "spouseProfit": 0, "spouseHalfSe": 0, "seRetirement": {"owner": "primary", "deductionCents": 900_000}},
            {"kind": "health", "mode": mode, "year": 2025, "status": "mfj", "health": {"owner": "spouse", "premiumsPaidCents": 600_050, "ltcPremiumsPaidCents": 550_000, "eligibleMonths": 9}, "scheduleCOwner": "primary", "primaryAge": 40, "spouseAge": 65, "primaryProfit": 5_000_000, "primaryHalfSe": 300_000, "spouseProfit": 900_000, "spouseHalfSe": 100_000, "seRetirement": {"owner": "primary", "deductionCents": 500_000}},
            {"kind": "health", "mode": mode, "year": 2026, "status": "single", "health": {"premiumsPaidCents": 500_000, "ltcPremiumsPaidCents": 700_000, "ltcInsuredAge": 72, "eligibleMonths": 12}, "scheduleCOwner": "primary", "primaryAge": 45, "primaryProfit": 800_000, "primaryHalfSe": 100_000, "spouseProfit": 0, "spouseHalfSe": 0, "seRetirement": {"owner": "primary", "deductionCents": 50_000}},
            {"kind": "health", "mode": mode, "year": 2025, "status": "single", "health": {"premiumsPaidCents": 400_000, "ltcPremiumsPaidCents": 0}, "scheduleCOwner": "primary", "primaryAge": 45, "primaryProfit": 2_000_000, "primaryHalfSe": 150_000, "spouseProfit": 0, "spouseHalfSe": 0},
            {"kind": "health", "mode": mode, "year": 2025, "status": "single", "health": {"premiumsPaidCents": 400_000, "ltcPremiumsPaidCents": 1, "eligibleMonths": 11}, "scheduleCOwner": "primary", "primaryAge": 45, "primaryProfit": 2_000_000, "primaryHalfSe": 150_000, "spouseProfit": 0, "spouseHalfSe": 0},
        ])
        cases.extend(business_sep_cases(mode))
        split = {"owner": "primary", "deductionCents": 600_000, "businessDeductions": [{"owner": "primary", "deductionCents": 300_000}, {"owner": "spouse", "deductionCents": 200_000}, {"owner": "primary", "deductionCents": 100_000}]}
        cases.extend(
            {"kind": "health", "mode": mode, "year": 2025, "status": "mfj", "health": {"owner": owner, "premiumsPaidCents": 900_000}, "scheduleCOwner": "primary", "primaryProfit": 1_000_000, "primaryHalfSe": 100_000, "spouseProfit": 800_000, "spouseHalfSe": 50_000, "seRetirement": split}
            for owner in ("primary", "spouse")
        )
    return cases


def se_benefits_sync_expected(case: dict) -> dict:
    kind = case["kind"]
    if kind == "snapshot":
        p = case["profits"]
        se = case["se"]
        inc = case["includesSpouseWages"]
        biz = case.get("overrideBusinesses", p.get("scheduleCBusinessProfits")) or []
        p_prof = p["primarySeProfitCents"] + p.get("primaryFarmProfitCents", 0) + p.get("primaryK1SeEarningsCents", 0)
        s_prof = (p["spouseSeProfitCents"] + p.get("spouseFarmProfitCents", 0) + p.get("spouseK1SeEarningsCents", 0)) if inc else 0
        p_half = se["primaryDeductibleHalfSeTaxCents"]
        s_half = se["spouseDeductibleHalfSeTaxCents"] if inc else 0
        s_biz = [b for b in biz if b["owner"] == "spouse"]
        s_other = (p["spouseSeProfitCents"] - sum(b["profitCents"] for b in s_biz)) if inc else 0
        s_pos = (
            sum(max(0, b["profitCents"]) for b in s_biz)
            + max(0, s_other)
            + max(0, p.get("spouseFarmProfitCents", 0))
            + p.get("spouseK1PositiveSeEarningsCents", max(0, p.get("spouseK1SeEarningsCents", 0)))
        ) if inc else 0
        return {
            "primaryProfitCents": p_prof,
            "spouseProfitCents": s_prof,
            "primaryBizCount": sum(1 for b in biz if b["owner"] == "primary"),
            "spouseBizCount": len(s_biz) if inc else 0,
            "spouseOtherScheduleCProfitCents": s_other,
            "spousePositiveProfitCents": s_pos,
            "totalProfitCents": p_prof + s_prof,
            "totalDeductibleHalfSeTaxCents": p_half + s_half,
        }
    if kind == "ptcHelpers":
        h = case["health"]
        coord = h.get("ptcCoordination") if h else None
        applied = coord if coord and coord.get("status") != "unresolved" else None
        f7206 = applied["nonspecifiedDeductionCents"] if applied else (h["deductionCents"] if h else 0)
        non_ltc = (h.get("nonLtcDeductionCents", h["deductionCents"]) if h else 0)
        ptc_cov = applied["ptcCoveredPremiumsCents"] if applied else 0
        med_red = concrete_values({"v": _max0(IntVal(non_ltc + ptc_cov))})["v"]
        return {"appliedStatus": applied["status"] if applied else None, "form7206Cents": f7206, "medReductionCents": med_red}
    mode = case["mode"]
    if kind == "retirement":
        plan = case["plan"]
        sep = business_sep_expected(case, mode)
        if sep is not None:
            return {"result": sep}
        if plan is None:
            return {"result": None}
        owner = plan.get("owner") or case["scheduleCOwner"]
        inc_sp = case["status"] == "mfj"
        profit = case["primaryProfit"] if owner == "primary" else (case["spouseProfit"] if inc_sp else 0)
        half = case["primaryHalfSe"] if owner == "primary" else (case["spouseHalfSe"] if inc_sp else 0)
        l415, l402, c50, s60 = SE_RETIREMENT_PARAMS[case["year"]]
        matched = next((b for b in (case.get("businesses") or []) if b["owner"] == owner and (b.get("id") == plan.get("scheduleCBusinessId") or b.get("businessName") == plan.get("scheduleCBusinessId"))), None)
        biz_fields = {}
        if matched:
            if "id" in matched:
                biz_fields["sponsoringBusinessId"] = matched["id"]
            if "businessName" in matched:
                biz_fields["sponsoringBusinessName"] = matched["businessName"]
            biz_fields["businessHalfSeTaxShareCents"] = half
        if plan["planType"] == "sep_ira":
            vals = concrete_values(sep_ira_model(IntVal(profit), IntVal(half), IntVal(plan["employerContributionCents"]), IntVal(plan["employeeDeferralCents"]), IntVal(l415), mode))
            return {"result": {"planType": "sep_ira", "owner": owner, **biz_fields, "netAdjustedSeEarningsCents": vals["netAdjustedSeEarningsCents"], "section415cLimitCents": l415, "electiveDeferral402gLimitCents": 0, "catchUpLimitCents": 0, "w2ElectiveDeferralsCents": 0, "allowedEmployeeDeferralCents": 0, "catchUpDeferralCents": 0, "employerContributionCapCents": vals["employerContributionCapCents"], "allowedEmployerContributionCents": vals["allowedEmployerContributionCents"], "deductionCents": vals["deductionCents"], "excessContributionCents": vals["excessContributionCents"]}}
        age = case.get("primaryAge") if owner == "primary" else case.get("spouseAge")
        cu = catchup_for_age(age, c50, s60)
        w2_sum = sum(w["amount"] for w in (case.get("w2s") or []) if w["owner"] == owner)
        vals = concrete_values(solo_401k_model(IntVal(profit), IntVal(half), IntVal(plan["employerContributionCents"]), IntVal(plan["employeeDeferralCents"]), IntVal(w2_sum), IntVal(l415), IntVal(l402), IntVal(cu), mode))
        return {"result": {"planType": "solo_401k", "owner": owner, **biz_fields, "netAdjustedSeEarningsCents": vals["netAdjustedSeEarningsCents"], "section415cLimitCents": l415, "electiveDeferral402gLimitCents": l402, "catchUpLimitCents": cu, "w2ElectiveDeferralsCents": vals["w2ElectiveDeferralsCents"], "allowedEmployeeDeferralCents": vals["allowedEmployeeDeferralCents"], "catchUpDeferralCents": vals["catchUpDeferralCents"], "employerContributionCapCents": vals["employerContributionCapCents"], "allowedEmployerContributionCents": vals["allowedEmployerContributionCents"], "deductionCents": vals["deductionCents"], "excessContributionCents": vals["excessContributionCents"]}}
    h = case["health"]
    if h is None:
        return {"result": None}
    owner = h.get("owner") or case["scheduleCOwner"]
    inc_sp = case["status"] == "mfj"
    profit = case["primaryProfit"] if owner == "primary" else (case["spouseProfit"] if inc_sp else 0)
    half = case["primaryHalfSe"] if owner == "primary" else (case["spouseHalfSe"] if inc_sp else 0)
    se_ret = case.get("seRetirement")
    ret_ded = se_ret["deductionCents"] if se_ret and se_ret["owner"] == owner else 0
    if se_ret and "businessDeductions" in se_ret:
        ret_ded = sum(d["deductionCents"] for d in se_ret["businessDeductions"] if d["owner"] == owner)
    ltc_age = h.get("ltcInsuredAge", case.get("primaryAge") if owner == "primary" else case.get("spouseAge"))
    lcap = ltc_cap_for_age(case["year"], ltc_age)
    mos = h.get("eligibleMonths")
    vals = concrete_values(se_health_model(
        IntVal(profit), IntVal(half), IntVal(ret_ded), IntVal(h["premiumsPaidCents"]),
        IntVal(h.get("ltcPremiumsPaidCents") or 0), IntVal(lcap),
        BoolVal(bool(h.get("employerSubsidizedPlanEligible"))), BoolVal(mos is not None), IntVal(mos or 0), mode,
    ))
    ltc_fields = {"ltcPremiumsEnteredCents": vals["ltcEnteredCents"], "ltcEligibleCapCents": lcap, "ltcAllowedCents": vals["ltcAllowedCents"]} if vals["ltcEnteredCents"] > 0 else {}
    reason = "employer_subsidized_plan" if vals["disallowedSub"] else ("no_eligible_months" if vals["disallowedMonths"] else ("no_net_se_earnings" if vals["disallowedNoSe"] else None))
    out = {
        "owner": owner, "ownerSeProfitCents": profit, "ownerHalfSeTaxCents": half,
        "premiumsPaidCents": vals["premiumsPaidCents"], **ltc_fields,
        "eligiblePremiumsCents": vals["eligiblePremiumsCents"], "earnedIncomeLimitCents": vals["earnedIncomeLimitCents"],
        "deductionCents": vals["deductionCents"], "excessPremiumsForScheduleACents": vals["excessPremiumsForScheduleACents"],
    }
    if reason is not None:
        out["disallowedReason"] = reason
    elif vals["ltcEnteredCents"] > 0:
        out["ltcDeductionCents"] = vals["ltcDeductionCents"]
        out["nonLtcDeductionCents"] = vals["nonLtcDeductionCents"]
    return {"result": out}
