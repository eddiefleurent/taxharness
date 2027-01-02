"""Z3 proofs and concrete evaluator for Form 1116 multi-basket FTC combination and routing."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not, Or

from common import (
    ROUNDING_MODES, _alloc_prop_exact_z3, _line_nonneg, _max0, _min2, concrete_values,
)
from form_1116 import form_1116_model


def combine_baskets_model(
    has_passive,
    p_allowed,
    p_cf,
    has_general,
    g_allowed,
    g_cf,
    regular_tax,
    mode: str,
    *,
    ratio_vars: list | None = None,
    apply_regular_tax_cap: bool = True,
    add_cap_reduction_to_carryforward: bool = True,
):
    reg_cap = _max0(regular_tax)
    p_w = If(has_passive, p_allowed, IntVal(0))
    g_w = If(has_general, g_allowed, IntVal(0))
    raw_total = p_w + g_w
    cap_applied = _max0(raw_total - reg_cap) if apply_regular_tax_cap else IntVal(0)
    reductions, alloc_constraint = _alloc_prop_exact_z3(cap_applied, [p_w, g_w], mode, ratio_vars)
    p_red = If(cap_applied > 0, reductions[0], IntVal(0))
    g_red = If(cap_applied > 0, reductions[1], IntVal(0))
    p_allowed_out = If(has_passive, p_allowed - p_red, IntVal(0))
    g_allowed_out = If(has_general, g_allowed - g_red, IntVal(0))
    p_cf_out = If(
        has_passive,
        p_cf + (p_red if add_cap_reduction_to_carryforward else IntVal(0)),
        IntVal(0),
    )
    g_cf_out = If(
        has_general,
        g_cf + (g_red if add_cap_reduction_to_carryforward else IntVal(0)),
        IntVal(0),
    )
    return {
        "ratioConstraints": alloc_constraint,
        "regularTaxCapCents": reg_cap,
        "regularTaxCapAppliedCents": cap_applied,
        "passiveAllowedCreditCents": p_allowed_out,
        "passiveCarryforwardOutCents": p_cf_out,
        "generalAllowedCreditCents": g_allowed_out,
        "generalCarryforwardOutCents": g_cf_out,
        "totalAllowedCents": p_allowed_out + g_allowed_out,
        "totalCarryforwardOutCents": p_cf_out + g_cf_out,
    }


def resolve_ftc_routing_model(
    has_passive_income,
    has_general,
    has_passive_in_combined,
    p_allowed,
    p_cf,
    g_allowed,
    g_cf,
    direct_paid,
    direct_cap,
    prior_blocks_direct,
    regular_tax,
    mode: str,
    *,
    ratio_vars: list | None = None,
    apply_regular_tax_cap: bool = True,
    add_cap_reduction_to_carryforward: bool = True,
    prior_blocks_direct_enabled: bool = True,
):
    direct_allowed_raw = _min2(direct_paid, direct_cap)
    exceeds_cap = direct_paid > direct_cap
    effective_prior_blocks = prior_blocks_direct if prior_blocks_direct_enabled else BoolVal(False)
    direct_requires_review = Or(exceeds_cap, effective_prior_blocks)
    direct_allowed = If(effective_prior_blocks, IntVal(0), direct_allowed_raw)
    direct_reg_credit = _min2(direct_allowed, regular_tax)
    direct_amt_credit = If(direct_requires_review, IntVal(0), direct_allowed_raw)

    comb = combine_baskets_model(
        has_passive_in_combined,
        p_allowed,
        p_cf,
        has_general,
        g_allowed,
        g_cf,
        regular_tax,
        mode,
        ratio_vars=ratio_vars,
        apply_regular_tax_cap=apply_regular_tax_cap,
        add_cap_reduction_to_carryforward=add_cap_reduction_to_carryforward,
    )

    passive_only = And(Not(has_general), has_passive_income)
    direct_path = And(Not(has_general), Not(has_passive_income))

    allowed = If(passive_only, p_allowed, If(direct_path, direct_allowed, comb["totalAllowedCents"]))
    reg_credit = If(passive_only, p_allowed, If(direct_path, direct_reg_credit, comb["totalAllowedCents"]))
    amt_direct = If(direct_path, direct_amt_credit, IntVal(0))
    cf_out = If(passive_only, p_cf, If(direct_path, IntVal(0), comb["totalCarryforwardOutCents"]))
    req_review = If(direct_path, direct_requires_review, BoolVal(False))
    passive_allowed_out = If(passive_only, p_allowed, If(direct_path, IntVal(0), comb["passiveAllowedCreditCents"]))
    passive_cf_out = If(passive_only, p_cf, If(direct_path, IntVal(0), comb["passiveCarryforwardOutCents"]))
    general_allowed_out = If(has_general, comb["generalAllowedCreditCents"], IntVal(0))
    general_cf_out = If(has_general, comb["generalCarryforwardOutCents"], IntVal(0))
    has_baskets = has_general
    reg_cap_out = If(has_general, comb["regularTaxCapCents"], IntVal(0))
    reg_cap_applied_out = If(has_general, comb["regularTaxCapAppliedCents"], IntVal(0))

    return {
        "ratioConstraints": comb["ratioConstraints"],
        "allowedCents": allowed,
        "regularCreditCents": reg_credit,
        "amtDirectCreditCents": amt_direct,
        "carryforwardOutCents": cf_out,
        "requiresForm1116Review": req_review,
        "passiveAllowedCreditCents": passive_allowed_out,
        "passiveCarryforwardOutCents": passive_cf_out,
        "generalAllowedCreditCents": general_allowed_out,
        "generalCarryforwardOutCents": general_cf_out,
        "hasBaskets": has_baskets,
        "regularTaxCapCents": reg_cap_out,
        "regularTaxCapAppliedCents": reg_cap_applied_out,
    }


def form_1116_baskets_expected(case: dict) -> dict:
    if "scale" in case:
        raw, reduction, total = map(IntVal, case["scale"])
        base = _max0(raw)
        share = (2 * base * _max0(reduction) + total) / (2 * total)
        return concrete_values({"scaled": If(total > 0, _max0(base - share), base)})
    if "basket" in case:
        fields = case["assets"]
        prefix = {"passive": "foreignPassive", "general": "foreignGeneral", "foreignBranch": "foreignBranch", "section951a": "foreignSection951a"}
        key = prefix[case["basket"]] + "AssetsCents"
        mortgage = case["itemized"]["mortgageInterestCents"]
        investment = case["itemized"]["investmentInterestCents"]
        interest = {"homeMortgageInterestCents": mortgage, "investmentInterestCents": investment, "totalGrossForeignIncomeCents": case["gross"]}
        if key in fields:
            interest["foreignAssetsCents"] = fields[key]
        if "worldwideTotalAssetsCents" in fields:
            interest["worldwideTotalAssetsCents"] = fields["worldwideTotalAssetsCents"]
        return {"interest": interest if mortgage + investment > 0 else None,
                "incomplete": key not in fields or fields.get("worldwideTotalAssetsCents", 0) <= 0}
    mode = case["mode"]
    raw_passive = case.get("foreignPassiveIncomeCents")
    raw_general = case.get("foreignGeneralIncomeCents")
    gen_paid = IntVal(case.get("foreignGeneralTaxPaidCents", 0))
    gen_prior = IntVal(case.get("priorForeignGeneralTaxCreditCarryforwardCents", 0))
    gen_paid_l = _line_nonneg(gen_paid, mode)
    gen_prior_l = _line_nonneg(gen_prior, mode)
    has_general = Or(BoolVal(raw_general is not None), gen_paid_l > 0, gen_prior_l > 0)

    passive_paid = IntVal(case.get("foreignTaxPaidCents", 0))
    passive_prior = IntVal(case.get("priorForeignTaxCreditCarryforwardCents", 0))
    has_passive_income = BoolVal(raw_passive is not None)
    has_passive_in_combined = Or(has_passive_income, passive_paid > 0, passive_prior > 0)

    line18_ti = _max0(IntVal(case["taxableIncomeBeforeFloorCents"]) + IntVal(case.get("seniorDeductionCents", 0)))
    reg_tax = IntVal(case["incomeTaxCents"])
    wg = IntVal(case["totalIncomeCents"])
    ded = IntVal(case["deductionCents"])

    p_res = form_1116_model(
        passive_paid,
        IntVal(raw_passive if raw_passive is not None else 0),
        line18_ti,
        reg_tax,
        mode,
        prior_carryforward=passive_prior,
        worldwide_gross=wg,
        deduction=ded,
    )
    g_res = form_1116_model(
        gen_paid_l,
        IntVal(raw_general if raw_general is not None else 0),
        line18_ti,
        reg_tax,
        mode,
        prior_carryforward=gen_prior_l,
        worldwide_gross=wg,
        deduction=ded,
    )
    direct_cap = IntVal(60_000 if case["status"] == "mfj" else 30_000)
    res = resolve_ftc_routing_model(
        has_passive_income,
        has_general,
        has_passive_in_combined,
        p_res["allowedCreditCents"],
        p_res["carryforwardOutCents"],
        g_res["allowedCreditCents"],
        g_res["carryforwardOutCents"],
        passive_paid,
        direct_cap,
        passive_prior > 0,
        reg_tax,
        mode,
    )
    return concrete_values({
        k: res[k]
        for k in (
            "allowedCents",
            "regularCreditCents",
            "amtDirectCreditCents",
            "carryforwardOutCents",
            "requiresForm1116Review",
            "passiveAllowedCreditCents",
            "passiveCarryforwardOutCents",
            "generalAllowedCreditCents",
            "generalCarryforwardOutCents",
            "hasBaskets",
            "regularTaxCapCents",
            "regularTaxCapAppliedCents",
        )
    })


def prove_form_1116_baskets(prove, expect_counterexample) -> None:
    prove_form_1116_part_one(prove, expect_counterexample)
    p_a_u, p_cf, g_a_u, g_cf, reg_u, d_paid, d_cap = Ints(
        "bpau bpcf bgau bgcf bregu bdpaid bdcap"
    )
    q0, r0, q1, r1 = Ints("bq0 br0 bq1 br1")
    has_p, has_g, has_p_inc, prior_blocks = (
        Bool("bhasp"), Bool("bhasg"), Bool("bhaspinc"), Bool("bpriorblk"),
    )

    for mode in ROUNDING_MODES:
        unit = 1 if mode == "cents" else 100
        p_a = unit * p_a_u
        g_a = unit * g_a_u
        reg = unit * reg_u
        dom = And(
            p_a_u >= 0, p_cf >= 0, g_a_u >= 0, g_cf >= 0, reg_u >= 0,
            p_a_u <= reg_u, g_a_u <= reg_u,
            d_paid >= 0, d_cap >= 0,
        )
        comb = combine_baskets_model(
            has_p, p_a, p_cf, has_g, g_a, g_cf, reg, mode,
            ratio_vars=[(q0, r0), (q1, r1)],
        )
        p_w = If(has_p, p_a, IntVal(0))
        g_w = If(has_g, g_a, IntVal(0))
        p_avail = If(has_p, p_a + p_cf, IntVal(0))
        g_avail = If(has_g, g_a + g_cf, IntVal(0))
        prove(
            f"form-1116-baskets {mode} combined regular-tax capping and carryforward conservation",
            [dom, comb["ratioConstraints"], Not(And(
                comb["passiveAllowedCreditCents"] >= 0,
                comb["passiveAllowedCreditCents"] <= p_w,
                comb["generalAllowedCreditCents"] >= 0,
                comb["generalAllowedCreditCents"] <= g_w,
                comb["totalAllowedCents"] <= comb["regularTaxCapCents"],
                comb["totalAllowedCents"] == _min2(p_w + g_w, comb["regularTaxCapCents"]),
                comb["regularTaxCapAppliedCents"] == _max0(p_w + g_w - comb["regularTaxCapCents"]),
                comb["passiveAllowedCreditCents"] + comb["passiveCarryforwardOutCents"] == p_avail,
                comb["generalAllowedCreditCents"] + comb["generalCarryforwardOutCents"] == g_avail,
                comb["totalAllowedCents"] + comb["totalCarryforwardOutCents"] == p_avail + g_avail,
                Implies(p_w + g_w <= comb["regularTaxCapCents"], And(
                    comb["regularTaxCapAppliedCents"] == 0,
                    comb["passiveAllowedCreditCents"] == p_w,
                    comb["generalAllowedCreditCents"] == g_w,
                )),
            ))],
        )

        routed = resolve_ftc_routing_model(
            has_p_inc, has_g, has_p, p_a, p_cf, g_a, g_cf,
            d_paid, d_cap, prior_blocks, reg, mode,
            ratio_vars=[(q0, r0), (q1, r1)],
        )
        prove(
            f"form-1116-baskets {mode} resolveForeignTaxCredit routing invariants across passive, direct, and combined paths",
            [dom, routed["ratioConstraints"], Not(And(
                routed["regularCreditCents"] >= 0,
                routed["regularCreditCents"] <= reg,
                routed["allowedCents"] >= 0,
                routed["carryforwardOutCents"] >= 0,
                Implies(And(Not(has_g), has_p_inc), And(
                    routed["allowedCents"] == p_a,
                    routed["regularCreditCents"] == p_a,
                    routed["carryforwardOutCents"] == p_cf,
                    routed["amtDirectCreditCents"] == 0,
                    Not(routed["requiresForm1116Review"]),
                    Not(routed["hasBaskets"]),
                )),
                Implies(And(Not(has_g), Not(has_p_inc)), And(
                    routed["regularCreditCents"] <= d_cap,
                    routed["carryforwardOutCents"] == 0,
                    Not(routed["hasBaskets"]),
                    Implies(prior_blocks, And(
                        routed["allowedCents"] == 0,
                        routed["requiresForm1116Review"],
                        routed["amtDirectCreditCents"] == 0,
                    )),
                    Implies(d_paid > d_cap, And(
                        routed["requiresForm1116Review"],
                        routed["amtDirectCreditCents"] == 0,
                    )),
                )),
                Implies(has_g, And(
                    routed["hasBaskets"],
                    routed["allowedCents"] == routed["regularCreditCents"],
                    routed["allowedCents"] <= reg,
                    routed["allowedCents"] + routed["carryforwardOutCents"] == p_avail + g_avail,
                    routed["amtDirectCreditCents"] == 0,
                    Not(routed["requiresForm1116Review"]),
                )),
            ))],
        )

    dom_c = And(
        p_a_u >= 0, p_cf >= 0, g_a_u >= 0, g_cf >= 0, reg_u >= 0,
        p_a_u <= reg_u, g_a_u <= reg_u, d_paid >= 0, d_cap >= 0,
    )
    uncapped = combine_baskets_model(
        has_p, p_a_u, p_cf, has_g, g_a_u, g_cf, reg_u, "cents",
        ratio_vars=[(q0, r0), (q1, r1)], apply_regular_tax_cap=False,
    )
    expect_counterexample(
        "form-1116-baskets uncapped combined baskets exceeding regular tax",
        [dom_c, has_p, has_g, uncapped["ratioConstraints"],
         uncapped["totalAllowedCents"] > uncapped["regularTaxCapCents"]],
    )

    lost_cf = combine_baskets_model(
        has_p, p_a_u, p_cf, has_g, g_a_u, g_cf, reg_u, "cents",
        ratio_vars=[(q0, r0), (q1, r1)], add_cap_reduction_to_carryforward=False,
    )
    expect_counterexample(
        "form-1116-baskets losing carryforward when regular-tax cap reduces basket credits",
        [dom_c, has_p, has_g, lost_cf["ratioConstraints"],
         lost_cf["totalAllowedCents"] + lost_cf["totalCarryforwardOutCents"] != (p_a_u + p_cf) + (g_a_u + g_cf)],
    )

    bad_direct = resolve_ftc_routing_model(
        BoolVal(False), BoolVal(False), BoolVal(False),
        IntVal(0), IntVal(0), IntVal(0), IntVal(0),
        d_paid, d_cap, BoolVal(True), reg_u, "cents",
        prior_blocks_direct_enabled=False,
    )
    expect_counterexample(
        "form-1116-baskets allowing direct credit despite prior FTC carryforward",
        [dom_c, d_paid > 0, d_cap > 0, bad_direct["allowedCents"] > 0],
    )
    sll_loss, pos_g, pos_b = Ints("bsll_loss bpos_g bpos_b")
    sll_alloc, sll_c = _alloc_prop_exact_z3(_min2(sll_loss, pos_g + pos_b), [pos_g, pos_b], "cents", [(q0, r0), (q1, r1)])
    prove(
        "form-1116-baskets Line 16 SLL cross-basket loss conserves net foreign taxable income",
        [sll_loss >= 0, pos_g >= 0, pos_b >= 0, sll_c, Not(And(
            sll_alloc[0] + sll_alloc[1] == _min2(sll_loss, pos_g + pos_b),
            (pos_g - sll_alloc[0]) + (pos_b - sll_alloc[1]) == _max0(pos_g + pos_b - sll_loss),
        ))],
    )


def prove_form_1116_part_one(prove, expect_counterexample) -> None:
    paid, fi, wg, ded, ti, reg, qa0, ra0, q0, r0 = Ints(
        "paidp1 fip1 wgp1 dedp1 tip1 regp1 qa0p1 ra0p1 q0p1 r0p1"
    )
    domain = And(paid >= 0, fi >= 0, wg >= 0, ded >= 0, reg >= 0)
    line_2, line_3d = Ints("line21116 line3d1116")
    parts_domain = And(domain, line_2 >= 0, line_3d >= fi)
    for mode in ROUNDING_MODES:
        parts = form_1116_model(
            paid, fi, ti, reg, mode, worldwide_gross=wg, deduction=ded, related_expenses=line_2, gross_foreign=line_3d,
            alloc_ratio_vars=(qa0, ra0), ratio_vars=(q0, r0),
        )
        prove(
            f"form-1116 {mode} Line 2 expenses reduce Line 17 and Line 3d stays between Line 1a and Line 3e",
            [parts_domain, parts["ratioConstraints"], Not(And(
                parts["grossForeignIncomeCents"] >= parts["foreignPassiveIncomeCents"],
                parts["worldwideGrossIncomeCents"] >= parts["grossForeignIncomeCents"],
                parts["netForeignPassiveIncomeCents"] == _max0(
                    parts["foreignPassiveIncomeCents"] - parts["relatedExpensesCents"] - parts["allocatedDeductionCents"]
                ),
                Implies(parts["relatedExpensesCents"] >= parts["foreignPassiveIncomeCents"], parts["allowedCreditCents"] == 0),
                parts["allowedCreditCents"] + parts["carryforwardOutCents"] == parts["foreignTaxPaidCents"],
            ))],
        )
    no_line_2 = form_1116_model(
        paid, fi, ti, reg, "cents", worldwide_gross=wg, deduction=ded, related_expenses=line_2, gross_foreign=line_3d,
        alloc_ratio_vars=(qa0, ra0), ratio_vars=(q0, r0), subtract_line_2=False,
    )
    expect_counterexample(
        "form-1116 feeding Line 1a gross income into Line 17 without subtracting Line 2 expenses",
        [parts_domain, line_2 >= fi, no_line_2["ratioConstraints"], Not(no_line_2["allowedCreditCents"] == 0)],
    )
