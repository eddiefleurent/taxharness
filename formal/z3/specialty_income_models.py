"""Z3 proof models for specialty income and exclusion federal calculators (8 files).

Covers:
1. src/tax/form-4684.ts
2. src/tax/occupation-rules.ts
3. src/tax/farm-schedule.ts
4. src/tax/oil-gas-breaks.ts
5. src/tax/form-4562-vehicles-costseg.ts
6. src/tax/health-exclusions.ts
7. src/tax/involuntary-conversion.ts
8. src/tax/opportunity-zones.ts
"""

from __future__ import annotations


from z3 import And, BoolVal, If, Implies, IntVal, Not, Or

from common import (
    _line_nonneg, _max0, _min2, _round_nonneg,
)
from qdcg import qdcg_model

_SCHED_J_SINGLE_BASE_YEARS = (
    ([1_027_500, 4_177_500, 8_907_500, 17_005_000, 21_595_000, 53_990_000], [4_167_500, 45_975_000]),
    ([1_100_000, 4_472_500, 9_537_500, 18_210_000, 23_125_000, 57_812_500], [4_462_500, 49_230_000]),
    ([1_160_000, 4_715_000, 10_052_500, 19_195_000, 24_372_500, 60_935_000], [4_702_500, 51_890_000]),
)


def _form_4684_model(basis, ins, fmv_before, fmv_after, agi, is_fed, is_qual, biz_basis, biz_ins, profit_mot, mode, mutant=None):
    b_l, i_l = _line_nonneg(basis, mode), _line_nonneg(ins, mode)
    fb_l, fa_l = _line_nonneg(fmv_before, mode), _line_nonneg(fmv_after, mode)
    l4_gain = _max0(i_l - b_l)
    l7_dec = If(l4_gain > 0, IntVal(0), _max0(fb_l - fa_l))
    l8_small = If(l4_gain > 0, IntVal(0), _min2(b_l, l7_dec))
    l9_loss = If(l4_gain > 0, IntVal(0), _max0(l8_small - i_l))
    floor = IntVal(0) if mutant == "drop_event_floor" else If(l9_loss > 0, If(And(is_fed, is_qual), IntVal(50_000), IntVal(10_000)), IntVal(0))
    l12_net = _max0(l9_loss - floor)
    qual_l12 = If(And(is_fed, is_qual), l12_net, IntVal(0))
    reg_fed_l12 = If(And(is_fed, Not(is_qual)), l12_net, IntVal(0))
    non_fed_l12 = If(Not(is_fed), l12_net, IntVal(0))
    allowed_non_fed = non_fed_l12 if mutant == "drop_nonfederal_gain_cap" else _min2(non_fed_l12, l4_gain)
    l14_losses = qual_l12 + reg_fed_l12 + allowed_non_fed
    l15_gain = _max0(l4_gain - l14_losses)
    excess_loss = _max0(l14_losses - l4_gain)
    net_qual = _min2(excess_loss, qual_l12)
    l16_rem = _max0(excess_loss - net_qual)
    l17_floor = IntVal(0) if mutant == "drop_agi_floor" else If(l16_rem > 0, _round_nonneg(_max0(agi), 10, mode), IntVal(0))
    sch_a_l15 = _max0(l16_rem - l17_floor) if mutant != "drop_agi_floor" else l16_rem

    bb_l, bi_l = _line_nonneg(biz_basis, mode), _line_nonneg(biz_ins, mode)
    sec_b_gain = _max0(bi_l - bb_l)
    raw_biz_loss = If(sec_b_gain > 0, IntVal(0), _max0(bb_l - bi_l))
    sec_b_loss = raw_biz_loss if (mutant == "ignore_profit_motive") else If(profit_mot, raw_biz_loss, IntVal(0))
    sec_b_net_st = sec_b_gain - sec_b_loss

    fields = dict(
        line4GainCents=l4_gain,
        line9LossCents=l9_loss,
        line12NetEventLossCents=l12_net,
        line15NetPersonalGainCents=l15_gain,
        netQualifiedDisasterLossCents=net_qual,
        line17AgiFloorCents=l17_floor,
        scheduleALine15CasualtyLossCents=sch_a_l15,
        sectionBShortTermBusinessLossCents=sec_b_loss,
        sectionBLine31NetShortTermCents=sec_b_net_st,
    )
    true_floor = If(l9_loss > 0, If(And(is_fed, is_qual), IntVal(50_000), IntVal(10_000)), IntVal(0))
    true_l12 = _max0(l9_loss - true_floor)
    true_agi_floor = If(l16_rem > 0, _round_nonneg(_max0(agi), 10, mode), IntVal(0))
    law = And(
        l12_net == true_l12,
        Implies(Not(is_fed), l14_losses <= l4_gain),
        Implies(l16_rem > 0, sch_a_l15 == _max0(l16_rem - true_agi_floor)),
        Implies(Not(profit_mot), sec_b_loss == 0),
        l15_gain >= 0,
        sch_a_l15 >= 0,
    )
    return fields, law


