"""Z3 proofs and concrete evaluator for Schedule EIC (Earned Income Credit)."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not, Or

from common import ROUNDING_MODES, _line_signed, _max0, _min2, _round_nonneg, concrete_values, zmax

EIC_CREDIT_RATE_BPS = (765, 3400, 4000, 4500)
EIC_PHASEOUT_RATE_BPS = (765, 1598, 2106, 2106)

EIC_DISQUAL_NAMES: dict[int, str | None] = {
    0: None,
    1: "missing_valid_ssn",
    2: "age_or_residency",
    3: "mfs_ineligible",
    4: "investment_income_limit",
    5: "no_earned_income",
    6: "claimable_dependent",
    7: "qualifying_child_of_another",
}

EIC_PARAMS: dict[int, dict] = {
    2022: {
        "invLimit": 1_030_000,
        "eiAmt": (732_000, 1_098_000, 1_541_000, 1_541_000),
        "maxCredit": (56_000, 373_300, 616_400, 693_500),
        "startOther": (916_000, 2_013_000, 2_013_000, 2_013_000),
        "startJoint": (1_529_000, 2_626_000, 2_626_000, 2_626_000),
        "endOther": (1_648_000, 4_349_200, 4_939_900, 5_305_700),
        "endJoint": (2_261_000, 4_962_200, 5_552_900, 5_918_700),
    },
    2023: {
        "invLimit": 1_100_000,
        "eiAmt": (784_000, 1_175_000, 1_651_000, 1_651_000),
        "maxCredit": (60_000, 399_500, 660_400, 743_000),
        "startOther": (980_000, 2_156_000, 2_156_000, 2_156_000),
        "startJoint": (1_637_000, 2_812_000, 2_812_000, 2_812_000),
        "endOther": (1_764_000, 4_656_000, 5_291_800, 5_683_800),
        "endJoint": (2_421_000, 5_312_000, 5_947_800, 6_339_800),
    },
    2024: {
        "invLimit": 1_160_000,
        "eiAmt": (826_000, 1_239_000, 1_740_000, 1_740_000),
        "maxCredit": (63_200, 421_300, 696_000, 783_000),
        "startOther": (1_033_000, 2_272_000, 2_272_000, 2_272_000),
        "startJoint": (1_725_000, 2_964_000, 2_964_000, 2_964_000),
        "endOther": (1_859_100, 4_908_400, 5_576_800, 5_989_900),
        "endJoint": (2_551_100, 5_600_400, 6_268_800, 6_681_900),
    },
    2025: {
        "invLimit": 1_195_000,
        "eiAmt": (849_000, 1_273_000, 1_788_000, 1_788_000),
        "maxCredit": (64_900, 432_800, 715_200, 804_600),
        "startOther": (1_062_000, 2_335_000, 2_335_000, 2_335_000),
        "startJoint": (1_773_000, 3_047_000, 3_047_000, 3_047_000),
        "endOther": (1_910_400, 5_043_400, 5_731_000, 6_155_500),
        "endJoint": (2_621_400, 5_755_400, 6_443_000, 6_867_500),
    },
    2026: {
        "invLimit": 1_220_000,
        "eiAmt": (868_000, 1_302_000, 1_829_000, 1_829_000),
        "maxCredit": (66_400, 442_700, 731_600, 823_100),
        "startOther": (1_086_000, 2_389_000, 2_389_000, 2_389_000),
        "startJoint": (1_814_000, 3_116_000, 3_116_000, 3_116_000),
        "endOther": (1_954_000, 5_159_300, 5_862_900, 6_297_400),
        "endJoint": (2_682_000, 5_886_300, 6_589_900, 7_024_400),
    },
}


def _eic_disqual_code(
    valid_ssn,
    age_res,
    mfs_sep,
    children,
    inv_income,
    eff_earned,
    mfs_restricted: bool,
    inv_limit: int,
    *,
    enforce_mfs: bool = True,
    enforce_inv_limit: bool = True,
    claimable=BoolVal(False),
    child_of_other=BoolVal(False),
):
    mfs_bad = And(BoolVal(mfs_restricted and enforce_mfs), Not(And(mfs_sep, children > 0)))
    inv_bad = And(BoolVal(enforce_inv_limit), inv_income > inv_limit)
    return If(
        Not(valid_ssn), IntVal(1),
        If(Not(age_res), IntVal(2),
           If(mfs_bad, IntVal(3),
              If(And(claimable, children == 0), IntVal(6),
                 If(child_of_other, IntVal(7),
                    If(inv_bad, IntVal(4),
                       If(eff_earned <= 0, IntVal(5), IntVal(0))))))),
    )


def _eic_table_outcome(
    eff_earned,
    agi,
    year: int,
    max_credit: int,
    ei_amt: int,
    start_c: int,
    end_c: int,
    credit_bps: int,
    phase_bps: int,
    *,
    enforce_completed_cliff: bool = True,
):
    r_earned = _line_signed(eff_earned, "wholeDollar")
    r_agi = _max0(_line_signed(agi, "wholeDollar"))
    max_scaled = IntVal(max_credit * 10_000 if year >= 2024 else ei_amt * credit_bps)
    ei_lower = (r_earned / 5_000) * 5_000
    phase_in_scaled = If(
        Or(r_earned >= ei_amt, (ei_lower + 4_900) * credit_bps >= max_scaled),
        max_scaled,
        (ei_lower + 2_500) * credit_bps,
    )

    def _phaseout_scaled(cents):
        lower = (cents / 5_000) * 5_000
        eff_mid = _min2(lower + 2_500, (lower + end_c) / 2)
        return If(start_c > lower, IntVal(0), (eff_mid - start_c) * phase_bps)

    from_earned = phase_in_scaled - _phaseout_scaled(r_earned)
    from_agi = max_scaled - _phaseout_scaled(r_agi)
    net_scaled = _min2(from_earned, from_agi)
    zero_cliff = Or(r_earned <= 0, r_earned >= end_c, r_agi >= end_c) if enforce_completed_cliff else (r_earned <= 0)
    credit = If(zero_cliff, IntVal(0), If(net_scaled <= 0, IntVal(0), _round_nonneg(net_scaled, 10_000, "wholeDollar")))
    phase_in = If(zero_cliff, IntVal(0), _round_nonneg(phase_in_scaled, 10_000, "wholeDollar"))
    phase_red = If(zero_cliff, IntVal(0), _round_nonneg(_phaseout_scaled(zmax(r_earned, r_agi)), 10_000, "wholeDollar"))
    return credit, phase_in, phase_red, from_earned, from_agi


def eic_model(
    children,
    valid_ssn,
    age_res,
    mfs_sep,
    elect_combat,
    earned,
    combat_pay,
    agi,
    inv_income,
    year: int,
    status: str,
    mode: str,
    *,
    enforce_mfs: bool = True,
    enforce_inv_limit: bool = True,
    use_max_base: bool = True,
    enforce_completed_cliff: bool = True, claimable=BoolVal(False), child_of_other=BoolVal(False),
):
    yp = EIC_PARAMS[year]
    joint = status == "mfj"
    mfs_restricted = status == "mfs"
    tier = _min2(children, IntVal(3))
    eff_earned = If(elect_combat, earned + combat_pay, earned)
    # Tier selection is derived from the (possibly symbolic) child count here, clamped
    # to 3, and every threshold/rate below is selected by this tier expression.
    tier_params = [
        (
            yp["maxCredit"][t],
            yp["eiAmt"][t],
            (yp["startJoint"] if joint else yp["startOther"])[t],
            (yp["endJoint"] if joint else yp["endOther"])[t],
            EIC_CREDIT_RATE_BPS[t],
            EIC_PHASEOUT_RATE_BPS[t],
        )
        for t in range(4)
    ]

    def _select(values):
        return If(tier <= 0, values[0], If(tier <= 1, values[1], If(tier <= 2, values[2], values[3])))

    max_credit = _select([IntVal(p[0]) for p in tier_params])
    start_c = _select([IntVal(p[2]) for p in tier_params])
    end_c = _select([IntVal(p[3]) for p in tier_params])
    phase_base = zmax(eff_earned, agi) if use_max_base else _min2(eff_earned, agi)

    disqual = _eic_disqual_code(
        valid_ssn, age_res, mfs_sep, children, inv_income, eff_earned,
        mfs_restricted, yp["invLimit"], enforce_mfs=enforce_mfs, enforce_inv_limit=enforce_inv_limit, claimable=claimable, child_of_other=child_of_other,
    )
    if mode == "wholeDollar":
        outcomes = [
            _eic_table_outcome(
                eff_earned, agi, year, p[0], p[1], p[2], p[3], p[4], p[5],
                enforce_completed_cliff=enforce_completed_cliff,
            )
            for p in tier_params
        ]
        raw_credit = _select([o[0] for o in outcomes])
        raw_in = _select([o[1] for o in outcomes])
        raw_red = _select([o[2] for o in outcomes])
        from_earned_s = _select([o[3] for o in outcomes])
        from_agi_s = _select([o[4] for o in outcomes])
    else:
        def _cents_outcome(p):
            p_max, p_ei, p_start, p_end, p_bps, p_phase_bps = p
            p_in = If(
                eff_earned >= p_ei,
                IntVal(p_max),
                _min2(IntVal(p_max), _round_nonneg(_max0(eff_earned) * p_bps, 10_000, "cents")),
            )
            p_red = If(
                phase_base > p_start,
                _round_nonneg((phase_base - p_start) * p_phase_bps, 10_000, "cents"),
                IntVal(0),
            )
            p_lim = If(phase_base >= p_end, IntVal(0), _max0(IntVal(p_max) - p_red))
            return p_in, p_red, _min2(p_in, p_lim)

        cents_outcomes = [_cents_outcome(p) for p in tier_params]
        raw_in = _select([o[0] for o in cents_outcomes])
        raw_red = _select([o[1] for o in cents_outcomes])
        raw_credit = _select([o[2] for o in cents_outcomes])
        from_earned_s = raw_credit
        from_agi_s = raw_credit

    ok = disqual == 0
    return {
        "creditCents": If(ok, raw_credit, IntVal(0)),
        "tier": tier,
        "effectiveEarnedIncomeCents": eff_earned,
        "maxCreditCents": max_credit,
        "phaseInCents": If(ok, raw_in, IntVal(0)),
        "phaseoutBaseCents": phase_base,
        "phaseoutStartCents": start_c,
        "completedPhaseoutCents": end_c,
        "phaseoutReductionCents": If(ok, raw_red, IntVal(0)),
        "disqualCode": disqual,
        "fromEarnedScaled": from_earned_s,
        "fromAgiScaled": from_agi_s,
    }


def eic_expected(case: dict) -> dict:
    model = eic_model(
        IntVal(case["qualifyingChildrenCount"]),
        BoolVal(case.get("allRequiredSsnsValidForEmployment", True)),
        BoolVal(case.get("meetsAgeAndResidencyRules", True)),
        BoolVal(case.get("mfsSeparatedSpouseException", False)),
        BoolVal(case.get("electNontaxableCombatPay", False)),
        IntVal(case["earnedIncomeCents"]),
        IntVal(case.get("combatPayCents", 0)),
        IntVal(case["agiCents"]),
        IntVal(case.get("investmentIncomeCents", 0)),
        case["year"],
        case["status"],
        case["mode"],
        claimable=BoolVal(case.get("canBeClaimedAsDependent", False)),
        child_of_other=BoolVal(case.get("isQualifyingChildOfAnother", False)),
    )
    vals = concrete_values({k: v for k, v in model.items() if k not in ("fromEarnedScaled", "fromAgiScaled")})
    code = vals.pop("disqualCode")
    reason = EIC_DISQUAL_NAMES[code]
    vals["disqualifiedReason"] = reason
    vals["disqualificationReason"] = reason
    return vals


def prove_eic(prove, expect_counterexample) -> None:
    ch, e1, e2, cp, agi1, agi2, inv, k = Ints("eicCh eicE1 eicE2 eicCp eicAgi1 eicAgi2 eicInv eicK")
    ssn, age, mfs_sep, comb = Bool("eicSsn"), Bool("eicAge"), Bool("eicMfsSep"), Bool("eicComb")

    # Disqualification precedence and tier clamping over symbolic children in [0..10].
    m_pre = eic_model(ch, ssn, age, mfs_sep, comb, e1, cp, agi1, inv, 2025, "mfs", "cents")
    prove(
        "eic disqualification precedence and tier clamping (0..3)",
        [
            ch >= 0, ch <= 10, cp >= 0, inv >= 0,
            Not(And(
                m_pre["tier"] >= 0, m_pre["tier"] <= 3,
                Implies(ch >= 3, m_pre["tier"] == 3),
                Implies(Not(ssn), m_pre["disqualCode"] == 1),
                Implies(And(ssn, Not(age)), m_pre["disqualCode"] == 2),
                Implies(And(ssn, age, Not(And(mfs_sep, ch > 0))), m_pre["disqualCode"] == 3),
                Implies(And(ssn, age, mfs_sep, ch > 0, inv > 1_195_000), m_pre["disqualCode"] == 4),
                Implies(And(ssn, age, mfs_sep, ch > 0, inv <= 1_195_000, m_pre["effectiveEarnedIncomeCents"] <= 0), m_pre["disqualCode"] == 5),
                Implies(m_pre["disqualCode"] != 0, m_pre["creditCents"] == 0),
            )),
        ],
    )
    # Symbolic child count drives threshold selection inside eic_model (clamped at tier 3):
    # for 2025 single, maxCredit/phaseoutStart/completedPhaseout must follow the clamped tier.
    yp25 = EIC_PARAMS[2025]
    tier_law = [
        Implies(cond, And(m_pre["maxCreditCents"] == yp25["maxCredit"][t],
                          m_pre["phaseoutStartCents"] == yp25["startOther"][t],
                          m_pre["completedPhaseoutCents"] == yp25["endOther"][t]))
        for t, cond in enumerate((ch == 0, ch == 1, ch == 2, ch >= 3))
    ]
    prove(
        "eic symbolic child count selects clamped tier thresholds (2025 single)",
        [ch >= 0, ch <= 10, Not(And(*tier_law))],
    )
    prove(
        "eic wholeDollar rounding monotonicity",
        [e1 >= 0, e2 >= e1, Not(_round_nonneg(e1, 10_000, "wholeDollar") <= _round_nonneg(e2, 10_000, "wholeDollar"))],
    )

    for mode in ROUNDING_MODES:
        for year in (2022, 2023, 2024, 2025, 2026):
            # single, hoh, and MFS-with-exception share startOther/endOther; mfj uses startJoint/endJoint.
            for status in ("single", "mfj"):
                for tier_val in (0, 1, 2, 3):
                    yp = EIC_PARAMS[year]
                    max_c = yp["maxCredit"][tier_val]
                    start_c = (yp["startJoint"] if status == "mfj" else yp["startOther"])[tier_val]
                    end_c = (yp["endJoint"] if status == "mfj" else yp["endOther"])[tier_val]
                    m1 = eic_model(IntVal(tier_val), BoolVal(True), BoolVal(True), BoolVal(True), BoolVal(False),
                                   e1, IntVal(0), agi1, IntVal(0), year, status, mode)
                    m_e2 = eic_model(IntVal(tier_val), BoolVal(True), BoolVal(True), BoolVal(True), BoolVal(False),
                                     e2, IntVal(0), agi1, IntVal(0), year, status, mode)
                    m_a2 = eic_model(IntVal(tier_val), BoolVal(True), BoolVal(True), BoolVal(True), BoolVal(False),
                                     e1, IntVal(0), agi2, IntVal(0), year, status, mode)
                    prove(
                        f"eic {year} {status} tier={tier_val} {mode} bounds and completed-phaseout zeroing",
                        [
                            Not(And(
                                m1["creditCents"] >= 0,
                                m1["creditCents"] <= max_c,
                                Implies(Or(e1 >= end_c, agi1 >= end_c), m1["creditCents"] == 0),
                            )),
                        ],
                    )
                    whole = mode == "wholeDollar"
                    antitonicity = (
                        (
                            f"eic {year} {status} tier={tier_val} {mode} earned-income antitonicity above phaseoutStartCents",
                            [e1 >= start_c, e2 >= e1, *([agi1 >= 0] if whole else [])],
                            m_e2,
                        ),
                        (
                            f"eic {year} {status} tier={tier_val} {mode} AGI antitonicity",
                            [agi2 >= agi1, *([e1 >= 0, agi1 >= 0] if whole else [])],
                            m_a2,
                        ),
                    )
                    for label, domain, raised in antitonicity:
                        prove(label, [*domain, Not(raised["creditCents"] <= m1["creditCents"])])

    # Whole-dollar $50-band constancy (printed-tariff pattern) for 2025 single tier 1.
    # Exact proved scope: raw earnings in [k, k + 4_950) cents with agi == 0 for
    # 2025 single tier-1 phase-in bands (k a multiple of 5_000, 5_000 <= k < 1_200_000).
    # This is a raw-cents band, not a rounded-dollar band: $50.00 and $99.50 cross
    # a $50 band boundary under whole-dollar rounding ($99.50 -> $100).
    m_b1 = eic_model(IntVal(1), BoolVal(True), BoolVal(True), BoolVal(False), BoolVal(False),
                     e1, IntVal(0), IntVal(0), IntVal(0), 2025, "single", "wholeDollar")
    m_b2 = eic_model(IntVal(1), BoolVal(True), BoolVal(True), BoolVal(False), BoolVal(False),
                     e2, IntVal(0), IntVal(0), IntVal(0), 2025, "single", "wholeDollar")
    prove(
        "eic wholeDollar $50-band constancy within phase-in band",
        [
            k >= 5_000, k < 1_200_000, k % 5_000 == 0,
            e1 >= k, e1 < k + 4_950, e2 >= k, e2 < k + 4_950,
            Not(m_b1["creditCents"] == m_b2["creditCents"]),
        ],
    )

    bad_mfs = eic_model(IntVal(1), BoolVal(True), BoolVal(True), BoolVal(False), BoolVal(False),
                        e1, IntVal(0), agi1, IntVal(0), 2025, "mfs", "cents", enforce_mfs=False)
    expect_counterexample(
        "eic omitting MFS restriction grants credit without separated-spouse exception",
        [e1 > 0, Not(bad_mfs["creditCents"] == 0)],
    )
    bad_inv = eic_model(IntVal(1), BoolVal(True), BoolVal(True), BoolVal(False), BoolVal(False),
                        e1, IntVal(0), agi1, inv, 2025, "single", "cents", enforce_inv_limit=False)
    expect_counterexample(
        "eic omitting investment income limit grants credit above $11,950",
        [e1 > 0, inv > 1_195_000, Not(bad_inv["creditCents"] == 0)],
    )
    bad_base = eic_model(IntVal(1), BoolVal(True), BoolVal(True), BoolVal(False), BoolVal(False),
                         e1, IntVal(0), agi1, IntVal(0), 2025, "single", "cents", use_max_base=False)
    good_base = eic_model(IntVal(1), BoolVal(True), BoolVal(True), BoolVal(False), BoolVal(False),
                          e1, IntVal(0), agi1, IntVal(0), 2025, "single", "cents", use_max_base=True)
    expect_counterexample(
        "eic min(earned, agi) mutant ignores AGI phase-out",
        [e1 > 0, agi1 >= 5_043_400, Not(bad_base["creditCents"] == good_base["creditCents"])],
    )
    no_cliff = eic_model(IntVal(1), BoolVal(True), BoolVal(True), BoolVal(False), BoolVal(False),
                         IntVal(5_043_400), IntVal(0), IntVal(5_043_400), IntVal(0), 2025, "single", "wholeDollar",
                         enforce_completed_cliff=False)
    expect_counterexample(
        "eic omitting wholeDollar completed-phaseout cliff grants credit at completedPhaseoutCents",
        [Not(no_cliff["creditCents"] == 0)],
    )
