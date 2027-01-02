"""Z3 proofs and concrete evaluator for Schedule 1-A OBBB deductions."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not, Or

from common import CheckError, ROUNDING_MODES, _line_nonneg, _max0, _min2, _round_nonneg, concrete_values

def obbb_cfg(year: int, status: str) -> dict | None:
    if year <= 2024:
        return None
    charity = 0 if year == 2025 else (200_000 if status == "mfj" else 100_000)
    if status == "mfj":
        return {
            "tips": (True, 2_500_000, 30_000_000, 100_000, 10_000),
            "overtime": (True, 2_500_000, 30_000_000, 100_000, 10_000),
            "senior": (True, 600_000, 2, 15_000_000),
            "auto": (True, 1_000_000, 20_000_000, 100_000, 20_000),
            "charityCap": charity,
        }
    if status == "mfs":
        return {
            "tips": (False, 0, 0, 100_000, 0),
            "overtime": (False, 0, 0, 100_000, 0),
            "senior": (False, 0, 0, 0),
            "auto": (True, 1_000_000, 10_000_000, 100_000, 20_000),
            "charityCap": charity,
        }
    return {
        "tips": (True, 2_500_000, 15_000_000, 100_000, 10_000),
        "overtime": (True, 1_250_000, 15_000_000, 100_000, 10_000),
        "senior": (True, 600_000, 1, 7_500_000),
        "auto": (True, 1_000_000, 10_000_000, 100_000, 20_000),
        "charityCap": charity,
    }

def _obbb_step_phaseout_z3(claimed, agi, ok: bool, cap_max, cap_at, step: int, drop: int, use_ceil: bool = True):
    if not ok or (isinstance(cap_max, int) and cap_max <= 0):
        return IntVal(0)
    capped = _min2(claimed, cap_max)
    steps = (agi - cap_at + step - 1) / step if use_ceil else (agi - cap_at) / step
    red = steps * drop
    phased = _max0(capped - red)
    return If(Or(claimed <= 0, cap_max <= 0), 0, If(agi <= cap_at, capped, phased))


def territory_total(puerto_rico, form_4563, sched_a_poss, f8582_poss, mode: str):
    itemized = _line_nonneg(puerto_rico, mode) + _line_nonneg(form_4563, mode)
    exact = _line_nonneg(puerto_rico + form_4563, mode)
    poss_a, poss_f = _line_nonneg(sched_a_poss, mode), _line_nonneg(f8582_poss, mode)
    others_agree = Or(poss_a == 0, poss_f == 0, poss_a == poss_f)

    def matches(total):
        return And(others_agree, Or(total == 0, And(Or(poss_a == 0, poss_a == total), Or(poss_f == 0, poss_f == total))))

    def _max_of(a, b):
        return If(a >= b, a, b)

    agrees = Or(matches(itemized), matches(exact))
    return If(And(itemized > 0, agrees), itemized, _max_of(_max_of(itemized, poss_a), poss_f))


def obbb_model(
    tips,
    overtime,
    primary_65,
    spouse_65,
    auto_loan,
    charity,
    agi,
    is_standard,
    year: int,
    status: str,
    mode: str,
    use_ceil: bool = True,
    enforce_mfs_excl: bool = True,
    enforce_charity_gate: bool = True,
    enforce_agi_limit: bool = True,
    territory_addback=IntVal(0),
    puerto_rico=IntVal(0),
    form_4563=IntVal(0),
):
    eff_status = status if enforce_mfs_excl else ("single" if status == "mfs" else status)
    cfg = obbb_cfg(year, eff_status)
    magi = agi + territory_addback
    if cfg is None:
        zero = IntVal(0)
        return {
            "magiCents": magi,
            "form2555ExclusionAddBackCents": zero,
            "form2555HousingDeductionAddBackCents": zero,
            "section911AddBackCents": zero,
            "puertoRicoExclusionAddBackCents": _line_nonneg(puerto_rico, mode),
            "form4563ExclusionAddBackCents": _line_nonneg(form_4563, mode),
            "totalMagiAddBackCents": territory_addback,
            "tipsDeductionCents": zero,
            "overtimeDeductionCents": zero,
            "seniorDeductionCents": zero,
            "autoLoanInterestDeductionCents": zero,
            "nonItemizerCharitableCashCents": zero,
            "nonItemizerCharitableDeductionCents": zero,
            "totalDeductionCents": zero,
        }
    tips_l = _line_nonneg(tips, mode)
    ot_l = _line_nonneg(overtime, mode)
    auto_l = _line_nonneg(auto_loan, mode)
    charity_l = _line_nonneg(charity, mode)
    t_ok, t_max, t_at, t_step, t_drop = cfg["tips"]
    o_ok, o_max, o_at, o_step, o_drop = cfg["overtime"]
    s_ok, s_per, s_max_n, s_at = cfg["senior"]
    a_ok, a_max, a_at, a_step, a_drop = cfg["auto"]
    c_cap = cfg["charityCap"]

    tips_ded = _obbb_step_phaseout_z3(tips_l, magi, t_ok, t_max, t_at, t_step, t_drop, use_ceil=False)
    ot_ded = _obbb_step_phaseout_z3(ot_l, magi, o_ok, o_max, o_at, o_step, o_drop, use_ceil=False)
    if s_ok:
        n_raw = If(primary_65, 1, 0) + If(And(BoolVal(status == "mfj"), spouse_65), 1, 0)
        n = _min2(n_raw, s_max_n)
        excess = _max0(magi - s_at)
        red = If(excess > 0, _round_nonneg(excess * 3, 50, mode), 0)
        senior_ded = n * _max0(s_per - red)
    else:
        senior_ded = IntVal(0)
    auto_ded = _obbb_step_phaseout_z3(auto_l, magi, a_ok, a_max, a_at, a_step, a_drop, use_ceil=use_ceil)
    if enforce_charity_gate:
        agi_limit = _round_nonneg(_max0(agi) * 3, 5, mode)
        limited = _min2(charity_l, agi_limit) if enforce_agi_limit else charity_l
        charity_cash = If(And(is_standard, BoolVal(c_cap > 0)), charity_l, 0)
        charity_ded = If(And(is_standard, BoolVal(c_cap > 0)), _min2(limited, c_cap), 0)
    else:
        charity_cash = charity_l
        charity_ded = _min2(charity_l, 200_000 if status == "mfj" else 100_000)
    total = tips_ded + ot_ded + senior_ded + auto_ded + charity_ded
    zero = IntVal(0)
    return {
        "magiCents": magi,
        "form2555ExclusionAddBackCents": zero,
        "form2555HousingDeductionAddBackCents": zero,
        "section911AddBackCents": zero,
        "puertoRicoExclusionAddBackCents": _line_nonneg(puerto_rico, mode),
        "form4563ExclusionAddBackCents": _line_nonneg(form_4563, mode),
        "totalMagiAddBackCents": territory_addback,
        "tipsDeductionCents": tips_ded,
        "overtimeDeductionCents": ot_ded,
        "seniorDeductionCents": senior_ded,
        "autoLoanInterestDeductionCents": auto_ded,
        "nonItemizerCharitableCashCents": charity_cash,
        "nonItemizerCharitableDeductionCents": charity_ded,
        "totalDeductionCents": total,
    }


def obbb_deductions_expected(case: dict) -> dict:
    res = obbb_model(
        IntVal(case["tips"]),
        IntVal(case["overtime"]),
        BoolVal(case["primaryAge65"]),
        BoolVal(case["spouseAge65"]),
        IntVal(case["autoLoan"]),
        IntVal(case["charity"]),
        IntVal(case["agi"]),
        BoolVal(case["deductionUsed"] == "standard"),
        case["year"],
        case["status"],
        case["mode"],
        territory_addback=territory_total(
            IntVal(case.get("puertoRico", 0)), IntVal(case.get("form4563", 0)), IntVal(case.get("possession", 0)), IntVal(0), case["mode"],
        ),
        puerto_rico=IntVal(case.get("puertoRico", 0)),
        form_4563=IntVal(case.get("form4563", 0)),
    )
    return concrete_values(res)


def prove_obbb_deductions(prove, expect_counterexample) -> None:
    tips, ot, auto_loan, charity, agi = Ints("tipsObbb otObbb autoObbb charObbb agiObbb")
    p65, s65, is_std = Bool("p65Obbb"), Bool("s65Obbb"), Bool("stdObbb")
    domain = And(tips >= 0, ot >= 0, auto_loan >= 0, charity >= 0)

    claimed, cap_max, cap_at = Ints("clObbb cmaxObbb catObbb")
    capped = _min2(claimed, cap_max)
    r_fl0 = _obbb_step_phaseout_z3(claimed, agi, True, cap_max, cap_at, 100_000, 10_000, use_ceil=False)
    r_fl_agi1 = _obbb_step_phaseout_z3(claimed, agi + 1, True, cap_max, cap_at, 100_000, 10_000, use_ceil=False)
    r_fl_cl1 = _obbb_step_phaseout_z3(claimed + 1, agi, True, cap_max, cap_at, 100_000, 10_000, use_ceil=False)
    prove(
        "obbb floor-step phase-out $100/$1,000 (tips/overtime) bounds, full-step drop, and monotonicity",
        [claimed >= 0, cap_max > 0, cap_at >= 0, Not(And(
            r_fl0 >= 0,
            r_fl0 <= capped,
            Implies(agi < cap_at + 100_000, r_fl0 == capped),
            Implies(agi >= cap_at + 100_000, r_fl0 <= _max0(capped - 10_000)),
            r_fl_agi1 <= r_fl0,
            r_fl_cl1 >= r_fl0,
        ))],
    )
    r_cl0 = _obbb_step_phaseout_z3(claimed, agi, True, cap_max, cap_at, 100_000, 20_000, use_ceil=True)
    r_cl_agi1 = _obbb_step_phaseout_z3(claimed, agi + 1, True, cap_max, cap_at, 100_000, 20_000, use_ceil=True)
    r_cl_cl1 = _obbb_step_phaseout_z3(claimed + 1, agi, True, cap_max, cap_at, 100_000, 20_000, use_ceil=True)
    prove(
        "obbb ceiling-step phase-out $200/$1,000 (auto loan) bounds, cliff drop, and monotonicity",
        [claimed >= 0, cap_max > 0, cap_at >= 0, Not(And(
            r_cl0 >= 0,
            r_cl0 <= capped,
            Implies(agi <= cap_at, r_cl0 == capped),
            Implies(agi > cap_at, r_cl0 <= _max0(capped - 20_000)),
            r_cl_agi1 <= r_cl0,
            r_cl_cl1 >= r_cl0,
        ))],
    )

    for mode in ROUNDING_MODES:
        for year in (2025, 2026):
            for status in ("single", "mfj", "hoh", "mfs"):
                live = obbb_model(tips, ot, p65, s65, auto_loan, charity, agi, is_std, year, status, mode)
                step = obbb_model(tips, ot, p65, s65, auto_loan, charity, agi + 1, is_std, year, status, mode)
                cfg = obbb_cfg(year, status)
                if cfg is None:
                    raise CheckError(5, f"missing obbb_cfg for {year} {status}")
                t_ok, t_max, _, _, _ = cfg["tips"]
                o_ok, o_max, _, _, _ = cfg["overtime"]
                s_ok, s_per, s_max_n, _ = cfg["senior"]
                _, a_max, _, _, _ = cfg["auto"]
                c_cap = cfg["charityCap"]
                component_caps = (
                    ("tipsDeductionCents", t_max),
                    ("overtimeDeductionCents", o_max),
                    ("seniorDeductionCents", s_per * s_max_n),
                    ("autoLoanInterestDeductionCents", a_max),
                    ("nonItemizerCharitableDeductionCents", c_cap),
                )
                for key, cap_limit in component_caps:
                    charitable = key == "nonItemizerCharitableDeductionCents"
                    prove(
                        f"obbb {mode} {year} {status} {key} bounds and AGI monotonicity",
                        [domain, Not(And(
                            live[key] >= 0,
                            live[key] <= cap_limit,
                            step[key] >= live[key] if charitable else step[key] <= live[key],
                            Implies(agi <= 0, live[key] == 0) if charitable else BoolVal(True),
                        ))],
                    )
                live_sum = sum(live[key] for key, _ in component_caps)
                step_sum = sum(step[key] for key, _ in component_caps)
                prove(
                    f"obbb {mode} {year} {status} totalDeductionCents equals sum of components",
                    [domain, Not(And(
                        live["totalDeductionCents"] == live_sum,
                        step["totalDeductionCents"] == step_sum,
                    ))],
                )

    floor_auto = obbb_model(tips, ot, p65, s65, auto_loan, charity, agi, is_std, 2025, "single", "cents", use_ceil=False)
    expect_counterexample(
        "obbb auto loan using floor instead of ceiling division",
        [domain, auto_loan > 0, agi > 10_000_000,
         Not(floor_auto["autoLoanInterestDeductionCents"] <= _max0(_min2(auto_loan, 1_000_000) - 20_000))],
    )
    bad_mfs = obbb_model(tips, ot, p65, s65, auto_loan, charity, agi, is_std, 2025, "mfs", "cents", enforce_mfs_excl=False)
    expect_counterexample(
        "obbb ignoring MFS exclusions for tips, overtime, and senior deductions",
        [domain, Not(And(
            bad_mfs["tipsDeductionCents"] == 0,
            bad_mfs["overtimeDeductionCents"] == 0,
            bad_mfs["seniorDeductionCents"] == 0,
        ))],
    )
    bad_charity = obbb_model(tips, ot, p65, s65, auto_loan, charity, agi, is_std, 2025, "single", "cents", enforce_charity_gate=False)
    expect_counterexample(
        "obbb allowing non-itemizer charitable deduction in 2025 or for itemizers",
        [domain, Not(bad_charity["nonItemizerCharitableDeductionCents"] == 0)],
    )
    no_agi_limit = obbb_model(tips, ot, p65, s65, auto_loan, charity, agi, is_std, 2026, "single", "cents", enforce_agi_limit=False)
    expect_counterexample(
        "obbb charitable deduction above 60 percent of AGI",
        [domain, agi >= 0, 5 * no_agi_limit["nonItemizerCharitableDeductionCents"] > 3 * agi + 5],
    )
    terr = Ints("terrObbb")[0]
    with_terr = obbb_model(tips, ot, p65, s65, auto_loan, charity, agi, is_std, 2026, "single", "cents", territory_addback=terr)
    no_terr = obbb_model(tips, ot, p65, s65, auto_loan, charity, agi, is_std, 2026, "single", "cents")
    prove(
        "obbb territory exclusion add-back increases MAGI and is antitone in phased-out deductions",
        [domain, terr >= 0, Not(And(
            with_terr["magiCents"] == agi + terr,
            with_terr["magiCents"] == agi + with_terr["totalMagiAddBackCents"],
            with_terr["tipsDeductionCents"] <= no_terr["tipsDeductionCents"],
            with_terr["overtimeDeductionCents"] <= no_terr["overtimeDeductionCents"],
            with_terr["seniorDeductionCents"] <= no_terr["seniorDeductionCents"],
            with_terr["autoLoanInterestDeductionCents"] <= no_terr["autoLoanInterestDeductionCents"],
            with_terr["nonItemizerCharitableDeductionCents"] == no_terr["nonItemizerCharitableDeductionCents"],
        ))],
    )
