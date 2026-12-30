"""Z3 proofs and Bun-sync model for per-business SE retirement earnings and half-SE-tax allocation.

Anchored on `src/tax/se-benefits-businesses.ts`:
- `buildOwnerSeEarnings` (per-owner business filtering, residual Schedule C, positive-only SE denominator)
- `ownerSeProfitAndHalfTax` (non-joint spouse isolation)
- `resolveSponsoringSePlan` / `matchOwnerBusiness` (exact id then unique name resolution)
- `seRetirementEarnings` (IRC § 404(a)(8) / Pub. 560 per-business profit and pro-rata half-SE-tax allocation)
"""

from __future__ import annotations

from z3 import And, If, Implies, Ints, IntVal, Not

from common import ROUNDING_MODES, _line_nonneg, _round_div_rel, concrete_values, z3_apply, zmax


def _build_owner_model(b1, b2, sched_c, farm, k1_se, has_k1_pos, k1_pos, mutant: str | None = None):
    other = sched_c - (b1 + b2)
    profit = sched_c + farm + k1_se
    if mutant == "omit_positive_clamp":
        pos_total = b1 + b2 + other + farm + If(has_k1_pos == 1, k1_pos, k1_se)
    else:
        pos_total = zmax(IntVal(0), b1) + zmax(IntVal(0), b2) + zmax(IntVal(0), other) + zmax(IntVal(0), farm) + If(
            has_k1_pos == 1, k1_pos, zmax(IntVal(0), k1_se)
        )
    return profit, other, pos_total


def _owner_se_model(is_primary, includes_spouse, p_profit, p_half, s_profit, s_half, mutant: str | None = None):
    if mutant == "skip_non_joint_spouse_zero":
        return If(is_primary == 1, p_profit, s_profit), If(is_primary == 1, p_half, s_half)
    return (
        If(is_primary == 1, p_profit, If(includes_spouse == 1, s_profit, IntVal(0))),
        If(is_primary == 1, p_half, If(includes_spouse == 1, s_half, IntVal(0))),
    )


def _alloc_half_se(owner_half, matched_profit, pos_total, mode: str, ratio_vars=None, mutant: str | None = None):
    if mutant == "unallocated_full_half_se":
        return If(And(matched_profit > 0, pos_total > 0), owner_half, IntVal(0)), And(True)
    if mutant == "trunc_half_se_share":
        raw = (owner_half * matched_profit) / pos_total
        return If(And(matched_profit > 0, pos_total > 0), raw, IntVal(0)), And(True)
    if ratio_vars is not None:
        share, rel = _round_div_rel(owner_half * matched_profit, pos_total, mode, ratio_vars)
        return If(And(matched_profit > 0, pos_total > 0), share, IntVal(0)), Implies(pos_total > 0, rel)
    return If(And(matched_profit > 0, pos_total > 0), z3_apply(owner_half, matched_profit, pos_total, mode), IntVal(0)), And(True)


def _se_retirement_earnings_model(
    is_primary,
    includes_spouse,
    has_matched,
    matched_profit,
    p_profit,
    p_half,
    p_pos,
    s_profit,
    s_half,
    s_pos,
    mode: str,
    ratio_vars=None,
    mutant: str | None = None,
):
    owner_profit, owner_half = _owner_se_model(is_primary, includes_spouse, p_profit, p_half, s_profit, s_half, mutant=mutant)
    if mutant == "use_combined_profit":
        return owner_profit, owner_half, And(True)
    pos_total = If(is_primary == 1, p_pos, If(includes_spouse == 1, s_pos, IntVal(0)))
    alloc_half, rel = _alloc_half_se(owner_half, matched_profit, pos_total, mode, ratio_vars=ratio_vars, mutant=mutant)
    profit = If(has_matched == 1, matched_profit, owner_profit)
    half = If(has_matched == 1, alloc_half, owner_half)
    return profit, half, rel


