"""Z3 component models and laws for four-category Form 1116 resolution under IRC 904."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Int, Ints, IntVal, Not, Or, Sum

from common import (
    ROUNDING_MODES, _alloc_prop_exact_z3, _line_nonneg, _max0, _min2, _round_nonneg, concrete_values, expect_counterexample, prove,
)

CATEGORIES = ("passive", "general", "foreignBranch", "section951a")
CARRYOVER_CATEGORIES = CATEGORIES[:3]
CARRYFORWARD_YEARS = 10


def combined_cap_model(allowed: list, carry: list, regular_tax, mode: str, ratio_vars=None, mutant: str | None = None) -> dict:
    """IRC 904(a) and (d): category credits together never exceed regular tax; 904(c) denies 951A any carryover."""
    cap = _max0(regular_tax)
    applied = IntVal(0) if mutant == "uncapped" else _max0(Sum(allowed) - cap)
    cuts, constraints = _alloc_prop_exact_z3(applied, allowed, mode, ratio_vars)
    kept = [amount - If(applied > 0, cut, 0) for amount, cut in zip(allowed, cuts, strict=True)]
    returned = [IntVal(0) if mutant == "drop_reduction" else If(applied > 0, cut, 0) for cut in cuts]
    carried = [amount + cut for amount, cut in zip(carry, returned, strict=True)]
    if mutant != "carry_951a":
        carried[3] = IntVal(0)
    return {"constraints": constraints, "cap": cap, "applied": applied, "allowed": kept, "carry": carried}


def vintage_ledger_model(year, vintages: list[tuple], allowed, current_tax, mutant: str | None = None) -> dict:
    """IRC 904(c): excess taxes last ten years and are absorbed oldest first, after current-year tax."""
    limit = CARRYFORWARD_YEARS + 1 if mutant == "eleven_years" else CARRYFORWARD_YEARS
    live = [If(year - origin <= limit, amount, 0) for origin, amount in vintages]
    applied, excess = _max0(allowed - current_tax), _max0(current_tax - allowed)
    remaining = []
    for index, amount in enumerate(live):
        ahead = live[index + 1:] if mutant == "newest_first" else live[:index]
        used = _min2(_max0(applied - Sum([IntVal(0), *ahead])), amount)
        remaining.append(amount - used)
    return {
        "live": live, "prior": Sum([IntVal(0), *live]), "expired": Sum([IntVal(0), *(row[1] for row in vintages)]) - Sum([IntVal(0), *live]),
        "applied": applied, "excess": excess, "remaining": remaining,
    }


def general_carryback_model(tax_paid, limitation, carry_out, prior_excess_limitation, mode: str, mutant: str | None = None) -> dict:
    """IRC 904(c): only current-year excess goes back one year, and only into that year's excess limitation."""
    room = _line_nonneg(prior_excess_limitation, mode)
    excess = carry_out if mutant == "carry_back_old_credit" else _max0(tax_paid - limitation)
    back = excess if mutant == "ignore_prior_limitation" else _min2(excess, room)
    return {
        "priorExcessLimitationCents": room, "currentYearExcessCents": excess, "carrybackCents": back,
        "currentYearCarryforwardCents": excess - back, "priorCarryforwardRemainingCents": carry_out - excess,
    }


def election_model(tax_paid, regular_tax, cap, prior, form_1116_credit) -> dict:
    """IRC 904(j): a small-tax election credits foreign tax up to regular tax and gives up every carryover."""
    direct = _min2(_max0(tax_paid), _max0(regular_tax))
    return {
        "direct": direct, "forfeited": _max0(tax_paid) - direct,
        "better": And(tax_paid <= cap, prior <= 0, direct > form_1116_credit),
    }


