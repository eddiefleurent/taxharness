"""Supplemental income and credit Z3 worksheet models: 4137/8919, QCD, 8815, 1099-Q, 1116 vintages, 8958, Sched R, refund, adjustments."""

from __future__ import annotations

from z3 import And, If, Implies, IntVal, Or

from common import _line_nonneg as line, _max0 as pos, _min2 as low, _round_nonneg as rate
from form_8958_community import form_8958 as form_8958


def _ratio_phaseout_reduction(max_cents, magi, start, span, mode):
    excess = magi - start
    reduction = rate(max_cents * excess, span, mode)
    return If(
        Or(magi <= start, max_cents <= 0),
        max_cents,
        If(excess >= span, IntVal(0), If(reduction >= max_cents, IntVal(0), max_cents - reduction)),
    )


def form_4137_8919(xs, mode, broken, p):
    w2_ss, w2_box7, cash, reported, allocated, under20, wages8919 = (line(x, mode) for x in xs)
    base = IntVal(p["oasdiWageBaseCents"])
    w2_base = line(w2_ss + w2_box7, mode)
    line3 = pos(cash - reported)
    line4 = line(line3 + allocated, mode)
    line6 = pos(line4 - under20)
    rem4137 = pos(base - w2_base)
    ss_tips = low(line6, rem4137)
    ss_tax_4137 = rate(ss_tips * 62, 1000, mode)
    med_tax_4137 = rate(line6 * 145, 10000, mode)

    before8919 = w2_base if broken else line(w2_base + ss_tips, mode)
    rem8919 = pos(base - before8919)
    ss_wages = low(wages8919, rem8919)
    ss_tax_8919 = rate(ss_wages * 62, 1000, mode)
    med_tax_8919 = rate(wages8919 * 145, 10000, mode)
    fields = dict(
        form4137Line6Cents=line6,
        form4137Line9Cents=rem4137,
        form4137Line10Cents=ss_tips,
        form4137TotalTaxCents=ss_tax_4137 + med_tax_4137,
        form8919Line8Cents=before8919,
        form8919Line9Cents=rem8919,
        form8919Line10Cents=ss_wages,
        form8919TotalTaxCents=ss_tax_8919 + med_tax_8919,
    )
    law = And(
        ss_tips >= 0,
        ss_wages >= 0,
        ss_tips + ss_wages <= pos(base - w2_base),
        Implies(w2_base >= base, And(ss_tips == 0, ss_wages == 0)),
    )
    return fields, law


def qcd_exclusion(xs, mode, broken, p):
    claimed, taxable_ira, post70_ded, prior_red, cur_ded = (line(x, mode) for x in xs[:5])
    age_ok = xs[5]
    cap = IntVal(p["qcdAnnualCapCents"])
    eligible = And(age_ok == 1, claimed > 0)
    capped = claimed if broken == "cap" else low(claimed, cap)
    dis_cap = If(eligible, pos(claimed - capped), IntVal(0))
    tent = If(eligible, low(capped, taxable_ira), IntVal(0))
    dis_tax = If(eligible, capped - tent, IntVal(0))
    dis_age = If(age_ok == 0, claimed, IntVal(0))
    pool = pos(post70_ded + cur_ded - prior_red)
    anti = IntVal(0) if (broken is True or broken == "anti") else If(eligible, low(tent, pool), IntVal(0))
    excl = If(eligible, tent - anti, IntVal(0))
    after = taxable_ira - excl
    fields = dict(
        tentativeQcdCents=tent,
        antiAbuseReductionCents=anti,
        excludedQcdCents=excl,
        taxableIraAfterQcdCents=after,
        disallowedIneligibleAgeCents=dis_age,
        disallowedOverCapCents=dis_cap,
        disallowedOverTaxableIraCents=dis_tax,
    )
    law = And(
        excl >= 0,
        excl <= cap,
        excl <= taxable_ira,
        after == taxable_ira - excl,
        excl + anti + dis_age + dis_cap + dis_tax == claimed,
        Implies(age_ok == 0, And(excl == 0, dis_age == claimed)),
        Implies(eligible, excl + pos(post70_ded + cur_ded - prior_red) >= tent),
        Implies(eligible, excl <= pos(low(claimed, cap) - pos(post70_ded + cur_ded - prior_red))),
    )
    return fields, law