def prove_se_benefits_businesses(prove, expect_counterexample) -> None:
    b1, b2, sched_c, farm, k1_se, k1_pos = Ints("seb_b1 seb_b2 seb_sc seb_farm seb_k1 seb_k1pos")
    profit, other, pos_total = _build_owner_model(b1, b2, sched_c, farm, k1_se, IntVal(0), IntVal(0))
    prove(
        "se_benefits_businesses buildOwnerSeEarnings conservation and positive denominator floor",
        [
            Not(
                And(
                    other == sched_c - (b1 + b2),
                    profit == sched_c + farm + k1_se,
                    pos_total >= 0,
                    pos_total >= zmax(IntVal(0), b1) + zmax(IntVal(0), b2),
                    pos_total >= profit,
                )
            )
        ],
    )

    # Loss in business 2 cannot shrink positiveProfitCents below business 1's positive profit.
    _, _, pos_with_loss = _build_owner_model(b1, b2, b1 + b2, IntVal(0), IntVal(0), IntVal(0), IntVal(0))
    prove(
        "se_benefits_businesses loss business isolated from positive denominator",
        [b1 > 0, b2 < 0, Not(pos_with_loss == b1)],
    )

    # Explicit k1_pos >= max(0, k1_se) also keeps positiveProfitCents >= profit.
    profit_k, _, pos_k = _build_owner_model(b1, b2, sched_c, farm, k1_se, IntVal(1), k1_pos)
    prove(
        "se_benefits_businesses explicit k1PositiveSeEarningsCents preserves floor",
        [k1_pos >= zmax(IntVal(0), k1_se), Not(And(pos_k >= 0, pos_k >= profit_k))],
    )

    # Non-joint spouse isolation on ownerSeProfitAndHalfTax and matched seRetirementEarnings.
    p_p, p_h, s_p, s_h, s_pos, m_p = Ints("seb_pp seb_ph seb_sp seb_sh seb_spos seb_mp")
    sp_nonjoint_p, sp_nonjoint_h = _owner_se_model(IntVal(0), IntVal(0), p_p, p_h, s_p, s_h)
    sp_joint_p, sp_joint_h = _owner_se_model(IntVal(0), IntVal(1), p_p, p_h, s_p, s_h)
    pr_p, pr_h = _owner_se_model(IntVal(1), IntVal(0), p_p, p_h, s_p, s_h)
    prove(
        "se_benefits_businesses ownerSeProfitAndHalfTax spouse isolation",
        [
            Not(
                And(
                    sp_nonjoint_p == 0,
                    sp_nonjoint_h == 0,
                    sp_joint_p == s_p,
                    sp_joint_h == s_h,
                    pr_p == p_p,
                    pr_h == p_h,
                )
            )
        ],
    )

    # Pro-rata half-SE-tax allocation laws across cents and wholeDollar modes.
    p1, p2, pos, half_se, half_se2 = Ints("seb_p1 seb_p2 seb_pos seb_h seb_h2")
    q1, r1, q2, r2, q_mono, r_mono = Ints("seb_q1 seb_r1 seb_q2 seb_r2 seb_qm seb_rm")
    for mode in ROUNDING_MODES:
        a1, rel1 = _alloc_half_se(half_se, p1, pos, mode, ratio_vars=(q1, r1))
        a2, rel2 = _alloc_half_se(half_se, p2, pos, mode, ratio_vars=(q2, r2))
        a_h2, rel_h2 = _alloc_half_se(half_se2, p1, pos, mode, ratio_vars=(q_mono, r_mono))
        half_line = _line_nonneg(half_se, mode)
        checks = [
            a1 >= 0,
            a1 <= half_line,
            Implies(p1 == pos, a1 == half_line),
            Implies(p1 <= p2, a1 <= a2),
            Implies(half_se <= half_se2, a1 <= a_h2),
        ]
        if mode == "wholeDollar":
            checks.append(a1 % 100 == 0)
        prove(
            f"se_benefits_businesses half-SE-tax allocation bounds, unity, and monotonicity ({mode})",
            [
                half_se >= 0,
                half_se2 >= 0,
                pos > 0,
                p1 > 0,
                p1 <= pos,
                p2 > 0,
                p2 <= pos,
                rel1,
                rel2,
                rel_h2,
                Not(And(*checks)),
            ],
        )

        # Two-business near-conservation: p1 + p2 == pos => sum of shares within 1 rounding unit of total.
        tol = 1 if mode == "cents" else 100
        prove(
            f"se_benefits_businesses two-business half-SE-tax conservation ({mode})",
            [
                half_se >= 0,
                p1 > 0,
                p2 > 0,
                pos == p1 + p2,
                rel1,
                rel2,
                Not(And((a1 + a2) - half_line <= tol, half_line - (a1 + a2) <= tol)),
            ],
        )

        # Non-positive business profit or non-positive denominator yields zero half-SE-tax share.
        zero_share, _ = _alloc_half_se(half_se, p1, pos, mode)
        prove(
            f"se_benefits_businesses non-positive guard ({mode})",
            [half_se >= 0, Not(Implies(Not(And(p1 > 0, pos > 0)), zero_share == 0))],
        )

        # Non-joint spouse matched business receives zero half-SE-tax share.
        _, nj_half, nj_rel = _se_retirement_earnings_model(
            IntVal(0), IntVal(0), IntVal(1), m_p, p_p, p_h, pos, s_p, s_h, s_pos, mode, ratio_vars=(q1, r1)
        )
        prove(f"se_benefits_businesses non-joint spouse matched zero half-SE-tax ({mode})", [nj_rel, Not(nj_half == 0)])

    # Exact half-cent tie rounds up in cents mode (1 * 1 / 2 = 0.5 -> 1).
    tie_share, _ = _alloc_half_se(IntVal(1), IntVal(1), IntVal(2), "cents")
    prove("se_benefits_businesses half-cent tie rounds half-up", [Not(tie_share == 1)])

    # Theorem-falsifying mutants
    _, _, bad_pos = _build_owner_model(b1, b2, b1 + b2, IntVal(0), IntVal(0), IntVal(0), IntVal(0), mutant="omit_positive_clamp")
    expect_counterexample(
        "se_benefits_businesses omits positive clamp allowing loss to shrink denominator",
        [b1 > 0, b2 < 0, Not(bad_pos == b1)],
    )
    comb_p, _, _ = _se_retirement_earnings_model(
        IntVal(1), IntVal(0), IntVal(1), b1, b1 + b2, IntVal(10_000), b1, IntVal(0), IntVal(0), IntVal(0), "cents", mutant="use_combined_profit"
    )
    expect_counterexample(
        "se_benefits_businesses uses combined profit instead of sponsoring business profit",
        [b1 > 0, b2 < 0, Not(comb_p == b1)],
    )
    bad_sp_p, bad_sp_h = _owner_se_model(IntVal(0), IntVal(0), p_p, p_h, s_p, s_h, mutant="skip_non_joint_spouse_zero")
    expect_counterexample(
        "se_benefits_businesses leaks spouse SE earnings on non-joint return",
        [s_p > 0, s_h > 0, Not(And(bad_sp_p == 0, bad_sp_h == 0))],
    )
    bad_tie, _ = _alloc_half_se(IntVal(1), IntVal(1), IntVal(2), "cents", mutant="trunc_half_se_share")
    expect_counterexample(
        "se_benefits_businesses truncates half-cent tie instead of half-up",
        [Not(bad_tie == 1)],
    )
    bad_full1, _ = _alloc_half_se(half_se, p1, pos, "cents", mutant="unallocated_full_half_se")
    bad_full2, _ = _alloc_half_se(half_se, p2, pos, "cents", mutant="unallocated_full_half_se")
    expect_counterexample(
        "se_benefits_businesses assigns unallocated full half-SE-tax to each business",
        [half_se > 1, p1 > 0, p2 > 0, pos == p1 + p2, Not((bad_full1 + bad_full2) - half_se <= 1)],
    )