def adjustment_review_model(facts: dict, mutant: str | None = None):
    """Form 1116 instructions: rate-gain adjustment is optional only at or below the 24% bracket with under $20,000 of foreign gain."""
    line_18, gain = facts["line18"], facts["gain"]
    external = Or(facts["lots"] != 0, facts["k1Gain"] != 0, facts["section1231"] != 0)
    unconfirmed = And(Not(facts["confirmed"]), Or(facts["k1Gain"] > 0, facts["section1231"] > 0))
    small = Or(gain < 2_000_000, And(Not(external), facts["foreignIncome"] < 2_000_000))
    if mutant == "gain_at_threshold":
        small = Or(gain <= 2_000_000, And(Not(external), facts["foreignIncome"] <= 2_000_000))
    optional = And(facts["knowsBracket"], _max0(line_18 - gain) <= facts["top24"], small, Not(unconfirmed))
    return And(Not(facts["hasForeignGain"]), gain > 0, line_18 > 0, facts["taxPaid"] > 0, Not(optional))


def category_review_model(baskets: list[dict], mutant: str | None = None) -> dict:
    """Form 1116 line 15-16: a category loss matters only when another category has positive net income."""
    nets = [And(b["present"], b["adjusted"] - b["expenses"] - b["deduction"] > 0) for b in baskets]
    losses = [
        And(
            b["present"], Or(b["income"] > 0, b["expenses"] > 0), b["adjusted"] - b["expenses"] - b["deduction"] < 0,
            BoolVal(True) if mutant == "loss_without_gain" else Or(nets),
        )
        for b in baskets
    ]
    return {"active": Or([And(b["present"], b["paid"] + b["prior"] > 0) for b in baskets]), "losses": losses}


def _prove_with_mutants(name: str, domain: list, law, mutants: tuple[str, ...]) -> None:
    prove(name, [*domain, Not(law(None))])
    for mutant in mutants:
        expect_counterexample(f"{name} {mutant}", [*domain, Not(law(mutant))])


def _prove_combined_cap(mode: str) -> None:
    unit = 1 if mode == "cents" else 100
    weights, carry = [Int(f"r1116_w{i}") for i in range(4)], [Int(f"r1116_c{i}") for i in range(4)]
    regular = Int("r1116_reg")
    ratios = [(Int(f"r1116_q{i}"), Int(f"r1116_r{i}")) for i in range(4)]
    allowed = [unit * weight for weight in weights]
    domain = [And(value >= 0) for value in (*weights, *carry, regular)] + [weight <= regular for weight in weights]

    def law(mutant):
        row = combined_cap_model(allowed, carry, unit * regular, mode, ratios, mutant)
        return Implies(row["constraints"], And(
            Sum(row["allowed"]) == _min2(Sum(allowed), row["cap"]),
            *[row["allowed"][i] + row["carry"][i] == allowed[i] + carry[i] for i in range(3)],
            row["carry"][3] == 0,
        ))

    _prove_with_mutants(f"four-category regular-tax cap conserves carryovers {mode}", domain, law, ("uncapped", "drop_reduction", "carry_951a"))


def _prove_vintages() -> None:
    year, allowed, tax = Ints("r1116_year r1116_allowed r1116_tax")
    vintages = [(Int(f"r1116_origin{i}"), Int(f"r1116_amount{i}")) for i in range(3)]
    domain = [allowed >= 0, tax >= 0, *[amount >= 0 for _, amount in vintages], *[origin < year for origin, _ in vintages]]
    domain += [vintages[0][0] < vintages[1][0], vintages[1][0] < vintages[2][0]]

    def law(mutant):
        row = vintage_ledger_model(year, vintages, allowed, tax, mutant)
        feasible = allowed <= tax + row["prior"]
        return And(
            *[Implies(year - origin > 10, amount == 0) for (origin, _), amount in zip(vintages, row["live"], strict=True)],
            row["prior"] + row["expired"] == Sum([amount for _, amount in vintages]),
            Implies(feasible, Sum(row["remaining"]) + row["applied"] == row["prior"]),
            *[Implies(row["remaining"][i] > 0, row["remaining"][i + 1] == row["live"][i + 1]) for i in range(2)],
        )

    _prove_with_mutants("ten-year oldest-first credit vintages", domain, law, ("eleven_years", "newest_first"))


