"""Bounded Z3 proofs and concrete evaluator for equity compensation reconciliation."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not, Or

from common import _max0, _min2, concrete_values


def equity_ordinary_model(
    plan: str,
    qualifying,
    actual_cost,
    acq_fmv,
    proceeds,
    grant_fmv,
    grant_opt_price,
    *,
    apply_floor: bool = True,
    iso_qualifying_zero: bool = True,
):
    floor = _max0 if apply_floor else (lambda x: x)
    sale_gain = proceeds - actual_cost
    if plan in ("rsu", "nso"):
        return floor(acq_fmv - actual_cost)
    if plan == "iso":
        qual_val = IntVal(0) if iso_qualifying_zero else floor(acq_fmv - actual_cost)
        disqual_val = floor(_min2(acq_fmv - actual_cost, sale_gain))
        return If(qualifying, qual_val, disqual_val)
    discount = grant_fmv - grant_opt_price
    qual_val = floor(_min2(sale_gain, discount))
    disqual_val = floor(acq_fmv - actual_cost)
    return If(qualifying, qual_val, disqual_val)


def equity_basis_fix_model(
    proceeds,
    reported_basis,
    actual_cost,
    ordinary_income,
    *,
    correct_sign_fix: bool = True,
):
    correct_basis = actual_cost + ordinary_income
    needed_adj = reported_basis - correct_basis
    adjusted_gain = proceeds - correct_basis
    espp_ord = If(needed_adj < 0, -needed_adj, IntVal(0))
    basis_red = If(needed_adj > 0, needed_adj if correct_sign_fix else -needed_adj, IntVal(0))
    # Round-trip through capital-adjustments: -(espp_ord - basis_red)
    recomputed_adj = -(espp_ord - basis_red)
    return {
        "correctBasisCents": correct_basis,
        "neededAdjustmentCents": needed_adj,
        "adjustedGainCents": adjusted_gain,
        "esppOrdinaryIncomeCents": espp_ord,
        "basisReductionCents": basis_red,
        "recomputedAdjustmentCents": recomputed_adj,
    }


def w2_shortfall_model(inc_p, inc_s, inc_u, ev_p, ev_s, *, include_unknown: bool = True):
    gap_p = inc_p - ev_p
    gap_s = inc_s - ev_s
    leftover = _max0(-gap_p) + _max0(-gap_s)
    unknown_gap = _max0(inc_u - leftover) if include_unknown else IntVal(0)
    shortfall = _max0(gap_p) + _max0(gap_s) + unknown_gap
    return {"shortfallCents": shortfall, "leftoverCents": leftover}


def equity_comp_reconciler_expected(case: dict) -> dict:
    if case["kind"] == "lot":
        ord_val = equity_ordinary_model(
            case["plan"],
            BoolVal(case.get("qualifying", False)),
            IntVal(case["actualCostCents"]),
            IntVal(case.get("acquisitionFmvCents", 0)),
            IntVal(case["proceedsCents"]),
            IntVal(case.get("grantFmvCents", 0)),
            IntVal(case.get("grantDateOptionPriceCents", 0)),
        )
        fix = equity_basis_fix_model(
            IntVal(case["proceedsCents"]),
            IntVal(case["reportedBasisCents"]),
            IntVal(case["actualCostCents"]),
            ord_val,
        )
        vals = concrete_values({"ordinaryIncomeCents": ord_val, **fix})
        return {
            "ordinaryIncomeCents": vals["ordinaryIncomeCents"],
            "correctBasisCents": vals["correctBasisCents"],
            "neededAdjustmentCents": vals["neededAdjustmentCents"],
            "adjustedGainCents": vals["adjustedGainCents"],
            "esppOrdinaryIncomeCents": vals["esppOrdinaryIncomeCents"],
            "basisReductionCents": vals["basisReductionCents"],
        }
    sf = w2_shortfall_model(
        IntVal(case["incPrimary"]),
        IntVal(case["incSpouse"]),
        IntVal(case["incUnknown"]),
        IntVal(case["evPrimary"]),
        IntVal(case["evSpouse"]),
    )
    return {"shortfallCents": concrete_values(sf)["shortfallCents"]}


def prove_equity_comp_reconciler(prove, expect_counterexample) -> None:
    cost, fmv, proc, g_fmv, g_opt, rep_basis = Ints("eqCost eqFmv eqProc eqGFmv eqGOpt eqRepBasis")
    qual = Bool("eqQual")
    dom = [cost >= 0, fmv >= 0, proc >= 0, g_fmv >= 0, g_opt >= 0, rep_basis >= 0]

    for plan in ("rsu", "nso", "iso", "espp"):
        ord_val = equity_ordinary_model(plan, qual, cost, fmv, proc, g_fmv, g_opt)
        extra = []
        if plan == "iso":
            extra = [
                Implies(qual, ord_val == 0),
                Implies(Not(qual), ord_val <= _max0(proc - cost)),
                Implies(Not(qual), ord_val <= _max0(fmv - cost)),
            ]
        elif plan == "espp":
            extra = [
                Implies(qual, ord_val <= _max0(proc - cost)),
                Implies(qual, ord_val <= _max0(g_fmv - g_opt)),
                Implies(Not(qual), ord_val == _max0(fmv - cost)),
            ]
        prove(
            f"equity-comp {plan} ordinary income floor and statutory bounds",
            [*dom, Not(And(ord_val >= 0, *extra))],
        )

    wash_basis, rest = Ints("eqWashBasis eqRest")
    replacement = Bool("eqReplacement")
    skipped = IntVal(-1)
    first_test = If(wash_basis > 0, skipped, If(replacement, skipped, rest))
    repeated_test = If(wash_basis > 0, skipped, If(Or(wash_basis > 0, replacement), skipped, rest))
    prove("equity-comp wash basis is decided once, before the replacement search", [Not(first_test == repeated_test)])
    expect_counterexample(
        "equity-comp replacement search alone misses a reported wash basis",
        [wash_basis > 0, rest >= 0, Not(If(replacement, skipped, rest) == skipped)],
    )

    no_floor_mut = equity_ordinary_model("rsu", BoolVal(False), cost, fmv, proc, g_fmv, g_opt, apply_floor=False)
    expect_counterexample(
        "equity-comp unfloored RSU mutant produces negative ordinary income",
        [*dom, Not(no_floor_mut >= 0)],
    )
    iso_qual_mut = equity_ordinary_model("iso", BoolVal(True), cost, fmv, proc, g_fmv, g_opt, iso_qualifying_zero=False)
    expect_counterexample(
        "equity-comp ISO qualifying nonzero mutant charges ordinary income on qualifying sale",
        [*dom, Not(iso_qual_mut == 0)],
    )

    ord_sym = Ints("eqOrdSym")[0]
    fix = equity_basis_fix_model(proc, rep_basis, cost, ord_sym)
    prove(
        "equity-comp basis correction identity and capital-adjustments round-trip",
        [
            proc >= 0,
            rep_basis >= 0,
            cost >= 0,
            ord_sym >= 0,
            Not(And(
                fix["correctBasisCents"] == cost + ord_sym,
                fix["neededAdjustmentCents"] == rep_basis - fix["correctBasisCents"],
                fix["adjustedGainCents"] == proc - rep_basis + fix["neededAdjustmentCents"],
                fix["esppOrdinaryIncomeCents"] >= 0,
                fix["basisReductionCents"] >= 0,
                Implies(fix["neededAdjustmentCents"] > 0, And(fix["basisReductionCents"] == fix["neededAdjustmentCents"], fix["esppOrdinaryIncomeCents"] == 0)),
                Implies(fix["neededAdjustmentCents"] < 0, And(fix["esppOrdinaryIncomeCents"] == -fix["neededAdjustmentCents"], fix["basisReductionCents"] == 0)),
                fix["recomputedAdjustmentCents"] == fix["neededAdjustmentCents"],
            )),
        ],
    )
    sign_mut = equity_basis_fix_model(proc, rep_basis, cost, ord_sym, correct_sign_fix=False)
    expect_counterexample(
        "equity-comp inverted basisReductionCents sign mutant breaks round-trip",
        [proc >= 0, rep_basis >= 0, cost >= 0, ord_sym >= 0, rep_basis > cost + ord_sym, Not(sign_mut["recomputedAdjustmentCents"] == sign_mut["neededAdjustmentCents"])],
    )

    inc_p, inc_s, inc_u, ev_p, ev_s = Ints("eqIncP eqIncS eqIncU eqEvP eqEvS")
    w2_dom = [inc_p >= 0, inc_s >= 0, inc_u >= 0, ev_p >= 0, ev_s >= 0]
    sf = w2_shortfall_model(inc_p, inc_s, inc_u, ev_p, ev_s)
    total_inc = inc_p + inc_s + inc_u
    total_ev = ev_p + ev_s
    prove(
        "equity-comp W-2 shortfall conservation across primary, spouse, and unknown owners",
        [
            *w2_dom,
            Not(And(
                sf["shortfallCents"] >= 0,
                sf["shortfallCents"] <= total_inc,
                sf["shortfallCents"] >= total_inc - total_ev,
                Implies(And(ev_p >= inc_p, ev_s >= inc_s, total_ev >= total_inc), sf["shortfallCents"] == 0),
            )),
        ],
    )
    unk_mut = w2_shortfall_model(inc_p, inc_s, inc_u, ev_p, ev_s, include_unknown=False)
    expect_counterexample(
        "equity-comp dropped unknown-owner shortfall mutant under-reports unconfirmed W-2 income",
        [*w2_dom, Not(unk_mut["shortfallCents"] >= total_inc - total_ev)],
    )