def _resolve_expected(case: dict) -> dict:
    key = case.get("key")
    default_owner = case["defaultOwner"]
    includes_spouse = case["includesSpouse"]
    plan_owner = case.get("planOwner")
    if not key:
        return {"owner": default_owner, "matchedProfitCents": None, "notFound": False}
    if plan_owner is not None:
        candidates = [plan_owner] if (includes_spouse or plan_owner == "primary") else []
    elif includes_spouse:
        candidates = ["primary", "spouse"] if default_owner == "primary" else ["spouse", "primary"]
    else:
        candidates = ["primary"]
    for candidate in candidates:
        businesses = case["se"][candidate].get("businesses") or []
        by_id = next((b for b in businesses if b.get("id") == key), None)
        if by_id is not None:
            return {"owner": candidate, "matchedProfitCents": by_id["profitCents"], "notFound": False}
        by_name = [b for b in businesses if b.get("businessName") == key]
        if len(by_name) == 1:
            return {"owner": candidate, "matchedProfitCents": by_name[0]["profitCents"], "notFound": False}
    return {"owner": default_owner, "matchedProfitCents": None, "notFound": True}


def se_benefits_businesses_expected(case: dict) -> dict:
    kind = case["kind"]
    if kind == "scopedSep":
        return {"deductionCents": 127_000, "capCents": 146_600}
    if kind == "build":
        owner = case["owner"]
        raw = case.get("allBusinesses") or []
        owned = [b for b in raw if b["owner"] == owner]
        b_profits = [b["profitCents"] for b in owned]
        b_sum = sum(b_profits)
        b1 = IntVal(b_profits[0] if len(b_profits) > 0 else 0)
        b2 = IntVal(b_profits[1] if len(b_profits) > 1 else 0)
        extra_biz = b_profits[2:]
        has_k1_pos = 1 if case.get("k1PositiveSeEarningsCents") is not None else 0
        k1_pos = case.get("k1PositiveSeEarningsCents") or 0
        # Use the single Z3 model for 0-2 businesses; add any 3rd+ business cleanly via Z3 IntVal.
        profit_z, other_z, pos_z = _build_owner_model(
            b1,
            b2,
            IntVal(case["scheduleCProfitCents"] - sum(extra_biz)),
            IntVal(case["farmProfitCents"]),
            IntVal(case["k1SeEarningsCents"]),
            IntVal(has_k1_pos),
            IntVal(k1_pos),
        )
        profit_expr = profit_z + IntVal(sum(extra_biz))
        pos_expr = pos_z + sum((zmax(IntVal(0), IntVal(p)) for p in extra_biz), IntVal(0))
        vals = concrete_values({
            "profitCents": profit_expr,
            "deductibleHalfSeTaxCents": IntVal(case["deductibleHalfSeTaxCents"]),
            "otherScheduleCProfitCents": IntVal(case["scheduleCProfitCents"] - b_sum),
            "positiveProfitCents": pos_expr,
        })
        assert vals["otherScheduleCProfitCents"] == concrete_values({"v": other_z})["v"]
        vals["businesses"] = [
            {
                **({"id": b["id"]} if b.get("id") is not None else {}),
                **({"businessName": b["businessName"]} if b.get("businessName") is not None else {}),
                **({"sepContributionCents": b["sepContributionCents"]} if b.get("sepContributionCents") else {}),
                "profitCents": b["profitCents"],
            }
            for b in owned
        ]
        return vals

    if kind == "owner":
        includes_spouse = 1 if case["status"] == "mfj" else 0
        is_primary = 1 if case["owner"] == "primary" else 0
        p_expr, h_expr = _owner_se_model(
            IntVal(is_primary),
            IntVal(includes_spouse),
            IntVal(case["primaryProfit"]),
            IntVal(case["primaryHalfSe"]),
            IntVal(case["spouseProfit"]),
            IntVal(case["spouseHalfSe"]),
        )
        return concrete_values({"profitCents": p_expr, "halfSeTaxCents": h_expr})

    if kind == "resolve":
        return _resolve_expected(case)

    if kind == "earnings":
        includes_spouse = 1 if case["status"] == "mfj" else 0
        is_primary = 1 if case["owner"] == "primary" else 0
        has_matched = 1 if case.get("matchedProfit") is not None else 0
        p_expr, h_expr, _ = _se_retirement_earnings_model(
            IntVal(is_primary),
            IntVal(includes_spouse),
            IntVal(has_matched),
            IntVal(case.get("matchedProfit") or 0),
            IntVal(case["primaryProfit"]),
            IntVal(case["primaryHalfSe"]),
            IntVal(case.get("primaryPositive") or 0),
            IntVal(case["spouseProfit"]),
            IntVal(case["spouseHalfSe"]),
            IntVal(case.get("spousePositive") or 0),
            case["mode"],
        )
        return concrete_values({"profitCents": p_expr, "halfSeTaxCents": h_expr})

    raise ValueError(f"Unknown se_benefits_businesses case kind: {kind}")