def form_8815_exclusion(xs, mode, broken, p):
    interest, expenses, benefits, magi, taxable_int = (line(x, mode) for x in xs[:5])
    age24 = xs[5]
    f88 = p["form8815"]
    elig_status = f88["eligible"]
    start = f88["startCents"]
    end = f88["endCents"]
    span = end - start
    proceeds = IntVal(1_000_000)
    int_red = low(interest, proceeds)
    net_exp = pos(expenses - benefits)
    raw_tent = If(
        Or(int_red <= 0, net_exp <= 0),
        IntVal(0),
        If(net_exp >= proceeds, int_red, rate(int_red * net_exp, 1_000_000, mode)),
    )
    if elig_status:
        tent = If(age24 == 1, raw_tent, IntVal(0))
        excl = tent if broken else If(age24 == 1, _ratio_phaseout_reduction(tent, magi, start, span, mode), IntVal(0))
    else:
        tent = If(age24 == 1, raw_tent, IntVal(0)) if broken else IntVal(0)
        excl = tent
    red = tent - excl
    applied = low(excl, taxable_int)
    fields = dict(
        interestRedeemedCents=int_red,
        netQualifiedExpensesCents=net_exp,
        magiCents=magi,
        tentativeExclusionCents=tent,
        phaseoutReductionCents=red,
        excludableInterestCents=excl,
        appliedExclusionCents=applied,
    )
    laws = [
        excl >= 0,
        excl <= tent,
        applied <= excl,
        applied <= taxable_int,
        excl + red == tent,
        Implies(age24 == 0, And(tent == 0, excl == 0, applied == 0)),
    ]
    if elig_status:
        laws.extend([
            Implies(magi >= end, excl == 0),
            Implies(And(age24 == 1, magi <= start), excl == tent),
        ])
    else:
        laws.append(And(tent == 0, excl == 0, applied == 0))
    return fields, And(*laws)


def form_1099q(xs, mode, broken, p):
    earn1, qual1, roll1, prior_roll, pen_ex1, earn2, qual2, roll2 = (line(x, mode) for x in xs[:8])
    acct1, acct2 = xs[8], xs[9]
    q = p["form1099q"]
    ann_cap = IntVal(q["rothAnnualCapCents"])
    life_cap = IntVal(q["rothLifetimeCapCents"])
    yr_ok = q["rothRolloverYearEligible"]
    gross1, gross2 = IntVal(2_000_000), IntVal(2_000_000)
    rem_life = pos(life_cap - prior_roll)

    eff_yr_ok = yr_ok or (not yr_ok and (broken is True or broken == "year_gate"))
    is529_1 = True if broken == "esa_gate" else Or(acct1 == 0, acct1 == 1)
    is529_2 = True if broken == "esa_gate" else Or(acct2 == 0, acct2 == 1)
    elig1 = (low(roll1, low(ann_cap, rem_life)) if is529_1 is True else If(is529_1, low(roll1, low(ann_cap, rem_life)), IntVal(0))) if eff_yr_ok else IntVal(0)
    drop_track = yr_ok and (broken is True or broken == "cap_tracking")
    rem_ann2 = ann_cap if drop_track else ann_cap - elig1
    rem_life2 = rem_life if drop_track else rem_life - elig1
    elig2 = (low(roll2, low(rem_ann2, rem_life2)) if is529_2 is True else If(is529_2, low(roll2, low(rem_ann2, rem_life2)), IntVal(0))) if eff_yr_ok else IntVal(0)

    exc1, exc2 = roll1 - elig1, roll2 - elig2
    excl1 = low(gross1, qual1 + elig1)
    excl2 = low(gross2, qual2 + elig2)
    tax1 = If(earn1 <= 0, IntVal(0), rate(earn1 * (gross1 - excl1), 2_000_000, mode))
    tax2 = If(earn2 <= 0, IntVal(0), rate(earn2 * (gross2 - excl2), 2_000_000, mode))
    add1 = rate(pos(tax1 - pen_ex1), 10, mode)
    add2 = rate(tax2, 10, mode)
    fields = dict(
        eligibleRoth1Cents=elig1,
        excessRoth1Cents=exc1,
        eligibleRoth2Cents=elig2,
        excessRoth2Cents=exc2,
        totalTaxableEarningsCents=tax1 + tax2,
        totalAdditionalTaxCents=add1 + add2,
    )
    law = And(
        elig1 >= 0,
        elig2 >= 0,
        elig1 + elig2 <= ann_cap,
        elig1 + elig2 <= pos(life_cap - prior_roll),
        elig1 + exc1 == roll1,
        elig2 + exc2 == roll2,
        tax1 <= earn1,
        tax2 <= earn2,
        Implies(acct1 == 2, elig1 == 0),
        Implies(acct2 == 2, elig2 == 0),
        *([And(elig1 == 0, elig2 == 0)] if not yr_ok else []),
    )
    return fields, law


