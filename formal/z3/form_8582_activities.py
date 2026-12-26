"""Extracted helpers for form_8582."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not, Or
from form_8582_sources import lowered_sources
from common import (
    ROUNDING_MODES, _alloc_prop_z3, _line_nonneg, _line_signed, _max0, _min2, _round_nonneg,
    concrete_values,
)



def form_8582_activities_model(
    activities: list[dict],
    re_pro,
    income_before,
    adjustments,
    max_allow,
    zero_at,
    mfs_gate_ok,
    mode: str,
    *,
    additional_rental=0,
    portfolio_royalties=0,
    half_se=0,
    tax_year: int = 2025,
    disposed_all=BoolVal(False),
    special_ratio_vars: list | None = None,
    disallowed_ratio_vars: list | None = None,
    release_all_on_partial_disp: bool = False,
    allow_non_active_special: bool = False,
    ignore_re_pro: bool = False,
):
    any_disposed = Or(*[a["disposed"] for a in activities]) if activities else BoolVal(False)
    prepped = []
    for a in activities:
        cur = _line_signed(a["cur"], mode)
        prior = _line_nonneg(a["prior"], mode)
        net = cur - prior
        total_loss = _max0(-cur) + prior
        short_term = a.get("shortTerm", BoolVal(False))
        non_passive = Or(
            And(re_pro, a["matPart"], not ignore_re_pro),
            And(short_term, a["matPart"]),
            And(a.get("selfRental", False), net > 0),
        )
        disp = any_disposed if release_all_on_partial_disp else Or(a["disposed"], disposed_all)
        edpa = And(Not(non_passive), disp, net < 0)
        rp_used = If(non_passive, _min2(prior, _max0(cur)), IntVal(0))
        rp_rem = If(And(non_passive, Not(disp)), prior - rp_used, IntVal(0))
        p_cur = If(Or(non_passive, edpa), IntVal(0), cur)
        p_prior = If(non_passive, rp_rem, If(edpa, IntVal(0), prior))
        p_net = p_cur - p_prior
        p_active = And(Not(non_passive), Not(edpa), a["active"], Not(short_term))
        prepped.append({
            "cur": cur, "prior": prior, "net": net, "totalLoss": total_loss,
            "rePro": And(re_pro, a["matPart"], Not(short_term), not ignore_re_pro),
            "nonPassive": non_passive, "disp": disp, "edpa": edpa,
            "pNet": p_net, "pActive": p_active, "rpUsed": rp_used,
        })
    professional = sum(If(p["rePro"], p["cur"] - p["rpUsed"], 0) for p in prepped)
    other = sum(If(And(p["nonPassive"], Not(p["rePro"])), p["cur"] - p["rpUsed"], 0) for p in prepped)
    released = sum(If(p["edpa"], p["net"], If(And(p["nonPassive"], p["disp"]), p["rpUsed"] - p["prior"], 0)) for p in prepped)
    non_passive_se = additional_rental + _max0(professional) + other + released
    active_net = sum(If(p["pActive"], p["pNet"], IntVal(0)) for p in prepped)
    other_net = sum(If(Not(p["pActive"]), p["pNet"], IntVal(0)) for p in prepped)
    line4 = active_net + other_net
    half_se_addback = half_se if tax_year <= 2025 else IntVal(0)
    magi = _max0(income_before + portfolio_royalties + non_passive_se + _max0(line4) - adjustments + half_se_addback)
    raw_allow = _min2(max_allow, _round_nonneg(_max0(zero_at - magi), 2, mode))
    max_spec = If(mfs_gate_ok, raw_allow, IntVal(0))
    net_loss = _max0(-line4)
    active_loss_for_allow = net_loss if allow_non_active_special else _min2(_max0(-active_net), net_loss)
    spec_allow = If(line4 < 0, _min2(active_loss_for_allow, max_spec), IntVal(0))
    total_disallowed = If(line4 < 0, net_loss - spec_allow, IntVal(0))

    active_weights = [
        If(And(BoolVal(True) if allow_non_active_special else p["pActive"], p["pNet"] < 0), -p["pNet"], IntVal(0))
        for p in prepped
    ]
    spec_shares, c1 = _alloc_prop_z3(spec_allow, active_weights, mode, special_ratio_vars)
    rem_weights = [If(p["pNet"] < 0, -p["pNet"] - spec_shares[i], IntVal(0)) for i, p in enumerate(prepped)]
    dis_shares, c2 = _alloc_prop_z3(total_disallowed, rem_weights, mode, disallowed_ratio_vars)

    out_acts = []
    for i, p in enumerate(prepped):
        dis = If(line4 < 0, dis_shares[i], IntVal(0))
        allowed = p["totalLoss"] - dis
        net_se = p["cur"] - p["prior"] + dis
        out_acts.append({
            "currentIncomeOrLossCents": p["cur"],
            "priorSuspendedLossCents": p["prior"],
            "allowedLossCents": allowed,
            "disallowedCarryforwardOutCents": dis,
            "netScheduleECents": net_se,
            "treatedAsNonPassive": p["nonPassive"],
            "disposedInFull": p["disp"],
        })
    return {
        "ratioConstraints": And(c1, c2),
        "magiCents": magi,
        "specialAllowanceCents": spec_allow,
        "passiveLossAllowedCents": sum(a["allowedLossCents"] for a in out_acts),
        "passiveLossDisallowedCents": sum(a["disallowedCarryforwardOutCents"] for a in out_acts),
        "scheduleEOrdinaryIncomeCents": sum(a["netScheduleECents"] for a in out_acts) + additional_rental + portfolio_royalties,
        "activities": out_acts,
    }

def form_8582_activities_expected(case: dict) -> dict:
    mfs = case["status"] == "mfs"
    max_allow = 1_250_000 if mfs else 2_500_000
    zero_at = 7_500_000 if mfs else 15_000_000
    mfs_gate_ok = not mfs or case.get("livedApart", False)
    lowered = lowered_sources(case)
    z_acts = [
        {
            "cur": IntVal(a["currentIncomeOrLossCents"]),
            "prior": IntVal(a["priorSuspendedLossCents"]),
            "active": BoolVal(a["activeRentalParticipation"]),
            "matPart": BoolVal(bool(a.get("materialParticipation", False))),
            "selfRental": BoolVal(bool(a.get("selfRentalRecharacterization", False))),
            "shortTerm": BoolVal(0 < a.get("averageGuestStayDays", 0) <= 7),
            "disposed": BoolVal(a["disposedInFull"]),
        }
        for a, _meta in lowered["activities"]
    ]
    if not z_acts:
        total = lowered["additionalRental"] + lowered["portfolioRoyalties"]
        return {"scheduleEBusinessNetCents": lowered["additionalRental"], "scheduleEOrdinaryIncomeCents": total, "passiveLossAllowedCents": 0, "passiveLossDisallowedCents": 0}
    res = form_8582_activities_model(
        z_acts,
        BoolVal(case.get("rePro", False)),
        IntVal(case["incomeBefore"]),
        IntVal(case["adjustments"]),
        IntVal(max_allow),
        IntVal(zero_at),
        BoolVal(mfs_gate_ok),
        case["mode"],
        additional_rental=IntVal(lowered["additionalRental"]),
        portfolio_royalties=IntVal(lowered["portfolioRoyalties"]),
        half_se=IntVal(case.get("halfSe", 0)),
        tax_year=case["year"],
        disposed_all=BoolVal(bool(case.get("disposedAll", False))),
    )
    investment = sum(
        row["netScheduleECents"] for row, (a, _meta) in zip(res["activities"], lowered["activities"], strict=True) if a.get("section162RentalBusiness") is False
    )
    return {
        **concrete_values({
            "scheduleEOrdinaryIncomeCents": res["scheduleEOrdinaryIncomeCents"],
            "scheduleEBusinessNetCents": res["scheduleEOrdinaryIncomeCents"] - lowered["portfolioRoyalties"] - investment,
            "passiveLossAllowedCents": res["passiveLossAllowedCents"],
            "passiveLossDisallowedCents": res["passiveLossDisallowedCents"],
        }),
        "form8582": {
            **concrete_values({
                "magiCents": res["magiCents"],
                "specialAllowanceCents": res["specialAllowanceCents"],
                "passiveLossAllowedCents": res["passiveLossAllowedCents"],
                "passiveLossDisallowedCents": res["passiveLossDisallowedCents"],
            }),
            "activities": [
                {**concrete_values(a), **meta} for a, (_act, meta) in zip(res["activities"], lowered["activities"], strict=True)
            ],
        },
    }

def prove_form_8582_activities(prove, expect_counterexample) -> None:
    c0, c1, p0, p1, inc, adj, add_r, roy, half_se, max_a, zero_a = Ints(
        "a85c0 a85c1 a85p0 a85p1 a85inc a85adj a85addr a85roy a85hse a85max a85zero"
    )
    act0, act1, mp0, mp1, d0, d1, d_all, re_pro, mfs_ok = (
        Bool("a85act0"), Bool("a85act1"), Bool("a85mp0"), Bool("a85mp1"),
        Bool("a85d0"), Bool("a85d1"), Bool("a85dall"), Bool("a85re"), Bool("a85mfs"),
    )
    sq0, sr0, sq1, sr1, dq0, dr0, dq1, dr1 = Ints("a85sq0 a85sr0 a85sq1 a85sr1 a85dq0 a85dr0 a85dq1 a85dr1")
    acts = [
        {"cur": c0, "prior": p0, "active": act0, "matPart": mp0, "selfRental": Bool("a85selfRental"), "disposed": d0},
        {"cur": c1, "prior": p1, "active": act1, "matPart": mp1, "disposed": d1},
    ]
    dom = And(p0 >= 0, p1 >= 0, adj >= 0, roy >= 0, half_se >= 0, max_a > 0, zero_a >= 2 * max_a)
    for mode in ROUNDING_MODES:
        live = form_8582_activities_model(
            acts, re_pro, inc, adj, max_a, zero_a, mfs_ok, mode,
            additional_rental=add_r, portfolio_royalties=roy, half_se=half_se, tax_year=2025,
            disposed_all=d_all,
            special_ratio_vars=[(sq0, sr0), (sq1, sr1)],
            disallowed_ratio_vars=[(dq0, dr0), (dq1, dr1)],
        )
        t_loss0 = _max0(-_line_signed(c0, mode)) + _line_nonneg(p0, mode)
        t_loss1 = _max0(-_line_signed(c1, mode)) + _line_nonneg(p1, mode)
        prove(
            f"form-8582 activities {mode} conservation, per-activity 469(g) release, non-active gate, and RE professional",
            [dom, live["ratioConstraints"], Not(And(
                live["activities"][0]["allowedLossCents"] + live["activities"][0]["disallowedCarryforwardOutCents"] == t_loss0,
                live["activities"][1]["allowedLossCents"] + live["activities"][1]["disallowedCarryforwardOutCents"] == t_loss1,
                live["passiveLossAllowedCents"] + live["passiveLossDisallowedCents"] == t_loss0 + t_loss1,
                live["scheduleEOrdinaryIncomeCents"] == (
                    _line_signed(c0, mode) - _line_nonneg(p0, mode)
                    + _line_signed(c1, mode) - _line_nonneg(p1, mode)
                    + live["passiveLossDisallowedCents"]
                    + add_r + roy
                ),
                Implies(d0, live["activities"][0]["disallowedCarryforwardOutCents"] == 0),
                Implies(d_all, live["passiveLossDisallowedCents"] == 0),
                Implies(And(re_pro, mp0, p0 == 0), live["activities"][0]["disallowedCarryforwardOutCents"] == 0),
                Implies(And(Not(re_pro), Not(act0), Not(act1)), live["specialAllowanceCents"] == 0),
            ))],
        )
    bad_disp = form_8582_activities_model(
        acts, BoolVal(False), inc, adj, max_a, zero_a, BoolVal(False), "cents",
        special_ratio_vars=[(sq0, sr0), (sq1, sr1)],
        disallowed_ratio_vars=[(dq0, dr0), (dq1, dr1)],
        release_all_on_partial_disp=True,
    )
    expect_counterexample(
        "form-8582 releasing non-disposed activity loss when only another activity is disposed under 469(g)",
        [dom, d0, Not(d1), c0 < 0, c1 < 0, Not(act0), Not(act1), bad_disp["ratioConstraints"],
         bad_disp["activities"][1]["disallowedCarryforwardOutCents"] == 0],
    )
    bad_spec = form_8582_activities_model(
        acts, BoolVal(False), inc, adj, max_a, zero_a, BoolVal(True), "cents",
        special_ratio_vars=[(sq0, sr0), (sq1, sr1)],
        disallowed_ratio_vars=[(dq0, dr0), (dq1, dr1)],
        allow_non_active_special=True,
    )
    expect_counterexample(
        "form-8582 giving $25k special rental allowance to non-active passive losses",
        [dom, Not(act0), Not(act1), Not(d0), Not(d1), c0 < 0, inc < zero_a, bad_spec["ratioConstraints"],
         bad_spec["specialAllowanceCents"] > 0],
    )
    bad_re = form_8582_activities_model(
        acts, BoolVal(True), inc, adj, max_a, zero_a, BoolVal(False), "cents",
        special_ratio_vars=[(sq0, sr0), (sq1, sr1)],
        disallowed_ratio_vars=[(dq0, dr0), (dq1, dr1)],
        ignore_re_pro=True,
    )
    expect_counterexample(
        "form-8582 ignoring RE professional non-passive treatment for materially participating rental loss",
        [dom, mp0, p0 == 0, c0 < 0, Not(d0), inc >= zero_a, bad_re["ratioConstraints"],
         bad_re["activities"][0]["disallowedCarryforwardOutCents"] > 0],
    )