def _occupation_model(prem1, tax1, prem2, tax2, allow, exp, fmv, form4361, mode, mutant=None):
    cap = IntVal(300_000)
    p1, t1 = _line_nonneg(prem1, mode), _line_nonneg(tax1, mode)
    p2, t2 = _line_nonneg(prem2, mode), _line_nonneg(tax2, mode)
    if mutant == "drop_402l_cap":
        e1 = _min2(p1, t1)
        e2 = _min2(p2, t2)
    else:
        e1 = _min2(cap, _min2(p1, t1))
        e2 = _min2(cap - e1, _min2(p2, t2))
    total_402l = e1 + e2

    a_l, x_l, f_l = _line_nonneg(allow, mode), _line_nonneg(exp, mode), _line_nonneg(fmv, mode)
    excl = _min2(a_l, x_l) if mutant == "drop_clergy_fmv_cap" else _min2(a_l, _min2(x_l, f_l))
    excess = IntVal(0) if mutant == "drop_excess_housing" else _max0(a_l - excl)
    se_incl = a_l if mutant == "ignore_form_4361" else If(form4361, IntVal(0), a_l)

    fields = dict(
        publicSafetyExcludedCents=total_402l,
        incomeTaxExcludedHousingCents=excl,
        taxableExcessHousingAllowanceCents=excess,
        seHousingAllowanceIncludedCents=se_incl,
    )
    law = And(
        total_402l <= cap,
        total_402l >= 0,
        excl <= a_l,
        excl <= x_l,
        excl <= f_l,
        excl + excess == a_l,
        Implies(form4361, se_incl == 0),
        Implies(Not(form4361), se_incl == a_l),
    )
    return fields, law


def _farm_schedule_model(gross, cons_entered, prior_cons, other_exp, elected_farm, elected_cap, base_ti, mode, mutant=None):
    g_l = _line_nonneg(gross, mode)
    ce_l = _line_nonneg(cons_entered, mode)
    pc_l = _line_nonneg(prior_cons, mode)
    oe_l = _line_nonneg(other_exp, mode)
    avail_cons = ce_l + pc_l
    cap_cons = avail_cons if mutant == "drop_conservation_25pct_cap" else If(g_l > 0, _round_nonneg(g_l, 4, mode), IntVal(0))
    ded_cons = _min2(avail_cons, cap_cons)
    carry_cons = avail_cons - ded_cons
    net_farm = g_l - (ded_cons + oe_l)

    # Schedule J: 1/3 elected farm income across 3 prior base years (2022-2024 Single brackets)
    ef_l = _line_nonneg(elected_farm, mode)
    ec_l = _min2(ef_l, _line_nonneg(elected_cap, mode))
    bti_l = _line_nonneg(base_ti, mode)
    one_third_farm = _round_nonneg(ef_l, 3, mode)
    one_third_cap = _round_nonneg(ec_l, 3, mode)
    combined_ti = bti_l + one_third_farm
    ord_only_total = IntVal(0)
    base_recomputed = IntVal(0)
    for o_edges, l_edges in _SCHED_J_SINGLE_BASE_YEARS:
        q = qdcg_model(combined_ti, one_third_cap, [IntVal(e) for e in o_edges], [IntVal(e) for e in l_edges], mode)
        ord_only_total = ord_only_total + q["regular"]
        base_recomputed = base_recomputed + (q["regular"] if mutant == "schedule_j_ordinary_only" else q["incomeTaxCents"])

    fields = dict(
        conservationCapCents=cap_cons,
        line12ConservationDeductionCents=ded_cons,
        conservationCarryforwardOutCents=carry_cons,
        line34NetFarmProfitCents=net_farm,
        oneThirdElectedCents=one_third_farm,
        oneThirdElectedCapitalGainCents=one_third_cap,
        baseSliceTaxCents=base_recomputed,
    )
    cons_tol = 2 if mode == "cents" else 200
    law = And(
        ded_cons >= 0,
        carry_cons >= 0,
        ded_cons + carry_cons == avail_cons,
        Implies(g_l == 0, ded_cons == 0),
        Implies(g_l > 0, 4 * ded_cons <= g_l + cons_tol),
        one_third_farm >= 0,
        one_third_cap >= 0,
        one_third_cap <= one_third_farm,
        base_recomputed >= 0,
        base_recomputed <= ord_only_total,
        Implies(one_third_cap == 0, base_recomputed == ord_only_total),
        Implies(combined_ti == 0, base_recomputed == 0),
        Implies(And(bti_l >= 5_000_000, one_third_cap >= 100_000), base_recomputed < ord_only_total),
    )
    return fields, law


