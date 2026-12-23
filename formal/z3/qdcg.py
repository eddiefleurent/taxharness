"""Z3 proofs and concrete evaluator for Qualified Dividends and Capital Gain Tax Worksheet."""

from __future__ import annotations

from z3 import And, BoolVal, If, Implies, Int, Ints, IntVal, Not, Or, sat

from common import (
    CheckError, L_PCT, O_PCT, WITNESS_DROP, WITNESS_PA, WITNESS_STATUS, WITNESS_YEAR,
    bracket_num_z3, concrete_cents, expect_counterexample, ordered_edges, prove, solve,
    z3_base, z3_round_half_up_nonneg,
)

def qdcg_split(taxable, gain, pref_mode: str = "min"):
    if pref_mode == "gain":
        pref = gain
    elif pref_mode == "min":
        pref = If(taxable < gain, taxable, gain)
    else:
        raise CheckError(1, f"unknown preferential split {pref_mode}")
    ordinary_income = If(taxable - pref > 0, taxable - pref, 0)
    return pref, ordinary_income


def _round_ordinary_wd(num):
    return ((num + 5000) / 10000) * 100


def ordinary_wd_z3(amount, ordinary_edges):
    return _round_ordinary_wd(bracket_num_z3(z3_base(amount), IntVal(0), ordinary_edges, O_PCT, False))


def pref_wd_z3(amount, offset, ltcg_edges):
    return bracket_num_z3(amount, offset, ltcg_edges, L_PCT, True)


def _qdcg_clamp_income(pref, regular, part, pref_tax, *, clamp: bool = True):
    stack = part + pref_tax
    use_regular = Or(pref <= 0, And(BoolVal(clamp), regular < stack))
    return If(use_regular, regular, stack)


def qdcg_model(taxable, gain, ordinary_edges, ltcg_edges, mode: str, *, clamp: bool = True, pref_mode: str = "min"):
    pref, ordinary_income = qdcg_split(taxable, gain, pref_mode)
    if mode == "cents":
        regular = z3_round_half_up_nonneg(bracket_num_z3(taxable, IntVal(0), ordinary_edges, O_PCT, False), 100)
        part = z3_round_half_up_nonneg(bracket_num_z3(ordinary_income, IntVal(0), ordinary_edges, O_PCT, False), 100)
        pref_tax = z3_round_half_up_nonneg(bracket_num_z3(pref, ordinary_income, ltcg_edges, L_PCT, False), 100)
    else:
        regular = ordinary_wd_z3(taxable, ordinary_edges)
        part = ordinary_wd_z3(ordinary_income, ordinary_edges)
        pref_tax = pref_wd_z3(pref, ordinary_income, ltcg_edges)
    stack = part + pref_tax
    use_regular = Or(pref <= 0, And(BoolVal(clamp), regular < stack))
    ordinary_out = If(use_regular, regular, part)
    pref_out = If(use_regular, IntVal(0), pref_tax)
    income = _qdcg_clamp_income(pref, regular, part, pref_tax, clamp=clamp)
    return {
        "ordinaryTaxCents": ordinary_out,
        "preferentialTaxCents": pref_out,
        "incomeTaxCents": income,
        "income": income,
        "regular": regular,
        "pref": pref,
        "ordinary": ordinary_income,
    }


def qdcg_expected(taxable: int, gain: int, ordinary: list[int], ltcg: list[int], mode: str) -> dict[str, int]:
    res = qdcg_model(
        IntVal(taxable), IntVal(gain),
        [IntVal(e) for e in ordinary], [IntVal(e) for e in ltcg],
        mode,
    )
    return concrete_cents({
        "ordinaryTaxCents": res["ordinaryTaxCents"],
        "preferentialTaxCents": res["preferentialTaxCents"],
        "incomeTaxCents": res["incomeTaxCents"],
    })


