"""Z3 proof models for deduction, election, and safe-harbor federal calculators (13 files).

Covers:
  1. src/tax/core/charitable-gifts.ts
  2. src/tax/capital-loss-special.ts
  3. src/tax/section-1045.ts
  4. src/tax/section-83i.ts
  5. src/tax/trader-mtm.ts
  6. src/tax/irc-1341.ts
  7. src/tax/schedule-c-breaks.ts
  8. src/tax/statutory-exclusions.ts
  9. src/tax/form-8824-section121.ts
 10. src/tax/rental-safe-harbors.ts
 11. src/tax/schedule-c-safe-harbors.ts
 12. src/tax/special-adjustments.ts
 13. src/tax/core/elective-deferrals.ts
"""

from __future__ import annotations

from z3 import And, BoolVal, If, Implies, IntVal, Not, Or

from common import (
    _line_nonneg,
    _max0,
    _min2,
    _round_nonneg,
)


def _round_sym_nonneg(num, den, mode: str):
    return _line_nonneg((2 * num + den) / (2 * den), mode)


# 1. src/tax/core/charitable-gifts.ts
def _charitable_gifts_model(
    miles,
    cga_fmv,
    cga_pv,
    cga_basis,
    cga_lt,
    art_fmv,
    art_basis,
    art_rel_lt,
    life_fmv,
    life_basis,
    life_owner,
    ce_fmv,
    ce_carry,
    mode: str,
    mutant: str | None = None,
):
    vol_cents = _line_nonneg(miles * 14, mode)
    fmv_l = _line_nonneg(cga_fmv, mode)
    pv_l = _line_nonneg(cga_pv, mode)
    bas_l = _line_nonneg(cga_basis, mode)
    gift_val = _max0(fmv_l - pv_l)
    capped_pv = _min2(pv_l, fmv_l)
    if mutant == "drop_cga_basis_allocation":
        sale_basis = IntVal(0)
    else:
        sale_basis = If(fmv_l > 0, _round_sym_nonneg(bas_l * capped_pv, fmv_l, mode), IntVal(0))
    bargain_gain = _max0(capped_pv - sale_basis)
    gift_basis = _max0(bas_l - sale_basis)
    cga_30 = If(cga_lt, gift_val, IntVal(0))
    cga_50 = If(cga_lt, IntVal(0), _min2(gift_val, gift_basis))

    af_l, ab_l = _line_nonneg(art_fmv, mode), _line_nonneg(art_basis, mode)
    if mutant == "art_unrelated_uses_fmv":
        art_30 = af_l
        art_50 = IntVal(0)
    else:
        art_30 = If(art_rel_lt, af_l, IntVal(0))
        art_50 = If(art_rel_lt, IntVal(0), _min2(af_l, ab_l))

    lf_l, lb_l = _line_nonneg(life_fmv, mode), _line_nonneg(life_basis, mode)
    life_50 = _min2(lf_l, lb_l) if mutant == "life_insurance_ignores_owner_gate" else If(life_owner, _min2(lf_l, lb_l), IntVal(0))
    ce_cur = _line_nonneg(ce_fmv, mode)
    ce_cf = _line_nonneg(ce_carry, mode)
    ce_pool = ce_cur + ce_cf

    fields = dict(
        volunteerMileageCents=vol_cents,
        giftAnnuityBargainSaleGainCents=bargain_gain,
        giftAnnuityNonCash30Cents=cga_30,
        giftAnnuityNonCash50Cents=cga_50,
        museumArt30Cents=art_30,
        museumArt50Cents=art_50,
        lifeInsurance50Cents=life_50,
        conservationCurrentCents=ce_cur,
        conservationCarryforwardInCents=ce_cf,
        conservationPoolCents=ce_pool,
        additionalCash60Cents=vol_cents,
        additionalNonCash30Cents=cga_30 + art_30,
        additionalNonCash50Cents=cga_50 + art_50 + life_50,
    )
    vol_raw = miles * 14
    vol_bound = (
        vol_cents == vol_raw
        if mode == "cents"
        else And(vol_cents % 100 == 0, vol_cents - vol_raw <= 50, vol_cents - vol_raw > -50)
    )
    sb_tol = 1 if mode == "cents" else 101
    sb_prop = And(
        2 * (fmv_l * sale_basis - bas_l * capped_pv) <= sb_tol * fmv_l,
        2 * (fmv_l * sale_basis - bas_l * capped_pv) > -sb_tol * fmv_l,
    )
    if mode == "wholeDollar":
        sb_prop = And(sb_prop, sale_basis % 100 == 0)
    ce_fmv_l, ce_carry_l = _line_nonneg(ce_fmv, mode), _line_nonneg(ce_carry, mode)
    law = And(
        vol_cents >= 0,
        vol_bound,
        bargain_gain >= 0,
        bargain_gain <= capped_pv,
        Implies(fmv_l == 0, And(sale_basis == 0, bargain_gain == 0)),
        Implies(fmv_l > 0, And(sale_basis >= 0, sale_basis <= bas_l, sb_prop)),
        Implies(capped_pv >= sale_basis, bargain_gain + sale_basis == capped_pv),
        Implies(capped_pv < sale_basis, bargain_gain == 0),
        cga_30 >= 0,
        cga_50 >= 0,
        Or(cga_30 == 0, cga_50 == 0),
        Implies(cga_lt, And(cga_50 == 0, cga_30 + capped_pv == fmv_l)),
        Implies(Not(cga_lt), And(cga_30 == 0, cga_50 <= bas_l, cga_50 + capped_pv <= fmv_l, cga_50 + sale_basis <= bas_l)),
        art_30 >= 0,
        art_50 >= 0,
        Or(art_30 == 0, art_50 == 0),
        Implies(art_rel_lt, And(art_50 == 0, art_30 == af_l)),
        Implies(Not(art_rel_lt), And(art_30 == 0, art_50 <= af_l, art_50 <= ab_l, Or(art_50 == af_l, art_50 == ab_l))),
        life_50 >= 0,
        life_50 <= lf_l,
        life_50 <= lb_l,
        Implies(Not(life_owner), life_50 == 0),
        Implies(life_owner, Or(life_50 == lf_l, life_50 == lb_l)),
        ce_pool >= ce_fmv_l,
        ce_pool >= ce_carry_l,
        ce_pool - ce_fmv_l == ce_carry_l,
    )
    return fields, law


