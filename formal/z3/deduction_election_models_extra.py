"""Z3 models for deduction, election, and safe-harbor calculators (part 2: calculators 8-13)."""

from __future__ import annotations

from z3 import And, BoolVal, If, Implies, IntVal, Not, Or

from common import _line_nonneg, _max0, _min2, _round_nonneg


# 8. src/tax/statutory-exclusions.ts
def _statutory_exclusions_model(injury, punitive, va_dis, foster, travel, rewards, bank_bonus, reported, mode: str, mutant: str | None = None):
    inj_l, pun_l, va_l, fos_l, trv_l, rew_l, bnk_l = [
        _line_nonneg(x, mode) for x in (injury, punitive, va_dis, foster, travel, rewards, bank_bonus)
    ]
    tot_excl = (inj_l + va_l + fos_l + trv_l + rew_l + pun_l) if mutant == "exclude_punitive_damages" else (inj_l + va_l + fos_l + trv_l + rew_l)
    sched1_adj = -tot_excl if mutant == "always_subtract_unreported" else If(And(reported, tot_excl > 0), -tot_excl, IntVal(0))
    fields = dict(
        totalExcludedReceiptsCents=tot_excl,
        schedule1ExclusionAdjustmentCents=sched1_adj,
    )
    all_receipts = inj_l + pun_l + va_l + fos_l + trv_l + rew_l + bnk_l
    law = And(
        tot_excl >= 0,
        tot_excl + pun_l + bnk_l == all_receipts,
        tot_excl >= inj_l,
        tot_excl >= va_l,
        tot_excl >= fos_l,
        tot_excl >= trv_l,
        tot_excl >= rew_l,
        Implies(And(inj_l == 0, va_l == 0, fos_l == 0, trv_l == 0, rew_l == 0), tot_excl == 0),
        sched1_adj <= 0,
        Implies(Not(reported), sched1_adj == 0),
        Implies(reported, sched1_adj + tot_excl == 0),
    )
    return fields, law


# 9. src/tax/form-8824-section121.ts
def _form_8824_section121_model(
    realized_gain, net_boot, is_real, recap, unrec1250, s121_cap, rel_basis, boot_paid, liab_ass, exch_exp, cash_boot, liab_rel, mutant: str | None = None
):
    rg = _max0(realized_gain)
    non_excl_dep = _min2(rg, recap + unrec1250)
    non_dep_gain = rg if mutant == "exclude_depreciation_under_121" else _max0(rg - non_excl_dep)
    s121_excl = _min2(non_dep_gain, _max0(s121_cap))
    rem_gain = _max0(rg - s121_excl)
    taxable_boot = _max0(net_boot) if mutant == "drop_boot_offset_by_121" else _max0(net_boot - s121_excl)
    recog = If(is_real, _min2(rem_gain, taxable_boot), rem_gain)
    deferred = _max0(rem_gain - recog)
    new_basis = rel_basis + boot_paid + liab_ass + exch_exp + recog + s121_excl - cash_boot - liab_rel
    fields = dict(
        section121ExcludedGainCents=s121_excl,
        recognizedGainCents=recog,
        deferredGainCents=deferred,
        newBasisCents=new_basis,
    )
    true_s121 = _min2(_max0(rg - non_excl_dep), _max0(s121_cap))
    law = And(
        s121_excl == true_s121,
        s121_excl + recog + deferred == rg,
        Implies(And(is_real, net_boot <= s121_excl), recog == 0),
    )
    return fields, law