def _prove_carryback(mode: str) -> None:
    tax, prior, limitation, room = Ints("r1116_paid r1116_prior r1116_limit r1116_room")
    domain = [value >= 0 for value in (tax, prior, limitation, room)]
    carry_out = tax + prior - _min2(tax + prior, limitation)

    def law(mutant):
        row = general_carryback_model(tax, limitation, carry_out, room, mode, mutant)
        return And(
            row["carrybackCents"] + row["currentYearCarryforwardCents"] + row["priorCarryforwardRemainingCents"] == carry_out,
            row["carrybackCents"] <= row["priorExcessLimitationCents"],
            Implies(tax <= limitation, row["carrybackCents"] == 0),
            Implies(row["carrybackCents"] > 0, carry_out > 0),
            row["priorCarryforwardRemainingCents"] >= 0,
        )

    _prove_with_mutants(f"one-year general carryback {mode}", domain, law, ("carry_back_old_credit", "ignore_prior_limitation"))


def _clamp_pct(pct, *, mutant: str | None = None):
    if mutant == "unclamped_pct":
        return pct
    return _min2(IntVal(100), If(pct >= 50, pct, IntVal(50)))


def line16_loss_model(baskets: list[dict | None], mode: str, accounts: dict | None = None, *, mutant: str | None = None) -> dict:
    """IRC 904(f)/(g) Line 16: cross-basket SLL allocation, prior SLL/OFL/ODL recapture, and limitation recomputation."""
    acc = accounts or {}
    pre_nets = [
        b["adjusted"] - b["expenses"] - b["deduction"] - b["line4a"] - b["line4b"] if b is not None else IntVal(0)
        for b in baskets
    ]
    sll_pool = Sum([_max0(-v) for v in pre_nets])
    pos_weights = [_max0(v) for v in pre_nets]
    sll_created = IntVal(0) if mutant == "skip_sll" else _min2(sll_pool, Sum(pos_weights))
    sll_alloc, c_sll = _alloc_prop_exact_z3(sll_created, pos_weights, mode)
    after_sll = [w - a for w, a in zip(pos_weights, sll_alloc, strict=True)]
    sll_out = [IntVal(0)] * 4
    sll_in = [IntVal(0)] * 4
    constraints = [c_sll]
    matrix = acc.get("priorSllMatrix") or {}
    for src_i, src_k in enumerate(CATEGORIES):
        row = matrix.get(src_k)
        if not row:
            continue
        owed = [IntVal(0) if dst_i == src_i else _max0(IntVal(row.get(dst_k, 0))) for dst_i, dst_k in enumerate(CATEGORIES)]
        out = _min2(after_sll[src_i], Sum(owed))
        shares, c_rec = _alloc_prop_exact_z3(out, owed, mode)
        constraints.append(c_rec)
        sll_out[src_i] = out
        for dst_i in range(4):
            sll_in[dst_i] = sll_in[dst_i] + shares[dst_i]
    after_sll_recap = [v - o + inc for v, o, inc in zip(after_sll, sll_out, sll_in, strict=True)]
    ofl_pct = _clamp_pct(IntVal(acc.get("oflRecapturePercent", 50)), mutant=mutant)
    prior_ofl = [_max0(IntVal((acc.get("priorOflByBasket") or {}).get(k, 0))) for k in CATEGORIES]
    ofl_recap = [_min2(po, _round_nonneg(v * ofl_pct, IntVal(100), mode)) for v, po in zip(after_sll_recap, prior_ofl, strict=True)]
    after_ofl = [v - r for v, r in zip(after_sll_recap, ofl_recap, strict=True)]
    us_src = IntVal(acc.get("usSourceTaxableIncomeCents", 0))
    ofl_created = _min2(sll_pool - sll_created, _max0(us_src))
    odl_pct = _clamp_pct(IntVal(acc.get("odlRecapturePercent", 50)), mutant=mutant)
    prior_odl = [_max0(IntVal((acc.get("priorOdlByBasket") or {}).get(k, 0))) for k in CATEGORIES]
    odl_cap = _round_nonneg(_max0(us_src) * odl_pct, IntVal(100), mode)
    odl_recap, c_odl = _alloc_prop_exact_z3(_min2(Sum(prior_odl), odl_cap), prior_odl, mode)
    constraints.append(c_odl)
    post_nets = [v + r for v, r in zip(after_ofl, odl_recap, strict=True)]
    odl_created = _min2(_max0(-us_src), Sum(after_ofl))
    updated = []
    for i, b in enumerate(baskets):
        if b is None:
            updated.append(None)
            continue
        net = _max0(post_nets[i])
        wti, reg = b["wti"], b["regTax"]
        capped = _min2(net, wti)
        lim = If(And(wti > 0, reg > 0, capped > 0), _min2(reg, _round_nonneg(reg * capped, wti, mode)), IntVal(0))
        avail = b["paid"] + b["prior"]
        allowed = _min2(avail, lim)
        cf = avail - allowed if (i < 3 or mutant == "carry_951a") else IntVal(0)
        updated.append({"netForeignPassiveIncomeCents": net, "limitationCents": lim, "allowedCreditCents": allowed, "carryforwardOutCents": cf})
    return {
        "constraints": And(*constraints), "preNets": pre_nets, "sllAlloc": sll_alloc, "sllOut": sll_out, "sllIn": sll_in,
        "oflRecap": ofl_recap, "odlRecap": odl_recap, "postNets": post_nets, "sllCreated": sll_created,
        "oflCreated": ofl_created, "odlCreated": odl_created, "remOfl": [p - r for p, r in zip(prior_ofl, ofl_recap, strict=True)],
        "remOdl": [p - r for p, r in zip(prior_odl, odl_recap, strict=True)], "updated": updated,
    }