def _oil_gas_model(gross1, opex1, idc1, cost1, amort1, gross2, opex2, cost2, tax_base, mode, mutant=None):
    # Two independent-producer properties: Property 1 (may be cost-dominant) & Property 2 (percentage-dominant)
    g1, o1, i1, c1 = [_line_nonneg(v, mode) for v in (gross1, opex1, idc1, cost1)]
    g2, o2, c2 = [_line_nonneg(v, mode) for v in (gross2, opex2, cost2)]
    idc_ded1 = i1 if mutant == "drop_idc_amortization" else If(amort1, _round_nonneg(i1, 5, mode), i1)
    net1 = _max0(g1 - o1 - idc_ded1)
    net2 = _max0(g2 - o2)
    tent1 = _round_nonneg(g1 * 15, 100, mode)
    tent2 = _round_nonneg(g2 * 15, 100, mode)
    prop_lim1 = tent1 if mutant == "drop_property_net_income_limit" else _min2(tent1, net1)
    prop_lim2 = tent2 if mutant == "drop_property_net_income_limit" else _min2(tent2, net2)
    cap65 = _round_nonneg(_line_nonneg(tax_base, mode) * 65, 100, mode)

    if mutant == "cost_depletion_consumes_65pct_cap":
        avail_pool = prop_lim1 + prop_lim2
        allowed_pool = _min2(avail_pool, cap65)
        # Proportional share when capped (simplified for 2 properties)
        share1 = If(And(allowed_pool < avail_pool, avail_pool > 0), _min2(prop_lim1, _round_nonneg(allowed_pool * prop_lim1, avail_pool, mode)), prop_lim1)
        share2 = allowed_pool - share1
        carry = _max0(avail_pool - allowed_pool)
    else:
        p1_active = prop_lim1 > c1
        p2_active = prop_lim2 > c2
        # Step 1: exclude initially cost-dominant properties
        a1 = If(p1_active, prop_lim1, IntVal(0))
        a2 = If(p2_active, prop_lim2, IntVal(0))
        avail_s1 = a1 + a2
        allowed_s1 = _min2(avail_s1, cap65)
        s1_1 = If(And(allowed_s1 < avail_s1, avail_s1 > 0), _min2(a1, _round_nonneg(allowed_s1 * a1, avail_s1, mode)), a1)
        s1_2 = allowed_s1 - s1_1
        # Step 2: if either active property drops <= cost depletion under cap, exclude it and re-allocate to the other
        p1_still = And(p1_active, Or(c1 == 0, s1_1 > c1))
        p2_still = And(p2_active, Or(c2 == 0, s1_2 > c2))
        b1 = If(p1_still, prop_lim1, IntVal(0))
        b2 = If(p2_still, prop_lim2, IntVal(0))
        avail_s2 = b1 + b2
        allowed_s2 = _min2(avail_s2, cap65)
        share1 = If(And(allowed_s2 < avail_s2, avail_s2 > 0), _min2(b1, _round_nonneg(allowed_s2 * b1, avail_s2, mode)), b1)
        share2 = allowed_s2 - share1
        allowed_pool = allowed_s2
        carry = _max0(avail_s2 - allowed_s2)

    dep1 = If(c1 >= share1, c1, share1)
    dep2 = If(c2 >= share2, c2, share2)
    fields = dict(
        idcDeduction1Cents=idc_ded1,
        taxableIncome65PercentCapCents=cap65,
        allowedPct1Cents=share1,
        allowedPct2Cents=share2,
        allowedDepletion1Cents=dep1,
        allowedDepletion2Cents=dep2,
        totalAllowedPercentageDepletionCents=allowed_pool,
        depletionCarryforwardOutCents=carry,
    )
    law = And(
        allowed_pool <= cap65,
        dep1 >= c1,
        dep2 >= c2,
        Implies(amort1, idc_ded1 == _round_nonneg(i1, 5, mode)),
        Implies(And(prop_lim1 <= c1, prop_lim2 > c2, prop_lim2 <= cap65), And(share1 == 0, share2 == prop_lim2, carry == 0)),
        Implies(And(c1 == 0, c2 == 0), allowed_pool + carry == prop_lim1 + prop_lim2),
        prop_lim1 <= net1,
        prop_lim2 <= net2,
    )
    return fields, law


