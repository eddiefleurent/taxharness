"""Extracted helpers for common."""

from __future__ import annotations

from z3 import (
    And, BoolVal, If, Ints, IntVal, Not, Or, is_false, is_true, simplify,
)

TAX_TABLE_CEILING = 10_000_000


class CheckError(Exception):
    def __init__(self, code: int, message: str) -> None:
        super().__init__(message)
        self.code = code


def ordered_edges(names: list[str]):
    edges = Ints(" ".join(names))
    order = [edges[0] > 0]
    order += [edges[index] > edges[index - 1] for index in range(1, len(edges))]
    return edges, And(*order)

def overlap(start, end, low, high):
    left = If(start > low, start, low)
    right = If(end < high, end, high)
    return If(right > left, right - left, 0)

def bracket_num_z3(amount, offset, edges, pcts, per_slice: bool):
    start = offset
    end = offset + amount
    total = IntVal(0)
    for index, pct in enumerate(pcts):
        low = IntVal(0) if index == 0 else edges[index - 1]
        if index == len(pcts) - 1:
            left = If(start > low, start, low)
            length = If(end > left, end - left, 0)
        else:
            length = overlap(start, end, low, edges[index])
        piece = length * pct
        if per_slice:
            total = total + ((piece + 5000) / 10000) * 100
        else:
            total = total + piece
    return total

def z3_midpoint(cents):
    dollars = cents / 100
    low = (10 + ((dollars - 5) / 10) * 10) * 100
    mid = (dollars / 25) * 2500 + 1250
    high = (dollars / 50) * 5000 + 2500
    return If(dollars < 5, 0, If(dollars < 25, low, If(dollars < 3000, mid, high)))

def z3_base(taxable):
    return If(taxable < TAX_TABLE_CEILING, z3_midpoint(taxable), taxable)

def z3_round_half_up_nonneg(num, den):
    return (2 * num + den) / (2 * den)

def z3_abs(num):
    return If(num >= 0, num, -num)

def z3_signed_half_up(num, den):
    magnitude = (2 * z3_abs(num) + den) / (2 * den)
    return If(And(num < 0, magnitude > 0), -magnitude, magnitude)

def z3_signed_dollars(num, den):
    magnitude = ((z3_abs(num) + 50 * den) / (100 * den)) * 100
    return If(And(num < 0, magnitude > 0), -magnitude, magnitude)

def z3_apply(cents, num, den, mode: str):
    product = cents * num
    if mode == "cents":
        return z3_signed_half_up(product, den)
    if mode == "wholeDollar":
        return z3_signed_dollars(product, den)
    raise CheckError(1, f"unknown rounding mode {mode}")

def z3_line(cents, mode: str):
    if mode == "cents":
        return cents
    return z3_signed_dollars(cents, 1)

def zmin(a, b):
    return If(a <= b, a, b)

def zmax(a, b):
    return If(a >= b, a, b)

def rate_nonnegative(cents, num: int, den: int, mode: str):
    product = IntVal(num) * cents
    if mode == "cents":
        return z3_round_half_up_nonneg(product, den)
    return ((product + 50 * den) / (100 * den)) * 100

def nonnegative_line(cents, mode: str):
    return rate_nonnegative(cents, 1, 1, mode)

def concrete_cents(fields: dict) -> dict:
    return {key: value if isinstance(value, int) else simplify(value).as_long() for key, value in fields.items()}

def _abs(x):
    return If(x >= 0, x, -x)

def _max0(x):
    return If(x > 0, x, 0)

def _min2(a, b):
    return If(a < b, a, b)

def _round_nonneg(num, den, mode: str):
    if mode == "cents":
        return (2 * num + den) / (2 * den)
    return ((num + 50 * den) / (100 * den)) * 100

def _round_div_rel(num, den, mode: str, ratio_vars=None):
    if ratio_vars is None:
        return _round_nonneg(num, den, mode), BoolVal(True)
    q, rem = ratio_vars
    if mode == "cents":
        constraints = And(2 * den * q + rem == 2 * num + den, rem >= 0, rem < 2 * den)
        return q, constraints
    constraints = And(100 * den * q + rem == num + 50 * den, rem >= 0, rem < 100 * den)
    return 100 * q, constraints

def _line_nonneg(cents, mode: str):
    return cents if mode == "cents" else ((cents + 50) / 100) * 100