def section_911_branch_model(inp: dict, mode: str, *, mutant: str | None = None) -> dict:
    """IRC 911 & 904(d)(2)(J): allocate FEIE, housing exclusion/deduction, disallowed deductions, and 911(d)(6) tax."""
    def nn(val):
        return _line_nonneg(_max0(val), mode)
    g_gross, g_exp, g_tax = nn(inp["genGross"]), nn(inp["genExp"]), nn(inp["genTax"])
    b_gross, b_exp, b_tax = nn(inp["branchGross"]), nn(inp["branchExp"]), nn(inp["branchTax"])
    g_earn, b_earn, h_excl = nn(inp["genEarned"]), nn(inp["branchEarned"]), nn(inp["housingExcl"])
    g_h = _min2(h_excl, g_earn)
    b_h = _min2(h_excl - g_h, b_earn)
    g_room, b_room = g_earn - g_h, b_earn - b_h
    feie_app = _min2(nn(inp["feie"]), g_room + b_room)
    (g_feie, b_feie), c1 = _alloc_prop_exact_z3(feie_app, [g_room, b_room], mode)
    g_excl = g_h + g_feie
    b_excl = b_h + b_feie
    tot_excl = g_excl + b_excl
    dis_app = _min2(nn(inp["disallowedDed"]), tot_excl)
    (g_dis, b_dis), c2 = _alloc_prop_exact_z3(dis_app, [g_excl, b_excl], mode)
    g_un, b_un = g_earn - g_excl, b_earn - b_excl
    g_se_w = _min2(g_un, nn(inp["genSe"]) if inp.get("genSe") is not None else g_un)
    b_se_w = _min2(b_un, nn(inp["branchSe"]) if inp.get("branchSe") is not None else b_un)
    h_ded_app = _min2(nn(inp["housingDed"]), g_se_w + b_se_w)
    (g_hded, b_hded), c3 = _alloc_prop_exact_z3(h_ded_app, [g_se_w, b_se_w], mode)
    tot_earn = g_earn + b_earn
    tax_earn = nn(inp["taxOnEarned"] if inp.get("taxOnEarned") is not None else IntVal(0))
    tot_dtax = If(tot_earn > 0, _min2(tax_earn, _round_nonneg(tax_earn * tot_excl, tot_earn, mode)), IntVal(0))
    if mutant == "drop_911d6":
        tot_dtax = IntVal(0)
    (rg_tcut, rb_tcut), c4 = _alloc_prop_exact_z3(tot_dtax, [g_excl, b_excl], mode)
    g_dtax, b_dtax = _min2(g_tax, rg_tcut), _min2(b_tax, rb_tcut)

    def cat(gross, exp, excl, dis, hded):
        netted = _max0(dis - exp)
        return {"foreignIncomeCents": _max0(gross + netted - excl), "relatedExpensesCents": _max0(exp - dis) + hded, "grossForeignIncomeCents": gross}

    return {
        "constraints": And(c1, c2, c3, c4),
        "generalIncome": cat(g_gross, g_exp, g_excl, g_dis, g_hded),
        "branchIncome": cat(b_gross, b_exp, b_excl, b_dis, b_hded),
        "generalExclusionCents": g_excl, "branchExclusionCents": b_excl,
        "generalHousingDeductionCents": g_hded, "branchHousingDeductionCents": b_hded,
        "generalDisallowedDeductionsCents": g_dis, "branchDisallowedDeductionsCents": b_dis,
        "generalDisallowedForeignTaxCents": g_dtax, "branchDisallowedForeignTaxCents": b_dtax,
        "generalCreditableTaxCents": g_tax - g_dtax, "branchCreditableTaxCents": b_tax - b_dtax,
    }