def _vehicles_costseg_model(placed_year, biz_use_pct, elected_179, raw_dep, five_yr, bldg_cost, parent_179, mode, mutant=None, study_completed=BoolVal(True)):
    # Pre-2022 IRC 280F table lookup: year 4+ cap is $6,460 (2022 table) vs $7,060 (2025 table)
    yr4_cap = (
        If(placed_year < 2022, IntVal(706_000), If(placed_year <= 2022, IntVal(646_000), IntVal(706_000)))
        if mutant == "pre2022_uses_tax_year_cap"
        else If(placed_year <= 2022, IntVal(646_000), IntVal(706_000))
    )
    prorated_cap = _round_nonneg(yr4_cap * biz_use_pct, 100, mode)
    dep_l = _line_nonneg(raw_dep, mode)
    capped_auto_dep = _min2(dep_l, prorated_cap)

    # Heavy SUV 179 cap (2025 = $31,300) and <=50% business use rule
    e179_l = _line_nonneg(elected_179, mode)
    suv_cap = IntVal(3_130_000)
    if mutant == "drop_50pct_use_rule":
        suv_179 = _min2(e179_l, suv_cap)
    elif mutant == "drop_heavy_suv_cap":
        suv_179 = If(biz_use_pct <= 50, IntVal(0), e179_l)
    else:
        suv_179 = If(biz_use_pct <= 50, IntVal(0), _min2(e179_l, suv_cap))

    # Cost segregation: 5-yr component + building component; Section 179 preserved on 5-yr component
    f_l, b_l = _line_nonneg(five_yr, mode), _line_nonneg(bldg_cost, mode)
    p179_l = _line_nonneg(parent_179, mode)
    seg_five = _min2(f_l, b_l) if mutant == "ignore_study_completed" else If(study_completed, _min2(f_l, b_l), IntVal(0))
    seg_bldg = b_l - seg_five
    seg_179_five = IntVal(0) if mutant == "zero_costseg_179" else _min2(p179_l, seg_five)

    fields = dict(
        proratedAutoCapCents=prorated_cap,
        cappedAutoDepCents=capped_auto_dep,
        suvAllowed179Cents=suv_179,
        costSegFiveYearCents=seg_five,
        costSegBuildingCents=seg_bldg,
        costSegFiveYear179Cents=seg_179_five,
    )
    law = And(
        seg_five + seg_bldg == b_l,
        Implies(Not(study_completed), And(seg_five == 0, seg_bldg == b_l, seg_179_five == 0)),
        Implies(placed_year < 2022, yr4_cap == 646_000),
        Implies(biz_use_pct <= 50, suv_179 == 0),
        suv_179 <= suv_cap,
        seg_179_five == _min2(p179_l, seg_five),
    )
    return fields, law


def _health_exclusions_model(gross_adb, days, costs, reimb, licensed, dep_p1, dep_p2, hi_cost, hi_val, hi_access, mode, mutant=None):
    # 2025 per-diem cap = $420/day (42_000 cents), age 61-70 LTC cap = $4,810 (481_000 cents)
    g_l = _line_nonneg(gross_adb, mode)
    c_l = _line_nonneg(costs, mode)
    r_l = _line_nonneg(reimb, mode)
    per_diem = days * IntVal(42_000)
    base_cap = If(per_diem >= c_l, per_diem, c_l)
    net_lim = _max0(base_cap - r_l)
    adb_excl = _min2(g_l, net_lim) if mutant == "allow_unlicensed_viatical" else If(licensed, _min2(g_l, net_lim), IntVal(0))
    adb_taxable = g_l - adb_excl

    # Dependent LTC: two policies for same dependent age 65 (2025 cap = 481_000)
    ltc_cap = IntVal(481_000)
    d1_l, d2_l = _line_nonneg(dep_p1, mode), _line_nonneg(dep_p2, mode)
    allow1 = _min2(d1_l, ltc_cap)
    prior2 = IntVal(0) if mutant == "reset_dependent_ltc_prior_used" else allow1
    allow2 = _min2(d2_l, _max0(ltc_cap - prior2))
    ltc_allowed = allow1 + allow2
    ltc_disallowed = (d1_l + d2_l) - ltc_allowed

    # Home improvement medical addition
    hc_l = _line_nonneg(hi_cost, mode)
    hv_l = _line_nonneg(hi_val, mode)
    eff_val = IntVal(0) if (mutant == "drop_home_improvement_value_offset") else If(hi_access, IntVal(0), hv_l)
    hi_allowed = _max0(hc_l - eff_val)

    fields = dict(
        adbExcludedCents=adb_excl,
        adbTaxableExcessCents=adb_taxable,
        ltcAllowedCents=ltc_allowed,
        ltcDisallowedCents=ltc_disallowed,
        homeImprovementsAllowedCents=hi_allowed,
    )
    law = And(
        Implies(Not(licensed), adb_excl == 0),
        adb_excl + adb_taxable == g_l,
        ltc_allowed <= ltc_cap,
        ltc_allowed + ltc_disallowed == d1_l + d2_l,
        Implies(Not(hi_access), hi_allowed == _max0(hc_l - hv_l)),
        Implies(hi_access, hi_allowed == hc_l),
    )
    return fields, law


