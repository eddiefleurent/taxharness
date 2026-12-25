"""Full Z3 model, proofs, and certified Bun-sync cases for src/tax/qcd.ts."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not, Or

from common import ROUNDING_MODES, _line_nonneg, _max0, _min2, concrete_values, expect_counterexample, prove

QCD_ANNUAL_CAPS = {2022: 10_000_000, 2023: 10_000_000, 2024: 10_500_000, 2025: 10_800_000, 2026: 11_100_000}
QCD_SPLIT_CAPS = {2022: 0, 2023: 5_000_000, 2024: 5_300_000, 2025: 5_400_000, 2026: 5_500_000}


def _resolve_age_z3(has_explicit_age, explicit_age_ok, has_return_age, return_age):
    return If(has_explicit_age, explicit_age_ok, And(has_return_age, return_age >= 71))


def _eval_spouse_qcd_z3(
    reg_dist,
    split_dist,
    split_elect,
    prior_split_used,
    age_ok,
    annual_cap,
    split_cap,
    taxable_ira,
    post70_ded,
    cur_ded,
    prior_red,
    mode: str,
    mutant: str | None = None,
):
    reg_l = _line_nonneg(reg_dist, mode)
    split_l = _line_nonneg(split_dist, mode)
    split_elig = (
        And(age_ok, split_elect, split_cap > 0)
        if mutant == "ignore_prior_split_used"
        else And(age_ok, split_elect, Not(prior_split_used), split_cap > 0)
    )
    split_allow = If(split_elig, _min2(split_l, split_cap), IntVal(0))
    split_dis = split_l - split_allow
    has_split = split_l > 0
    claimed = reg_l + split_allow

    active = And(age_ok, claimed > 0)
    capped = claimed if mutant == "drop_annual_cap" else _min2(claimed, annual_cap)
    dis_cap = If(active, _max0(claimed - capped), IntVal(0))
    tent = If(active, _min2(capped, _max0(taxable_ira)), IntVal(0))
    dis_tax = If(active, _max0(capped - tent), IntVal(0))
    pool = _max0(_line_nonneg(post70_ded, mode) + cur_ded - _line_nonneg(prior_red, mode))
    anti = IntVal(0) if mutant == "drop_anti_abuse" else If(active, _min2(tent, pool), IntVal(0))
    excl = If(active, tent - anti, IntVal(0))
    after = taxable_ira - excl
    dis_age = If(age_ok, IntVal(0), reg_l + split_l)

    return dict(
        claimedQcdCents=claimed,
        hasSplitFields=has_split,
        splitInterestClaimedCents=If(has_split, split_l, IntVal(0)),
        splitInterestAllowedCents=If(has_split, split_allow, IntVal(0)),
        splitInterestDisallowedCents=If(has_split, split_dis, IntVal(0)),
        age70HalfOrOlder=age_ok,
        tentativeQcdCents=tent,
        antiAbuseReductionCents=anti,
        excludedQcdCents=excl,
        taxableIraAfterQcdCents=after,
        disallowedIneligibleAgeCents=dis_age,
        disallowedOverCapCents=dis_cap,
        disallowedOverTaxableIraCents=dis_tax,
    )


def qcd_full_model(
    has_qcd,
    is_joint,
    annual_cap,
    split_cap,
    p_has_exp_age, p_exp_age, p_has_ret_age, p_ret_age,
    p_reg, p_split, p_split_el, p_prior_split, p_tax_ira, p_post70, p_cur_ded, p_prior_red,
    has_s_entry, s_has_exp_age, s_exp_age, s_has_ret_age, s_ret_age,
    s_reg, s_split, s_split_el, s_prior_split, s_tax_ira, s_post70, s_cur_ded, s_prior_red,
    has_sch_a, sch_a_has_cash, sch_a_cash, has_obbb, obbb_has_cash, obbb_cash, includes_qcd_false,
    mode: str,
    mutant: str | None = None,
):
    p_age = _resolve_age_z3(p_has_exp_age, p_exp_age, p_has_ret_age, p_ret_age)
    p = _eval_spouse_qcd_z3(
        p_reg, p_split, p_split_el, p_prior_split, p_age, annual_cap, split_cap,
        p_tax_ira, p_post70, p_cur_ded, p_prior_red, mode, mutant=mutant,
    )
    sp_active = And(has_qcd, is_joint, has_s_entry)
    s_age = _resolve_age_z3(s_has_exp_age, s_exp_age, s_has_ret_age, s_ret_age)
    s = _eval_spouse_qcd_z3(
        s_reg, s_split, s_split_el, s_prior_split, s_age, annual_cap, split_cap,
        s_tax_ira, s_post70, s_cur_ded, s_prior_red, mode, mutant=mutant,
    )

    claimed = If(has_qcd, p["claimedQcdCents"] + If(sp_active, s["claimedQcdCents"], IntVal(0)), IntVal(0))
    anti = If(has_qcd, p["antiAbuseReductionCents"] + If(sp_active, s["antiAbuseReductionCents"], IntVal(0)), IntVal(0))
    excl = If(has_qcd, p["excludedQcdCents"] + If(sp_active, s["excludedQcdCents"], IntVal(0)), IntVal(0))
    before_ira = If(has_qcd, p_tax_ira + s_tax_ira, IntVal(0))
    after_ira = If(has_qcd, before_ira - excl, IntVal(0))
    inel_age = If(has_qcd, p["disallowedIneligibleAgeCents"] + If(sp_active, s["disallowedIneligibleAgeCents"], IntVal(0)), IntVal(0))
    over_cap = If(has_qcd, p["disallowedOverCapCents"] + If(sp_active, s["disallowedOverCapCents"], IntVal(0)), IntVal(0))
    split_dis = If(has_qcd, p["splitInterestDisallowedCents"] + If(sp_active, s["splitInterestDisallowedCents"], IntVal(0)), IntVal(0))

    warn_sp_ignored = And(has_qcd, Not(is_joint), has_s_entry, Or(s_reg > 0, s_split > 0))
    warn_inel_age = And(has_qcd, inel_age > 0)
    warn_over_cap = And(has_qcd, over_cap > 0)
    warn_anti = And(has_qcd, anti > 0)
    warn_split_lim = And(has_qcd, split_dis > 0)

    # applyQcdScheduleAGuard
    raw_sa = If(And(has_sch_a, sch_a_has_cash), _line_nonneg(sch_a_cash, mode), IntVal(0))
    raw_ob = If(And(has_obbb, obbb_has_cash), _line_nonneg(obbb_cash, mode), IntVal(0))
    guard_active = And(has_qcd, excl > 0, Or(raw_sa > 0, raw_ob > 0))
    no_double = And(guard_active, includes_qcd_false)
    do_reduce = And(guard_active, Not(includes_qcd_false))
    out_sa_has = Or(And(has_sch_a, sch_a_has_cash), And(do_reduce, has_sch_a, raw_sa > 0))
    out_ob_has = Or(And(has_obbb, obbb_has_cash), And(do_reduce, has_obbb, raw_ob > 0))
    out_sa = If(
        And(has_sch_a, sch_a_has_cash),
        If(And(do_reduce, raw_sa > 0), raw_sa if mutant == "skip_guard_reduction" else _max0(raw_sa - excl), sch_a_cash),
        IntVal(0),
    )
    out_ob = If(
        And(has_obbb, obbb_has_cash),
        If(And(do_reduce, raw_ob > 0), raw_ob if mutant == "skip_guard_reduction" else _max0(raw_ob - excl), obbb_cash),
        IntVal(0),
    )

    fields = dict(
        present=has_qcd,
        claimedQcdCents=claimed,
        antiAbuseReductionCents=anti,
        excludedQcdCents=excl,
        taxableIraBeforeQcdCents=before_ira,
        taxableIraAfterQcdCents=after_ira,
        pAge70Half=And(has_qcd, p["age70HalfOrOlder"]),
        pHasSplit=And(has_qcd, p["hasSplitFields"]),
        pSplitAllowed=If(has_qcd, p["splitInterestAllowedCents"], IntVal(0)),
        pSplitDisallowed=If(has_qcd, p["splitInterestDisallowedCents"], IntVal(0)),
        pTentative=If(has_qcd, p["tentativeQcdCents"], IntVal(0)),
        pTaxableAfter=If(has_qcd, p["taxableIraAfterQcdCents"], IntVal(0)),
        pDisIneligibleAge=If(has_qcd, p["disallowedIneligibleAgeCents"], IntVal(0)),
        pDisOverCap=If(has_qcd, p["disallowedOverCapCents"], IntVal(0)),
        pDisOverTaxable=If(has_qcd, p["disallowedOverTaxableIraCents"], IntVal(0)),
        hasSpouseResult=sp_active,
        sExcluded=If(sp_active, s["excludedQcdCents"], IntVal(0)),
        sDisOverCap=If(sp_active, s["disallowedOverCapCents"], IntVal(0)),
        warnSpouseIgnored=warn_sp_ignored,
        warnIneligibleAge=warn_inel_age,
        warnOverCap=warn_over_cap,
        warnAntiAbuse=warn_anti,
        warnSplitLimited=warn_split_lim,
        guardSameRef=Not(do_reduce),
        guardSchAHasCash=out_sa_has,
        guardSchACash=out_sa,
        guardObbbHasCash=out_ob_has,
        guardObbbCash=out_ob,
        guardWarnNoDouble=no_double,
        guardWarnExcluded=do_reduce,
    )
    p_pool = _max0(_line_nonneg(p_post70, mode) + p_cur_ded - _line_nonneg(p_prior_red, mode))
    law = And(
        Implies(Not(has_qcd), And(excl == 0, Not(do_reduce), Not(no_double))),
        Implies(has_qcd, And(excl >= 0, excl <= annual_cap * If(sp_active, IntVal(2), IntVal(1)), after_ira + excl == before_ira)),
        Implies(And(has_qcd, p_prior_split), p["splitInterestAllowedCents"] == 0),
        Implies(And(has_qcd, Not(p_age)), p["excludedQcdCents"] == 0),
        Implies(And(has_qcd, p_age, p["claimedQcdCents"] > 0), p["excludedQcdCents"] <= _max0(_min2(p["claimedQcdCents"], annual_cap) - p_pool)),
        Implies(And(do_reduce, raw_sa > 0), out_sa == _max0(raw_sa - excl)),
        Implies(And(do_reduce, raw_ob > 0), out_ob == _max0(raw_ob - excl)),
        Implies(no_double, And(Implies(And(has_sch_a, sch_a_has_cash), out_sa == sch_a_cash), Implies(And(has_obbb, obbb_has_cash), out_ob == obbb_cash))),
    )
    return fields, law


def prove_qcd_sync() -> None:
    iv = Ints("qf_pa qf_pr qf_ps qf_pt qf_pp qf_pc qf_px qf_sa qf_sr qf_ss qf_st qf_sp qf_sc qf_sx qf_ch qf_ob")
    bv = [Bool(f"qf_b{k}") for k in range(15)]
    dom = [
        iv[0] >= 50, iv[0] <= 90, iv[7] >= 50, iv[7] <= 90,
        *[And(v >= 0, v <= 20_000_000) for i, v in enumerate(iv) if i not in (0, 7)],
    ]
    for mode in ROUNDING_MODES:
        args = (
            bv[0], bv[1], IntVal(10_800_000), IntVal(5_400_000),
            bv[2], bv[3], bv[4], iv[0],
            iv[1], iv[2], bv[5], bv[6], iv[3], iv[4], iv[5], iv[6],
            bv[7], bv[8], bv[9], bv[10], iv[7],
            iv[8], iv[9], bv[11], bv[12], iv[10], iv[11], iv[12], iv[13],
            bv[13], Bool("qf_sah"), iv[14], bv[14], Bool("qf_obh"), iv[15], Bool("qf_incf"), mode,
        )
        _, law = qcd_full_model(*args)
        prove(f"qcd full {mode}", [*dom, Not(law)])
        for mut in ("drop_annual_cap", "drop_anti_abuse", "ignore_prior_split_used", "skip_guard_reduction"):
            _, bad = qcd_full_model(*args, mutant=mut)
            expect_counterexample(f"qcd full {mode} {mut}", [*dom, Not(bad)])


def qcd_sync_cases() -> list[dict]:
    cases: list[dict] = []
    base = [
        # No qcd input
        {"year": 2025, "status": "single", "hasQcd": False},
        # Age resolution: explicit true/false, returnAge undefined/70/71
        {"year": 2025, "status": "single", "p": {"dist": 100_000, "age70": True}, "pAge": 65, "pTax": 500_000},
        {"year": 2025, "status": "single", "p": {"dist": 100_000, "age70": False}, "pAge": 75, "pTax": 500_000},
        {"year": 2025, "status": "single", "p": {"dist": 100_000}, "pTax": 500_000},
        {"year": 2025, "status": "single", "p": {"dist": 100_000}, "pAge": 70, "pTax": 500_000},
        {"year": 2025, "status": "single", "p": {"dist": 100_000}, "pAge": 71, "pTax": 500_000},
        # Zero & 1-cent boundaries + omitted primary dist + negative taxable IRA
        {"year": 2025, "status": "single", "p": {"age70": True}, "pTax": 500_000},
        {"year": 2025, "status": "single", "p": {"dist": 0, "age70": True}, "pTax": 500_000},
        {"year": 2025, "status": "single", "p": {"dist": 1, "age70": True}, "pTax": 500_000},
        {"year": 2025, "status": "single", "p": {"dist": 1, "age70": False}, "pTax": 500_000},
        {"year": 2025, "status": "single", "p": {"dist": 100_000, "age70": True}, "pTax": -50_000},
        {"year": 2025, "status": "single", "p": {"dist": 500_000, "age70": True}, "pTax": 300_000},
        # Annual cap boundaries (exact, +1, over)
        {"year": 2025, "status": "single", "p": {"dist": 10_800_000, "age70": True}, "pTax": 12_000_000},
        {"year": 2025, "status": "single", "p": {"dist": 10_800_001, "age70": True}, "pTax": 12_000_000},
        # Anti-abuse pool: post70 + curDed - priorRed (positive, clamped 0, exceeding tentative, 1-cent)
        {"year": 2025, "status": "single", "p": {"dist": 500_000, "age70": True, "post70": 100_050, "priorRed": 40_050}, "pCurDed": 20_000, "pTax": 600_000},
        {"year": 2025, "status": "single", "p": {"dist": 500_000, "age70": True, "post70": 100_000, "priorRed": 300_000}, "pCurDed": 50_000, "pTax": 600_000},
        {"year": 2025, "status": "single", "p": {"dist": 500_000, "age70": True, "post70": 700_000}, "pTax": 600_000},
        {"year": 2025, "status": "single", "p": {"dist": 500_000, "age70": True, "post70": 1}, "pTax": 600_000},
        # Split-interest: 2022 (cap=0), 2025 eligible (<cap, >cap), ineligible (age false, election false, priorUsed true, 1-cent)
        {"year": 2022, "status": "single", "p": {"dist": 100_000, "split": 50_000, "splitEl": True, "age70": True}, "pTax": 500_000},
        {"year": 2025, "status": "single", "p": {"dist": 100_000, "split": 1, "splitEl": True, "age70": True}, "pTax": 500_000},
        {"year": 2025, "status": "single", "p": {"dist": 100_000, "split": 5_400_001, "splitEl": True, "age70": True}, "pTax": 10_000_000},
        {"year": 2025, "status": "single", "p": {"dist": 100_000, "split": 50_000, "splitEl": False, "age70": True}, "pTax": 500_000},
        {"year": 2025, "status": "single", "p": {"dist": 100_000, "split": 50_000, "splitEl": True, "priorSplit": True, "age70": True}, "pTax": 500_000},
        {"year": 2025, "status": "single", "p": {"dist": 100_000, "split": 50_000, "splitEl": True, "age70": False}, "pTax": 500_000},
        # MFJ spouse + non-joint spouse warnings (dist=1, split=1, both=0)
        {"year": 2025, "status": "mfj", "p": {"dist": 500_000, "age70": True}, "s": {"dist": 11_000_000, "split": 100_000, "splitEl": False, "age70": True, "post70": 50_000}, "pTax": 1_000_000, "sTax": 12_000_000, "sCurDed": 10_000},
        {"year": 2025, "status": "mfj", "p": {"dist": 500_000, "age70": True}, "s": {"dist": 200_000, "age70": True}, "pTax": 1_000_000, "sTax": 1_000_000},
        {"year": 2025, "status": "mfj", "p": {"dist": 500_000, "age70": True}, "s": {"dist": 200_000}, "sAge": 70, "pTax": 1_000_000, "sTax": 1_000_000},
        {"year": 2025, "status": "single", "p": {"dist": 100_000, "age70": True}, "s": {"dist": 1, "age70": True}, "pTax": 500_000},
        {"year": 2025, "status": "single", "p": {"dist": 100_000, "age70": True}, "s": {"dist": 0, "split": 1, "age70": True}, "pTax": 500_000},
        {"year": 2025, "status": "single", "p": {"dist": 100_000, "age70": True}, "s": {"dist": 0, "split": 0, "age70": True}, "pTax": 500_000},
        {"year": 2025, "status": "single", "p": {"dist": 100_000, "age70": True}, "s": {"dist": 0, "age70": True}, "pTax": 500_000},
        # Schedule A / OBBB guard paths (including empty scheduleA/obbb objects with undefined cash field)
        {"year": 2025, "status": "single", "p": {"dist": 300_000, "age70": True}, "pTax": 500_000, "schA": None, "obbb": 500_000},
        {"year": 2025, "status": "single", "p": {"dist": 300_000, "age70": True}, "pTax": 500_000, "schA": 500_000, "obbb": None},
        {"year": 2025, "status": "single", "p": {"dist": 300_000, "age70": True}, "pTax": 500_000, "schA": 500_050, "obbb": 200_050},
        {"year": 2025, "status": "single", "p": {"dist": 300_000, "age70": True}, "pTax": 500_000, "schA": 100_000, "obbb": 500_000},
        {"year": 2025, "status": "single", "p": {"dist": 300_000, "age70": True}, "pTax": 500_000, "schA": 500_000, "obbb": 0},
        {"year": 2025, "status": "single", "p": {"dist": 300_000, "age70": True}, "pTax": 500_000, "schA": 0, "obbb": 1},
        {"year": 2025, "status": "single", "p": {"dist": 300_000, "age70": True}, "pTax": 500_000, "schA": 1},
        {"year": 2025, "status": "single", "p": {"dist": 300_000, "age70": True}, "pTax": 500_000, "obbb": 1},
        {"year": 2025, "status": "single", "p": {"dist": 300_000, "age70": True}, "pTax": 500_000, "schA": 0, "obbb": 0},
        {"year": 2025, "status": "single", "p": {"dist": 300_000, "age70": True}, "pTax": 500_000, "schA": 500_000, "includesQcd": False},
        {"year": 2025, "status": "single", "p": {"dist": 300_000, "age70": True}, "pTax": 500_000, "schA": 500_000, "includesQcd": True},
        {"year": 2025, "status": "single", "p": {"dist": 0, "age70": True}, "pTax": 500_000, "schA": 500_000},
        {"year": 2025, "status": "single", "p": {"dist": 1, "age70": True}, "pTax": 500_000, "schA": 500_000},
    ]
    for mode in ROUNDING_MODES:
        for r in base:
            cases.append({"mode": mode, **r})
    return cases


def qcd_sync_expected(case: dict) -> dict:
    year = case["year"]
    mode = case["mode"]
    has_qcd = case.get("hasQcd", True)
    is_joint = case["status"] == "mfj"
    p = case.get("p") or {}
    s = case.get("s")
    fields, _ = qcd_full_model(
        BoolVal(has_qcd), BoolVal(is_joint),
        IntVal(QCD_ANNUAL_CAPS[year]), IntVal(QCD_SPLIT_CAPS[year]),
        BoolVal("age70" in p), BoolVal(bool(p.get("age70", False))),
        BoolVal("pAge" in case), IntVal(case.get("pAge", 0)),
        IntVal(p.get("dist", 0)), IntVal(p.get("split", 0)), BoolVal(bool(p.get("splitEl", False))), BoolVal(bool(p.get("priorSplit", False))),
        IntVal(case.get("pTax", 0)), IntVal(p.get("post70", 0)), IntVal(case.get("pCurDed", 0)), IntVal(p.get("priorRed", 0)),
        BoolVal(s is not None), BoolVal(bool(s and "age70" in s)), BoolVal(bool((s or {}).get("age70", False))),
        BoolVal("sAge" in case), IntVal(case.get("sAge", 0)),
        IntVal((s or {}).get("dist", 0)), IntVal((s or {}).get("split", 0)), BoolVal(bool((s or {}).get("splitEl", False))), BoolVal(bool((s or {}).get("priorSplit", False))),
        IntVal(case.get("sTax", 0)), IntVal((s or {}).get("post70", 0)), IntVal(case.get("sCurDed", 0)), IntVal((s or {}).get("priorRed", 0)),
        BoolVal("schA" in case), BoolVal("schA" in case and case["schA"] is not None), IntVal(case.get("schA") or 0),
        BoolVal("obbb" in case), BoolVal("obbb" in case and case["obbb"] is not None), IntVal(case.get("obbb") or 0),
        BoolVal(case.get("includesQcd") is False),
        mode,
    )
    v = concrete_values(fields)
    for k in (
        "present", "pAge70Half", "pHasSplit", "hasSpouseResult",
        "warnSpouseIgnored", "warnIneligibleAge", "warnOverCap", "warnAntiAbuse", "warnSplitLimited",
        "guardSameRef", "guardSchAHasCash", "guardObbbHasCash", "guardWarnNoDouble", "guardWarnExcluded",
    ):
        v[k] = bool(v[k])
    return v
