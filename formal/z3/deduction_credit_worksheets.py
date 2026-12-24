"""Deduction and credit Z3 worksheet models: Form 5695, IRA deduction, QSBS, Home Sale, Form 8396, SE benefits."""

from __future__ import annotations

from z3 import And, If, Implies, IntVal, Or

from common import _line_nonneg as line, _max0 as pos, _min2 as low, _round_nonneg as rate
from qsbs_exclusion import qsbs_exclusion as qsbs_exclusion


def _pct(amount, pct_val, mode):
    return If(amount > 0, rate(amount * pct_val, 100, mode), IntVal(0))


def form_5695_part2(xs, mode, broken, p):
    d1, d2, d3, win, ins, hp, limit = (line(x, mode) for x in xs[:7])
    f = p["form5695"]
    active, pre_ira = f["partIIActive"], f.get("partIIRegime") == "pre_ira_2022"
    r = f["partIIRatePercent"]
    gen_cap, door1_cap = IntVal(f["generalAnnualCapCents"]), IntVal(f["exteriorDoorPerDoorCapCents"])
    doors_cap, win_cap = IntVal(f["exteriorDoorsMaxCapCents"]), IntVal(f["windowsAndSkylightsCapCents"])
    hp_cap = IntVal(f["heatPumpAndBiomassAnnualCapCents"])
    eff_active = active or (not active and bool(broken))
    if eff_active:
        ins_cr = low(_pct(ins, r, mode), gen_cap)
        door1_cr = low(_pct(d1, r, mode), door1_cap)
        doors_cr = low(door1_cr + _pct(d2 + d3, r, mode), doors_cap)
        win_cr = low(_pct(win, r, mode), win_cap)
        hp_cr = low(hp, hp_cap) if pre_ira else low(_pct(hp, r, mode), hp_cap)
        gen_uncapped = ins_cr + doors_cr + win_cr
        gen_capped = gen_uncapped if (active and bool(broken)) else low(gen_uncapped, gen_cap)
        hp_alloc = low(hp_cr, pos(gen_cap - gen_capped)) if pre_ira else hp_cr
    else:
        door1_cr = doors_cr = win_cr = gen_uncapped = gen_capped = hp_cr = hp_alloc = IntVal(0)
    tent = gen_capped + hp_alloc
    credit = low(tent, limit)
    fields = dict(
        mostExpensiveDoorCreditCents=door1_cr,
        exteriorDoorsCreditCents=doors_cr,
        windowsAndSkylightsCreditCents=win_cr,
        generalBucketUncappedCents=gen_uncapped,
        generalBucketCappedCents=gen_capped,
        heatPumpAndBiomassCreditCents=hp_alloc,
        tentativeCreditCents=tent,
        creditCents=credit,
    )
    law = And(
        door1_cr <= door1_cap,
        doors_cr <= doors_cap,
        win_cr <= win_cap,
        gen_capped <= gen_cap,
        hp_cr <= hp_cap,
        tent <= (gen_cap if pre_ira else gen_cap + hp_cap),
        credit >= 0,
        credit <= tent,
        credit <= limit,
        *([And(gen_capped == 0, hp_cr == 0, tent == 0, credit == 0)] if not active else []),
    )
    return fields, law