def _prove_qdcg_clamp_lemmas(label: str) -> None:
    pref, pref2, reg, reg2, part, part2, pt, pt2 = Ints("qcPref qcPref2 qcReg qcReg2 qcPart qcPart2 qcPt qcPt2")
    inc = _qdcg_clamp_income(pref, reg, part, pt, clamp=True)
    inc2 = _qdcg_clamp_income(pref2, reg2, part2, pt2, clamp=True)
    nonneg = And(pref >= 0, reg >= 0, part >= 0, pt >= 0)
    prove(
        f"qdcg {label} clamp bounds: 0 <= income <= regular",
        [nonneg, Not(And(inc >= 0, inc <= reg))],
    )
    prove(
        f"qdcg {label} clamp preserves monotonicity when regular, ordinary part, and preferential tax are nondecreasing",
        [
            nonneg,
            pref2 >= pref,
            reg2 >= reg,
            part2 >= part,
            pt2 >= pt,
            Implies(pref == 0, part == reg),
            Not(inc2 >= inc),
        ],
    )


def prove_qdcg_cents() -> None:
    ordinary_edges, ordinary_order = ordered_edges(["o1", "o2", "o3", "o4", "o5", "o6"])
    ltcg_edges, ltcg_order = ordered_edges(["l1", "l2"])
    taxable, gain = Ints("ti ncg")
    domain = And(ordinary_order, ltcg_order, taxable >= 0, gain >= 0)
    cents = qdcg_model(taxable, gain, ordinary_edges, ltcg_edges, "cents", clamp=True)
    prove(
        "qdcg pref <= taxable and ordinary_income + pref == taxable when gain >= 0",
        [domain, Not(And(cents["pref"] <= taxable, cents["ordinary"] + cents["pref"] == taxable))],
    )
    bare_pref = qdcg_model(taxable, gain, ordinary_edges, ltcg_edges, "cents", clamp=True, pref_mode="gain")
    expect_counterexample(
        "qdcg without min(taxable, gain)",
        [domain, Not(And(
            bare_pref["pref"] <= taxable,
            bare_pref["ordinary"] + bare_pref["pref"] == taxable,
        ))],
    )

    oa, pa = Ints("oaCents paCents")
    oa_dom = And(ordinary_order, oa >= 0)
    pa_dom = And(ltcg_order, oa >= 0, pa >= 0)
    bn_o0 = bracket_num_z3(oa, IntVal(0), ordinary_edges, O_PCT, False)
    bn_o1 = bracket_num_z3(oa + 1, IntVal(0), ordinary_edges, O_PCT, False)
    prove(
        "qdcg cents ordinary bracket numerator is nonnegative and nondecreasing",
        [oa_dom, Not(And(bn_o0 >= 0, bn_o1 >= bn_o0))],
    )
    bn_p0 = bracket_num_z3(pa, oa, ltcg_edges, L_PCT, False)
    bn_p_pa = bracket_num_z3(pa + 1, oa, ltcg_edges, L_PCT, False)
    bn_p_oa = bracket_num_z3(pa, oa + 1, ltcg_edges, L_PCT, False)
    prove(
        "qdcg cents preferential bracket numerator is nonnegative and nondecreasing in amount and offset",
        [pa_dom, Not(And(bn_p0 >= 0, bn_p_pa >= bn_p0, bn_p_oa >= bn_p0))],
    )
    n1, n2 = Ints("qdcgNum1 qdcgNum2")
    prove(
        "qdcg cents half-up rounding is nonnegative and monotone",
        [0 <= n1, n1 <= n2, Not(And(
            z3_round_half_up_nonneg(n1, 100) >= 0,
            z3_round_half_up_nonneg(n1, 100) <= z3_round_half_up_nonneg(n2, 100),
        ))],
    )

    pref0, ord0 = qdcg_split(taxable, gain, "min")
    pref_ti, ord_ti = qdcg_split(taxable + 1, gain, "min")
    pref_both, ord_both = qdcg_split(taxable + 1, gain + 1, "min")
    prove(
        "qdcg split step in taxable income advances either pref or ordinary_income by 1",
        [taxable >= 0, gain >= 0, Not(And(
            Implies(pref0 == 0, ord0 == taxable),
            Or(
                And(pref_ti == pref0 + 1, ord_ti == ord0),
                And(pref_ti == pref0, ord_ti == ord0 + 1),
            ),
            pref_both == pref0 + 1,
            ord_both == ord0,
        ))],
    )
    _prove_qdcg_clamp_lemmas("cents")
    prove(
        "qdcg cents model output is bounded by [0, regular]",
        [domain, Not(And(cents["income"] >= 0, cents["income"] <= cents["regular"]))],
    )

    raw = qdcg_model(taxable, gain, ordinary_edges, ltcg_edges, "cents", clamp=False)
    expect_counterexample(
        "qdcg without the ordinary-tax clamp",
        [domain, raw["income"] > raw["regular"]],
    )


