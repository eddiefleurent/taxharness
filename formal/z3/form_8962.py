"""Z3 proofs and concrete evaluator for Form 8962 Premium Tax Credit."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Int, Ints, IntVal, Not, Or

from common import ROUNDING_MODES, _line_nonneg, _line_signed, _max0, _min2, _round_nonneg, concrete_values

FORM_8962_FPL: dict[int, dict[str, tuple[int, int]]] = {
    2022: {"contiguous": (1_288_000, 454_000), "alaska": (1_609_000, 568_000), "hawaii": (1_482_000, 522_000)},
    2023: {"contiguous": (1_359_000, 472_000), "alaska": (1_699_000, 590_000), "hawaii": (1_563_000, 543_000)},
    2024: {"contiguous": (1_458_000, 514_000), "alaska": (1_821_000, 643_000), "hawaii": (1_677_000, 591_000)},
    2025: {"contiguous": (1_506_000, 538_000), "alaska": (1_881_000, 673_000), "hawaii": (1_731_000, 619_000)},
    2026: {"contiguous": (1_565_000, 550_000), "alaska": (1_955_000, 688_000), "hawaii": (1_799_000, 633_000)},
}

FORM_8962_REPAYMENT_CAPS: dict[int, dict[str, tuple[int, int, int]] | None] = {
    2022: {"single": (32_500, 82_500, 140_000), "other": (65_000, 165_000, 280_000)},
    2023: {"single": (35_000, 90_000, 150_000), "other": (70_000, 180_000, 300_000)},
    2024: {"single": (37_500, 95_000, 157_500), "other": (75_000, 190_000, 315_000)},
    2025: {"single": (37_500, 97_500, 162_500), "other": (75_000, 195_000, 325_000)},
    # OBBBA (IRC § 36B(f)(2)(B)) eliminated excess APTC repayment caps for 2026+.
    2026: None,
}

_IRA_8962_TIERS = (
    (0, 150, 0, 0),
    (150, 200, 0, 200),
    (200, 250, 200, 400),
    (250, 300, 400, 600),
    (300, 400, 600, 850),
)

_STATUTORY_2026_8962_TIERS = (
    (0, 133, 210, 210),
    (133, 150, 314, 419),
    (150, 200, 419, 660),
    (200, 250, 660, 844),
    (250, 300, 844, 996),
    (300, 400, 996, 996),
)


def _form_8962_applicable_bps_z3(year: int, fpl_pct):
    has_cliff = year >= 2026
    tiers = _STATUTORY_2026_8962_TIERS if has_cliff else _IRA_8962_TIERS
    above_400_bps = IntVal(-1) if has_cliff else IntVal(850)
    at_400_bps = IntVal(tiers[-1][3]) if has_cliff else IntVal(850)
    clamped = _max0(fpl_pct)
    expr = above_400_bps
    for lo, hi, start_bps, end_bps in reversed(tiers):
        if start_bps == end_bps:
            tier_val = IntVal(start_bps)
        else:
            span = hi - lo
            delta = end_bps - start_bps
            tier_val = IntVal(start_bps) + (2 * delta * (clamped - lo) + span) / (2 * span)
        expr = If(And(clamped >= lo, clamped < hi), tier_val, expr)
    return If(fpl_pct > 400, above_400_bps, If(fpl_pct == 400, at_400_bps, expr))


def _form_8962_period_ptc_z3(enrollment, slcsp, contribution, eligible):
    max_assist = _max0(slcsp - contribution)
    return If(And(eligible, slcsp > 0), _min2(enrollment, max_assist), IntVal(0))


def form_8962_model(
    year: int,
    status: str,
    region: str,
    family_size,
    agi,
    tax_exempt_int,
    dep_magi,
    mfs_exception,
    mode: str,
    *,
    nontaxable_ss=0,
    annual=None,
    months=None,
    enforce_400_cliff: bool = True,
    enforce_mfs_gate: bool = True,
    enforce_repayment_cap: bool = True,
    exact_400_boundary: bool = True,
    force_2026_cap: bool = False,
):
    base, inc = FORM_8962_FPL[year][region]
    fpl_cents = IntVal(base) + (family_size - 1) * IntVal(inc)
    hh_income = (
        _line_signed(agi, mode)
        + _line_signed(tax_exempt_int, mode)
        + _line_signed(nontaxable_ss, mode)
        + _line_nonneg(dep_magi, mode)
    )
    pos_income = _max0(hh_income)
    over_400 = (pos_income > fpl_cents * 4) if exact_400_boundary else (pos_income >= fpl_cents * 4)
    fpl_pct = If(over_400, IntVal(401), (pos_income * 100) / fpl_cents)

    mfs_ineligible = BoolVal(False) if (status != "mfs" or not enforce_mfs_gate) else Not(mfs_exception)
    has_cliff = (year >= 2026) and enforce_400_cliff
    cliff_ineligible = And(BoolVal(has_cliff), fpl_pct == 401)
    advance_aptc = sum(_line_nonneg(m[2], mode) for m in months) if months else (
        _line_nonneg(annual[2], mode) if annual is not None else IntVal(0)
    )
    eligible = And(Not(mfs_ineligible), Not(cliff_ineligible), Or(fpl_pct >= 100, advance_aptc > 0))

    bps = _form_8962_applicable_bps_z3(year, fpl_pct)
    ann_contrib = If(
        And(bps >= 0, pos_income > 0),
        _round_nonneg(pos_income * bps, IntVal(10_000), mode),
        IntVal(0),
    )
    mon_contrib = _round_nonneg(ann_contrib, IntVal(12), mode)

    if months:
        enrs = [_line_nonneg(m[0], mode) for m in months]
        slcsps = [_line_nonneg(m[1], mode) for m in months]
        aptcs = [_line_nonneg(m[2], mode) for m in months]
        ptcs = [_form_8962_period_ptc_z3(e, s, mon_contrib, eligible) for e, s in zip(enrs, slcsps, strict=True)]
        tot_enr = sum(enrs)
        tot_slcsp = sum(slcsps)
        tot_ptc = sum(ptcs)
        tot_aptc = sum(aptcs)
    elif annual is not None:
        tot_enr = _line_nonneg(annual[0], mode)
        tot_slcsp = _line_nonneg(annual[1], mode)
        tot_aptc = _line_nonneg(annual[2], mode)
        tot_ptc = _form_8962_period_ptc_z3(tot_enr, tot_slcsp, ann_contrib, eligible)
    else:
        tot_enr = tot_slcsp = tot_ptc = tot_aptc = IntVal(0)

    tier_key = "single" if status == "single" else "other"
    year_caps = FORM_8962_REPAYMENT_CAPS[2025 if force_2026_cap and year == 2026 else year]
    if year_caps is None:
        raw_cap = IntVal(-1)
    else:
        u200, u300, u400 = year_caps[tier_key]
        raw_cap = If(fpl_pct >= 400, IntVal(-1), If(fpl_pct < 200, IntVal(u200), If(fpl_pct < 300, IntVal(u300), IntVal(u400))))
    rep_cap = If(BoolVal(not enforce_repayment_cap), IntVal(-1), raw_cap)

    net_ptc = If(tot_ptc >= tot_aptc, tot_ptc - tot_aptc, IntVal(0))
    excess_aptc = If(tot_ptc >= tot_aptc, IntVal(0), tot_aptc - tot_ptc)
    excess_repay = If(
        tot_ptc >= tot_aptc,
        IntVal(0),
        If(rep_cap >= 0, _min2(excess_aptc, rep_cap), excess_aptc),
    )

    return {
        "householdIncomeCents": hh_income,
        "fplCents": fpl_cents,
        "fplPercent": fpl_pct,
        "eligible": eligible,
        "mfsIneligible": mfs_ineligible,
        "cliffIneligible": cliff_ineligible,
        "applicableFigureBps": bps,
        "annualContributionCents": ann_contrib,
        "monthlyContributionCents": mon_contrib,
        "totalEnrollmentPremiumsCents": tot_enr,
        "totalSlcspCents": tot_slcsp,
        "totalPtcCents": tot_ptc,
        "totalAptcCents": tot_aptc,
        "netPremiumTaxCreditCents": net_ptc,
        "excessAptcCents": excess_aptc,
        "repaymentCapCents": rep_cap,
        "excessAptcRepaymentCents": excess_repay,
    }


def form_8962_expected(case: dict) -> dict:
    ann = case.get("annual")
    mons = case.get("months")
    model = form_8962_model(
        case["year"],
        case["status"],
        case["region"],
        IntVal(case["familySize"]),
        IntVal(case["agi"]),
        IntVal(case["taxExemptInt"]),
        IntVal(case["depMagi"]),
        BoolVal(case["mfsException"]),
        case["mode"],
        nontaxable_ss=IntVal(case.get("nontaxableSs", 0)),
        annual=(IntVal(ann["enrollmentPremiumsCents"]), IntVal(ann["slcspCents"]), IntVal(ann["aptcCents"])) if ann else None,
        months=[(IntVal(m["enrollmentPremiumsCents"]), IntVal(m["slcspCents"]), IntVal(m["aptcCents"])) for m in mons] if mons else None,
    )
    vals = concrete_values(model)
    return {
        "familySize": case["familySize"],
        "region": case["region"],
        **vals,
        "applicableFigureBps": None if vals["applicableFigureBps"] < 0 else vals["applicableFigureBps"],
        "repaymentCapCents": None if vals["repaymentCapCents"] < 0 else vals["repaymentCapCents"],
    }


def prove_form_8962(prove, expect_counterexample) -> None:
    agi, tx_int, nt_ss, dep_magi, enr, slcsp, aptc = Ints("f8962Agi f8962TxInt f8962NtSs f8962DepMagi f8962Enr f8962Slcsp f8962Aptc")
    e1, s1, a1, e2, s2, a2, e3, s3, a3 = Ints("f8962E1 f8962S1 f8962A1 f8962E2 f8962S2 f8962A2 f8962E3 f8962S3 f8962A3")
    pct1, pct2 = Ints("f8962Pct1 f8962Pct2")
    mfs_exc = Bool("f8962MfsExc")
    dom = [agi >= -2_000_000, agi <= 60_000_000, tx_int >= 0, tx_int <= 5_000_000,
           nt_ss >= 0, nt_ss <= 5_000_000, dep_magi >= 0, dep_magi <= 5_000_000, enr >= 0, slcsp >= 0, aptc >= 0]

    for year in (2022, 2023, 2024, 2025, 2026):
        bps1 = _form_8962_applicable_bps_z3(year, pct1)
        bps2 = _form_8962_applicable_bps_z3(year, pct2)
        prove(f"form-8962 {year} applicable figure bps monotonicity and bounds on 0..400% FPL", [
            pct1 >= 0, pct1 <= pct2, pct2 <= 400,
            Not(And(bps1 >= 0, bps2 <= (996 if year >= 2026 else 850), bps1 <= bps2)),
        ])

    agi2 = Int("f8962Agi2")
    for year in (2025, 2026):
        m_lo = form_8962_model(
            year, "single", "contiguous", IntVal(1), agi, IntVal(0), IntVal(0), BoolVal(False), "cents",
            annual=(enr, slcsp, aptc),
        )
        m_hi = form_8962_model(
            year, "single", "contiguous", IntVal(1), agi2, IntVal(0), IntVal(0), BoolVal(False), "cents",
            annual=(enr, slcsp, aptc),
        )
        prove(f"form-8962 {year} FPL percent monotonicity", [
            agi >= 0, agi <= agi2, agi2 <= 60_000_000, enr >= 0, slcsp >= 0, aptc >= 0,
            Not(m_lo["fplPercent"] <= m_hi["fplPercent"]),
        ])

    for mode in ROUNDING_MODES:
        step = 100 if mode == "wholeDollar" else 1
        for year in (2025, 2026):
            for status, fam_n in (("single", 1), ("mfj", 3), ("mfs", 2)):
                m = form_8962_model(
                    year, status, "contiguous", IntVal(fam_n), agi, tx_int, dep_magi, mfs_exc, mode,
                    nontaxable_ss=nt_ss, annual=(enr, slcsp, aptc),
                )
                in_mfs_inelig = And(BoolVal(status == "mfs"), Not(mfs_exc))
                in_over_400 = m["householdIncomeCents"] > m["fplCents"] * 4
                in_cliff_inelig = And(BoolVal(year >= 2026), in_over_400)
                prove(f"form-8962 {year} {status} {mode} exact 400% FPL boundary, cliff, and MFS gate", [
                    *dom, Not(And(
                        Implies(in_mfs_inelig, And(
                            m["mfsIneligible"],
                            m["totalPtcCents"] == 0,
                            m["netPremiumTaxCreditCents"] == 0,
                            m["excessAptcCents"] == m["totalAptcCents"],
                        )),
                        Implies(in_cliff_inelig, And(
                            m["cliffIneligible"],
                            Not(m["eligible"]),
                            m["totalPtcCents"] == 0,
                            m["applicableFigureBps"] == -1,
                            m["repaymentCapCents"] == -1,
                            m["excessAptcRepaymentCents"] == m["totalAptcCents"],
                        )),
                        Implies(And(m["householdIncomeCents"] == m["fplCents"] * 4, Not(in_mfs_inelig)), And(
                            m["fplPercent"] == 400,
                            Not(m["cliffIneligible"]),
                            m["eligible"],
                            m["applicableFigureBps"] == (996 if year >= 2026 else 850),
                        )),
                        Implies(m["householdIncomeCents"] == m["fplCents"] * 4 + step, And(
                            m["fplPercent"] == 401,
                            m["cliffIneligible"] == BoolVal(year >= 2026),
                        )),
                    )),
                ])

        m_mon = form_8962_model(
            2026, "single", "alaska", IntVal(4), agi, IntVal(0), IntVal(0), BoolVal(False), mode,
            months=[(e1, s1, a1), (e2, s2, a2)],
        )
        mon_dom = [agi >= 0, agi <= 60_000_000, e1 >= 0, s1 >= 0, a1 >= 0, e2 >= 0, s2 >= 0, a2 >= 0]
        for band_label, band_guard in (
            ("under-133-fpl", m_mon["fplPercent"] < 133),
            ("300-to-400-fpl", And(m_mon["fplPercent"] >= 300, m_mon["fplPercent"] <= 400)),
            ("over-400-cliff", m_mon["fplPercent"] == 401),
        ):
            prove(f"form-8962 2026 monthly {mode} {band_label} 2-month PTC bounds and repayment cap", [
                *mon_dom, band_guard, Not(And(
                    m_mon["totalPtcCents"] >= 0,
                    m_mon["totalPtcCents"] <= m_mon["totalEnrollmentPremiumsCents"],
                    m_mon["totalPtcCents"] <= m_mon["totalSlcspCents"],
                    Or(m_mon["netPremiumTaxCreditCents"] == 0, m_mon["excessAptcCents"] == 0),
                    m_mon["excessAptcRepaymentCents"] >= 0,
                    m_mon["excessAptcRepaymentCents"] <= m_mon["excessAptcCents"],
                    m_mon["repaymentCapCents"] == -1,
                    m_mon["excessAptcRepaymentCents"] == m_mon["excessAptcCents"],
                )),
            ])

    no_cliff = form_8962_model(
        2026, "single", "contiguous", IntVal(1), agi, tx_int, dep_magi, BoolVal(False), "cents",
        nontaxable_ss=nt_ss, annual=(enr, slcsp, aptc), enforce_400_cliff=False,
    )
    expect_counterexample(
        "form-8962 2026 omitting 400% FPL cliff allows nonzero PTC above 400% FPL",
        [*dom, no_cliff["householdIncomeCents"] > no_cliff["fplCents"] * 4, no_cliff["totalPtcCents"] > 0],
    )
    no_mfs_gate = form_8962_model(
        2025, "mfs", "contiguous", IntVal(2), agi, tx_int, dep_magi, BoolVal(False), "cents",
        nontaxable_ss=nt_ss, annual=(enr, slcsp, aptc), enforce_mfs_gate=False,
    )
    expect_counterexample(
        "form-8962 omitting MFS gate allows PTC without domestic abuse/abandonment exception",
        [*dom, no_mfs_gate["totalPtcCents"] > 0],
    )
    no_repay_cap = form_8962_model(
        2025, "single", "contiguous", IntVal(1), agi, tx_int, dep_magi, BoolVal(False), "cents",
        nontaxable_ss=nt_ss, annual=(enr, slcsp, aptc), enforce_repayment_cap=False,
    )
    expect_counterexample(
        "form-8962 2025 omitting statutory repayment cap overcharges repayment below 400% FPL",
        [*dom, no_repay_cap["fplPercent"] < 200, no_repay_cap["excessAptcRepaymentCents"] > 37_500],
    )
    bad_400_boundary = form_8962_model(
        2026, "single", "contiguous", IntVal(1), agi, IntVal(0), IntVal(0), BoolVal(False), "cents",
        annual=(enr, slcsp, aptc), exact_400_boundary=False,
    )
    expect_counterexample(
        "form-8962 2026 using >= instead of > at 400% FPL wrongly disqualifies exact 400% FPL",
        [*dom, bad_400_boundary["householdIncomeCents"] == bad_400_boundary["fplCents"] * 4, bad_400_boundary["cliffIneligible"]],
    )
    forced_2026_cap = form_8962_model(
        2026, "single", "contiguous", IntVal(1), agi, tx_int, dep_magi, BoolVal(False), "cents",
        nontaxable_ss=nt_ss, annual=(enr, slcsp, aptc), force_2026_cap=True,
    )
    expect_counterexample(
        "form-8962 2026 keeping 2025 repayment caps violates OBBBA uncapped repayment",
        [*dom, forced_2026_cap["excessAptcCents"] > 0, forced_2026_cap["excessAptcRepaymentCents"] < forced_2026_cap["excessAptcCents"]],
    )
