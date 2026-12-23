"""Multi-lot QSBS (IRC section 1202) Z3 model with OBBBA date-key boundaries."""

from __future__ import annotations

from z3 import And, If, Implies, IntVal, Or

from common import _max0 as pos, _min2 as low, _round_nonneg as rate


def _pct(amount, pct_val, mode):
    return If(amount > 0, rate(amount * pct_val, 100, mode), IntVal(0))


def _qsbs_lot(proc, basis, acq, sold, used_in, prior_excl, ten_x, pre_cap, post_cap, mode, drop_amt):
    is_post = acq > 2025_07_04
    post_pct = If(
        sold >= acq + 50_000,
        IntVal(100),
        If(sold >= acq + 40_000, IntVal(75), If(sold >= acq + 30_000, IntVal(50), IntVal(0))),
    )
    pre_pct = If(
        sold <= acq + 50_000,
        IntVal(0),
        If(acq > 2010_09_27, IntVal(100), If(acq >= 2009_02_18, IntVal(75), IntVal(50))),
    )
    pct = If(is_post, post_pct, pre_pct)
    gain = proc - basis
    dcap = If(is_post, post_cap, pre_cap)
    rem_d = pos(dcap - prior_excl - used_in)
    rem_b = pos(ten_x - used_in)
    rem_cap = If(rem_d >= rem_b, rem_d, rem_b)
    elig = If(And(gain > 0, pct > 0), low(gain, rem_cap), IntVal(0))
    excl = _pct(elig, pct, mode)
    tax28 = elig - excl
    reg = pos(gain) - elig
    amt = IntVal(0) if drop_amt else If(And(pct < 100, acq <= 2010_09_27, excl > 0), rate(excl * 7, 100, mode), IntVal(0))
    return dict(is_post=is_post, pct=pct, gain=gain, elig=elig, excl=excl, tax28=tax28, reg=reg, amt=amt, rem_cap=rem_cap)


def qsbs_exclusion(xs, mode, broken, p):
    p1, b1, acq1, sold1, p2, b2, acq2, sold2, prior_excl = xs
    qp = p["qsbs"]
    pre_cap = IntVal(qp["preObbbaDollarCapCents"])
    post_cap = IntVal(qp["postObbbaDollarCapCents"])
    ten_x = (pos(b1) + pos(b2)) * 10
    drop_amt = broken is True or broken == "amt"
    drop_used = broken == "multilot"
    l1 = _qsbs_lot(p1, b1, acq1, sold1, IntVal(0), prior_excl, ten_x, pre_cap, post_cap, mode, drop_amt)
    used1 = IntVal(0) if drop_used else l1["elig"]
    l2 = _qsbs_lot(p2, b2, acq2, sold2, used1, prior_excl, ten_x, pre_cap, post_cap, mode, drop_amt)
    fields = dict(
        lot1ExclusionPercent=l1["pct"],
        lot1EligibleGainCents=l1["elig"],
        lot1ExcludedGainCents=l1["excl"],
        lot1AmtPreferenceCents=l1["amt"],
        lot2ExclusionPercent=l2["pct"],
        lot2EligibleGainCents=l2["elig"],
        lot2ExcludedGainCents=l2["excl"],
        lot2AmtPreferenceCents=l2["amt"],
        totalEligibleGainCents=l1["elig"] + l2["elig"],
        totalExcludedGainCents=l1["excl"] + l2["excl"],
        total28RateGainCents=l1["tax28"] + l2["tax28"],
        totalAmtPreferenceCents=l1["amt"] + l2["amt"],
    )
    pref_slack = 50 if mode == "cents" else 5_000
    dcap_max = If(Or(l1["is_post"], l2["is_post"]), post_cap, pre_cap)
    rem_d_max = pos(dcap_max - prior_excl)
    issuer_cap = If(rem_d_max >= ten_x, rem_d_max, ten_x)
    laws = [l1["elig"] + l2["elig"] <= issuer_cap]
    for lot, acq, sold in ((l1, acq1, sold1), (l2, acq2, sold2)):
        laws.extend([
            lot["elig"] >= 0,
            lot["elig"] <= lot["rem_cap"],
            lot["elig"] <= pos(lot["gain"]),
            lot["elig"] + lot["reg"] == pos(lot["gain"]),
            lot["excl"] + lot["tax28"] == lot["elig"],
            Implies(And(acq <= 2025_07_04, sold <= acq + 50_000), And(lot["pct"] == 0, lot["elig"] == 0)),
            Implies(And(acq > 2025_07_04, sold < acq + 30_000), lot["pct"] == 0),
            Implies(And(acq > 2025_07_04, sold >= acq + 30_000, sold < acq + 40_000), lot["pct"] == 50),
            Implies(And(acq > 2025_07_04, sold >= acq + 40_000, sold < acq + 50_000), lot["pct"] == 75),
            Implies(And(acq > 2025_07_04, sold >= acq + 50_000), lot["pct"] == 100),
            Implies(
                And(lot["pct"] < 100, acq <= 2010_09_27, lot["excl"] > 0),
                And(100 * lot["amt"] >= 7 * lot["excl"] - pref_slack, 100 * lot["amt"] <= 7 * lot["excl"] + pref_slack),
            ),
            Implies(Or(lot["pct"] == 100, acq > 2010_09_27), lot["amt"] == 0),
        ])
    return fields, And(*laws)
