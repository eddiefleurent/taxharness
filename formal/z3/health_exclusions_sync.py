"""Full Z3 model, proofs, and certified Bun-sync cases for src/tax/health-exclusions.ts."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Int, Ints, IntVal, Not, Or

from common import ROUNDING_MODES, _line_nonneg, _max0, _min2, concrete_values, expect_counterexample, prove

ADB_DAILY_CAPS = {2022: 39_000, 2023: 42_000, 2024: 41_000, 2025: 42_000, 2026: 43_000}
LTC_AGE_CAPS = {
    2022: (45_000, 85_000, 169_000, 451_000, 564_000),
    2023: (48_000, 89_000, 179_000, 477_000, 596_000),
    2024: (47_000, 88_000, 176_000, 471_000, 588_000),
    2025: (48_000, 90_000, 180_000, 481_000, 602_000),
    2026: (50_000, 93_000, 186_000, 496_000, 620_000),
}
ILLNESS_NONE, ILLNESS_TERMINAL, ILLNESS_CHRONIC = 0, 1, 2
_ILLNESS_TO_INT = {"none": ILLNESS_NONE, "terminally_ill": ILLNESS_TERMINAL, "chronically_ill": ILLNESS_CHRONIC}


def _ltc_cap_for_age(year: int, has_age: bool, age: int | None) -> int:
    c40, c50, c60, c70, c71 = LTC_AGE_CAPS[year]
    if not has_age or age is None or age <= 40:
        return c40
    if age <= 50:
        return c50
    if age <= 60:
        return c60
    if age <= 70:
        return c70
    return c71


def adb_full_model(
    has_input,
    gross,
    has_gltc,
    gltc,
    has_qltc,
    qltc,
    has_adb,
    adb_amt,
    illness,
    daily_cap,
    days,
    costs,
    reimb,
    is_per_diem,
    licensed,
    mode: str,
    mutant: str | None = None,
):
    g_l = _line_nonneg(gross, mode)
    has_bd = Or(has_gltc, has_qltc, has_adb)
    gltc_l = If(has_bd, _line_nonneg(If(has_gltc, gltc, IntVal(0)), mode), IntVal(0))
    qltc_l = If(has_bd, _line_nonneg(If(has_qltc, qltc, IntVal(0)), mode), IntVal(0))
    adb_l = If(has_bd, _line_nonneg(If(has_adb, adb_amt, IntVal(0)), mode), g_l)
    costs_l = _line_nonneg(costs, mode)
    reimb_l = _line_nonneg(reimb, mode)
    pd_lim = days * daily_cap

    pos_gross = And(has_input, g_l > 0)
    base_cap = If(is_per_diem, If(pd_lim >= costs_l, pd_lim, costs_l), costs_l)
    net_lim = _max0(base_cap - reimb_l)
    per_diem_limitation = If(And(pos_gross, licensed, illness == ILLNESS_CHRONIC), net_lim, IntVal(0))
    chronic_excl = _min2(g_l, net_lim)
    if mutant == "allow_unlicensed":
        excl = If(
            Not(pos_gross),
            IntVal(0),
            If(illness == ILLNESS_TERMINAL, g_l, If(illness == ILLNESS_CHRONIC, chronic_excl, IntVal(0))),
        )
    elif mutant == "ignore_per_diem_flag":
        alt_cap = If(pd_lim >= costs_l, pd_lim, costs_l)
        excl = If(
            And(pos_gross, licensed),
            If(illness == ILLNESS_TERMINAL, g_l, If(illness == ILLNESS_CHRONIC, _min2(g_l, _max0(alt_cap - reimb_l)), IntVal(0))),
            IntVal(0),
        )
    else:
        excl = If(
            And(pos_gross, licensed),
            If(illness == ILLNESS_TERMINAL, g_l, If(illness == ILLNESS_CHRONIC, chronic_excl, IntVal(0))),
            IntVal(0),
        )
    taxable = If(pos_gross, g_l - excl, IntVal(0))
    warn_1099 = pos_gross
    warn_unlic = And(pos_gross, Not(licensed))

    fields = dict(
        present=has_input,
        grossBenefitsReceivedCents=If(pos_gross, g_l, IntVal(0)),
        grossLtcPaymentsCents=If(pos_gross, gltc_l, IntVal(0)),
        qualifiedLtcPaymentsCents=If(pos_gross, qltc_l, IntVal(0)),
        acceleratedDeathBenefitsCents=If(pos_gross, adb_l, IntVal(0)),
        dailyPerDiemCapCents=If(has_input, daily_cap, IntVal(0)),
        perDiemLimitCents=If(has_input, pd_lim, IntVal(0)),
        qualifiedCostsCents=If(has_input, costs_l, IntVal(0)),
        reimbursementsCents=If(has_input, reimb_l, IntVal(0)),
        perDiemLimitationCents=per_diem_limitation,
        excludedCents=excl,
        taxableExcessCents=taxable,
        warn1099Ltc=warn_1099,
        warnUnlicensed=warn_unlic,
    )
    law = And(
        Implies(Not(pos_gross), And(excl == 0, taxable == 0, Not(warn_1099), Not(warn_unlic))),
        Implies(pos_gross, And(excl >= 0, excl <= g_l, excl + taxable == g_l, warn_1099)),
        Implies(And(pos_gross, Not(licensed)), And(excl == 0, warn_unlic)),
        Implies(And(pos_gross, licensed, illness == ILLNESS_TERMINAL), And(excl == g_l, taxable == 0)),
        Implies(And(pos_gross, licensed, illness == ILLNESS_NONE), And(excl == 0, taxable == g_l)),
        Implies(And(pos_gross, licensed, illness == ILLNESS_CHRONIC, Not(is_per_diem)), excl == _min2(g_l, _max0(costs_l - reimb_l))),
    )
    return fields, law


def medical_additions_model(
    prior_primary,
    prior_spouse,
    ltc_items: list[tuple[str, str, object, object, object]],
    hi_items: list[tuple[object, object, object]],
    mode: str,
    mutant: str | None = None,
):
    used_p = _max0(_line_nonneg(prior_primary, mode))
    used_s = _max0(_line_nonneg(prior_spouse, mode))
    used_dep: dict[str, object] = {}
    ltc_ent = IntVal(0)
    ltc_all = IntVal(0)
    ltc_dis = IntVal(0)

    for owner, dep_key, paid_expr, cap_expr, qual_expr in ltc_items:
        paid = _line_nonneg(paid_expr, mode)
        ltc_ent = ltc_ent + paid
        if owner == "primary":
            prior = used_p
        elif owner == "spouse":
            prior = used_s
        else:
            prior = used_dep.get(dep_key, IntVal(0))
        rem = _max0(cap_expr - prior)
        allow = If(And(qual_expr, paid > 0), _min2(paid, rem), IntVal(0))
        dis = paid - allow
        ltc_all = ltc_all + allow
        ltc_dis = ltc_dis + dis
        if mutant != "skip_used_tracking":
            if owner == "primary":
                used_p = used_p + allow
            elif owner == "spouse":
                used_s = used_s + allow
            else:
                used_dep[dep_key] = prior + allow

    hi_ent = IntVal(0)
    hi_all = IntVal(0)
    hi_off = IntVal(0)
    for cost_expr, val_expr, access_expr in hi_items:
        cost = _line_nonneg(cost_expr, mode)
        val_inc = IntVal(0) if mutant == "drop_value_offset" else If(access_expr, IntVal(0), _line_nonneg(val_expr, mode))
        allow = _max0(cost - val_inc)
        off = cost - allow
        hi_ent = hi_ent + cost
        hi_all = hi_all + allow
        hi_off = hi_off + off

    fields = dict(
        ltcEnteredCents=ltc_ent,
        ltcAllowedCents=ltc_all,
        ltcDisallowedCents=ltc_dis,
        homeImprovementsEnteredCents=hi_ent,
        homeImprovementsAllowedCents=hi_all,
        homeImprovementsValueOffsetCents=hi_off,
        totalAdditionalMedicalCents=ltc_all + hi_all,
    )
    law = And(
        ltc_all >= 0,
        ltc_dis >= 0,
        ltc_all + ltc_dis == ltc_ent,
        hi_all >= 0,
        hi_off >= 0,
        hi_all + hi_off == hi_ent,
        fields["totalAdditionalMedicalCents"] == ltc_all + hi_all,
    )
    return fields, law


def prove_health_exclusions_sync() -> None:
    g, gl, ql, ad, days, co, re, pp, ps, p1, p2, hc, hv = Ints("hx_g hx_gl hx_ql hx_ad hx_d hx_c hx_r hx_pp hx_ps hx_p1 hx_p2 hx_hc hx_hv")
    ill = Int("hx_ill")
    hi, hgl, hql, had, ipd, lic, q1, q2, acc = [Bool(f"hx_b{k}") for k in range(9)]
    dom_adb = [
        *[And(v >= 0, v <= 20_000_000) for v in (g, gl, ql, ad, co, re)],
        days >= 0, days <= 366, ill >= 0, ill <= 2,
    ]
    dom_med = [And(v >= 0, v <= 20_000_000) for v in (pp, ps, p1, p2, hc, hv)]
    for mode in ROUNDING_MODES:
        _, law = adb_full_model(hi, g, hgl, gl, hql, ql, had, ad, ill, IntVal(42_000), days, co, re, ipd, lic, mode)
        prove(f"health-exclusions adb full {mode}", [*dom_adb, Not(law)])
        for mut in ("allow_unlicensed", "ignore_per_diem_flag"):
            _, bad = adb_full_model(hi, g, hgl, gl, hql, ql, had, ad, ill, IntVal(42_000), days, co, re, ipd, lic, mode, mutant=mut)
            expect_counterexample(f"health-exclusions adb full {mode} {mut}", [*dom_adb, Not(bad)])

        cap = IntVal(481_000)
        items = [("dependent", "id:d1", p1, cap, q1), ("dependent", "id:d1", p2, cap, q2)]
        hitems = [(hc, hv, acc)]
        mf, mlaw = medical_additions_model(pp, ps, items, hitems, mode)
        full_mlaw = And(mlaw, mf["ltcAllowedCents"] <= cap, Implies(Not(acc), mf["homeImprovementsAllowedCents"] == _max0(_line_nonneg(hc, mode) - _line_nonneg(hv, mode))))
        prove(f"health-exclusions med full {mode}", [*dom_med, Not(full_mlaw)])
        for mut in ("skip_used_tracking", "drop_value_offset"):
            bf, _ = medical_additions_model(pp, ps, items, hitems, mode, mutant=mut)
            bad_law = And(bf["ltcAllowedCents"] <= cap, Implies(Not(acc), bf["homeImprovementsAllowedCents"] == _max0(_line_nonneg(hc, mode) - _line_nonneg(hv, mode))))
            expect_counterexample(f"health-exclusions med full {mode} {mut}", [*dom_med, Not(bad_law)])


def health_exclusions_sync_cases() -> list[dict]:
    cases: list[dict] = []
    for mode in ROUNDING_MODES:
        # ADB cases
        cases.append({"kind": "adb", "year": 2025, "mode": mode, "hasInput": False})
        adb_rows = [
            {"year": 2025, "gross": 0, "days": 10, "costs": 100_000, "reimb": 0, "illness": "terminally_ill", "isPerDiem": True, "licensed": True},
            {"year": 2025, "gross": 1, "days": 1, "costs": 0, "reimb": 0, "illness": "terminally_ill", "isPerDiem": False, "licensed": True},
            {"year": 2025, "gross": 500_050, "days": 10, "costs": 100_000, "reimb": 0, "illness": "terminally_ill", "isPerDiem": False, "licensed": False},
            {"year": 2025, "gross": 500_050, "days": 10, "costs": 100_000, "reimb": 0, "illness": "none", "isPerDiem": True, "licensed": True},
            {"year": 2025, "gross": 600_050, "days": 10, "costs": 350_000, "reimb": 50_000, "illness": "chronically_ill", "isPerDiem": True, "licensed": True},
            {"year": 2025, "gross": 600_050, "days": 5, "costs": 350_000, "reimb": 50_000, "illness": "chronically_ill", "isPerDiem": True, "licensed": True},
            {"year": 2025, "gross": 600_050, "days": 20, "costs": 350_000, "reimb": 50_000, "illness": "chronically_ill", "isPerDiem": False, "licensed": True},
            {"year": 2025, "gross": 600_050, "days": 2, "costs": 100_000, "reimb": 500_000, "illness": "chronically_ill", "isPerDiem": True, "licensed": True},
            {"year": 2025, "gross": 200_000, "days": 10, "costs": 300_000, "reimb": 50_000, "illness": "chronically_ill", "isPerDiem": True, "licensed": True, "gltc": 120_050},
            {"year": 2025, "gross": 200_000, "days": 10, "costs": 300_000, "reimb": 50_000, "illness": "chronically_ill", "isPerDiem": True, "licensed": True, "qltc": 80_050},
            {"year": 2025, "gross": 200_000, "days": 10, "costs": 300_000, "reimb": 50_000, "illness": "chronically_ill", "isPerDiem": True, "licensed": True, "adbAmt": 70_050},
            {"year": 2025, "gross": 300_000, "days": 10, "costs": 300_000, "reimb": 50_000, "illness": "chronically_ill", "isPerDiem": True, "licensed": True, "gltc": 0, "qltc": 0, "adbAmt": 0},
            {"year": 2022, "gross": 500_000, "days": 10, "costs": 100_000, "reimb": 0, "illness": "chronically_ill", "isPerDiem": True, "licensed": True},
            {"year": 2026, "gross": 500_000, "days": 10, "costs": 100_000, "reimb": 0, "illness": "chronically_ill", "isPerDiem": True, "licensed": True},
        ]
        for r in adb_rows:
            cases.append({"kind": "adb", "mode": mode, "hasInput": True, **r})

        # Medical additions cases
        med_rows = [
            {"year": 2025, "omitArrays": True},
            {"year": 2025, "ctx": {"primaryAge": 65, "spouseAge": 55, "seHealthLtcUsedPrimaryCents": 100_050, "seHealthLtcUsedSpouseCents": 50_050},
             "ltc": [
                 {"owner": "primary", "paid": 300_050, "qual": True},
                 {"owner": "primary", "paid": 200_000, "qual": True},
                 {"owner": "spouse", "paid": 100_050, "qual": True},
                 {"owner": "spouse", "paid": 100_000, "qual": True},
             ],
             "hi": [{"cost": 900_050, "val": 250_050, "access": False}, {"cost": 300_000, "val": 500_000, "access": False}, {"cost": 400_050, "val": 350_000, "access": True}]},
            {"year": 2025, "ctx": {"primaryAge": 35, "spouseAge": 45},
             "ltc": [
                 {"owner": "primary", "paid": 60_000, "age": 72, "qual": True},
                 {"owner": "spouse", "paid": 50_000, "qual": False},
                 {"owner": "dependent", "paid": 300_000, "age": 65, "insuredId": "dep-1", "qual": True},
                 {"owner": "dependent", "paid": 300_000, "age": 65, "insuredId": "dep-1", "qual": True},
                 {"owner": "dependent", "paid": 300_000, "age": 65, "insuredId": "dep-2", "qual": True},
                 {"owner": "dependent", "paid": 30_000, "qual": True},
                 {"owner": "dependent", "paid": 30_000, "qual": True},
                 {"owner": "dependent", "paid": 100_000, "age": 55, "qual": True},
                 {"owner": "dependent", "paid": 100_000, "age": 55, "qual": True},
             ],
             "hi": []},
            {"year": 2025, "ctx": {"seHealthLtcUsedPrimaryCents": -10_000, "seHealthLtcUsedSpouseCents": -10_000},
             "ltc": [
                 {"owner": "primary", "paid": 100_000, "age": 45, "qual": True},
                 {"owner": "spouse", "paid": 100_000, "age": 45, "qual": True},
             ],
             "hi": []},
            {"year": 2025, "ctx": {"primaryAge": 65, "spouseAge": 65},
             "ltc": [
                 {"owner": "primary", "paid": 481_000, "qual": True},
                 {"owner": "spouse", "paid": 481_000, "qual": True},
                 {"owner": "dependent", "paid": 481_000, "age": 65, "insuredId": "dep-cap", "qual": True},
             ],
             "hi": []},
        ]
        for r in med_rows:
            cases.append({"kind": "med", "mode": mode, **r})
    return cases


def health_exclusions_sync_expected(case: dict) -> dict:
    mode = case["mode"]
    year = case["year"]
    if case["kind"] == "adb":
        has_in = bool(case.get("hasInput", True))
        fields, _ = adb_full_model(
            BoolVal(has_in),
            IntVal(case.get("gross", 0)),
            BoolVal("gltc" in case),
            IntVal(case.get("gltc", 0)),
            BoolVal("qltc" in case),
            IntVal(case.get("qltc", 0)),
            BoolVal("adbAmt" in case),
            IntVal(case.get("adbAmt", 0)),
            IntVal(_ILLNESS_TO_INT[case.get("illness", "none")]),
            IntVal(ADB_DAILY_CAPS[year]),
            IntVal(case.get("days", 0)),
            IntVal(case.get("costs", 0)),
            IntVal(case.get("reimb", 0)),
            BoolVal(bool(case.get("isPerDiem", False))),
            BoolVal(bool(case.get("licensed", True))),
            mode,
        )
        v = concrete_values(fields)
        for k in ("present", "warn1099Ltc", "warnUnlicensed"):
            v[k] = bool(v[k])
        return v

    ctx = case.get("ctx") or {}
    ltc_items = []
    for item in case.get("ltc") or []:
        owner = item["owner"]
        explicit_age = item.get("age")
        age = explicit_age if explicit_age is not None else (ctx.get("primaryAge") if owner == "primary" else ctx.get("spouseAge") if owner == "spouse" else None)
        dep_key = f"id:{item['insuredId']}" if "insuredId" in item else f"age:{'unknown' if age is None else age}"
        cap = _ltc_cap_for_age(year, age is not None, age)
        ltc_items.append((owner, dep_key, IntVal(item["paid"]), IntVal(cap), BoolVal(bool(item["qual"]))))
    hi_items = [(IntVal(it["cost"]), IntVal(it["val"]), BoolVal(bool(it["access"]))) for it in case.get("hi") or []]
    fields, _ = medical_additions_model(
        IntVal(ctx.get("seHealthLtcUsedPrimaryCents", 0)),
        IntVal(ctx.get("seHealthLtcUsedSpouseCents", 0)),
        ltc_items,
        hi_items,
        mode,
    )
    return concrete_values(fields)