def form_1116_vintages(xs, mode, broken, p):
    v_exp, v_old, v_new, paid, allowed = (line(x, mode) for x in xs)
    prior_cents = (v_exp + v_old + v_new) if broken else (v_old + v_new)
    expired_cents = IntVal(0) if broken else v_exp
    net = allowed - paid
    applied = pos(net)
    cur_excess = pos(-net)
    if broken:
        u_new = low(applied, v_new)
        u_old = low(applied - u_new, v_old)
    else:
        u_old = low(applied, v_old)
        u_new = low(applied - u_old, v_new)
    rem_old = v_old - u_old
    rem_new = v_new - u_new
    fields = dict(
        priorCents=prior_cents,
        expiredCents=expired_cents,
        appliedCarryforwardCents=applied,
        currentExcessCents=cur_excess,
        remOldCents=rem_old,
        remNewCents=rem_new,
    )
    law = And(
        expired_cents == v_exp,
        prior_cents == v_old + v_new,
        rem_old >= 0,
        rem_new >= 0,
        applied + rem_old + rem_new == v_old + v_new,
        Implies(u_new > 0, rem_old == 0),
        rem_old + rem_new + cur_excess == v_old + v_new + paid - allowed,
    )
    return fields, law


def schedule_r(xs, mode, broken, p):
    agi, nontax_ss, nontax_pen, limit = (line(x, mode) for x in xs[:4])
    both_qual, lived_apart = xs[4], xs[5]
    sr = p["scheduleR"]
    joint = p["includesSpouseWages"]
    req_apart = sr["requiresLivingApart"]
    init_one = IntVal(sr["initialCents"])
    init_both = IntVal(sr["bothInitialCents"])
    agi_lim = IntVal(sr["agiLimitCents"])
    elig = True if (not req_apart or broken == "mfs_apart") else (lived_apart == 1)
    initial_raw = If(both_qual == 1, init_both, init_one) if joint else init_one
    agi_excess = pos(agi - agi_lim)
    half_excess = rate(agi_excess, 2, mode)
    red_raw = (nontax_pen + half_excess) if (broken is True or broken == "ss") else (nontax_ss + nontax_pen + half_excess)
    base_raw = pos(initial_raw - red_raw)
    tent_raw = rate(base_raw * 15, 100, mode)
    cred_raw = low(tent_raw, limit)
    if elig is True:
        eligible_flag, initial, reduction, base, tent, credit = IntVal(1), initial_raw, red_raw, base_raw, tent_raw, cred_raw
    else:
        eligible_flag = If(elig, IntVal(1), IntVal(0))
        initial = If(elig, initial_raw, IntVal(0))
        reduction = If(elig, red_raw, IntVal(0))
        base = If(elig, base_raw, IntVal(0))
        tent = If(elig, tent_raw, IntVal(0))
        credit = If(elig, cred_raw, IntVal(0))
    fields = dict(
        eligible=eligible_flag,
        initialAmountCents=initial,
        reductionCents=reduction,
        creditBaseCents=base,
        tentativeCreditCents=tent,
        creditCents=credit,
    )
    law = And(
        base >= 0,
        base <= initial,
        Implies(eligible_flag == 1, base <= pos(initial - nontax_ss - nontax_pen)),
        Implies(nontax_ss + nontax_pen >= initial, credit == 0),
        credit >= 0,
        credit <= tent,
        credit <= limit,
        Implies(reduction >= initial, credit == 0),
        *([Implies(lived_apart == 0, And(eligible_flag == 0, credit == 0))] if req_apart else []),
    )
    return fields, law