# 10. src/tax/rental-safe-harbors.ts
def _rental_safe_harbors_model(avg_stay, mat_part, basis, gross_rec, qual_maint, repairs, cleaning, mode: str, mutant: str | None = None):
    str_ok = And(mat_part, avg_stay > 0, avg_stay <= 8) if mutant == "str_allows_8_days" else And(mat_part, avg_stay > 0, avg_stay <= 7)
    b_l = _line_nonneg(basis, mode)
    g_l = _line_nonneg(gross_rec, mode)
    q_l = _line_nonneg(qual_maint, mode)
    r_l = _line_nonneg(repairs, mode)
    c_l = _line_nonneg(cleaning, mode)
    tot_maint = r_l + c_l + q_l
    eligible = And(b_l > 0, b_l <= 100_000_000, g_l <= 1_000_000_000)
    # smallLandlordAnnualCapCents uses half-up to cents (not whole-dollar)
    two_pct = (b_l * 4 + 100) / 200
    cap = If(eligible, _min2(two_pct, IntVal(1_000_000)), IntVal(0))
    if mutant == "allow_partial_over_cap":
        allowed = If(eligible, _min2(q_l, cap), IntVal(0))
    else:
        allowed = If(And(eligible, tot_maint <= cap), q_l, IntVal(0))
    fields = dict(
        strNonPassive=If(str_ok, IntVal(1), IntVal(0)),
        annualCapCents=cap,
        totalAnnualMaintenanceCents=tot_maint,
        allowedCents=allowed,
    )
    law = And(
        Implies(avg_stay > 7, Not(str_ok)),
        Implies(Not(eligible), allowed == 0),
        Implies(tot_maint > cap, allowed == 0),
        allowed <= cap,
    )
    return fields, law


# 11. src/tax/schedule-c-safe-harbors.ts
def _schedule_c_safe_harbors_model(
    airfare, away_and_biz, dm_unit, dm_qty, has_afs, phone_amt, phone_pct, clothes_cost, clothes_ok, aug_days, aug_daily, mode: str, mutant: str | None = None, *, aug_documented=BoolVal(True)
):
    af_l = _line_nonneg(airfare, mode)
    travel_ded = If(away_and_biz, af_l, IntVal(0))
    du_l = _line_nonneg(dm_unit, mode)
    dm_thresh = If(has_afs, IntVal(500_000), IntVal(250_000))
    dm_tot = du_l * dm_qty
    dm_ded = dm_tot if mutant == "allow_de_minimis_over_cap" else If(du_l <= dm_thresh, dm_tot, IntVal(0))
    ph_l = _line_nonneg(phone_amt, mode)
    phone_ded = If(phone_pct >= 100, ph_l, If(phone_pct <= 0, IntVal(0), _round_nonneg(ph_l * phone_pct, 100, mode)))
    cl_l = _line_nonneg(clothes_cost, mode)
    clothes_ded = If(clothes_ok, cl_l, IntVal(0))
    ad_l = _line_nonneg(aug_daily, mode)
    aug_ded = (aug_days * ad_l) if mutant == "allow_augusta_schedule_c_deduction" else IntVal(0)
    aug_excludable = And(aug_days >= 1, aug_days <= 14)
    aug_masters = (
        If(And(aug_excludable, aug_documented), IntVal(1), IntVal(0))
        if mutant == "documentation_gates_schedule_e_exclusion"
        else If(aug_excludable, IntVal(1), IntVal(0))
    )
    aug_doc_warn = (
        IntVal(0) if mutant == "ignore_augusta_documentation" else If(And(aug_days > 0, ad_l > 0, Not(aug_documented)), IntVal(1), IntVal(0))
    )
    fields = dict(
        travelDeltaCents=travel_ded,
        deMinimisDeductibleCents=dm_ded,
        utilitiesDeltaCents=phone_ded,
        workClothesDeductibleCents=clothes_ded,
        rentOtherPropertyDeltaCents=aug_ded,
        augustaMastersExcluded=aug_masters,
        augustaDocWarningCount=aug_doc_warn,
    )
    phone_mid = (
        And(2 * (100 * phone_ded - ph_l * phone_pct) <= 100, 2 * (100 * phone_ded - ph_l * phone_pct) > -100)
        if mode == "cents"
        else And(phone_ded % 100 == 0, 100 * phone_ded - ph_l * phone_pct <= 5_000, 100 * phone_ded - ph_l * phone_pct > -5_000)
    )
    law = And(
        travel_ded >= 0,
        travel_ded <= af_l,
        Implies(Not(away_and_biz), travel_ded == 0),
        Implies(away_and_biz, travel_ded == af_l),
        dm_ded >= 0,
        Implies(And(Not(has_afs), du_l > 250_000), dm_ded == 0),
        Implies(And(has_afs, du_l > 500_000), dm_ded == 0),
        Implies(du_l <= dm_thresh, dm_ded == dm_tot),
        phone_ded >= 0,
        phone_ded <= ph_l,
        Implies(phone_pct <= 0, phone_ded == 0),
        Implies(phone_pct >= 100, phone_ded == ph_l),
        Implies(And(phone_pct > 0, phone_pct < 100), phone_mid),
        clothes_ded >= 0,
        clothes_ded <= cl_l,
        Implies(Not(clothes_ok), clothes_ded == 0),
        Implies(clothes_ok, clothes_ded == cl_l),
        Implies(aug_days <= 14, aug_ded == 0),
        Implies(aug_days > 14, aug_ded == 0),
        aug_masters == If(aug_excludable, IntVal(1), IntVal(0)),
        Implies(And(aug_days > 0, ad_l > 0, Not(aug_documented)), aug_doc_warn == 1),
    )
    return fields, law