def form_5695_part1(xs, mode, broken, p):
    solar, batt, fc, prior, limit = (line(x, mode) for x in (xs[0], xs[1], xs[3], xs[5], xs[6]))
    batt_ok, half_kw = xs[2], xs[4]
    f = p["form5695"]
    active = f["partIPropertyActive"]
    batt_yr_ok = f["batteryStorageEligible"]
    r = f["partIRatePercent"]
    fc_unit = f["fuelCellCapPerHalfKwCents"]
    if active:
        batt_allow = batt_yr_ok or bool(broken)
        batt_cost = If(batt_ok == 1, batt, IntVal(0)) if batt_allow else IntVal(0)
        qual_cost = solar + batt_cost
        clean_cr = _pct(qual_cost, r, mode)
        fc_tent = _pct(fc, r, mode)
        fc_cap = If(fc > 0, half_kw * fc_unit, IntVal(0))
        fc_cr = fc_tent if (batt_yr_ok and bool(broken)) else low(fc_tent, fc_cap)
        prior_used = prior
    else:
        batt_cost = qual_cost = clean_cr = fc_cap = fc_cr = IntVal(0)
        prior_used = IntVal(0) if broken else prior
    avail = clean_cr + fc_cr + prior_used
    credit = low(avail, limit)
    carry_out = avail - credit
    fields = dict(
        qualifiedCleanEnergyCostCents=qual_cost,
        cleanEnergyCreditCents=clean_cr,
        fuelCellCapacityCapCents=fc_cap,
        fuelCellCreditCents=fc_cr,
        priorYearCarryforwardCents=prior_used,
        totalAvailableCents=avail,
        creditCents=credit,
        carryforwardToNextYearCents=carry_out,
    )
    law = And(
        credit >= 0,
        carry_out >= 0,
        credit <= limit,
        fc_cr <= fc_cap,
        credit + carry_out == clean_cr + fc_cr + prior,
        Or(credit == limit, carry_out == 0),
        Implies(batt_ok == 0, batt_cost == 0),
        *([And(clean_cr == 0, fc_cr == 0, avail == prior)] if not active else []),
        *([batt_cost == 0] if not batt_yr_ok else []),
    )
    return fields, law


def _ira_phaseout(stat, magi, start, end, drop_floor):
    rng = end - start
    rem = end - magi
    denom = rng * 1000
    units = (stat * rem + denom - 1) / denom
    rounded_up = units * 1000
    floored = rounded_up if drop_floor else If(rounded_up >= 20_000, rounded_up, IntVal(20_000))
    return If(magi <= start, stat, If(magi >= end, IntVal(0), low(stat, floored)))


