"""Full Z3 model, proofs, and certified Bun-sync cases for src/tax/form-1099q.ts."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not, Or

from common import ROUNDING_MODES, _line_nonneg, _max0, _min2, _round_nonneg, concrete_values, expect_counterexample, prove

FORM_1099Q_ROTH_LIFETIME_CAP_CENTS = 3_500_000
IRA_ANNUAL_LIMITS = {2022: 600_000, 2023: 650_000, 2024: 700_000, 2025: 700_000, 2026: 750_000}
IRA_CATCH_UP_LIMITS = {2022: 100_000, 2023: 100_000, 2024: 100_000, 2025: 100_000, 2026: 110_000}


def _eval_single_1099q(
    active,
    year,
    acct_type,
    gross_raw,
    earn_raw,
    basis_raw,
    qual_raw,
    cred_raw,
    req_raw,
    pen_raw,
    acct15,
    unseas_raw,
    rem_ann,
    rem_life,
    owner_ira,
    mode: str,
    mutant: str | None = None,
):
    gross = _line_nonneg(gross_raw, mode)
    earnings = _line_nonneg(earn_raw, mode)
    basis = _line_nonneg(basis_raw, mode)
    qual_net = _max0(_line_nonneg(qual_raw, mode) - _line_nonneg(cred_raw, mode))
    req = _line_nonneg(req_raw, mode)
    unseas = _line_nonneg(unseas_raw, mode)
    pen_exc = _line_nonneg(pen_raw, mode)

    is_529 = BoolVal(True) if mutant == "allow_coverdell_roth" else Or(acct_type == 0, acct_type == 1)
    yr_ok = BoolVal(True) if mutant == "ignore_year_gate" else (year >= 2024)
    seas_req = req if mutant == "ignore_seasoning" else If(acct15, _max0(req - unseas), IntVal(0))
    elig = If(And(active, yr_ok, is_529), _min2(seas_req, _min2(rem_ann, rem_life)), IntVal(0))
    next_ann = rem_ann if mutant == "drop_cap_tracking" else If(active, _max0(rem_ann - elig), rem_ann)
    next_life = rem_life if mutant == "drop_cap_tracking" else If(active, _max0(rem_life - elig), rem_life)
    excess = If(active, req - elig, IntVal(0))
    warn_cap = And(active, excess > 0, req > 0)
    warn_ira = And(warn_cap, owner_ira > 0)
    excluded = _min2(gross, qual_net + elig)
    taxable = If(
        Or(Not(active), gross <= 0, earnings <= 0),
        IntVal(0),
        _round_nonneg(earnings * (gross - excluded), gross, mode),
    )
    pen_base = _max0(taxable - pen_exc)
    add_tax = If(active, _round_nonneg(pen_base, 10, mode), IntVal(0))
    return (
        dict(
            gross=If(active, gross, IntVal(0)),
            earnings=If(active, earnings, IntVal(0)),
            basis=If(active, basis, IntVal(0)),
            qualNet=If(active, qual_net, IntVal(0)),
            elig=elig,
            excess=excess,
            taxable=taxable,
            penExc=If(active, pen_exc, IntVal(0)),
            addTax=add_tax,
            warnCap=warn_cap,
            warnIra=warn_ira,
        ),
        next_ann,
        next_life,
    )


def form_1099q_full_model(
    has_forms,
    n_forms,
    year,
    annual_limit_raw,
    catch_up_raw,
    is_joint,
    has_p_ira, p_trad, p_roth,
    has_s_ira, s_trad, s_roth,
    has_p_comp, p_comp_raw, p_age50,
    has_s_comp, s_comp_raw, s_age50,
    f1_sp, f1_acct, f1_gross, f1_earn, f1_basis, f1_qual, f1_cred, f1_req, f1_prior, f1_has_ira, f1_ira, f1_pen,
    f1_has_comp, f1_comp, f1_has_age, f1_age, f1_acct15, f1_unseas,
    f2_sp, f2_acct, f2_gross, f2_earn, f2_basis, f2_qual, f2_cred, f2_req, f2_prior, f2_has_ira, f2_ira, f2_pen,
    f2_has_comp, f2_comp, f2_has_age, f2_age, f2_acct15, f2_unseas,
    mode: str,
    mutant: str | None = None,
):
    present = And(has_forms, n_forms > 0)
    act1 = And(present, n_forms >= 1)
    act2 = And(present, n_forms >= 2)
    ann_lim = _line_nonneg(annual_limit_raw, mode)
    catch_up = _line_nonneg(catch_up_raw, mode)
    inf_p = If(has_p_ira, _line_nonneg(p_trad, mode) + _line_nonneg(p_roth, mode), IntVal(0))
    inf_s = If(has_s_ira, _line_nonneg(s_trad, mode) + _line_nonneg(s_roth, mode), IntVal(0))

    own1_sp = And(is_joint, f1_sp)
    own2_sp = And(is_joint, f2_sp)
    eff1_ira = If(f1_has_ira, _line_nonneg(f1_ira, mode), If(own1_sp, inf_s, inf_p))
    eff2_ira = If(f2_has_ira, _line_nonneg(f2_ira, mode), If(own2_sp, inf_s, inf_p))
    pr1, pr2 = _line_nonneg(f1_prior, mode), _line_nonneg(f2_prior, mode)
    fc1, fc2 = _line_nonneg(f1_comp, mode), _line_nonneg(f2_comp, mode)
    fa1, fa2 = f1_age >= 50, f2_age >= 50

    def _max_owner(for_spouse, v1, v2):
        c1 = And(act1, own1_sp if for_spouse else Not(own1_sp))
        m1 = If(c1, If(v1 > 0, v1, IntVal(0)), IntVal(0))
        c2 = And(act2, own2_sp if for_spouse else Not(own2_sp))
        return If(c2, If(v2 > m1, v2, m1), m1)

    def _resolve_comp(for_spouse, ctx_has, ctx_raw):
        c1 = And(act1, own1_sp if for_spouse else Not(own1_sp), f1_has_comp)
        c2 = And(act2, own2_sp if for_spouse else Not(own2_sp), f2_has_comp)
        has_exp = Or(c1, c2)
        exp_val = If(And(c1, c2), If(fc1 > fc2, fc1, fc2), If(c1, fc1, fc2))
        return Or(has_exp, ctx_has), If(has_exp, exp_val, _line_nonneg(ctx_raw, mode))

    def _resolve_age50(for_spouse, ctx_age50):
        c1 = And(act1, own1_sp if for_spouse else Not(own1_sp), f1_has_age)
        c2 = And(act2, own2_sp if for_spouse else Not(own2_sp), f2_has_age)
        return If(Or(c1, c2), Or(And(c1, fa1), And(c2, fa2)), ctx_age50)

    ben_ira_p, ben_ira_s = _max_owner(False, eff1_ira, eff2_ira), _max_owner(True, eff1_ira, eff2_ira)
    prior_p, prior_s = _max_owner(False, pr1, pr2), _max_owner(True, pr1, pr2)
    has_ec_p, ec_p = _resolve_comp(False, has_p_comp, p_comp_raw)
    has_ec_s, ec_s = _resolve_comp(True, has_s_comp, s_comp_raw)
    age50_p, age50_s = _resolve_age50(False, p_age50), _resolve_age50(True, s_age50)

    stat_p = ann_lim if mutant == "drop_catch_up" else If(age50_p, ann_lim + catch_up, ann_lim)
    stat_s = ann_lim if mutant == "drop_catch_up" else If(age50_s, ann_lim + catch_up, ann_lim)
    cap_p = stat_p if mutant == "drop_comp_cap" else If(has_ec_p, _min2(stat_p, ec_p), stat_p)
    cap_s = stat_s if mutant == "drop_comp_cap" else If(has_ec_s, _min2(stat_s, ec_s), stat_s)

    avail_p = cap_p if mutant == "drop_ira_offset" else _max0(cap_p - ben_ira_p)
    avail_s = cap_s if mutant == "drop_ira_offset" else _max0(cap_s - ben_ira_s)
    life_p = _max0(IntVal(FORM_1099Q_ROTH_LIFETIME_CAP_CENTS) - prior_p)
    life_s = _max0(IntVal(FORM_1099Q_ROTH_LIFETIME_CAP_CENTS) - prior_s)

    r1, n_ann1, n_life1 = _eval_single_1099q(
        act1, year, f1_acct, f1_gross, f1_earn, f1_basis, f1_qual, f1_cred, f1_req, f1_pen, f1_acct15, f1_unseas,
        If(own1_sp, avail_s, avail_p), If(own1_sp, life_s, life_p), If(own1_sp, ben_ira_s, ben_ira_p),
        mode, mutant=mutant,
    )
    ann_p_after1 = If(own1_sp, avail_p, n_ann1)
    ann_s_after1 = If(own1_sp, n_ann1, avail_s)
    life_p_after1 = If(own1_sp, life_p, n_life1)
    life_s_after1 = If(own1_sp, n_life1, life_s)

    r2, _, _ = _eval_single_1099q(
        act2, year, f2_acct, f2_gross, f2_earn, f2_basis, f2_qual, f2_cred, f2_req, f2_pen, f2_acct15, f2_unseas,
        If(own2_sp, ann_s_after1, ann_p_after1), If(own2_sp, life_s_after1, life_p_after1), If(own2_sp, ben_ira_s, ben_ira_p),
        mode, mutant=mutant,
    )

    fields = dict(
        present=present,
        formCount=If(present, n_forms, IntVal(0)),
        totalGrossDistributionCents=r1["gross"] + r2["gross"],
        totalTaxableEarningsCents=r1["taxable"] + r2["taxable"],
        totalAdditionalTaxCents=r1["addTax"] + r2["addTax"],
        f1Gross=r1["gross"],
        f1Earnings=r1["earnings"],
        f1Basis=r1["basis"],
        f1QualNet=r1["qualNet"],
        f1EligibleRoth=r1["elig"],
        f1ExcessRoth=r1["excess"],
        f1TaxableEarnings=r1["taxable"],
        f1PenaltyException=r1["penExc"],
        f1AdditionalTax=r1["addTax"],
        f2EligibleRoth=r2["elig"],
        f2ExcessRoth=r2["excess"],
        f2TaxableEarnings=r2["taxable"],
        f2AdditionalTax=r2["addTax"],
        warnCappedCount=If(r1["warnCap"], IntVal(1), IntVal(0)) + If(r2["warnCap"], IntVal(1), IntVal(0)),
        warnHasIraDetail=Or(r1["warnIra"], r2["warnIra"]),
    )

    same_owner = own1_sp == own2_sp
    p_stat = If(age50_p, ann_lim + catch_up, ann_lim)
    p_cap = If(has_ec_p, _min2(p_stat, ec_p), p_stat)
    p_ann_bound = _max0(p_cap - ben_ira_p)
    p_life_bound = _max0(IntVal(FORM_1099Q_ROTH_LIFETIME_CAP_CENTS) - prior_p)
    law = And(
        Implies(Not(present), And(fields["totalTaxableEarningsCents"] == 0, fields["warnCappedCount"] == 0)),
        Implies(year < 2024, And(r1["elig"] == 0, r2["elig"] == 0)),
        Implies(f1_acct == 2, r1["elig"] == 0),
        Implies(f2_acct == 2, r2["elig"] == 0),
        Implies(Not(f1_acct15), r1["elig"] == 0),
        Implies(Not(f2_acct15), r2["elig"] == 0),
        r1["elig"] >= 0,
        r2["elig"] >= 0,
        Implies(act1, r1["elig"] + r1["excess"] == _line_nonneg(f1_req, mode)),
        Implies(act2, r2["elig"] + r2["excess"] == _line_nonneg(f2_req, mode)),
        Implies(And(act1, Not(own1_sp)), And(r1["elig"] <= p_ann_bound, r1["elig"] <= p_life_bound)),
        Implies(And(act1, act2, same_owner, Not(own1_sp)), And(r1["elig"] + r2["elig"] <= p_ann_bound, r1["elig"] + r2["elig"] <= p_life_bound)),
        Implies(And(act1, Not(own1_sp), age50_p, Not(has_ec_p), ben_ira_p == 0, prior_p == 0, f1_acct15, f1_unseas == 0, year >= 2024, f1_acct != 2, _line_nonneg(f1_req, mode) >= ann_lim + catch_up), r1["elig"] == ann_lim + catch_up),
        r1["taxable"] <= _line_nonneg(f1_earn, mode),
        r2["taxable"] <= _line_nonneg(f2_earn, mode),
    )
    return fields, law


def prove_form_1099q_sync() -> None:
    year, n_forms, a1, a2 = Ints("q99_yr q99_nf q99_a1 q99_a2")
    iv = Ints(
        "q99_pt q99_pr q99_st q99_sr q99_pc q99_sc "
        "q99_g1 q99_e1 q99_b1 q99_q1 q99_c1 q99_r1 q99_p1 q99_i1 q99_x1 q99_fc1 q99_fa1 q99_u1 "
        "q99_g2 q99_e2 q99_b2 q99_q2 q99_c2 q99_r2 q99_p2 q99_i2 q99_x2 q99_fc2 q99_fa2 q99_u2"
    )
    bv = [Bool(f"q99_b{k}") for k in range(18)]
    dom = [
        Or(year == 2023, year == 2024, year == 2025, year == 2026),
        And(n_forms >= 0, n_forms <= 2),
        And(a1 >= 0, a1 <= 2), And(a2 >= 0, a2 <= 2),
        *[And(x >= 0, x <= 10_000_000) for x in iv],
    ]
    for mode in ROUNDING_MODES:
        args = (
            bv[0], n_forms, year, IntVal(700_000), IntVal(100_000), bv[1],
            bv[2], iv[0], iv[1], bv[3], iv[2], iv[3],
            bv[8], iv[4], bv[9], bv[10], iv[5], bv[11],
            bv[4], a1, iv[6], iv[7], iv[8], iv[9], iv[10], iv[11], iv[12], bv[5], iv[13], iv[14],
            bv[12], iv[15], bv[13], iv[16], bv[14], iv[17],
            bv[6], a2, iv[18], iv[19], iv[20], iv[21], iv[22], iv[23], iv[24], bv[7], iv[25], iv[26],
            bv[15], iv[27], bv[16], iv[28], bv[17], iv[29],
            mode,
        )
        _, law = form_1099q_full_model(*args)
        prove(f"form-1099q full {mode}", [*dom, Not(law)])
        for mut in ("ignore_year_gate", "allow_coverdell_roth", "drop_cap_tracking", "drop_ira_offset", "drop_catch_up", "drop_comp_cap", "ignore_seasoning"):
            _, bad = form_1099q_full_model(*args, mutant=mut)
            expect_counterexample(f"form-1099q full {mode} {mut}", [*dom, Not(bad)])


def _f(
    acct="529", gross=1_000_000, earn=400_000, basis=600_000, qual=0, cred=0, req=0, prior=0,
    pen=0, owner="primary", exp_ira=None, comp=None, age=None, acct15=None, unseas=None,
):
    row = {
        "accountType": acct, "owner": owner, "box1GrossDistributionCents": gross,
        "box2EarningsCents": earn, "box3BasisCents": basis,
        "qualifiedEducationExpensesCents": qual, "educationCreditClaimedExpensesCents": cred,
        "rothRolloverCents": req, "priorRothRolloverCents": prior, "penaltyExceptionAmountCents": pen,
    }
    if exp_ira is not None:
        row["beneficiaryIraContributionsCents"] = exp_ira
    if comp is not None:
        row["beneficiaryTaxableCompensationCents"] = comp
    if age is not None:
        row["beneficiaryAge"] = age
    if acct15 is not None:
        row["accountMaintainedAtLeast15Years"] = acct15
    if unseas is not None:
        row["unseasonedRolloverCents"] = unseas
    return row


def form_1099q_sync_cases() -> list[dict]:
    base = [
        {"year": 2025, "status": "single", "forms": None},
        {"year": 2025, "status": "single", "forms": []},
        {"year": 2023, "status": "single", "forms": [_f(req=300_000)]},
        {"year": 2024, "status": "single", "forms": [_f(req=700_000)]},
        {"year": 2026, "status": "single", "forms": [_f(req=750_000)]},
        {"year": 2025, "status": "single", "forms": [_f(acct="rothRolled529", req=500_000)]},
        {"year": 2025, "status": "single", "forms": [_f(acct="coverdell", req=500_000)]},
        {"year": 2025, "status": "single", "forms": [_f(gross=0, earn=100_000, basis=0)]},
        {"year": 2025, "status": "single", "forms": [_f(gross=1, earn=1, basis=0, qual=0)]},
        {"year": 2025, "status": "single", "forms": [_f(gross=1_000_000, earn=0, basis=1_000_000)]},
        {"year": 2025, "status": "single", "forms": [_f(gross=1_000_000, earn=1, basis=999_999)]},
        {"year": 2025, "status": "single", "forms": [_f(gross=1_000_000, earn=400_000, qual=200_000, cred=500_000)]},
        {"year": 2025, "status": "single", "forms": [_f(gross=1_000_000, earn=400_000, qual=600_050, cred=100_050, pen=50_050)]},
        {"year": 2025, "status": "single", "forms": [_f(gross=1_000_000, earn=400_000, qual=900_000, req=400_000)]},
        {"year": 2025, "status": "single", "forms": [_f(gross=1_000_000, earn=400_000, pen=500_000)]},
        {"year": 2025, "status": "single", "forms": [_f(gross=1_000_000, earn=400_000, pen=399_990)]},
        {"year": 2025, "status": "single", "forms": [_f(req=100_000, prior=3_500_000)]},
        {"year": 2025, "status": "single", "forms": [_f(req=100_000, prior=3_499_999)]},
        {"year": 2025, "status": "single", "forms": [_f(req=100_000, prior=3_499_900)]},
        {"year": 2025, "status": "single", "forms": [_f(req=1, prior=3_500_000)]},
        {"year": 2025, "status": "single", "forms": [_f(req=700_001)]},
        {"year": 2025, "status": "single", "forms": [_f(req=700_000, exp_ira=1)]},
        {"year": 2025, "status": "single", "forms": [_f(req=700_000, exp_ira=200_000)]},
        {"year": 2025, "status": "single", "forms": [_f(req=700_000, exp_ira=900_000)]},
        {"year": 2025, "status": "single", "forms": [_f(req=700_000, exp_ira=0)], "ira": {"primary": {"trad": 300_000, "roth": 200_000}}},
        {"year": 2025, "status": "single", "forms": [_f(req=700_000)], "ira": {"primary": {"trad": 150_050, "roth": 250_050}}},
        {"year": 2025, "status": "single", "forms": [_f(req=700_000)], "ira": {"spouse": {"trad": 400_000, "roth": 0}}},
        {"year": 2025, "status": "single", "forms": [_f(owner="primary", req=500_000), _f(owner="spouse", req=500_000)]},
        {"year": 2025, "status": "mfj", "forms": [_f(owner="primary", req=500_000), _f(owner="spouse", req=500_000)]},
        {
            "year": 2025, "status": "mfj",
            "forms": [_f(owner="primary", req=700_000), _f(owner="spouse", req=700_000, prior=3_200_000)],
            "ira": {"primary": {"trad": 100_000, "roth": 100_000}, "spouse": {"trad": 50_000, "roth": 150_000}},
        },
        {"year": 2025, "status": "single", "forms": [_f(req=400_000, exp_ira=100_000, prior=3_000_000), _f(req=400_000, exp_ira=200_000, prior=3_100_000)]},
        {"year": 2025, "status": "single", "forms": [_f(req=500_000, prior=3_200_000), _f(req=500_000, prior=3_100_000)]},
        {"year": 2025, "status": "single", "forms": [_f(req=800_000, exp_ira=0)]},
        {"year": 2025, "status": "single", "forms": [_f(req=800_000, exp_ira=100_000)]},
        {"year": 2025, "status": "mfj", "forms": [_f(owner="primary", req=500_000)], "ira": {"primary": {"trad": 500_000, "roth": 0}, "spouse": {"trad": 0, "roth": 0}}},
        {"year": 2025, "status": "single", "forms": [_f(req=700_000), _f(req=100_000)]},
        # Compensation, age 50+ catch-up, and 15-year / 5-year seasoning cases
        {"year": 2025, "status": "single", "forms": [_f(req=700_000)], "ctx": {"primary": {"comp": 0, "age50": False}}},
        {"year": 2025, "status": "single", "forms": [_f(req=700_000, exp_ira=100_000)], "ctx": {"primary": {"comp": 400_000, "age50": False}}},
        {"year": 2025, "status": "single", "forms": [_f(req=800_000)], "ctx": {"primary": {"comp": 5_000_000, "age50": True}}},
        {"year": 2026, "status": "single", "forms": [_f(req=860_000)], "ctx": {"primary": {"comp": 5_000_000, "age50": True}}},
        {"year": 2025, "status": "single", "forms": [_f(req=800_000, comp=0, age=22)], "ctx": {"primary": {"comp": 5_000_000, "age50": True}}},
        {"year": 2025, "status": "single", "forms": [_f(req=500_000, acct15=False)], "ctx": {"primary": {"comp": 5_000_000, "age50": False}}},
        {"year": 2025, "status": "single", "forms": [_f(req=600_000, unseas=200_000)], "ctx": {"primary": {"comp": 5_000_000, "age50": False}}},
    ]
    return [{"mode": mode, **r} for mode in ROUNDING_MODES for r in base]


def form_1099q_sync_expected(case: dict) -> dict:
    forms = case.get("forms")
    flist = forms or []
    acct_map = {"529": 0, "rothRolled529": 1, "coverdell": 2}
    ira = case.get("ira") or {}
    p_ira, s_ira = ira.get("primary"), ira.get("spouse")
    ctx = case.get("ctx") or {}
    p_ctx, s_ctx = ctx.get("primary") or {}, ctx.get("spouse") or {}

    def _unpack(idx: int):
        if idx >= len(flist):
            return (
                BoolVal(False), IntVal(0), IntVal(0), IntVal(0), IntVal(0), IntVal(0), IntVal(0), IntVal(0), IntVal(0),
                BoolVal(False), IntVal(0), IntVal(0), BoolVal(False), IntVal(0), BoolVal(False), IntVal(0), BoolVal(True), IntVal(0),
            )
        row = flist[idx]
        return (
            BoolVal(row.get("owner") == "spouse"),
            IntVal(acct_map[row["accountType"]]),
            IntVal(row["box1GrossDistributionCents"]),
            IntVal(row["box2EarningsCents"]),
            IntVal(row["box3BasisCents"]),
            IntVal(row["qualifiedEducationExpensesCents"]),
            IntVal(row["educationCreditClaimedExpensesCents"]),
            IntVal(row["rothRolloverCents"]),
            IntVal(row["priorRothRolloverCents"]),
            BoolVal("beneficiaryIraContributionsCents" in row),
            IntVal(row.get("beneficiaryIraContributionsCents", 0)),
            IntVal(row["penaltyExceptionAmountCents"]),
            BoolVal("beneficiaryTaxableCompensationCents" in row),
            IntVal(row.get("beneficiaryTaxableCompensationCents", 0)),
            BoolVal("beneficiaryAge" in row),
            IntVal(row.get("beneficiaryAge", 0)),
            BoolVal(row.get("accountMaintainedAtLeast15Years", True)),
            IntVal(row.get("unseasonedRolloverCents", 0)),
        )

    fields, _ = form_1099q_full_model(
        BoolVal(forms is not None),
        IntVal(len(flist)),
        IntVal(case["year"]),
        IntVal(IRA_ANNUAL_LIMITS[case["year"]]),
        IntVal(IRA_CATCH_UP_LIMITS[case["year"]]),
        BoolVal(case["status"] == "mfj"),
        BoolVal(p_ira is not None), IntVal((p_ira or {}).get("trad", 0)), IntVal((p_ira or {}).get("roth", 0)),
        BoolVal(s_ira is not None), IntVal((s_ira or {}).get("trad", 0)), IntVal((s_ira or {}).get("roth", 0)),
        BoolVal("comp" in p_ctx), IntVal(p_ctx.get("comp", 0)), BoolVal(bool(p_ctx.get("age50", False))),
        BoolVal("comp" in s_ctx), IntVal(s_ctx.get("comp", 0)), BoolVal(bool(s_ctx.get("age50", False))),
        *_unpack(0),
        *_unpack(1),
        case["mode"],
    )
    v = concrete_values(fields)
    v["present"] = bool(v["present"])
    v["warnHasIraDetail"] = bool(v["warnHasIraDetail"])
    return v