# 12. src/tax/special-adjustments.ts
def _special_adjustments_model(
    veh, meals, reimb_a, reimb_b, res_miles, mov_goods, mov_reimb, active_mil, disc_fees, disc_award, edu_exp, mode: str, mutant: str | None = None,
    *, code_h_wages=0, code_h_contrib=0, code_h_excess=0,
):
    v_l, m_l, ra_l, rb_l = [_line_nonneg(x, mode) for x in (veh, meals, reimb_a, reimb_b)]
    l8a = _max0(v_l - ra_l)
    l8b = _max0(m_l - rb_l)
    l10 = l8a + _round_nonneg(l8b, 2, mode)
    res_elig = (res_miles >= 100) if mutant == "reservist_allows_100_miles" else (res_miles > 100)
    f2106_l12 = If(res_elig, l10, IntVal(0))

    mg_l, mr_l = _line_nonneg(mov_goods, mode), _line_nonneg(mov_reimb, mode)
    f3903_l14 = _max0(mg_l - mr_l) if mutant == "allow_non_military_moving" else If(active_mil, _max0(mg_l - mr_l), IntVal(0))

    df_l, da_l = _line_nonneg(disc_fees, mode), _line_nonneg(disc_award, mode)
    l24h = df_l if mutant == "uncapped_legal_fees" else _min2(df_l, da_l)

    # 2026 educator excess above $350 cap
    ed_l = _line_nonneg(edu_exp, mode)
    edu_excess = _max0(ed_l - 35_000)

    # W-2 Box 12 Code H section 501(c)(18)(D) deduction (Schedule 1 line 24f)
    h_comp_limit = _round_nonneg(code_h_wages, 4, mode)
    h_eligible = _min2(code_h_contrib, h_comp_limit)
    h_after_excess = _max0(code_h_contrib - code_h_excess)
    h_raw_ded = h_eligible if mutant == "uncapped_section_501c18d" else _min2(_min2(h_eligible, IntVal(700_000)), h_after_excess)
    l24f = If(code_h_contrib > 0, _line_nonneg(h_raw_ded, mode), IntVal(0))

    fields = dict(
        schedule1Line12Cents=f2106_l12,
        schedule1Line14Cents=f3903_l14,
        schedule1Line24fCents=l24f,
        schedule1Line24hCents=l24h,
        excessEducatorExpensesCents=edu_excess,
    )
    meals_half = f2106_l12 - l8a
    meals_half_bound = (
        And(2 * meals_half - l8b <= 1, 2 * meals_half - l8b > -1)
        if mode == "cents"
        else And(meals_half % 100 == 0, 2 * meals_half - l8b <= 100, 2 * meals_half - l8b > -100)
    )
    law = And(
        f2106_l12 >= 0,
        Implies(res_miles <= 100, f2106_l12 == 0),
        Implies(res_miles > 100, And(f2106_l12 >= l8a, f2106_l12 <= l8a + l8b, f2106_l12 <= v_l + m_l, meals_half_bound)),
        f3903_l14 >= 0,
        Implies(Not(active_mil), f3903_l14 == 0),
        Implies(active_mil, And(f3903_l14 <= mg_l, Implies(mg_l >= mr_l, f3903_l14 + mr_l == mg_l), Implies(mg_l < mr_l, f3903_l14 == 0))),
        l24f >= 0,
        l24f <= IntVal(700_000),
        l24f <= _line_nonneg(h_comp_limit, mode),
        l24f <= _line_nonneg(code_h_contrib, mode),
        l24f <= _line_nonneg(h_after_excess, mode),
        Implies(code_h_contrib == 0, l24f == 0),
        l24h >= 0,
        l24h <= da_l,
        l24h <= df_l,
        Or(l24h == da_l, l24h == df_l),
        edu_excess >= 0,
        Implies(ed_l <= 35_000, edu_excess == 0),
        Implies(ed_l > 35_000, edu_excess + 35_000 == ed_l),
    )
    return fields, law