def _prove_line16_and_911() -> None:
    p_n, g_n, b_n, s_n, pofl, podl, us = Ints("l16_p l16_g l16_b l16_s l16_pofl l16_podl l16_us")
    for mode in ("cents",):
        baskets = [
            {"adjusted": _max0(n), "expenses": _max0(-n), "deduction": IntVal(0), "line4a": IntVal(0), "line4b": IntVal(0),
             "wti": IntVal(10_000), "regTax": IntVal(2_000), "paid": IntVal(500), "prior": IntVal(100)}
            for n in (p_n, g_n, b_n, s_n)
        ]
        dom = [p_n <= 0, g_n >= 0, b_n >= 0, s_n >= 0, pofl >= 0, podl >= 0]

        def sll_law(mutant):
            r = line16_loss_model(baskets, mode, {}, mutant=mutant)
            return Implies(r["constraints"], And(
                r["sllCreated"] == _min2(-p_n, g_n + b_n + s_n),
                Sum(r["postNets"]) == _max0(g_n + b_n + s_n + p_n),
                r["updated"][3]["carryforwardOutCents"] == 0,
            ))

        _prove_with_mutants(f"Line 16 cross-basket SLL conservation {mode}", dom, sll_law, ("skip_sll", "carry_951a"))

    ge, be, feie, hexcl, taxe, gtax, btax = Ints("s911_ge s911_be s911_feie s911_hexcl s911_taxe s911_gtax s911_btax")
    inp = {"genGross": ge, "genExp": IntVal(0), "genTax": gtax, "branchGross": be, "branchExp": IntVal(0), "branchTax": btax,
           "genEarned": ge, "branchEarned": be, "housingExcl": hexcl, "feie": feie, "disallowedDed": IntVal(0), "housingDed": IntVal(0), "taxOnEarned": taxe}
    s_dom = [v >= 0 for v in (ge, be, feie, hexcl, taxe, gtax, btax)] + [gtax >= taxe, btax >= taxe]

    def s911_law(mutant):
        r = section_911_branch_model(inp, "cents", mutant=mutant)
        tot_excl = _min2(feie + hexcl, ge + be)
        return Implies(r["constraints"], And(
            r["generalExclusionCents"] + r["branchExclusionCents"] == tot_excl,
            r["generalExclusionCents"] <= ge, r["branchExclusionCents"] <= be,
            Implies(And(ge + be > 0, tot_excl == ge + be, taxe > 0), r["generalDisallowedForeignTaxCents"] + r["branchDisallowedForeignTaxCents"] == taxe),
        ))

    _prove_with_mutants("IRC 911 general vs branch exclusion and 911(d)(6) tax conservation", s_dom, s911_law, ("drop_911d6",))


