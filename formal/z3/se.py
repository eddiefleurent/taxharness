"""Z3 proofs and model for Schedule SE self-employment tax."""

from __future__ import annotations

from z3 import And, If, Ints, Not

from common import OASDI_BASES, ROUNDING_MODES, expect_counterexample, nonnegative_line, prove, rate_nonnegative, zmax, zmin

def se_model(profit, box3, cap, mode: str, *, coordinate_wages=True):
    owner_wages = nonnegative_line(box3, mode)
    raw_net = rate_nonnegative(zmax(0, profit), 9235, 10_000, mode)
    net = If(raw_net >= 40_000, raw_net, 0)
    oasdi_base = zmin(net, zmax(0, cap - owner_wages) if coordinate_wages else cap)
    tax = rate_nonnegative(oasdi_base, 124, 1_000, mode) + rate_nonnegative(net, 29, 1_000, mode)
    return {
        "rawNet": raw_net, "ownerWages": owner_wages, "oasdiBase": oasdi_base,
        "seNetEarningsCents": net, "seTaxCents": tax,
        "deductibleHalfSeTaxCents": rate_nonnegative(tax, 1, 2, mode),
    }


def prove_se() -> None:
    profit, box3, cap, higher_profit = Ints("profit box3 oasdiCap higherProfit")
    domain = [box3 >= 0, cap >= 0]
    for mode in ROUNDING_MODES:
        se = se_model(profit, box3, cap, mode)
        prove(f"schedule-se {mode} owner W-2 wages and SE earnings share the OASDI wage base", [
            *domain, Not(And(se["oasdiBase"] >= 0, se["oasdiBase"] + zmin(se["ownerWages"], cap) <= cap)),
        ])
        higher = se_model(higher_profit, box3, cap, mode)
        prove(f"schedule-se {mode} tax is nondecreasing in Schedule C profit", [
            *domain, higher_profit >= profit, higher["seTaxCents"] < se["seTaxCents"],
        ], tactic=("purify-arith", "smt"))
    uncoordinated = se_model(profit, box3, OASDI_BASES[2026], "cents", coordinate_wages=False)
    expect_counterexample("schedule-se ignoring the business owner's W-2 Box 3 wages", [
        box3 >= 0,
        uncoordinated["oasdiBase"] + zmin(uncoordinated["ownerWages"], OASDI_BASES[2026]) > OASDI_BASES[2026],
    ])