def ira_deduction(xs, mode, broken, p):
    magi, p_wages, s_wages, p_trad, s_trad = (line(x, mode) for x in xs[:5])
    p_cov, s_cov, p_age50, lived_apart = xs[5], xs[6], xs[7], xs[8]
    ip = p["ira"]
    base_lim = IntVal(ip["contributionLimitCents"])
    catch_lim = IntVal(ip["catchUpLimitCents"])
    p_stat = If(p_age50 == 1, base_lim + catch_lim, base_lim)
    s_stat = base_lim
    allows_spousal = ip["allowsSpousalIra"]
    mfs_fallback = ip["mfsLivedApartUsesSingleRules"]
    drop_floor = broken is True or broken == "floor"
    break_mfs = broken == "mfs_phaseout"
    break_cap = broken == "cap"

    c_start, c_end = ip["coveredStartCents"], ip["coveredEndCents"]
    nc_start, nc_end = ip["nonCoveredStartCents"], ip["nonCoveredEndCents"]
    s_start, s_end = ip["singleCoveredStartCents"], ip["singleCoveredEndCents"]

    if mfs_fallback:
        mfs_applied = IntVal(0) if break_mfs else If(lived_apart == 1, IntVal(1), IntVal(0))
        mfs_lim = If(Or(p_cov == 1, s_cov == 1), _ira_phaseout(p_stat, magi, c_start, c_end, drop_floor), p_stat)
        single_lim = If(p_cov == 1, _ira_phaseout(p_stat, magi, s_start, s_end, drop_floor), p_stat)
        p_limit = mfs_lim if break_mfs else If(lived_apart == 1, single_lim, mfs_lim)
    else:
        mfs_applied = IntVal(0)
        nc_lim = _ira_phaseout(p_stat, magi, nc_start, nc_end, drop_floor) if nc_start is not None else p_stat
        p_limit = If(p_cov == 1, _ira_phaseout(p_stat, magi, c_start, c_end, drop_floor), If(s_cov == 1, nc_lim, p_stat))

    if allows_spousal:
        combined = p_wages + s_wages
        p_comp_cap = If(p_wages < s_wages, pos(combined - low(low(s_trad, s_stat), s_wages)), p_wages)
        s_comp_cap = If(s_wages < p_wages, pos(combined - low(low(p_trad, p_stat), p_wages)), s_wages)
        s_limit = If(
            s_cov == 1,
            _ira_phaseout(s_stat, magi, c_start, c_end, drop_floor),
            If(p_cov == 1, _ira_phaseout(s_stat, magi, nc_start, nc_end, drop_floor), s_stat),
        )
        s_cap = low(s_stat, s_comp_cap)
        s_elig = low(s_trad, s_cap)
        s_ded = low(s_elig, s_limit)
        s_nonded = s_elig - s_ded
        s_exc = pos(s_trad - s_cap)
    else:
        combined = p_wages
        p_comp_cap = p_wages
        s_comp_cap = s_limit = s_elig = s_ded = s_nonded = s_exc = IntVal(0)

    p_cap = p_comp_cap if break_cap else low(p_stat, p_comp_cap)
    p_elig = low(p_trad, p_cap)
    p_ded = low(p_elig, p_limit)
    p_nonded = p_elig - p_ded
    p_exc = pos(p_trad - p_cap)

    fields = dict(
        combinedCompensationCents=combined,
        primaryCompCapCents=p_comp_cap,
        spouseCompCapCents=s_comp_cap,
        primaryPhaseoutLimitCents=p_limit,
        spousePhaseoutLimitCents=s_limit,
        deductionCents=p_ded + s_ded,
        nondeductibleContributionCents=p_nonded + s_nonded,
        excessContributionCents=p_exc + s_exc,
        mfsLivedApartApplied=mfs_applied,
    )
    laws = [
        p_ded + p_nonded == p_elig,
        p_elig + p_exc == p_trad,
        p_elig <= p_stat,
        Implies(And(p_cov == 0, s_cov == 0), p_limit == p_stat),
    ]
    if mfs_fallback:
        laws.extend([
            Implies(lived_apart == 1, mfs_applied == 1),
            Implies(And(lived_apart == 1, p_cov == 0), p_limit == p_stat),
            Implies(
                And(lived_apart == 1, p_cov == 1, magi > s_start, magi < s_end),
                And(p_limit >= 20_000, p_limit <= p_stat, p_limit % 1000 == 0),
            ),
            Implies(
                And(lived_apart == 0, Or(p_cov == 1, s_cov == 1), magi > c_start, magi < c_end),
                And(p_limit >= 20_000, p_limit <= p_stat, p_limit % 1000 == 0),
            ),
            Implies(And(lived_apart == 0, Or(p_cov == 1, s_cov == 1), magi >= c_end), p_limit == 0),
        ])
    else:
        laws.append(
            Implies(
                And(p_cov == 1, magi > c_start, magi < c_end),
                And(p_limit >= 20_000, p_limit <= p_stat, p_limit % 1000 == 0),
            )
        )
        if nc_start is not None:
            laws.append(
                Implies(
                    And(p_cov == 0, s_cov == 1, magi > nc_start, magi < nc_end),
                    And(p_limit >= 20_000, p_limit <= p_stat, p_limit % 1000 == 0),
                )
            )
        else:
            laws.append(Implies(p_cov == 0, p_limit == p_stat))
    if allows_spousal:
        laws.extend([
            s_ded + s_nonded == s_elig,
            s_elig + s_exc == s_trad,
            Implies(And(p_cov == 0, s_cov == 0), s_limit == s_stat),
            Implies(And(p_wages == 0, s_wages >= base_lim + catch_lim + base_lim), p_comp_cap >= base_lim),
        ])
    else:
        laws.append(And(combined == p_wages, s_comp_cap == 0, s_ded == 0, s_nonded == 0, s_exc == 0))
    return fields, And(*laws)


