"""Dedicated Z3 proof tasks for Form 8995-A prior SSTB loss stranding and aggregation."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not, Or

from common import ROUNDING_MODES, _alloc_prop_exact_z3, _alloc_prop_z3, _max0, _min2, _round_div_rel
from form_8995a_multi import (
    aggregation_assignment_z3,
    qbi_multi_trade_model,
    trade_component_z3,
)

SIMPLIFY_TACTIC = ("simplify", "propagate-values", "solve-eqs", "smt")


def prove_qbi_sstb_loss(prove, expect_counterexample) -> None:
    q0, q1, prior, prior_sstb, ti, gain, reit, thr, ph = Ints(
        "slq0 slq1 slpr slprs slti slgain slreit slthr slph"
    )
    aq0, ar0, aq1, ar1 = Ints("slaq0 slar0 slaq1 slar1")
    sq0, sr0, sq1, sr1 = Ints("slsq0 slsr0 slsq1 slsr1")
    dom = And(prior >= 0, prior_sstb >= 0, ti >= 0, gain >= 0, reit >= 0, thr >= 0, ph > 0)

    mixed_trades = [
        {"qbi": q0, "wages": IntVal(0), "ubia": IntVal(0), "sstb": BoolVal(True), "matPart": BoolVal(False)},
        {"qbi": q1, "wages": IntVal(0), "ubia": IntVal(0), "sstb": BoolVal(False), "matPart": BoolVal(False)},
    ]
    two_sstb_trades = [
        {"qbi": q0, "wages": IntVal(0), "ubia": IntVal(0), "sstb": BoolVal(True), "matPart": BoolVal(False)},
        {"qbi": q1, "wages": IntVal(0), "ubia": IntVal(0), "sstb": BoolVal(True), "matPart": BoolVal(False)},
    ]

    for mode in ROUNDING_MODES:
        live_mixed = qbi_multi_trade_model(
            mixed_trades, prior, ti, gain, reit, thr, ph, mode,
            prior_sstb=prior_sstb,
            sstb_alloc_ratio_vars=[(sq0, sr0), (sq1, sr1)],
            alloc_ratio_vars=[(aq0, ar0), (aq1, ar1)],
        )
        pos0 = _max0(live_mixed["trades"][0]["scaledQbiCents"])
        total_alloc = live_mixed["trades"][0]["allocatedLossCents"] + live_mixed["trades"][1]["allocatedLossCents"]
        prove(
            f"form-8995a prior-sstb {mode} SSTB-first loss netting, stranding conservation, and non-SSTB isolation",
            [dom, live_mixed["ratioConstraints"], Not(And(
                live_mixed["strandedSstb"] >= 0,
                live_mixed["strandedSstb"] <= live_mixed["priorSstbEff"],
                live_mixed["priorSstbEff"] <= live_mixed["priorTotal"],
                live_mixed["sstbAppliedTotal"] + live_mixed["strandedSstb"] == live_mixed["priorSstbEff"],
                live_mixed["sstbApplied"][0] == _min2(live_mixed["priorSstbEff"], pos0),
                live_mixed["sstbApplied"][1] == 0,
                live_mixed["strandedSstb"] <= live_mixed["qbiLossCarryforwardOutCents"],
                total_alloc + live_mixed["qbiLossCarryforwardOutCents"] == live_mixed["currentNeg"] + live_mixed["priorTotal"],
                Implies(
                    And(live_mixed["totalLoss"] == 0, q1 >= 0),
                    And(
                        live_mixed["trades"][1]["allocatedLossCents"] == 0,
                        live_mixed["trades"][1]["netQbiCents"] == live_mixed["trades"][1]["scaledQbiCents"],
                    ),
                ),
            ))],
            tactic=SIMPLIFY_TACTIC,
        )

        live_two_sstb = qbi_multi_trade_model(
            two_sstb_trades, prior, ti, gain, reit, thr, ph, mode,
            prior_sstb=prior,
            sstb_alloc_ratio_vars=[(sq0, sr0), (sq1, sr1)],
            alloc_ratio_vars=[(aq0, ar0), (aq1, ar1)],
        )
        prove(
            f"form-8995a prior-sstb {mode} two-SSTB exact proportional SSTB loss netting and stranding conservation",
            [dom, q0 >= 0, q1 >= 0, live_two_sstb["ratioConstraints"], Not(And(
                live_two_sstb["sstbApplied"][0] + live_two_sstb["sstbApplied"][1] == live_two_sstb["sstbAppliedTotal"],
                live_two_sstb["sstbAppliedTotal"] + live_two_sstb["strandedSstb"] == live_two_sstb["priorTotal"],
                live_two_sstb["qbiLossCarryforwardOutCents"] == live_two_sstb["strandedSstb"],
                live_two_sstb["qbiSstbLossCarryforwardOutCents"] == live_two_sstb["strandedSstb"],
            ))],
            tactic=SIMPLIFY_TACTIC,
        )

    unstranded = qbi_multi_trade_model(
        mixed_trades, prior, ti, gain, reit, thr, ph, "cents",
        prior_sstb=prior_sstb,
        sstb_alloc_ratio_vars=[(sq0, sr0), (sq1, sr1)],
        alloc_ratio_vars=[(aq0, ar0), (aq1, ar1)],
        strand_prior_sstb=False,
    )
    expect_counterexample(
        "form-8995a prior-sstb pooling prior SSTB loss into general pool breaks non-SSTB isolation",
        [dom, q0 == 0, q1 > 0, prior > 0, prior_sstb == prior,
         unstranded["ratioConstraints"], unstranded["trades"][1]["allocatedLossCents"] > 0],
    )

    dropped_cf = qbi_multi_trade_model(
        mixed_trades, prior, ti, gain, reit, thr, ph, "cents",
        prior_sstb=prior_sstb,
        sstb_alloc_ratio_vars=[(sq0, sr0), (sq1, sr1)],
        alloc_ratio_vars=[(aq0, ar0), (aq1, ar1)],
        include_stranded_in_total_cf=False,
    )
    dropped_alloc = dropped_cf["trades"][0]["allocatedLossCents"] + dropped_cf["trades"][1]["allocatedLossCents"]
    expect_counterexample(
        "form-8995a prior-sstb dropping stranded SSTB loss from total carryforward breaks conservation",
        [dom, q0 == 0, q1 > 0, prior > 0, prior_sstb == prior,
         dropped_cf["ratioConstraints"],
         dropped_alloc + dropped_cf["qbiLossCarryforwardOutCents"] != dropped_cf["currentNeg"] + dropped_cf["priorTotal"]],
    )

    uncapped_sstb = qbi_multi_trade_model(
        mixed_trades, prior, ti, gain, reit, thr, ph, "cents",
        prior_sstb=prior_sstb,
        sstb_alloc_ratio_vars=[(sq0, sr0), (sq1, sr1)],
        alloc_ratio_vars=[(aq0, ar0), (aq1, ar1)],
        cap_prior_sstb_by_total=False,
    )
    expect_counterexample(
        "form-8995a prior-sstb exceeding total prior QBI loss carryforward without cap",
        [dom, q0 == 0, q1 == 0, prior_sstb > prior,
         uncapped_sstb["ratioConstraints"],
         uncapped_sstb["strandedSstb"] > uncapped_sstb["priorTotal"]],
    )


def prove_qbi_aggregation(prove, expect_counterexample) -> None:
    s0, s1, s2, s3 = Bool("ags0"), Bool("ags1"), Bool("ags2"), Bool("ags3")
    m0_0, m0_1, m0_2, m0_3 = Bool("agm00"), Bool("agm01"), Bool("agm02"), Bool("agm03")
    m1_0, m1_1, m1_2, m1_3 = Bool("agm10"), Bool("agm11"), Bool("agm12"), Bool("agm13")
    miss0, miss1 = Bool("agmiss0"), Bool("agmiss1")
    lbl0, lbl1 = Ints("aglbl0 aglbl1")
    sstbs = [s0, s1, s2, s3]
    agg_specs = [
        {"members": [m0_0, m0_1, m0_2, m0_3], "missing": miss0, "label": lbl0},
        {"members": [m1_0, m1_1, m1_2, m1_3], "missing": miss1, "label": lbl1},
    ]
    lbl_dom = And(lbl0 > 0, lbl1 > 0)

    assign = aggregation_assignment_z3(sstbs, agg_specs)
    overlap01 = Or(And(m0_0, m1_0), And(m0_1, m1_1), And(m0_2, m1_2), And(m0_3, m1_3))
    has_sstb0 = Or(And(m0_0, s0), And(m0_1, s1), And(m0_2, s2), And(m0_3, s3))
    has_sstb1 = Or(And(m1_0, s0), And(m1_1, s1), And(m1_2, s2), And(m1_3, s3))
    prove(
        "form-8995a aggregation validation: SSTB rejection, duplicate-trade rejection, <2/missing rejection, and duplicate-label isolation",
        [lbl_dom, Not(And(
            Implies(s0, assign["groupKeys"][0] == 0),
            Implies(s1, assign["groupKeys"][1] == 0),
            Implies(s2, assign["groupKeys"][2] == 0),
            Implies(s3, assign["groupKeys"][3] == 0),
            Implies(has_sstb0, Not(assign["accepted"][0])),
            Implies(has_sstb1, Not(assign["accepted"][1])),
            Implies(miss0, And(Not(assign["accepted"][0]), assign["warnings"][0]["ignored"])),
            Implies(And(assign["accepted"][0], overlap01), Not(assign["accepted"][1])),
            Implies(
                And(assign["accepted"][0], assign["accepted"][1]),
                And(
                    Not(overlap01),
                    assign["warnings"][0]["key"] != assign["warnings"][1]["key"],
                    Implies(lbl0 == lbl1, assign["warnings"][1]["duplicateId"]),
                ),
            ),
        ))],
    )

    bad_sstb = aggregation_assignment_z3(sstbs, agg_specs, reject_sstb=False)
    expect_counterexample(
        "form-8995a aggregation allowing an SSTB trade into an aggregation group",
        [lbl_dom, s0, bad_sstb["groupKeys"][0] != 0],
    )

    bad_dup_trade = aggregation_assignment_z3(sstbs, agg_specs, reject_duplicate_trade=False)
    expect_counterexample(
        "form-8995a aggregation reusing a trade already assigned to an earlier group",
        [lbl_dom, bad_dup_trade["accepted"][0], bad_dup_trade["accepted"][1], overlap01],
    )

    bad_dup_label = aggregation_assignment_z3(sstbs, agg_specs, isolate_duplicate_label=False)
    expect_counterexample(
        "form-8995a aggregation pooling disjoint groups that share a duplicate label",
        [lbl_dom, bad_dup_label["accepted"][0], bad_dup_label["accepted"][1], lbl0 == lbl1,
         bad_dup_label["warnings"][0]["key"] == bad_dup_label["warnings"][1]["key"]],
    )

    bad_min_members = aggregation_assignment_z3(sstbs, agg_specs, require_two_members=False)
    expect_counterexample(
        "form-8995a aggregation accepting a missing-ID or single-trade group",
        [lbl_dom, miss0, bad_min_members["accepted"][0]],
    )

    nq0_u, nq1_u, w0_u, w1_u, u0_u, u1_u, exc_u, ph_u = Ints(
        "agnq0 agnq1 agw0 agw1 agu0 agu1 agexc agph"
    )
    gq0, gr0, gq1, gr1 = Ints("aggq0 aggr0 aggq1 aggr1")
    for mode in ROUNDING_MODES:
        unit = 1 if mode == "cents" else 100
        nq0, nq1 = unit * nq0_u, unit * nq1_u
        w0, w1 = unit * w0_u, unit * w1_u
        u0, u1 = unit * u0_u, unit * u1_u
        exc, ph = unit * exc_u, unit * ph_u
        gdom = And(nq0_u >= 0, nq1_u >= 0, w0_u >= 0, w1_u >= 0, u0_u >= 0, u1_u >= 0, ph_u > 0)
        g_comp = trade_component_z3(nq0 + nq1, w0 + w1, u0 + u1, exc, ph, mode)
        shares, g_c = _alloc_prop_exact_z3(g_comp, [nq0, nq1], mode, [(gq0, gr0), (gq1, gr1)])
        comp0 = trade_component_z3(nq0, w0, u0, exc, ph, mode)
        comp1 = trade_component_z3(nq1, w1, u1, exc, ph, mode)
        prove(
            f"form-8995a aggregation {mode} exact proportional group component distribution and wage/UBIA pooling",
            [gdom, nq0 + nq1 > 0, g_c, Not(And(
                shares[0] + shares[1] == g_comp,
                shares[0] >= 0,
                shares[1] >= 0,
                Implies(nq0 == 0, shares[0] == 0),
                Implies(nq1 == 0, shares[1] == 0),
                Implies(And(exc >= ph, nq0 > 0, w0 == 0, u0 == 0, nq1 == 0, w1 > 0), And(
                    comp0 == 0,
                    comp1 == 0,
                    g_comp >= 0,
                    shares[0] == g_comp,
                )),
            ))],
        )

    c_tot, p0, p1, iq0, ir0, iq1, ir1 = Ints("agctot agp0 agp1 agiq0 agir0 agiq1 agir1")
    s0_ind, c0_ind = _round_div_rel(c_tot * p0, p0 + p1, "cents", (iq0, ir0))
    s1_ind, c1_ind = _round_div_rel(c_tot * p1, p0 + p1, "cents", (iq1, ir1))
    expect_counterexample(
        "form-8995a aggregation independent per-member rounding breaks exact component distribution",
        [c_tot > 0, p0 > 0, p1 > 0, c_tot <= p0 + p1, c0_ind, c1_ind, s0_ind + s1_ind != c_tot],
    )


def prove_qbi_multi_trade(prove, expect_counterexample) -> None:
    q0, q1, w0, w1, u0, u1, prior, ti, gain, reit, thr, ph = Ints(
        "mq0 mq1 mw0 mw1 mu0 mu1 mpr mti mgain mreit mthr mph"
    )
    s0, s1, mp0, mp1 = Bool("ms0"), Bool("ms1"), Bool("mmp0"), Bool("mmp1")
    aq0, ar0, aq1, ar1 = Ints("maq0 mar0 maq1 mar1")
    trades = [
        {"qbi": q0, "wages": w0, "ubia": u0, "sstb": s0, "matPart": mp0},
        {"qbi": q1, "wages": w1, "ubia": u1, "sstb": s1, "matPart": mp1},
    ]
    dom = And(w0 >= 0, w1 >= 0, u0 >= 0, u1 >= 0, prior >= 0, ti >= 0, gain >= 0, reit >= 0, thr >= 0, ph > 0)
    for mode in ROUNDING_MODES:
        live = qbi_multi_trade_model(
            trades, prior, ti, gain, reit, thr, ph, mode,
            year_has_min_qbi=False, alloc_ratio_vars=[(aq0, ar0), (aq1, ar1)],
        )
        prove(
            f"form-8995a multi-trade {mode} proportional loss netting, carryforward conservation, and loss-trade wage isolation",
            [dom, live["ratioConstraints"], Not(And(
                live["qbiDeductionCents"] >= 0,
                live["qbiDeductionCents"] <= live["incomeLimit"],
                live["qbiLossCarryforwardOutCents"] >= 0,
                Implies(live["totalPos"] <= live["totalLoss"], And(
                    live["qbiLossCarryforwardOutCents"] == live["totalLoss"] - live["totalPos"],
                    live["business"] == 0,
                )),
                Implies(live["totalPos"] > live["totalLoss"], live["qbiLossCarryforwardOutCents"] == 0),
                Implies(And(ti >= thr + ph, Not(s0), q0 > 0, w0 == 0, u0 == 0, q1 < 0),
                        live["trades"][0]["componentCents"] == 0),
            ))],
            tactic=SIMPLIFY_TACTIC,
        )
        t_tot, w_tot, c_prev, d_step, sq0, sr0, sq1, sr1 = Ints("m3T m3W m3C m3d m3sq0 m3sr0 m3sq1 m3sr1")
        unit = 1 if mode == "cents" else 100
        v0, cv0 = _round_div_rel((unit * t_tot) * (unit * c_prev), unit * w_tot, mode, (sq0, sr0))
        v1, cv1 = _round_div_rel((unit * t_tot) * (unit * (c_prev + d_step)), unit * w_tot, mode, (sq1, sr1))
        ve, cve = _round_div_rel((unit * t_tot) * (unit * w_tot), unit * w_tot, mode, (sq0, sr0))
        prove(
            f"form-8995a multi-trade {mode} cumulative allocation step bound and endpoint identity",
            [t_tot >= 0, w_tot > 0, t_tot <= w_tot, c_prev >= 0, d_step >= 0, c_prev + d_step <= w_tot,
             cv0, cv1, Not(And(v1 >= v0, v1 - v0 <= unit * d_step, v1 <= unit * t_tot))],
        )
        prove(
            f"form-8995a multi-trade {mode} cumulative allocation boundary identities (0 -> 0, W -> T)",
            [t_tot >= 0, w_tot > 0, t_tot <= w_tot, cve, Not(ve == unit * t_tot)],
        )
        p0, p1, p2, loss3 = Ints("m3p0 m3p1 m3p2 m3loss")
        c0q, c0r, c1q, c1r, c2q, c2r = Ints("m3c0q m3c0r m3c1q m3c1r m3c2q m3c2r")
        w3 = [unit * p0, unit * p1, unit * p2]
        shares3, alloc_c3 = _alloc_prop_z3(unit * loss3, w3, mode, [(c0q, c0r), (c1q, c1r), (c2q, c2r)])
        a0, a1, a2 = unit * c0q, unit * c1q, unit * c2q
        step_lemmas = And(
            0 <= a0, a0 <= w3[0], a0 <= unit * loss3,
            a0 <= a1, a1 - a0 <= w3[1], a1 <= unit * loss3,
            a1 <= a2, a2 - a1 <= w3[2], a2 == unit * loss3,
        )
        prove(
            f"form-8995a multi-trade {mode} 3-trade cumulative proportional allocation exact sum conservation",
            [p0 >= 0, p1 >= 0, p2 >= 0, loss3 >= 0, loss3 <= p0 + p1 + p2, p0 + p1 + p2 > 0,
             alloc_c3, step_lemmas, Not(And(
                sum(shares3) == unit * loss3,
                shares3[0] >= 0, shares3[0] <= w3[0],
                shares3[1] >= 0, shares3[1] <= w3[1],
                shares3[2] >= 0, shares3[2] <= w3[2],
            ))],
        )
        live26 = qbi_multi_trade_model(
            trades, prior, ti, gain, reit, thr, ph, mode,
            year_has_min_qbi=True, alloc_ratio_vars=[(aq0, ar0), (aq1, ar1)],
        )
        prove(
            f"form-8995a multi-trade {mode} 2026 active minimum deduction statutory bound",
            [dom, Not(live26["qbiDeductionCents"] <= If(_max0(ti) > IntVal(40_000), _max0(ti), IntVal(40_000)))],
            tactic=("simplify", "elim-uncnstr", "smt"),
        )
    pooled = qbi_multi_trade_model(
        trades, prior, ti, gain, reit, thr, ph, "cents",
        alloc_ratio_vars=[(aq0, ar0), (aq1, ar1)], pool_loss_wages=True,
    )
    expect_counterexample(
        "form-8995a multi-trade transferring loss-trade W-2 wages to a zero-wage positive trade",
        [dom, ti >= thr + ph, Not(s0), Not(s1), q0 > 0, w0 == 0, u0 == 0, q1 < 0, w1 > 0,
         pooled["ratioConstraints"], pooled["trades"][0]["componentCents"] > 0],
    )
    no_net = qbi_multi_trade_model(
        trades, prior, ti, gain, reit, thr, ph, "cents",
        alloc_ratio_vars=[(aq0, ar0), (aq1, ar1)], skip_loss_netting=True,
    )
    expect_counterexample(
        "form-8995a multi-trade skipping proportional loss netting before 20% component",
        [dom, Not(s0), Not(s1), q0 > 0, q1 < 0, q0 + q1 > 0, no_net["ratioConstraints"],
         no_net["trades"][0]["netQbiCents"] == q0],
    )
    bad_min = qbi_multi_trade_model(
        trades, prior, ti, gain, reit, thr, ph, "cents",
        year_has_min_qbi=True, alloc_ratio_vars=[(aq0, ar0), (aq1, ar1)], ignore_material_part=True,
    )
    expect_counterexample(
        "form-8995a multi-trade counting passive trades toward 2026 $400 active QBI minimum",
        [dom, Not(mp0), Not(mp1), bad_min["ratioConstraints"], bad_min["activeNet"] > 0],
    )
    q2, iq0, ir0, iq1, ir1, iq2, ir2 = Ints("mq2 miq0 mir0 miq1 mir1 miq2 mir2")
    trades3 = [
        {"qbi": q0, "wages": IntVal(0), "ubia": IntVal(0), "sstb": BoolVal(False), "matPart": BoolVal(False)},
        {"qbi": q1, "wages": IntVal(0), "ubia": IntVal(0), "sstb": BoolVal(False), "matPart": BoolVal(False)},
        {"qbi": q2, "wages": IntVal(0), "ubia": IntVal(0), "sstb": BoolVal(False), "matPart": BoolVal(False)},
    ]
    indep_loss = qbi_multi_trade_model(
        trades3, prior, ti, gain, reit, thr, ph, "cents",
        alloc_ratio_vars=[(iq0, ir0), (iq1, ir1), (iq2, ir2)], independent_loss_rounding=True,
    )
    expect_counterexample(
        "form-8995a multi-trade independent per-trade loss rounding breaks exact loss conservation",
        [dom, q0 > 0, q1 > 0, q2 > 0, prior > 0, prior <= q0 + q1 + q2,
         indep_loss["ratioConstraints"],
         sum(t["allocatedLossCents"] for t in indep_loss["trades"]) != prior],
    )