# 2. src/tax/capital-loss-special.ts
def _capital_loss_special_model(st_basis, lt_basis, bd_basis, mode: str, mutant: str | None = None):
    st_l = _line_nonneg(st_basis, mode)
    lt_l = _line_nonneg(lt_basis, mode)
    bd_l = _line_nonneg(bd_basis, mode)
    if mutant == "bad_debt_as_long_term":
        tot_st = st_l
        tot_lt = lt_l + bd_l
    else:
        tot_st = st_l + bd_l
        tot_lt = lt_l
    sd_st = tot_st if mutant == "positive_schedule_d_sign" else -tot_st
    sd_lt = -tot_lt
    fields = dict(
        worthlessShortTermLossCents=st_l,
        worthlessLongTermLossCents=lt_l,
        badDebtShortTermLossCents=bd_l,
        scheduleDShortTermLossCents=sd_st,
        scheduleDLongTermLossCents=sd_lt,
    )
    law = And(
        sd_st <= 0,
        sd_lt <= 0,
        -(sd_st + sd_lt) == st_l + lt_l + bd_l,
        -sd_lt <= lt_l,
        -sd_st >= st_l,
        -sd_st >= bd_l,
        Implies(lt_basis == 0, sd_lt == 0),
        Implies(And(st_basis == 0, bd_basis == 0), sd_st == 0),
    )
    return fields, law