def home_sale_exclusion(xs, mode, broken, p):
    sale_price, expenses, basis, sec1250 = (line(x, mode) for x in xs[:4])
    nonqual_days, qual_days, mode_flag = xs[4], xs[5], xs[6]
    hs = p["homeSale"]
    joint = p["includesSpouseWages"]
    max_cap = IntVal(hs["maxCents"])
    single_cap = IntVal(hs["singleCapCents"])
    joint_cap = IntVal(hs["jointCapCents"])
    surv_ok = hs["survivingSpouseEligible"]
    realized = sale_price - expenses - basis
    if joint:
        partial_one = rate(single_cap * low(qual_days, IntVal(730)), 730, mode)
        partial_cap = low(joint_cap, partial_one + partial_one)
        app_cap = If(realized <= 0, IntVal(0), If(mode_flag == 1, partial_cap, joint_cap))
    else:
        base_cap = If(mode_flag == 2, joint_cap, max_cap) if surv_ok else max_cap
        app_cap = If(realized <= 0, IntVal(0), If(mode_flag == 1, rate(base_cap * low(qual_days, IntVal(730)), 730, mode), base_cap))
    if broken == "cap":
        app_cap = IntVal(0)
    tax1250 = If(realized > 0, low(realized, sec1250), IntVal(0))
    before_nq = If(realized > 0, realized - tax1250, IntVal(0))
    nq_gain = If(And(realized > 0, nonqual_days > 0), rate(before_nq * low(nonqual_days, IntVal(1000)), 1000, mode), IntVal(0))
    excl_elig = If(realized > 0, before_nq - nq_gain, IntVal(0))
    excl = If(realized > 0, low(realized, app_cap) if broken is True else low(excl_elig, app_cap), IntVal(0))
    tax_total = If(realized > 0, before_nq - excl + tax1250, IntVal(0))
    fields = dict(
        realizedGainOrLossCents=realized,
        applicableCapCents=app_cap,
        taxableSection1250GainCents=tax1250,
        nonqualifiedUseGainCents=nq_gain,
        excludableEligibleGainCents=excl_elig,
        excludedGainCents=excl,
        taxableCapitalGainCents=tax_total,
    )
    cap_ceiling = joint_cap if (joint or surv_ok) else max_cap
    law = And(
        Implies(
            realized > 0,
            And(excl >= 0, excl <= excl_elig, excl <= app_cap, app_cap <= cap_ceiling, excl + tax_total == realized, tax_total >= tax1250 + nq_gain),
        ),
        Implies(realized <= 0, And(excl == 0, tax_total == 0, app_cap == 0)),
        Implies(And(realized > 0, mode_flag == 0), app_cap == max_cap),
        Implies(And(realized > 0, mode_flag == 2), app_cap == cap_ceiling),
        Implies(And(realized > 0, mode_flag == 1), app_cap <= max_cap),
        Implies(And(realized > 0, mode_flag == 1, qual_days == 730), app_cap == max_cap),
    )
    return fields, law


def form_8396(xs, mode, broken, p):
    interest, cf3, cf2, cf1, limit = (line(x, mode) for x in (xs[0], xs[3], xs[4], xs[5], xs[6]))
    rate_pct, share_pct = xs[1], xs[2]
    raw_cur = _pct(interest, rate_pct, mode)
    high_cap = rate(IntVal(p["form8396HighRateCapCents"]) * share_pct, 100, mode)
    cur = If(rate_pct > 20, low(raw_cur, high_cap), raw_cur)
    credit = low(cur + cf3 + cf2 + cf1, limit)
    if broken:
        u_3 = low(credit, cf3)
        r1 = credit - u_3
        expired = cf3 - u_3
        u_cur = low(r1, cur)
        r2 = r1 - u_cur
        out_cur = cur - u_cur
    else:
        u_cur = low(credit, cur)
        r1 = credit - u_cur
        out_cur = cur - u_cur
        u_3 = low(r1, cf3)
        r2 = r1 - u_3
        expired = cf3 - u_3
    u_2 = low(r2, cf2)
    out_2 = cf2 - u_2
    out_1 = cf1 - low(r2 - u_2, cf1)
    cf_out = out_2 + out_1 + out_cur
    fields = dict(
        highRateCapCents=high_cap,
        currentYearCreditCents=cur,
        creditCents=credit,
        expiredCarryforwardCents=expired,
        carryforwardOutFromTwoYearsAgoCents=out_2,
        carryforwardOutFromOneYearAgoCents=out_1,
        carryforwardOutFromCurrentYearCents=out_cur,
        carryforwardOutCents=cf_out,
    )
    law = And(
        credit >= 0,
        credit <= limit,
        expired >= 0,
        expired <= cf3,
        out_cur >= 0,
        out_cur <= cur,
        credit + expired + cf_out == cur + cf3 + cf2 + cf1,
        Implies(rate_pct > 20, cur <= high_cap),
        Implies(expired < cf3, out_cur == 0),
        Implies(out_2 < cf2, expired == 0),
    )
    return fields, law