def prove_form_1116_resolution_sync() -> None:
    _prove_line16_and_911()
    for mode in ROUNDING_MODES:
        _prove_combined_cap(mode)
        _prove_carryback(mode)
    _prove_vintages()
    facts: dict = {key: Int(f"r1116_{key}") for key in ("line18", "gain", "lots", "k1Gain", "section1231", "foreignIncome", "top24", "taxPaid")}
    facts |= {key: Bool(f"r1116_{key}") for key in ("confirmed", "knowsBracket", "hasForeignGain")}

    def adjustment_law(mutant):
        at_threshold = And(facts["gain"] == 2_000_000, facts["foreignIncome"] >= 2_000_000, facts["line18"] > 0, facts["taxPaid"] > 0)
        return Implies(And(at_threshold, Not(facts["hasForeignGain"])), adjustment_review_model(facts, mutant))

    _prove_with_mutants("$20,000 adjustment exception excludes the threshold itself", [], adjustment_law, ("gain_at_threshold",))
    keys = ("income", "expenses", "deduction", "adjusted", "paid", "prior")
    baskets = [{**{key: Int(f"r1116_{key}_{i}") for key in keys}, "present": Bool(f"r1116_present_{i}")} for i in range(4)]

    def loss_law(mutant):
        row = category_review_model(baskets, mutant)
        only_first = And(*[Not(b["present"]) for b in baskets[1:]])
        return Implies(only_first, Not(Or(row["losses"])))

    _prove_with_mutants("category loss needs a positive category", [], loss_law, ("loss_without_gain",))
    paid, tax, cap, prior, credit = Ints("r1116_ep r1116_et r1116_ec r1116_eprior r1116_ecredit")
    row = election_model(paid, tax, cap, prior, credit)
    prove("IRC 904(j) election splits tax into credit and forfeiture", [paid >= 0, Not(And(
        row["direct"] + row["forfeited"] == paid, row["direct"] <= _max0(tax), Implies(row["better"], prior <= 0),
    ))])


def line16_expected(case: dict) -> dict:
    baskets = [
        {k: IntVal(b[k]) for k in ("adjusted", "expenses", "deduction", "line4a", "line4b", "wti", "regTax", "paid", "prior")}
        if (b := case["baskets"].get(n)) is not None else None
        for n in CATEGORIES
    ]
    row = line16_loss_model(baskets, case["mode"], case.get("accounts"))
    out = concrete_values({
        "sllCreatedCents": row["sllCreated"], "oflCreatedCents": row["oflCreated"], "odlCreatedCents": row["odlCreated"],
        **{f"rofl_{n}": row["remOfl"][i] for i, n in enumerate(CATEGORIES)},
        **{f"rodl_{n}": row["remOdl"][i] for i, n in enumerate(CATEGORIES)},
    })
    adjs, updated = {}, {}
    for i, n in enumerate(CATEGORIES):
        if baskets[i] is not None:
            adjs[n] = concrete_values({
                "preLine16NetCents": row["preNets"][i], "sllAllocatedInCents": row["sllAlloc"][i],
                "sllRecapturedOutCents": row["sllOut"][i], "sllRecapturedInCents": row["sllIn"][i],
                "oflRecapturedCents": row["oflRecap"][i], "odlRecapturedCents": row["odlRecap"][i],
                "line16AdjustmentCents": -row["sllAlloc"][i] - row["sllOut"][i] + row["sllIn"][i] - row["oflRecap"][i] + row["odlRecap"][i],
                "postLine16NetCents": row["postNets"][i],
            })
            updated[n] = concrete_values(row["updated"][i])
    return {
        "sllCreatedCents": out["sllCreatedCents"], "oflCreatedCents": out["oflCreatedCents"], "odlCreatedCents": out["odlCreatedCents"],
        "remainingOflByBasket": {n: out[f"rofl_{n}"] for n in CATEGORIES},
        "remainingOdlByBasket": {n: out[f"rodl_{n}"] for n in CATEGORIES},
        "adjustments": adjs, "updated": updated,
    }


def section911_branch_expected(case: dict) -> dict:
    inp = {k: (IntVal(v) if v is not None else None) for k, v in case["inputs"].items()}
    row = section_911_branch_model(inp, case["mode"])
    scalars = (
        "generalExclusionCents", "branchExclusionCents", "generalHousingDeductionCents", "branchHousingDeductionCents",
        "generalDisallowedDeductionsCents", "branchDisallowedDeductionsCents", "generalDisallowedForeignTaxCents",
        "branchDisallowedForeignTaxCents", "generalCreditableTaxCents", "branchCreditableTaxCents",
    )
    return {
        "generalIncome": concrete_values(row["generalIncome"]), "branchIncome": concrete_values(row["branchIncome"]),
        **concrete_values({k: row[k] for k in scalars}),
    }
