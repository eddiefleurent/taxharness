"""Z3 component models and laws for four-category Form 1116 resolution under IRC 904."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Int, Ints, IntVal, Not, Or, Sum

from common import ROUNDING_MODES, _alloc_prop_exact_z3, _line_nonneg, _max0, _min2, expect_counterexample, prove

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


def prove_form_1116_resolution_sync() -> None:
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