def _prove_ordinary_wd_monotonicity(ordinary_edges, ordinary_order) -> None:
    oa = Int("oaWdMono")
    b1, b2 = Ints("wdBase1 wdBase2")
    n1, n2 = Ints("wdNum1 wdNum2")
    prove(
        "qdcg whole-dollar tax-table base is nonnegative and nondecreasing",
        [oa >= 0, Not(And(z3_base(oa) >= 0, z3_base(oa) <= z3_base(oa + 1)))],
    )
    prove(
        "qdcg whole-dollar ordinary bracket numerator is nonnegative and nondecreasing in base",
        [ordinary_order, 0 <= b1, b1 <= b2, Not(And(
            bracket_num_z3(b1, IntVal(0), ordinary_edges, O_PCT, False) >= 0,
            bracket_num_z3(b1, IntVal(0), ordinary_edges, O_PCT, False)
            <= bracket_num_z3(b2, IntVal(0), ordinary_edges, O_PCT, False),
        ))],
    )
    prove(
        "qdcg whole-dollar rounding of ordinary bracket numerator is nonnegative and monotone",
        [0 <= n1, n1 <= n2, Not(And(
            _round_ordinary_wd(n1) >= 0,
            _round_ordinary_wd(n1) <= _round_ordinary_wd(n2),
        ))],
    )


def prove_qdcg_wd_joint() -> None:
    ordinary_edges, ordinary_order = ordered_edges(["o1", "o2", "o3", "o4", "o5", "o6"])
    ltcg_edges, ltcg_order = ordered_edges(["l1", "l2"])
    taxable, gain, oa, pa = Ints("ti ncg oaJoint paJoint")
    pref0, ord0 = qdcg_split(taxable, gain, "min")
    pref_both, ord_both = qdcg_split(taxable + 1, gain + 1, "min")
    prove(
        "qdcg whole-dollar joint step increments pref by 1 and holds ordinary_income fixed",
        [taxable >= 0, gain >= 0, Not(And(
            pref0 >= 0,
            ord0 >= 0,
            Implies(pref0 == 0, ord0 == taxable),
            pref_both == pref0 + 1,
            ord_both == ord0,
        ))],
    )
    _prove_ordinary_wd_monotonicity(ordinary_edges, ordinary_order)
    prove(
        "qdcg whole-dollar per-slice preferential tax is nonnegative and nondecreasing in preferential amount",
        [ltcg_order, oa >= 0, pa >= 0, Not(And(
            pref_wd_z3(pa, oa, ltcg_edges) >= 0,
            pref_wd_z3(pa, oa, ltcg_edges) <= pref_wd_z3(pa + 1, oa, ltcg_edges),
        ))],
    )
    _prove_qdcg_clamp_lemmas("whole-dollar joint")


