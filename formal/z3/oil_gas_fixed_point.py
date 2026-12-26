"""Z3 proofs and Bun sync replay for src/tax/oil-gas-fixed-point.ts."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from z3 import And, Bool, BoolVal, If, Implies, Int, IntVal, Not

from common import (
    ROOT,
    ROUNDING_MODES,
    CheckError,
    _alloc_prop_exact_z3,
    _line_nonneg,
    _max0,
    _min2,
    _round_nonneg,
    concrete_values,
    expect_counterexample,
    prove,
)

STD_DED_2025_SINGLE = 1_575_000


def _pct_depletion_addback_model(
    pct_dep_active, cost_dep_active, pct_dep_passive, cost_dep_passive, passive_disallowed, has_passive_entry, mode, mutant=None
):
    pa, ca = _line_nonneg(pct_dep_active, mode), _line_nonneg(cost_dep_active, mode)
    pp, cp = _line_nonneg(pct_dep_passive, mode), _line_nonneg(cost_dep_passive, mode)
    dis = _line_nonneg(passive_disallowed, mode)
    allowed_a = If(ca >= pa, ca, pa)
    allowed_p = If(cp >= pp, cp, pp)
    eff_a = pa if mutant == "addback_cost_dominated" else If(allowed_a == pa, pa, IntVal(0))
    eff_p = If(allowed_p == pp, pp, IntVal(0))
    passive_part = If(
        Not(has_passive_entry),
        IntVal(0),
        eff_p if mutant == "drop_passive_disallowed" else _max0(eff_p - dis),
    )
    total = eff_a + passive_part
    true_a = If(allowed_a == pa, pa, IntVal(0))
    true_p = If(And(has_passive_entry, allowed_p == pp), _max0(pp - dis), IntVal(0))
    law = And(
        total == true_a + true_p,
        total >= 0,
        total <= pa + pp,
        Implies(ca > pa, eff_a == 0),
        Implies(And(has_passive_entry, dis >= pp), passive_part == 0),
    )
    return dict(activeAddBackCents=eff_a, passiveAddBackCents=passive_part, totalAddBackCents=total), law


def _fixed_point_model(wages, gross, opex, idc, cost_dep, prior_carry, override_base, use_override, mode, mutant=None):
    w, g, o, i = [_line_nonneg(v, mode) for v in (wages, gross, opex, idc)]
    c, carry, ov = [_line_nonneg(v, mode) for v in (cost_dep, prior_carry, override_base)]
    net_before_dep = _max0(g - o - i)
    tent_pct = _round_nonneg(g * 15, 100, mode)
    avail_pct = _min2(tent_pct, net_before_dep) + carry

    def eval_pass(base):
        cap65 = _round_nonneg(_max0(base) * 65, 100, mode)
        active = avail_pct > c
        raw_pct = If(active, _min2(avail_pct, cap65), IntVal(0))
        dropped = And(active, c > 0, raw_pct <= c)
        allowed_pct = If(dropped, IntVal(0), raw_pct)
        allowed_dep = If(c >= allowed_pct, c, allowed_pct)
        net_og = g - o - i - allowed_dep
        ti_before_floor = w + net_og - IntVal(STD_DED_2025_SINGLE)
        addback = If(allowed_dep == allowed_pct, allowed_pct, IntVal(0))
        return cap65, allowed_pct, allowed_dep, ti_before_floor, addback

    init_base = If(use_override, ov, _max0(w + (g - o - i)))
    cap0, pct0, dep0, ti0, ab0 = eval_pass(init_base)
    if mutant == "drop_addback":
        next_base1 = _max0(ti0)
    else:
        next_base1 = _max0(ti0 + ab0)
    cap1, pct1, dep1, ti1, ab1 = eval_pass(next_base1)
    # After 1 step without QBI/itemized feedback, ti1 + ab1 == w + g - o - i - stdDed == ti0 + ab0
    # unless allowed_dep switches from pct to cost (which changes ti1 + ab1 by -c). Run a 2nd step for exact convergence.
    next_base2 = _max0(ti1) if mutant == "drop_addback" else _max0(ti1 + ab1)
    converged_after_1 = next_base2 == next_base1
    cap2, pct2, dep2, ti2, _ab2 = eval_pass(next_base2)

    final_cap = If(use_override, cap0, If(converged_after_1, cap1, cap2))
    final_pct = If(use_override, pct0, If(converged_after_1, pct1, pct2))
    final_dep = If(use_override, dep0, If(converged_after_1, dep1, dep2))
    final_ti = If(use_override, ti0, If(converged_after_1, ti1, ti2))
    final_addback = If(final_dep == final_pct, final_pct, IntVal(0))
    expected_base = _max0(final_ti + final_addback)
    expected_cap = _round_nonneg(expected_base * 65, 100, mode)
    final_carry = If(final_pct > 0, _max0(avail_pct - final_pct), If(And(avail_pct > c, c == 0), _max0(avail_pct - final_pct), IntVal(0)))

    fields = dict(
        taxableIncome65PercentCapCents=final_cap,
        allowedPercentageDepletionCents=final_pct,
        allowedDepletionCents=final_dep,
        taxableIncomeBeforeFloorCents=final_ti,
        depletionCarryforwardOutCents=final_carry,
    )
    law = And(
        final_pct <= final_cap,
        final_dep >= c,
        final_dep >= final_pct,
        Implies(use_override, final_cap == _round_nonneg(ov * 65, 100, mode)),
        Implies(Not(use_override), final_cap == expected_cap),
    )
    return fields, law


def _passive_amt_adjustments_model(net_og, other_passive_income, excess_dep, non_indep_idc, indep_idc, mutant=None):
    # Passive working interest net_og (typically negative) + other_passive_income >= 0, no active rental allowance.
    def sch_e(pref):
        return _max0(other_passive_income + net_og + pref)

    base = sch_e(IntVal(0))
    dep_only = sch_e(excess_dep)
    with_57a2e = sch_e(non_indep_idc) if mutant == "drop_depletion_from_57a2e" else sch_e(non_indep_idc + excess_dep)
    without_57a2e = sch_e(non_indep_idc + excess_dep + indep_idc)

    dep_adj = excess_dep if mutant == "raw_depletion_unnetted" else dep_only - base
    amt_adj = with_57a2e - base
    indep_delta = without_57a2e - with_57a2e
    fields = dict(
        passiveDepletionAmtAdjustmentCents=dep_adj,
        passiveAmtAdjustmentCents=amt_adj,
        passiveIndependentIdcAmtDeltaCents=indep_delta,
    )
    law = And(
        dep_adj >= 0,
        dep_adj <= amt_adj,
        amt_adj <= non_indep_idc + excess_dep,
        indep_delta >= 0,
        indep_delta <= indep_idc,
        Implies(And(excess_dep == 0, non_indep_idc == 0), And(dep_adj == 0, amt_adj == 0)),
        Implies(indep_idc == 0, indep_delta == 0),
    )
    return fields, law


def _reallocate_and_reconcile_model(
    p_gross,
    p_opex,
    p_idc,
    p_dep,
    p_ex_dep,
    p_suspended,
    p_indep,
    np_gross,
    np_opex,
    np_idc,
    np_dep,
    np_ex_dep,
    np_indep,
    other_passive_income,
    mode,
    mutant=None,
):
    pg, po, pi, pd, ped, ps = [_line_nonneg(v, mode) for v in (p_gross, p_opex, p_idc, p_dep, p_ex_dep, p_suspended)]
    ng, no, ni, nd, ned = [_line_nonneg(v, mode) for v in (np_gross, np_opex, np_idc, np_dep, np_ex_dep)]
    opi = _line_nonneg(other_passive_income, mode)

    p_ex_idc = _max0(pi - _round_nonneg(pi, 10, mode))
    np_ex_idc = _max0(ni - _round_nonneg(ni, 10, mode))
    p_net = pg - po - pi - pd
    np_net = ng - no - ni - nd

    # Initial allocation (before suspended-loss reallocation)
    init_amt_net = (p_net + p_ex_idc + ped) + (np_net + np_ex_idc + ned)
    init_pref_total = _max0((p_ex_idc + np_ex_idc) - _round_nonneg(_max0(init_amt_net) * 65, 100, mode))
    (init_p_share, init_np_share), _ = _alloc_prop_exact_z3(init_pref_total, [p_ex_idc, np_ex_idc], mode)
    init_p_non_indep = If(p_indep, IntVal(0), init_p_share)
    init_p_indep = If(p_indep, init_p_share, IntVal(0))
    init_np_non_indep = If(np_indep, IntVal(0), init_np_share)
    init_np_indep = If(np_indep, init_np_share, IntVal(0))

    # Step 1: computePassiveOilGasAmtAdjustments
    adj_fields, _ = _passive_amt_adjustments_model(p_net, opi, ped, init_p_non_indep, init_p_indep)
    p_dep_adj = adj_fields["passiveDepletionAmtAdjustmentCents"]
    p_amt_adj = adj_fields["passiveAmtAdjustmentCents"]
    p_indep_delta = adj_fields["passiveIndependentIdcAmtDeltaCents"]

    # Step 2: reallocateIdcPreferencesForSuspendedLosses when ps > 0
    p_deds = po + pi + pd
    if mutant == "skip_suspended_proration":
        allowed_p_ex_idc = p_ex_idc
        allowed_p_ex_dep = ped
    else:
        allowed_p_ex_idc = If(ps == 0, p_ex_idc, _round_nonneg(p_ex_idc * (p_deds - ps), p_deds, mode))
        allowed_p_ex_dep = If(ps == 0, ped, _round_nonneg(ped * (p_deds - ps), p_deds, mode))

    realloc_amt_net = (p_net + ps + allowed_p_ex_idc + allowed_p_ex_dep) + (np_net + np_ex_idc + ned)
    realloc_total = _max0((allowed_p_ex_idc + np_ex_idc) - _round_nonneg(_max0(realloc_amt_net) * 65, 100, mode))
    (_r_p_share, r_np_share), _ = _alloc_prop_exact_z3(realloc_total, [allowed_p_ex_idc, np_ex_idc], mode)

    final_np_indep = If(ps > 0, If(init_np_indep > 0, r_np_share, init_np_indep), init_np_indep)
    final_np_non_indep = If(ps > 0, If(And(init_np_indep == 0, init_np_non_indep > 0), r_np_share, init_np_non_indep), init_np_non_indep)

    # Step 3: reconcilePassiveOilGasAmt + oilGasDeferralAmtPreferenceCents
    if mutant == "double_count_passive":
        non_indep_total = final_np_non_indep + init_p_non_indep
        ex_dep_total = ned + ped
    else:
        non_indep_total = final_np_non_indep
        ex_dep_total = ned
    indep_total = final_np_indep + p_indep_delta
    total_amt_pref = non_indep_total + ex_dep_total + p_amt_adj
    deferral_pref = (
        non_indep_total + p_amt_adj
        if mutant == "drop_passive_depletion_from_deferral"
        else non_indep_total + p_amt_adj - p_dep_adj
    )

    fields = dict(
        nonIndependentIdcAmtPreferenceCents=non_indep_total,
        independentProducerExcessIdcCents=indep_total,
        totalExcessDepletionAmtPreferenceCents=ex_dep_total,
        passiveAmtAdjustmentCents=p_amt_adj,
        passiveDepletionAmtAdjustmentCents=p_dep_adj,
        totalAmtPreferenceCents=total_amt_pref,
        deferralAmtPreferenceCents=deferral_pref,
    )
    law = And(
        non_indep_total == final_np_non_indep,
        ex_dep_total == ned,
        total_amt_pref == non_indep_total + ex_dep_total + p_amt_adj,
        total_amt_pref - ex_dep_total - p_dep_adj == deferral_pref,
        deferral_pref >= 0,
        final_np_non_indep >= 0,
        final_np_indep >= 0,
        Implies(ps > 0, final_np_non_indep + final_np_indep <= realloc_total),
    )
    return fields, law


def prove_oil_gas_fixed_point() -> None:
    for mode in ROUNDING_MODES:
        # 1. percentageDepletionAddBackCents
        pa, ca, pp, cp, dis = [Int(f"ab_{n}_{mode}") for n in ("pa", "ca", "pp", "cp", "dis")]
        has_p = Bool(f"ab_hasp_{mode}")
        dom = [And(v >= 0, v <= 50_000_000) for v in (pa, ca, pp, cp, dis)]
        _, law = _pct_depletion_addback_model(pa, ca, pp, cp, dis, has_p, mode)
        prove(f"Oil-gas percentageDepletionAddBackCents ({mode})", [*dom, Not(law)])
        for m in ("addback_cost_dominated", "drop_passive_disallowed"):
            _, bad = _pct_depletion_addback_model(pa, ca, pp, cp, dis, has_p, mode, mutant=m)
            expect_counterexample(f"Oil-gas percentageDepletionAddBackCents {m} ({mode})", [*dom, Not(bad)])

        # 2. resolveFederalIncomeAndDeductions fixed-point loop
        w, g, o, i, c, carry, ov = [Int(f"fp_{n}_{mode}") for n in ("w", "g", "o", "i", "c", "carry", "ov")]
        use_ov = Bool(f"fp_ov_{mode}")
        dom_fp = [And(v >= 0, v <= 50_000_000) for v in (w, g, o, i, c, carry, ov)]
        _, law_fp = _fixed_point_model(w, g, o, i, c, carry, ov, use_ov, mode)
        prove(f"Oil-gas resolveFederalIncomeAndDeductions fixed point ({mode})", [*dom_fp, Not(law_fp)])
        _, bad_fp = _fixed_point_model(w, g, o, i, c, carry, ov, use_ov, mode, mutant="drop_addback")
        expect_counterexample(f"Oil-gas resolveFederalIncomeAndDeductions drop_addback ({mode})", [*dom_fp, Not(bad_fp)])

    # 3. computePassiveOilGasAmtAdjustments
    net_og, opi, ed, nid, iid = [Int(f"pa_{n}") for n in ("net", "opi", "ed", "nid", "iid")]
    dom_pa = [
        net_og >= -50_000_000,
        net_og <= 50_000_000,
        *[And(v >= 0, v <= 50_000_000) for v in (opi, ed, nid, iid)],
    ]
    _, law_pa = _passive_amt_adjustments_model(net_og, opi, ed, nid, iid)
    prove("Oil-gas computePassiveOilGasAmtAdjustments", [*dom_pa, Not(law_pa)])
    for m in ("drop_depletion_from_57a2e", "raw_depletion_unnetted"):
        _, bad_pa = _passive_amt_adjustments_model(net_og, opi, ed, nid, iid, mutant=m)
        expect_counterexample(f"Oil-gas computePassiveOilGasAmtAdjustments {m}", [*dom_pa, Not(bad_pa)])

    # 4. reallocateIdcPreferencesForSuspendedLosses (proration + 65% AMT net offset + passive preservation)
    for mode in ROUNDING_MODES:
        p_deds, p_sus, p_ex_idc, p_ex_dep, p_net = [Int(f"ra_p{n}_{mode}") for n in ("deds", "sus", "exi", "exd", "net")]
        np_ex_idc, np_ex_dep, np_net = [Int(f"ra_n{n}_{mode}") for n in ("exi", "exd", "net")]
        dom_ra = [
            p_deds > 0,
            p_deds <= 10_000_000,
            p_sus >= 0,
            p_sus <= p_deds,
            *[And(v >= 0, v <= 10_000_000) for v in (p_ex_idc, p_ex_dep, np_ex_idc, np_ex_dep)],
            p_net >= -10_000_000,
            p_net <= 10_000_000,
            np_net >= -10_000_000,
            np_net <= 10_000_000,
            p_ex_idc <= p_deds,
            p_ex_dep <= p_deds,
        ]
        if mode == "wholeDollar":
            dom_ra.extend([v % 100 == 0 for v in (p_deds, p_sus, p_ex_idc, p_ex_dep, p_net, np_ex_idc, np_ex_dep, np_net)])
        allowed_p_ex_idc = If(p_sus == 0, p_ex_idc, _round_nonneg(p_ex_idc * (p_deds - p_sus), p_deds, mode))
        allowed_p_ex_dep = If(p_sus == 0, p_ex_dep, _round_nonneg(p_ex_dep * (p_deds - p_sus), p_deds, mode))
        realloc_amt_net = (p_net + p_sus + allowed_p_ex_idc + allowed_p_ex_dep) + (np_net + np_ex_idc + np_ex_dep)
        realloc_total = _max0((allowed_p_ex_idc + np_ex_idc) - _round_nonneg(_max0(realloc_amt_net) * 65, 100, mode))
        (r_p_share, r_np_share), _ = _alloc_prop_exact_z3(realloc_total, [allowed_p_ex_idc, np_ex_idc], mode)
        law_ra = And(
            allowed_p_ex_idc >= 0,
            allowed_p_ex_idc <= p_ex_idc,
            Implies(p_sus == p_deds, And(allowed_p_ex_idc == 0, allowed_p_ex_dep == 0)),
            Implies(p_sus == 0, And(allowed_p_ex_idc == p_ex_idc, allowed_p_ex_dep == p_ex_dep)),
            r_p_share >= 0,
            r_np_share >= 0,
            r_p_share + r_np_share == realloc_total,
            Implies(allowed_p_ex_idc == 0, r_p_share == 0),
        )
        prove(f"Oil-gas reallocateIdcPreferencesForSuspendedLosses ({mode})", [*dom_ra, Not(law_ra)])
        bad_unprorated = p_ex_idc
        expect_counterexample(
            f"Oil-gas reallocateIdcPreferencesForSuspendedLosses skip_proration ({mode})",
            [*dom_ra, Not(Implies(p_sus == p_deds, bad_unprorated == 0))],
        )

    # 5. reconcilePassiveOilGasAmt + oilGasDeferralAmtPreferenceCents
    p_non_indep, p_ex_dep, np_non_indep, np_indep, np_ex_dep = [
        Int(f"rc_{n}") for n in ("p_ni", "p_ed", "np_ni", "np_i", "np_ed")
    ]
    p_amt_adj, p_dep_adj, p_indep_delta = [Int(f"rc_{n}") for n in ("p_amt", "p_dep", "p_id")]
    dom_rc = [
        *[And(v >= 0, v <= 50_000_000) for v in (p_non_indep, p_ex_dep, np_non_indep, np_indep, np_ex_dep, p_amt_adj, p_dep_adj, p_indep_delta)],
        p_dep_adj <= p_amt_adj,
    ]
    total_amt_pref = np_non_indep + np_ex_dep + p_amt_adj
    indep_total = np_indep + p_indep_delta
    deferral_pref = np_non_indep + p_amt_adj - p_dep_adj
    law_rc = And(
        total_amt_pref == np_non_indep + np_ex_dep + p_amt_adj,
        indep_total == np_indep + p_indep_delta,
        total_amt_pref - np_ex_dep - p_dep_adj == deferral_pref,
        deferral_pref >= 0,
    )
    prove("Oil-gas reconcilePassiveOilGasAmt & deferral identity", [*dom_rc, Not(law_rc)])
    expect_counterexample(
        "Oil-gas reconcilePassiveOilGasAmt double_count_passive",
        [*dom_rc, Not((np_non_indep + p_non_indep) + np_ex_dep + p_amt_adj == total_amt_pref)],
    )
    expect_counterexample(
        "Oil-gas oilGasDeferralAmtPreferenceCents drop_passive_depletion",
        [*dom_rc, Not(total_amt_pref - np_ex_dep - p_dep_adj == np_non_indep + p_amt_adj)],
    )


def replay_oil_gas_fixed_point() -> None:
    cases: list[dict] = []
    for mode in ROUNDING_MODES:
        # Fixed-point convergence + override bypass vectors
        for vals in (
            (1_600_000, 10_000_000, 0, 0, 0, 0, 0, False),
            (2_500_000, 20_000_000, 1_000_000, 500_000, 0, 1_000_000, 0, False),
            (3_000_000, 10_000_000, 2_000_000, 0, 1_200_000, 0, 0, False),
            (1_600_000, 10_000_000, 0, 0, 5_000_000, 0, 0, False),
            (1_600_000, 10_000_000, 0, 0, 0, 0, 2_000_000, True),
            (1_600_050, 10_000_050, 100_050, 50_050, 0, 0, 0, False),
        ):
            fields, _ = _fixed_point_model(
                *[IntVal(v) for v in vals[:7]], BoolVal(vals[7]), mode
            )
            cases.append(dict(kind="fixedPoint", mode=mode, values=list(vals), expected=concrete_values(fields)))

        # Passive AMT reconciliation + suspended-loss IDC reallocation vectors
        # (pg, po, pi, pd, p_basis, p_indep, ng, no, ni, nd, np_basis, np_indep, other_passive_income)
        for vals in (
            # Non-independent passive + non-independent nonpassive, partial passive suspension
            (1_000_000, 200_000, 2_000_000, 300_000, 100_000, False, 3_000_000, 500_000, 1_500_000, 200_000, 50_000, False, 500_000),
            # Independent passive + independent nonpassive, full passive suspension (other_passive=0)
            (1_000_000, 200_000, 2_000_000, 0, 0, True, 3_000_000, 500_000, 1_500_000, 450_000, 0, True, 0),
            # Non-independent passive with no suspension (other_passive absorbs full loss)
            (1_000_000, 200_000, 1_000_000, 300_000, 100_000, False, 2_000_000, 400_000, 1_000_000, 200_000, 50_000, False, 2_000_000),
            # Whole-dollar rounding sensitivity case
            (1_000_050, 200_050, 2_000_050, 300_050, 100_050, False, 3_000_050, 500_050, 1_500_050, 200_050, 50_050, False, 500_050),
        ):
            pg, po, pi, pd, p_basis, p_indep, ng, no, ni, nd, np_basis, np_indep, opi = vals
            pg_l, po_l, pi_l, pd_l, pb_l = [_line_nonneg(IntVal(v), mode) for v in (pg, po, pi, pd, p_basis)]
            ng_l, no_l, ni_l, nd_l, nb_l = [_line_nonneg(IntVal(v), mode) for v in (ng, no, ni, nd, np_basis)]
            opi_l = _line_nonneg(IntVal(opi), mode)
            ped_l = IntVal(0) if p_indep else _max0(pd_l - pb_l)
            ned_l = IntVal(0) if np_indep else _max0(nd_l - nb_l)
            p_loss = _max0(po_l + pi_l + pd_l - pg_l)
            ps_l = _max0(p_loss - opi_l)
            fields, _ = _reallocate_and_reconcile_model(
                pg_l, po_l, pi_l, pd_l, ped_l, ps_l, BoolVal(p_indep),
                ng_l, no_l, ni_l, nd_l, ned_l, BoolVal(np_indep), opi_l, mode,
            )
            cases.append(dict(kind="reconcilePassiveAmt", mode=mode, values=list(vals), expected=concrete_values(fields)))

    runner = Path(__file__).with_name("bun_sync_oil_gas_fixed_point.js")
    try:
        result = subprocess.run(
            ["bun", str(runner)],
            input=json.dumps(cases),
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=120,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise CheckError(3, f"oil-gas fixed-point Bun replay failed: {exc}") from exc
    if result.returncode or result.stdout.strip() != str(len(cases)):
        raise CheckError(3, f"oil-gas fixed-point engine drift: {result.stderr or result.stdout}")
    print(f"  oil-gas fixed-point replay: {len(cases)} engine cases")