# 3. src/tax/section-1045.ts
def _section_1045_model(proceeds, basis, repl_cost, is_qsbs, held_6mo, delta_days, mutant: str | None = None):
    realized_gain = proceeds - basis
    in_60d = BoolVal(True) if mutant == "ignore_60day_window" else And(delta_days >= 0, delta_days <= 60)
    qsbs_ok = BoolVal(True) if mutant == "ignore_qsbs_gate" else is_qsbs
    qualified = And(qsbs_ok, realized_gain > 0, held_6mo, in_60d)
    recog = If(qualified, _min2(realized_gain, _max0(proceeds - repl_cost)), _max0(realized_gain))
    deferred = If(qualified, _max0(realized_gain - recog), IntVal(0))
    repl_basis = repl_cost if mutant == "drop_basis_reduction" else _max0(repl_cost - deferred)
    fields = dict(
        realizedGainCents=realized_gain,
        deferredGainCents=deferred,
        recognizedGainCents=recog,
        replacementAdjustedBasisCents=repl_basis,
    )
    true_qual = And(is_qsbs, realized_gain > 0, held_6mo, delta_days >= 0, delta_days <= 60)
    law = And(
        Implies(Not(true_qual), deferred == 0),
        Implies(realized_gain > 0, recog + deferred == realized_gain),
        repl_basis == _max0(repl_cost - deferred),
        deferred >= 0,
        recog >= 0,
    )
    return fields, law


# 4. src/tax/section-83i.ts
def _section_83i_model(box12_gg, box12_hh, has_83i_fact, sf_83i, sf_rsu, mutant: str | None = None, *, elec_delta=IntVal(15), has_elec=BoolVal(False)):
    warn_hh = IntVal(0) if mutant == "suppress_hh_warning" else If(box12_hh > 0, IntVal(1), IntVal(0))
    warn_gg = (
        If(box12_gg > 0, IntVal(1), IntVal(0))
        if mutant == "emit_gg_despite_83i_fact"
        else If(And(box12_gg > 0, Not(has_83i_fact)), IntVal(1), IntVal(0))
    )
    warn_sf = If(sf_83i > 0, IntVal(1), IntVal(0)) + If(sf_rsu > 0, IntVal(1), IntVal(0))
    warn_win = (
        IntVal(0)
        if mutant == "allow_late_83i_election"
        else If(And(has_83i_fact, has_elec, Or(elec_delta < 0, elec_delta > 30)), IntVal(1), IntVal(0))
    )
    fields = dict(
        hhWarningCount=warn_hh,
        ggWarningCount=warn_gg,
        shortfallWarningCount=warn_sf,
        electionWindowWarningCount=warn_win,
    )
    law = And(
        warn_hh >= 0,
        warn_hh <= 1,
        warn_gg >= 0,
        warn_gg <= 1,
        warn_sf >= 0,
        warn_sf <= 2,
        warn_win >= 0,
        warn_win <= 1,
        Implies(box12_hh > 0, warn_hh >= 1),
        Implies(box12_hh == 0, warn_hh == 0),
        Implies(Or(box12_gg == 0, has_83i_fact), warn_gg == 0),
        Implies(And(box12_gg > 0, Not(has_83i_fact)), warn_gg >= 1),
        Implies(And(sf_83i == 0, sf_rsu == 0), warn_sf == 0),
        Implies(Or(sf_83i > 0, sf_rsu > 0), warn_sf >= 1),
        Implies(And(sf_83i > 0, sf_rsu > 0), warn_sf == 2),
        Implies(And(sf_83i > 0, sf_rsu == 0), warn_sf == 1),
        Implies(And(sf_83i == 0, sf_rsu > 0), warn_sf == 1),
        Implies(And(has_83i_fact, has_elec, Or(elec_delta < 0, elec_delta > 30)), warn_win == 1),
        Implies(And(elec_delta >= 0, elec_delta <= 30), warn_win == 0),
    )
    return fields, law


# 5. src/tax/trader-mtm.ts
def _trader_mtm_model(mtm_proc, mtm_basis, adj_proc, adj_basis, mode: str, mutant: str | None = None):
    mp, mb = _line_nonneg(mtm_proc, mode), _line_nonneg(mtm_basis, mode)
    ap, ab = _line_nonneg(adj_proc, mode), _line_nonneg(adj_basis, mode)
    tot_p = mp + ap
    tot_b = mb + ab
    net_ord = (mp - mb) if mutant == "drop_explicit_adjustment" else (mp - mb) + (ap - ab)
    f4797 = _max0(net_ord) if mutant == "clamp_net_loss_at_zero" else net_ord
    fields = dict(
        totalProceedsCents=tot_p,
        totalCostBasisCents=tot_b,
        netOrdinaryGainLossCents=net_ord,
        form4797Part2Line10Cents=f4797,
    )
    law = And(
        tot_p >= mp,
        tot_p >= ap,
        tot_b >= mb,
        tot_b >= ab,
        net_ord + tot_b == tot_p,
        f4797 + tot_b == tot_p,
        Implies(tot_p < tot_b, f4797 < 0),
        Implies(tot_p > tot_b, f4797 > 0),
        Implies(tot_p == tot_b, f4797 == 0),
        Implies(And(mp == mb, ap != ab), net_ord != 0),
    )
    return fields, law


