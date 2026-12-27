"""Integer-cent arithmetic: exact rates, half-up rounding, proportional shares and whole-dollar lines that foot."""

from __future__ import annotations

from z3 import And, BoolVal, If, Implies, Int, Ints, IntVal, IsInt, Not, Or, RealVal, Sum, ToInt, sat

from capital_assets_sync_common import scalar
from common import (
    ROUNDING_MODES, CheckError, _alloc_prop_exact_z3, _alloc_prop_z3, _max0, _min2, concrete_values, expect_counterexample,
    prove, solve, z3_abs, z3_signed_dollars, z3_signed_half_up,
)
from money_sync_cases import money_sync_cases as cases

__all__ = ["cases", "expected", "proof"]
MAX_DECIMAL_PLACES = 30


def total(values):
    return Sum([IntVal(0), *values])


def count(conditions):
    return total([If(condition, 1, 0) for condition in conditions])


def exact_rate(text: str) -> dict[str, str]:
    """A decimal rate over the least power of ten that makes its numerator whole."""
    value = RealVal(text)
    for places in range(MAX_DECIMAL_PLACES):
        if scalar(IsInt(value * 10**places)):
            return {"num": str(scalar(ToInt(value * 10**places))), "den": str(10**places)}
    raise CheckError(1, f"rate {text} needs more than {MAX_DECIMAL_PLACES} decimal places")


def signed_round(num, den, mode: str):
    return z3_signed_half_up(num, den) if mode == "cents" else z3_signed_dollars(num, den)


def usd(cents) -> str:
    """Dollar sign after the minus sign, comma groups of three digits and two cents digits."""
    magnitude = z3_abs(cents)
    v = concrete_values({"negative": cents < 0, "dollars": magnitude / 100, "cents": magnitude % 100})
    return f"{'-' if v['negative'] else ''}${v['dollars']:,}.{v['cents']:02d}"


def split(amount):
    """Whole dollars at or below the amount, in cents, and the cents left over."""
    return (amount / 100) * 100, amount % 100


def places_in_line(leftovers, *, largest_first: bool):
    """Position of each amount by leftover cents, earlier amounts first on ties."""
    def ahead(j, i):
        beats = leftovers[j] > leftovers[i] if largest_first else leftovers[j] < leftovers[i]
        return Or(beats, And(leftovers[j] == leftovers[i], j < i))

    return [count([ahead(j, i) for j in range(len(leftovers)) if j != i]) for i in range(len(leftovers))]


def shared_turns(turns, position, members):
    """Turns taken by one member when they go around the line in order until none are left."""
    around = If(members > 0, members, 1)
    return turns / around + If(position < turns % around, 1, 0)


def raised_lines(amounts, dollars_up):
    """Dollars go up in largest-leftover order, skipping amounts that are already whole when any is not."""
    floors, leftovers = zip(*[split(amount) for amount in amounts], strict=True)
    partial = count([left > 0 for left in leftovers])
    members = If(partial > 0, partial, len(amounts))
    order = places_in_line(leftovers, largest_first=True)
    return [
        floor + 100 * If(Or(left > 0, partial == 0), shared_turns(dollars_up, position, members), 0)
        for floor, left, position in zip(floors, leftovers, order, strict=True)
    ]


def lowered_lines(amounts, dollars_down, rounds):
    """Dollars come down in smallest-leftover order; nonnegative amounts stop at zero until every one is there."""
    floors, leftovers = zip(*[split(amount) for amount in amounts], strict=True)
    protected = And(*[amount >= 0 for amount in amounts])
    held = [If(protected, floor / 100, dollars_down) for floor in floors]
    order = places_in_line(leftovers, largest_first=False)
    completed = total([_min2(have, rounds) for have in held])
    lowered = []
    for i, floor in enumerate(floors):
        earlier = count([And(held[j] > rounds, order[j] < order[i]) for j in range(len(floors)) if j != i])
        in_turn = _min2(held[i], rounds) + If(And(held[i] > rounds, earlier < dollars_down - completed), 1, 0)
        below_zero = held[i] + shared_turns(dollars_down - total(held), order[i], len(floors))
        lowered.append(floor - 100 * If(dollars_down <= total(held), in_turn, below_zero))
    last_round = And(rounds >= 0, completed <= dollars_down, dollars_down <= total([_min2(have, rounds + 1) for have in held]))
    return lowered, Or(And(last_round, dollars_down <= total(held)), And(rounds == 0, dollars_down > total(held)))


def dollar_lines(amounts: list[int], target: int) -> list[int]:
    """Whole-dollar lines that foot to the rounded total."""
    if not amounts:
        return []
    given = [IntVal(amount) for amount in amounts]
    change = scalar((signed_round(IntVal(target), 1, "wholeDollar") - total([split(amount)[0] for amount in given])) / 100)
    if change >= 0:
        lines = raised_lines(given, IntVal(change))
        return [scalar(line) for line in lines]
    rounds = Int("completed_rounds")
    lines, turn = lowered_lines(given, IntVal(-change), rounds)
    result, solver = solve([turn])
    if result != sat:
        raise CheckError(1, f"no whole-dollar allocation for {amounts} to {target}")
    model = solver.model()
    return [model.eval(line, model_completion=True).as_long() for line in lines]