# 13. src/tax/core/elective-deferrals.ts
def _elective_deferrals_model(pretax, simple, roth, age, owner_uncertain, mode: str, mutant: str | None = None, *, code_h=0):
    # 2025 limits: 402(g) $23,500 / 50+ $7,500 / 60-63 $11,250; SIMPLE $16,500 / 50+ $3,500 / 60-63 $5,250
    base = IntVal(2_350_000)
    simple_base = IntVal(1_650_000)
    if mutant == "drop_super_catchup_60_63":
        catch_up = If(age < 50, IntVal(0), IntVal(750_000))
        simple_cu = If(age < 50, IntVal(0), IntVal(350_000))
    else:
        catch_up = If(age < 50, IntVal(0), If(And(age >= 60, age <= 63), IntVal(1_125_000), IntVal(750_000)))
        simple_cu = If(age < 50, IntVal(0), If(And(age >= 60, age <= 63), IntVal(525_000), IntVal(350_000)))
    combined = base + catch_up
    simple_combined = simple_base + simple_cu
    total_pretax = pretax + simple
    total = total_pretax + roth + code_h
    raw_combined_excess = _max0(total - combined)
    raw_simple_excess = IntVal(0) if mutant == "ignore_simple_ira_cap" else _max0(simple - simple_combined)
    raw_excess = If(raw_combined_excess >= raw_simple_excess, raw_combined_excess, raw_simple_excess)
    raw_h_ex = IntVal(0) if mutant == "ignore_section_501c18d_excess" else _min2(raw_excess - raw_simple_excess, code_h)
    raw_pretax_ex = _min2(raw_excess - raw_h_ex, total_pretax)
    raw_roth_ex = raw_excess - raw_pretax_ex - raw_h_ex

    suppressed_flag = BoolVal(False) if mutant == "ignore_owner_uncertain_suppression" else And(owner_uncertain, raw_excess > 0)
    if mutant == "add_roth_excess_to_wages":
        taxable_addback = If(suppressed_flag, IntVal(0), _line_nonneg(raw_excess, mode))
    else:
        taxable_addback = If(suppressed_flag, IntVal(0), _line_nonneg(raw_pretax_ex, mode))
    suppressed_addback = If(suppressed_flag, _line_nonneg(raw_pretax_ex, mode), IntVal(0))

    fields = dict(
        combinedLimitCents=combined,
        section501c18dDeferralsCents=code_h,
        excessCents=If(suppressed_flag, IntVal(0), raw_excess),
        pretaxExcessCents=If(suppressed_flag, IntVal(0), raw_pretax_ex),
        rothExcessCents=If(suppressed_flag, IntVal(0), raw_roth_ex),
        section501c18dExcessCents=If(suppressed_flag, IntVal(0), raw_h_ex),
        taxableExcessAddBackCents=taxable_addback,
        suppressedAddBackCents=suppressed_addback,
    )
    true_cu = If(age < 50, IntVal(0), If(And(age >= 60, age <= 63), IntVal(1_125_000), IntVal(750_000)))
    true_simple_cu = If(age < 50, IntVal(0), If(And(age >= 60, age <= 63), IntVal(525_000), IntVal(350_000)))
    true_simple_ex = _max0(simple - (simple_base + true_simple_cu))
    true_h_ex = _min2(raw_excess - raw_simple_excess, code_h)
    law = And(
        combined == base + true_cu,
        raw_excess >= true_simple_ex,
        raw_excess >= _max0(total - (base + true_cu)),
        raw_h_ex == true_h_ex,
        raw_h_ex + raw_pretax_ex + raw_roth_ex == raw_excess,
        Implies(And(owner_uncertain, raw_excess > 0), And(taxable_addback == 0, suppressed_addback == _line_nonneg(raw_pretax_ex, mode))),
        Implies(Not(owner_uncertain), taxable_addback == _line_nonneg(raw_pretax_ex, mode)),
        taxable_addback <= _line_nonneg(total_pretax, mode),
    )
    return fields, law