def _involuntary_conversion_model(gross, unsched, expenses, basis, s121_max, repl_cost, is_res_dis, elect_def, mode, mutant=None):
    g_l = _line_nonneg(gross, mode)
    u_l = _line_nonneg(unsched, mode)
    e_l = _line_nonneg(expenses, mode)
    b_l = _line_nonneg(basis, mode)
    s_l = _min2(_line_nonneg(s121_max, mode), IntVal(25_000_000))
    rc_l = _line_nonneg(repl_cost, mode)

    excl_u = _min2(g_l, u_l) if mutant == "drop_unscheduled_disaster_gate" else If(is_res_dis, _min2(g_l, u_l), IntVal(0))
    amt_real = _max0(g_l - excl_u - e_l)
    real_gain = _max0(amt_real - b_l)
    coord_121 = IntVal(0) if mutant == "drop_section121_coordination" else If(is_res_dis, _min2(real_gain, s_l), IntVal(0))
    gain_after_121 = _max0(real_gain - coord_121)
    req_reinvest = _max0(amt_real - coord_121)
    shortfall = _max0(req_reinvest - rc_l)
    if mutant == "zero_replacement_recognizes_full_gain":
        recog = If(elect_def, _min2(gain_after_121, shortfall), gain_after_121)
    else:
        recog = If(elect_def, If(rc_l == 0, IntVal(0), _min2(gain_after_121, shortfall)), gain_after_121)
    deferred = _max0(gain_after_121 - recog)
    repl_basis = If(rc_l > 0, _max0(rc_l - deferred), IntVal(0))

    fields = dict(
        excludedUnscheduledContentsCents=excl_u,
        amountRealizedCents=amt_real,
        realizedGainCents=real_gain,
        coordinatedSection121ExclusionCents=coord_121,
        recognizedGainCents=recog,
        deferredGainCents=deferred,
        replacementPropertyBasisCents=repl_basis,
    )
    law = And(
        Implies(Not(is_res_dis), excl_u == 0),
        Implies(And(elect_def, rc_l == 0), And(recog == 0, deferred == gain_after_121)),
        recog + deferred == gain_after_121,
        Implies(is_res_dis, coord_121 == _min2(real_gain, s_l)),
        repl_basis >= 0,
    )
    return fields, law


def _opportunity_zones_model(beg_lt, lot_gain, req_def, delta_days, inc_lt, held_7yr, mode, mutant=None):
    b_l = _line_nonneg(beg_lt, mode)
    lg_l = _line_nonneg(lot_gain, mode)
    rd_l = _line_nonneg(req_def, mode)
    inc_l = _line_nonneg(inc_lt, mode)

    in_window = BoolVal(True) if mutant == "drop_180_day_window" else And(delta_days >= 0, delta_days <= 180)
    deferred = If(in_window, _min2(lg_l, rd_l), IntVal(0))
    total_before_inc = b_l + deferred
    ending_lt = total_before_inc if mutant == "omit_inclusion_from_ending_holdings" else _max0(total_before_inc - inc_l)

    # 2026 mandatory inclusion with 7-year 15% basis step-up (85% net) on beginning holding + current-year deferral
    step_net = b_l if mutant == "drop_7yr_step_up" else If(held_7yr, _round_nonneg(b_l * 85, 100, mode), b_l)
    mand_2026_lt = _max0(step_net + deferred - inc_l)

    fields = dict(
        totalDeferredLongTermCents=deferred,
        totalEndingLongTermCents=ending_lt,
        mandatory2026InclusionLongTermCents=mand_2026_lt,
    )
    law = And(
        Implies(Or(delta_days < 0, delta_days > 180), deferred == 0),
        ending_lt == _max0(b_l + deferred - inc_l),
        Implies(And(held_7yr, inc_l == 0), mand_2026_lt == _round_nonneg(b_l * 85, 100, mode) + deferred),
        ending_lt >= 0,
    )
    return fields, law