def se_benefits(xs, mode, broken, p):
    profit, half_se, emp_req, er_req, w2_def, premiums = (line(x, mode) for x in xs[:6])
    months, plan_flag = xs[6], xs[7]
    sr = p["seRetirement"]
    lim_415c = IntVal(sr["section415cLimitCents"])
    lim_402g = IntVal(sr["electiveDeferral402gCents"])
    cu50 = IntVal(sr["catchUp50PlusCents"])
    cu60 = IntVal(sr["superCatchUp60To63Cents"] if sr["superCatchUp60To63Cents"] > 0 else sr["catchUp50PlusCents"])
    net_se = pos(profit - half_se)
    er_rate_cap = rate(net_se, 5, mode)
    sep_cap = er_rate_cap if broken == "cap" else low(er_rate_cap, lim_415c)
    sep_er = low(er_req, sep_cap)
    sep_exc = pos(er_req + emp_req - sep_er)

    catch_lim = If(plan_flag == 1, IntVal(0), If(plan_flag == 2, cu50, cu60))
    eff_w2 = IntVal(0) if (broken is True or broken == "w2") else w2_def
    rem_elective = pos(lim_402g + catch_lim - eff_w2)
    emp_allowed = low(emp_req, low(net_se, rem_elective))
    reg_emp = low(emp_allowed, pos(lim_402g - eff_w2))
    catch_used = emp_allowed - reg_emp
    rem_415c = pos(lim_415c - reg_emp)
    solo_er_cap = low(low(er_rate_cap, rem_415c), pos(net_se - emp_allowed))
    solo_er = low(er_req, solo_er_cap)
    solo_ded = emp_allowed + solo_er
    solo_exc = pos(emp_req + er_req - solo_ded)

    ret_emp = If(plan_flag == 0, IntVal(0), emp_allowed)
    ret_catch = If(plan_flag == 0, IntVal(0), catch_used)
    ret_er_cap = If(plan_flag == 0, sep_cap, solo_er_cap)
    ret_er = If(plan_flag == 0, sep_er, solo_er)
    ret_ded = If(plan_flag == 0, sep_er, solo_ded)
    ret_exc = If(plan_flag == 0, sep_exc, solo_exc)

    health_lim = pos(profit - half_se - ret_ded)
    elig_prem = If(months == 0, IntVal(0), If(months < 12, rate(premiums * months, 12, mode), premiums))
    health_ded = If(Or(months == 0, health_lim == 0), IntVal(0), low(elig_prem, health_lim))
    health_exc = premiums - health_ded

    fields = dict(
        netAdjustedSeEarningsCents=net_se,
        allowedEmployeeDeferralCents=ret_emp,
        catchUpDeferralCents=ret_catch,
        employerContributionCapCents=ret_er_cap,
        allowedEmployerContributionCents=ret_er,
        retirementDeductionCents=ret_ded,
        retirementExcessCents=ret_exc,
        healthEarnedIncomeLimitCents=health_lim,
        healthEligiblePremiumsCents=elig_prem,
        healthDeductionCents=health_ded,
        healthExcessPremiumsCents=health_exc,
    )
    law = And(
        ret_ded + ret_exc == emp_req + er_req,
        ret_ded <= net_se,
        Implies(plan_flag == 0, ret_er <= lim_415c),
        Implies(plan_flag >= 1, And(ret_emp <= pos(lim_402g + catch_lim - w2_def), reg_emp + ret_er <= lim_415c)),
        health_ded >= 0,
        health_ded <= health_lim,
        health_ded <= elig_prem,
        health_ded + health_exc == premiums,
        ret_ded + health_ded <= net_se,
    )
    return fields, law