# 6. src/tax/irc-1341.ts
def _irc_1341_model(repaid, prior_red, base_tax, ded_tax, mode: str, mutant: str | None = None):
    r_l = _line_nonneg(repaid, mode)
    pr_l = _line_nonneg(prior_red, mode)
    eligible = (r_l >= 300_000) if mutant == "allow_at_or_below_3000" else (r_l > 300_000)
    ded_sav = If(eligible, _max0(base_tax - ded_tax), IntVal(0))
    choose_credit = BoolVal(False) if mutant == "always_pick_deduction" else And(eligible, pr_l >= ded_sav, pr_l > 0)
    choose_ded = And(eligible, Not(choose_credit))
    sched_a = If(choose_ded, r_l, IntVal(0))
    sched_3 = If(choose_credit, pr_l, IntVal(0))
    benefit = If(choose_credit, pr_l, If(choose_ded, ded_sav, IntVal(0)))
    fields = dict(
        deductionTaxSavingsCents=ded_sav,
        scheduleALine16DeductionCents=sched_a,
        schedule3Line13zCreditCents=sched_3,
        taxBenefitCents=benefit,
    )
    true_elig = r_l > 300_000
    true_sav = _max0(base_tax - ded_tax)
    law = And(
        Implies(Not(true_elig), And(sched_a == 0, sched_3 == 0, benefit == 0)),
        Implies(true_elig, benefit == If(pr_l >= true_sav, pr_l, true_sav)),
        Not(And(sched_a > 0, sched_3 > 0)),
    )
    return fields, law


# 7. src/tax/schedule-c-breaks.ts
def _schedule_c_breaks_model(miles, gross_meals, is_dot, startup_cost, placed_month, mode: str, mutant: str | None = None):
    # 2025 params: 70c/mi (700 tenths), meals 50% / DOT 80%, Sec 195 $5k cap / $50k phaseout / 180mo
    mileage_c = _round_nonneg(miles * 700, 10, mode)
    gm_l = _line_nonneg(gross_meals, mode)
    if mutant == "ignore_dot_80pct_meals":
        meals_c = _round_nonneg(gm_l, 2, mode)
    else:
        meals_c = If(is_dot, _round_nonneg(gm_l * 4, 5, mode), _round_nonneg(gm_l, 2, mode))

    sc_l = _line_nonneg(startup_cost, mode)
    po_red = _max0(sc_l - 5_000_000)
    imm = _min2(sc_l, IntVal(500_000)) if mutant == "drop_section195_phaseout" else _min2(sc_l, _max0(500_000 - po_red))
    amort_basis = _max0(sc_l - imm)
    months = 13 - placed_month
    cur_amort = If(amort_basis > 0, _min2(amort_basis, _round_nonneg(amort_basis * months, 180, mode)), IntVal(0))
    fields = dict(
        carAndTruckCents=mileage_c,
        deductibleMealsCents=meals_c,
        startupImmediateCents=imm,
        startupAmortizableBasisCents=amort_basis,
        startupCurrentYearAmortizationCents=cur_amort,
    )
    true_imm = _min2(sc_l, _max0(500_000 - po_red))
    law = And(
        imm == true_imm,
        imm + amort_basis == sc_l,
        cur_amort <= amort_basis,
        Implies(is_dot, meals_c == _round_nonneg(gm_l * 4, 5, mode)),
        Implies(Not(is_dot), meals_c == _round_nonneg(gm_l, 2, mode)),
    )
    return fields, law