def prove_qdcg_wd_bounds() -> None:
    ordinary_edges, ordinary_order = ordered_edges(["o1", "o2", "o3", "o4", "o5", "o6"])
    ltcg_edges, ltcg_order = ordered_edges(["l1", "l2"])
    taxable, gain = Ints("ti ncg")
    domain = And(ordinary_order, ltcg_order, taxable >= 0, gain >= 0)
    oa, pa = Ints("oa pa")
    wd_domain = And(ordinary_order, ltcg_order, oa >= 0, pa >= 0)
    _prove_ordinary_wd_monotonicity(ordinary_edges, ordinary_order)
    _prove_qdcg_clamp_lemmas("whole-dollar")
    wd = qdcg_model(taxable, gain, ordinary_edges, ltcg_edges, "wholeDollar", clamp=True)
    prove(
        "qdcg whole-dollar model output is bounded by [0, regular]",
        [domain, Not(And(wd["income"] >= 0, wd["income"] <= wd["regular"]))],
    )
    wd_open = qdcg_model(taxable, gain, ordinary_edges, ltcg_edges, "wholeDollar", clamp=False)
    expect_counterexample(
        "qdcg whole-dollar without the ordinary-tax clamp",
        [domain, wd_open["income"] > wd_open["regular"]],
        180_000,
    )
    prove(
        "qdcg whole-dollar per-slice preferential tax is nondecreasing in the preferential amount",
        [wd_domain, Not(And(
            pref_wd_z3(pa, oa, ltcg_edges) >= 0,
            pref_wd_z3(pa, oa, ltcg_edges) <= pref_wd_z3(pa + 1, oa, ltcg_edges),
        ))],
    )
    prove(
        "qdcg whole-dollar preferential tax drops only when the window crosses the 15 percent top",
        [wd_domain, pref_wd_z3(pa, oa + 1, ltcg_edges) < pref_wd_z3(pa, oa, ltcg_edges),
         Not(And(oa < ltcg_edges[1], ltcg_edges[1] <= oa + pa))],
        90_000,
    )

def minimal_whole_dollar_drop(tables: list[dict]) -> dict:
    ceiling = min(table["ltcg"][1] for table in tables)
    found = None
    for table in tables:
        if table["ltcg"][1] != ceiling:
            continue
        o_vals = [IntVal(e) for e in table["ordinary"]]
        l_vals = [IntVal(e) for e in table["ltcg"]]
        pref_sym = Int("prefDrop")
        b_ast = qdcg_model(IntVal(ceiling), pref_sym, o_vals, l_vals, "wholeDollar")
        a_ast = qdcg_model(IntVal(ceiling + 1), pref_sym, o_vals, l_vals, "wholeDollar")
        base_constraints = [pref_sym >= 1, pref_sym < 2_000, a_ast["income"] < b_ast["income"]]
        res, _ = solve(base_constraints)
        if res != sat:
            continue
        lo, hi = 1, 1_999
        while lo < hi:
            mid = (lo + hi) // 2
            r, _ = solve([*base_constraints, pref_sym <= mid])
            if r == sat:
                hi = mid
            else:
                lo = mid + 1
        before = qdcg_expected(ceiling, lo, table["ordinary"], table["ltcg"], "wholeDollar")
        after = qdcg_expected(ceiling + 1, lo, table["ordinary"], table["ltcg"], "wholeDollar")
        found = {
            "year": table["year"],
            "status": table["status"],
            "taxable": ceiling,
            "gain": lo,
            "before": before["incomeTaxCents"],
            "after": after["incomeTaxCents"],
            "ordinaryBefore": before["ordinaryTaxCents"],
            "preferentialBefore": before["preferentialTaxCents"],
            "ordinaryAfter": after["ordinaryTaxCents"],
            "preferentialAfter": after["preferentialTaxCents"],
        }
        break
    if found is None:
        raise CheckError(4, "CHANGED finding qdcg-whole-dollar: no drop at the lowest 15 percent top")
    if (
        found["year"] != WITNESS_YEAR
        or found["status"] != WITNESS_STATUS
        or found["gain"] != WITNESS_PA
        or found["before"] - found["after"] != WITNESS_DROP
    ):
        raise CheckError(4, f"CHANGED finding qdcg-whole-dollar: {found}")
    table = next(t for t in tables if t["year"] == found["year"] and t["status"] == found["status"])
    cents_before = qdcg_expected(found["taxable"], found["gain"], table["ordinary"], table["ltcg"], "cents")
    cents_after = qdcg_expected(found["taxable"] + 1, found["gain"], table["ordinary"], table["ltcg"], "cents")
    if cents_after["incomeTaxCents"] < cents_before["incomeTaxCents"]:
        raise CheckError(1, "cents mode also drops at the whole-dollar witness")
    print(
        "finding: qdcg whole-dollar ordinary-income step "
        f"{found['year']} {found['status']} taxable={found['taxable']} gain={found['gain']} "
        f"tax {found['before']} -> {found['after']} "
        f"(preferential {found['preferentialBefore']} -> {found['preferentialAfter']}, "
        f"ordinary part {found['ordinaryBefore']} -> {found['ordinaryAfter']})"
    )
    return found