def _line_signed(cents, mode: str):
    if mode == "cents":
        return cents
    mag = ((_abs(cents) + 50) / 100) * 100
    return If(And(cents < 0, mag > 0), -mag, mag)

def concrete_values(fields: dict) -> dict:
    out = {}
    for key, value in fields.items():
        if isinstance(value, (bool, int)):
            out[key] = value
        else:
            s = simplify(value)
            if is_true(s):
                out[key] = True
            elif is_false(s):
                out[key] = False
            else:
                out[key] = s.as_long()
    return out

def _alloc_prop_z3(total_alloc, weights: list, mode: str, ratio_vars: list | None = None):
    total_w = sum(weights)
    den = If(total_w > 0, total_w, IntVal(1))
    cum_w = IntVal(0)
    prev_cum = IntVal(0)
    shares = []
    constraints = []
    for idx, w in enumerate(weights):
        cum_w = cum_w + w
        rv = ratio_vars[idx] if ratio_vars is not None else None
        raw_cum, c = _round_div_rel(total_alloc * cum_w, den, mode, rv)
        constraints.append(c)
        cum_a = If(And(total_alloc > 0, total_w > 0), _min2(total_alloc, raw_cum), IntVal(0))
        share = _min2(w, _max0(cum_a - prev_cum))
        prev_cum = prev_cum + share
        shares.append(share)
    return shares, And(*constraints) if constraints else BoolVal(True)


def _alloc_prop_exact_z3(total_alloc, weights: list, mode: str, ratio_vars: list | None = None):
    shares, constraint = _alloc_prop_z3(total_alloc, weights, mode, ratio_vars)
    if not shares:
        return [], constraint
    remainder = total_alloc - sum(shares)
    adjusted = list(shares)
    seen_positive = BoolVal(False)
    for idx in range(len(weights) - 1, -1, -1):
        is_last_pos = And(weights[idx] > 0, Not(seen_positive))
        adjusted[idx] = If(is_last_pos, shares[idx] + remainder, shares[idx])
        seen_positive = Or(seen_positive, weights[idx] > 0)
    return adjusted, constraint


def _alloc_hamilton_z3(total_alloc, weights: list, mode: str, ratio_vars: list | None = None, tie_ranks: list[int] | None = None):
    if not weights:
        return [], BoolVal(True)
    ranks = tie_ranks if tie_ranks is not None else list(range(len(weights)))
    unit = IntVal(100) if mode == "wholeDollar" else IntVal(1)
    eff_unit = If(total_alloc % unit == 0, unit, IntVal(1))
    total_units = total_alloc / eff_unit
    weight_sum = sum(weights)
    den = If(weight_sum > 0, weight_sum, IntVal(1))
    constraints = []
    floors = []
    rems = []
    for idx, w in enumerate(weights):
        num = total_units * w
        if ratio_vars is not None:
            q, r = ratio_vars[idx]
            constraints.append(And(q >= 0, r >= 0, r < den, q * den + r == num))
            floors.append(If(And(total_alloc > 0, weight_sum > 0, w > 0), q, IntVal(0)))
            rems.append(If(And(total_alloc > 0, weight_sum > 0, w > 0), r, IntVal(0)))
        else:
            q = num / den
            r = num - q * den
            floors.append(If(And(total_alloc > 0, weight_sum > 0, w > 0), q, IntVal(0)))
            rems.append(If(And(total_alloc > 0, weight_sum > 0, w > 0), r, IntVal(0)))
    leftover = total_units - sum(floors)
    shares = []
    for i, w in enumerate(weights):
        beaten_by = [
            If(
                And(
                    weights[j] > 0,
                    Or(rems[j] > rems[i], And(rems[j] == rems[i], BoolVal(ranks[j] < ranks[i]))),
                ),
                IntVal(1),
                IntVal(0),
            )
            for j in range(len(weights))
            if j != i
        ]
        rank = sum(beaten_by) if beaten_by else IntVal(0)
        shares.append(
            If(
                And(total_alloc > 0, weight_sum > 0, w > 0),
                eff_unit * (floors[i] + If(rank < leftover, IntVal(1), IntVal(0))),
                IntVal(0),
            )
        )
    return shares, And(*constraints) if constraints else BoolVal(True)