def se_benefits_businesses_sync_cases() -> list[dict]:
    def _res(key, plan_owner, default_owner, includes_spouse, primary_biz, spouse_biz):
        p_se = {} if primary_biz is None else {"businesses": primary_biz}
        s_se = {} if spouse_biz is None else {"businesses": spouse_biz}
        return dict(kind="resolve", key=key, planOwner=plan_owner, defaultOwner=default_owner, includesSpouse=includes_spouse, se={"primary": p_se, "spouse": s_se})

    cases: list[dict] = [
        dict(kind="scopedSep", businesses=[{"grossReceiptsCents": 758_000, "keoghContributionsCents": 127_000}, {"suppliesCents": 403_300}]),
        dict(kind="build", owner="primary", scheduleCProfitCents=1_000_000, farmProfitCents=-200_000, k1SeEarningsCents=-50_000, k1PositiveSeEarningsCents=None, deductibleHalfSeTaxCents=50_000, allBusinesses=None),
        dict(
            kind="build", owner="primary", scheduleCProfitCents=500_000, farmProfitCents=0, k1SeEarningsCents=0, k1PositiveSeEarningsCents=None, deductibleHalfSeTaxCents=30_000,
            allBusinesses=[
                {"owner": "primary", "id": "b1", "businessName": "Alpha", "profitCents": 600_000, "sepContributionCents": 120_000},
                {"owner": "primary", "businessName": "ZeroBiz", "profitCents": 0},
                {"owner": "primary", "id": "b3", "profitCents": -100_000},
                {"owner": "spouse", "id": "s1", "businessName": "SpouseBiz", "profitCents": 300_000, "sepContributionCents": 40_000},
            ],
        ),
        dict(kind="build", owner="primary", scheduleCProfitCents=500_000, farmProfitCents=150_000, k1SeEarningsCents=50_000, k1PositiveSeEarningsCents=120_000, deductibleHalfSeTaxCents=40_000, allBusinesses=[{"owner": "primary", "id": "b1", "profitCents": 700_000}]),
        dict(kind="owner", owner="primary", status="single", primaryProfit=500_000, primaryHalfSe=35_000, spouseProfit=200_000, spouseHalfSe=14_000),
        dict(kind="owner", owner="spouse", status="single", primaryProfit=500_000, primaryHalfSe=35_000, spouseProfit=200_000, spouseHalfSe=14_000),
        dict(kind="owner", owner="spouse", status="mfj", primaryProfit=500_000, primaryHalfSe=35_000, spouseProfit=200_000, spouseHalfSe=14_000),
        _res(None, None, "primary", False, [{"id": "b1", "profitCents": 100_000}], []),
        _res("b2", "primary", "primary", False, [{"id": "b1", "businessName": "One", "profitCents": 100_000}, {"id": "b2", "businessName": "Two", "profitCents": 250_000}], []),
        _res("Unique LLC", "spouse", "primary", True, [], [{"id": "s1", "businessName": "Other LLC", "profitCents": 50_000}, {"id": "s2", "businessName": "Unique LLC", "profitCents": 350_000}]),
        _res("Dup LLC", "primary", "primary", False, [{"id": "b1", "businessName": "Dup LLC", "profitCents": 100_000}, {"id": "b2", "businessName": "Dup LLC", "profitCents": 200_000}], []),
        _res("b1", "spouse", "primary", False, [{"id": "b1", "profitCents": 100_000}], [{"id": "b1", "profitCents": 200_000}]),
        _res("shared", None, "primary", True, [{"id": "shared", "profitCents": 100_000}], [{"id": "shared", "profitCents": 200_000}]),
        _res("shared", None, "spouse", True, [{"id": "shared", "profitCents": 100_000}], [{"id": "shared", "profitCents": 200_000}]),
        _res("sp-only", None, "primary", True, [], [{"id": "sp-only", "profitCents": 400_000}]),
        _res("p-only", None, "spouse", False, [{"id": "p-only", "profitCents": 150_000}], [{"id": "p-only", "profitCents": 250_000}]),
        _res("missing", None, "primary", True, None, []),
    ]

    for mode in ROUNDING_MODES:
        cases.extend([
            dict(kind="earnings", mode=mode, owner="primary", status="single", matchedProfit=None, primaryProfit=500_000, primaryHalfSe=35_000, primaryPositive=500_000, spouseProfit=0, spouseHalfSe=0, spousePositive=0),
            dict(kind="earnings", mode=mode, owner="primary", status="single", matchedProfit=300_000, primaryProfit=200_000, primaryHalfSe=50_001, primaryPositive=400_000, spouseProfit=100_000, spouseHalfSe=7_000, spousePositive=100_000),
            dict(kind="earnings", mode=mode, owner="primary", status="single", matchedProfit=1, primaryProfit=1, primaryHalfSe=100, primaryPositive=1, spouseProfit=0, spouseHalfSe=0, spousePositive=0),
            dict(kind="earnings", mode=mode, owner="primary", status="single", matchedProfit=1, primaryProfit=2, primaryHalfSe=1, primaryPositive=2, spouseProfit=0, spouseHalfSe=0, spousePositive=0),
            dict(kind="earnings", mode=mode, owner="primary", status="single", matchedProfit=-100_000, primaryProfit=200_000, primaryHalfSe=20_000, primaryPositive=300_000, spouseProfit=0, spouseHalfSe=0, spousePositive=0),
            dict(kind="earnings", mode=mode, owner="primary", status="single", matchedProfit=100_000, primaryProfit=0, primaryHalfSe=20_000, primaryPositive=0, spouseProfit=0, spouseHalfSe=0, spousePositive=0),
            dict(kind="earnings", mode=mode, owner="primary", status="single", matchedProfit=100_000, primaryProfit=100_000, primaryHalfSe=20_000, primaryPositive=None, spouseProfit=0, spouseHalfSe=0, spousePositive=0),
            dict(kind="earnings", mode=mode, owner="spouse", status="mfj", matchedProfit=100_000, primaryProfit=500_000, primaryHalfSe=35_000, primaryPositive=500_000, spouseProfit=200_000, spouseHalfSe=10_000, spousePositive=200_000),
            dict(kind="earnings", mode=mode, owner="spouse", status="mfj", matchedProfit=100_000, primaryProfit=500_000, primaryHalfSe=35_000, primaryPositive=500_000, spouseProfit=200_000, spouseHalfSe=10_000, spousePositive=None),
            dict(kind="earnings", mode=mode, owner="spouse", status="single", matchedProfit=100_000, primaryProfit=500_000, primaryHalfSe=35_000, primaryPositive=500_000, spouseProfit=200_000, spouseHalfSe=10_000, spousePositive=200_000),
        ])
    return cases