def prove_rounding() -> None:
    num, more, den = Ints("mn_num mn_more mn_den")
    for mode in ROUNDING_MODES:
        unit = 1 if mode == "cents" else 100
        for divisor in (1, 3, 100, 10_000):
            rounded = signed_round(num, divisor, mode)
            gap = z3_abs(divisor * rounded - num)
            prove(f"rounding over {divisor} is nearest, symmetric and half away from zero {mode}", [Not(And(
                2 * gap <= unit * divisor, rounded % unit == 0, signed_round(-num, divisor, mode) == -rounded,
                Implies(2 * gap == unit * divisor, z3_abs(rounded) * divisor > z3_abs(num)),
            ))])
            prove(f"rounding over {divisor} never reverses two amounts {mode}", [more >= num, signed_round(more, divisor, mode) < rounded])
        toward_zero = ((num + unit) / (2 * unit)) * unit
        expect_counterexample(f"negative halves rounded toward zero {mode}", [toward_zero != signed_round(num, 2, mode)])


def prove_proportional_shares() -> None:
    amount = Int("mn_amount")
    weights = Ints("mn_first mn_second mn_third")
    ratios = [Ints(f"mn_quotient{i} mn_remainder{i}") for i in range(3)]
    for mode in ROUNDING_MODES:
        given = [amount >= 0, *[weight >= 0 for weight in weights], total(weights) > 0]
        shares, exact = _alloc_prop_z3(amount, weights, mode, ratios)
        prove(f"proportional shares never exceed a weight or the amount {mode}", [*given, exact, Not(And(
            *[And(share >= 0, share <= weight) for share, weight in zip(shares, weights, strict=True)], total(shares) <= amount,
        ))])
        footed, exact = _alloc_prop_exact_z3(amount, weights, mode, ratios)
        prove(f"exact proportional shares always foot {mode}", [*given, exact, total(footed) != amount])
    shares, exact = _alloc_prop_z3(amount, weights, "wholeDollar", ratios)
    expect_counterexample("capped proportional shares leave part of the amount", [
        amount > 0, *[weight >= 0 for weight in weights], total(weights) > 0, exact, total(shares) < amount,
    ])


def prove_dollar_lines() -> None:
    amounts = Ints("mn_line1 mn_line2 mn_line3")
    down, rounds, other = Ints("mn_down mn_rounds mn_other_rounds")
    floor_total = total([split(amount)[0] for amount in amounts])
    up = (signed_round(total(amounts), 1, "wholeDollar") - floor_total) / 100
    natural = raised_lines(amounts, up)
    prove("lines rounded to their own total foot and each moves less than a dollar", [Not(And(
        up >= 0, total(natural) == floor_total + 100 * up,
        *[And(line - amount < 100, amount - line < 100, line % 100 == 0) for line, amount in zip(natural, amounts, strict=True)],
    ))])
    prove("a larger leftover is never passed over", [
        amounts[0] % 100 > amounts[1] % 100, natural[1] - split(amounts[1])[0] > natural[0] - split(amounts[0])[0],
    ])
    separately = [signed_round(amount, 1, "wholeDollar") for amount in amounts]
    expect_counterexample("lines rounded one at a time", [total(separately) != signed_round(total(amounts), 1, "wholeDollar")])
    pair = amounts[:2]
    lines, turn = lowered_lines(pair, down, rounds)
    held = total([split(amount)[0] for amount in pair])
    small = [down > 0, down <= 6, *[And(amount > -400, amount < 400) for amount in pair]]
    prove("lowered lines foot to the target", [*small, turn, total(lines) != held - 100 * down])
    prove("nonnegative lines stay nonnegative while dollars remain", [
        *small, *[amount >= 0 for amount in pair], turn, 100 * down <= held, Or(*[line < 0 for line in lines]),
    ])
    again, other_turn = lowered_lines(pair, down, other)
    prove("lowered lines do not depend on where a round is split", [*small, turn, other_turn, Or(*[a != b for a, b in zip(lines, again, strict=True)])])


def proof():
    prove_rounding()
    prove_proportional_shares()
    prove_dollar_lines()


def whole(value) -> dict:
    return {"value": scalar(value), "negativeZero": False}


def lookup(amounts, index):
    """The amount at a position, or no amount when the position is past the end."""
    if scalar(index >= len(amounts)):
        return "missing"
    return scalar(total([If(index == position, amount, 0) for position, amount in enumerate(amounts)]))


def expected(case):
    kind, mode = case["kind"], case.get("mode", "cents")
    if kind == "sum":
        return scalar(total([IntVal(amount) for amount in case["amounts"]]))
    if kind == "lookup":
        return lookup(case["amounts"], IntVal(case["index"]))
    if kind == "rate":
        return exact_rate(case["rate"])
    if kind == "round":
        return whole(signed_round(IntVal(case["num"]), IntVal(case["den"]), mode))
    if kind == "wholeDollars":
        return whole(signed_round(IntVal(case["cents"]), IntVal(1), "wholeDollar"))
    if kind == "product":
        return whole(signed_round(IntVal(case["cents"]) * case["num"], IntVal(case["den"]), "cents"))
    if kind == "usd":
        return usd(IntVal(case["cents"]))
    if kind == "dollarLines":
        return dollar_lines(case["amounts"], case["total"])
    allocate = _alloc_prop_z3 if kind == "proportional" else _alloc_prop_exact_z3
    shares, defined = allocate(IntVal(case["total"]), [IntVal(weight) for weight in case["weights"]], mode)
    if scalar(And(BoolVal(True), defined)) is not True:
        raise CheckError(1, f"undefined proportional shares for {case}")
    return [scalar(_max0(share) if kind == "proportional" else share) for share in shares]