def state_tax_refund(xs, mode, broken, p):
    box2, salt_paid, salt_cap_in, item_excess, itemized, use_default = xs
    default_cap = p["saltDefaultCapCents"]
    if default_cap is None:
        confirmed = Or(itemized == 0, use_default == 0)
        eff_cap = salt_cap_in
    else:
        confirmed = True
        eff_cap = If(use_default == 1, IntVal(default_cap), salt_cap_in)
    salt_excess = IntVal(0) if broken else pos(salt_paid - eff_cap)
    after_salt = pos(box2 - salt_excess)
    raw_taxable = If(Or(box2 <= 0, itemized == 0), IntVal(0), low(low(after_salt, item_excess), box2))
    taxable = raw_taxable if confirmed is True else If(confirmed, raw_taxable, IntVal(0))
    fields = dict(taxableRefundCents=taxable)
    law = And(
        taxable >= 0,
        taxable <= box2,
        taxable <= item_excess,
        Implies(Or(use_default == 0, IntVal(1 if default_cap is not None else 0) == 1), taxable <= pos(box2 - pos(salt_paid - eff_cap))),
        Implies(itemized == 0, taxable == 0),
        *([Implies(And(itemized == 1, use_default == 1), taxable == 0)] if default_cap is None else []),
    )
    return fields, law


def individual_adjustments(xs, mode, broken, p):
    p_ed, s_ed, sl_int, magi = (line(x, mode) for x in xs[:4])
    p_elig, s_elig, disq = xs[4], xs[5], xs[6]
    ed_cap = IntVal(p["educatorExpenseCapCents"])
    joint = p["includesSpouseWages"]
    sl = p["studentLoan"]
    sl_max = IntVal(sl["interestMaxCents"])
    sl_ok = sl["eligible"]
    sl_start, sl_end = sl["startCents"], sl["endCents"]
    sl_span = sl_end - sl_start

    p_ded = If(p_elig == 1, p_ed if (broken is True or broken == "cap") else low(p_ed, ed_cap), IntVal(0))
    s_ded = If(s_elig == 1, low(s_ed, ed_cap), IntVal(0)) if joint else IntVal(0)
    ed_total = p_ded + s_ded
    sl_capped = low(sl_int, sl_max)
    if sl_ok:
        sl_ded = If(disq == 1, IntVal(0), _ratio_phaseout_reduction(sl_capped, magi, sl_start, sl_span, mode))
        sl_red = If(disq == 1, IntVal(0), sl_capped - sl_ded)
    else:
        sl_ded = If(disq == 1, IntVal(0), sl_capped) if broken == "mfs_sl" else IntVal(0)
        sl_red = IntVal(0)
    fields = dict(
        primaryEducatorCents=p_ded,
        spouseEducatorCents=s_ded,
        educatorDeductionCents=ed_total,
        studentLoanReductionCents=sl_red,
        studentLoanDeductionCents=sl_ded,
    )
    laws = [
        p_ded >= 0,
        p_ded <= ed_cap,
        s_ded >= 0,
        s_ded <= (ed_cap if joint else IntVal(0)),
        ed_total == p_ded + s_ded,
        sl_ded >= 0,
        sl_ded <= sl_max,
        sl_ded <= sl_int,
        Implies(disq == 1, sl_ded == 0),
    ]
    if sl_ok:
        laws.extend([
            Implies(magi >= sl_end, sl_ded == 0),
            Implies(And(disq == 0, magi <= sl_start), sl_ded == sl_capped),
        ])
    else:
        laws.append(sl_ded == 0)
    return fields, And(*laws)
