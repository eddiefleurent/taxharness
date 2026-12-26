"""IRC 1(a)-(j) rate schedules, the Form 1040 Tax Table, IRC 1(h) worksheets and Form 1116 line 18 rate groups."""

from __future__ import annotations

from fractions import Fraction
from math import lcm

from z3 import And, If, Implies, Ints, IntVal, Not, Or, Sum

from capital_assets_sync_common import scalar
from common import (
    O_PCT, _max0, _min2, _round_nonneg, bracket_num_z3, concrete_values, expect_counterexample,
    ordered_edges, prove, z3_base, z3_midpoint,
)
from form_1116_rate_groups import resolve_regular_form_1116_rate_groups_model
from schedule_d_worksheet import schedule_d_slices
from tax_brackets_sync_cases import tax_brackets_sync_cases as cases

__all__ = ["cases", "expected", "proof"]
GROUPS = ("worldwideNetCapitalGainCents", "worldwide25Cents", "worldwide28Cents")


def scaled_rates(rates) -> tuple[list[int], int]:
    """Integer rate numerators over one common denominator."""
    exact = [Fraction(rate) for rate in rates]
    den = lcm(*[rate.denominator for rate in exact])
    return [int(rate * den) for rate in exact], den


def below(income, top):
    return _min2(income, top)


def band_pieces(start, end, edges, rates):
    """Each marginal rate times the income between ``start`` and ``end`` that falls in its band."""
    pieces = []
    for index, rate in enumerate(rates):
        bottom = IntVal(0) if index == 0 else edges[index - 1]
        reach = [_max0((end if index == len(rates) - 1 else below(end, edges[index])) - bottom)]
        reach.append(_max0((start if index == len(rates) - 1 else below(start, edges[index])) - bottom))
        pieces.append((reach[0] - reach[1]) * rate)
    return pieces


def band_tax(amount, offset, edges, rates, den: int, mode: str, *, per_band: bool = False):
    pieces = band_pieces(offset, offset + _max0(amount), edges, rates)
    if per_band and mode == "wholeDollar":
        return Sum([_round_nonneg(piece, den, mode) for piece in pieces])
    return _round_nonneg(Sum(pieces), den, mode)


def regular_tax(income, edges, rates, den: int, mode: str):
    """Form 1040 line 16: exact schedule in cents, or the Tax Table row below $100,000 on a whole-dollar return."""
    return band_tax(income if mode == "cents" else z3_base(income), IntVal(0), edges, rates, den, mode)


def lesser_tax(regular, ordinary_part, gains_part, *, clamp: bool = True):
    """IRC 1(h)(1): the maximum capital gains rates never raise tax above the regular tax."""
    capped = And(clamp, regular < ordinary_part + gains_part)
    return {
        "ordinaryTaxCents": If(capped, regular, ordinary_part),
        "preferentialTaxCents": If(capped, IntVal(0), gains_part),
        "incomeTaxCents": If(capped, regular, ordinary_part + gains_part),
    }


def worksheet_tax(taxable, gain, unrecaptured, collectibles, line10, ordinary, gains, mode: str):
    """Qualified Dividends worksheet, or the Schedule D Tax Worksheet once a 25 or 28 percent gain exists."""
    (edges, rates, den), (gain_edges, gain_rates, gain_den) = ordinary, gains
    regular = regular_tax(taxable, edges, rates, den, mode)
    special = Or(unrecaptured > 0, collectibles > 0)
    slices = schedule_d_slices(taxable, gain, unrecaptured, collectibles, edges[3], line10)
    favored = If(special, slices["ltcg"], _min2(taxable, _max0(gain)))
    base = If(special, slices["ord_base"], taxable - _min2(taxable, _max0(gain)))
    stacked = band_tax(favored, base, gain_edges, gain_rates, gain_den, mode, per_band=True)
    at_25, at_28 = If(special, slices["slice25"], IntVal(0)), If(special, slices["slice28"], IntVal(0))
    gains_part = stacked + _round_nonneg(at_25, 4, mode) + _round_nonneg(at_28 * 7, 25, mode)
    taxed = lesser_tax(regular, regular_tax(base, edges, rates, den, mode), gains_part)
    untouched = {"ordinaryTaxCents": regular, "preferentialTaxCents": IntVal(0), "incomeTaxCents": regular}
    no_gain = _min2(taxable, gain) <= 0
    return {key: If(no_gain, untouched[key], taxed[key]) for key in taxed}


def prove_marginal_bands() -> None:
    amount, offset, extra = Ints("tb_amount tb_offset tb_extra")
    edges, ordered = ordered_edges([f"tb_edge{index}" for index in range(6)])
    domain = [ordered, amount >= 0, offset >= 0]
    whole, lower = (Sum(band_pieces(IntVal(0), top, edges, O_PCT)) for top in (offset + amount, offset))
    prove("tax on stacked income is the difference of two schedule totals", [
        *domain, Not(Sum(band_pieces(offset, offset + amount, edges, O_PCT)) == whole - lower),
    ])
    prove("band pieces agree with the shared schedule numerator", [
        *domain, Not(Sum(band_pieces(offset, offset + amount, edges, O_PCT)) == bracket_num_z3(amount, offset, edges, O_PCT, False)),
    ])
    for index, rate in enumerate(O_PCT):
        inside = [offset >= (0 if index == 0 else edges[index - 1])]
        inside += [offset + amount <= edges[index]] if index < 6 else []
        prove(f"income wholly in band {index + 1} is taxed at {rate} percent", [
            *domain, *inside, Not(Sum(band_pieces(offset, offset + amount, edges, O_PCT)) == amount * rate),
        ])
    expect_counterexample("stacked income taxed from the first dollar", [
        *domain, Sum(band_pieces(IntVal(0), amount, edges, O_PCT)) != whole - lower,
    ])
    for mode, slack in (("cents", 1), ("wholeDollar", 100)):
        rounded = _round_nonneg(extra, 100, mode)
        prove(f"schedule tax lands within half a unit {mode}", [
            extra >= 0, Not(And(2 * (100 * rounded - extra) <= 100 * slack, 2 * (extra - 100 * rounded) < 100 * slack)),
        ])


def prove_tax_table_rows() -> None:
    income, next_income = Ints("tb_income tb_next_income")
    middle = z3_midpoint(income)
    half_row = If(income < 2_500, 500, If(income < 300_000, 1_250, 2_500))
    prove("each Tax Table row is taxed at its midpoint", [
        income >= 500, Not(And(middle - half_row <= income, income < middle + half_row)),
    ])
    prove("income under $5 owes no table tax", [income >= 0, income < 500, middle != 0])
    prove("Tax Table midpoints never fall as income rises", [
        income >= 0, next_income >= income, z3_midpoint(next_income) < middle,
    ])
    expect_counterexample("$50 rows below $3,000", [income >= 2_500, income < 300_000, (income / 5_000) * 5_000 + 2_500 != middle])


def prove_gain_worksheets() -> None:
    regular, base_tax, gain_tax = Ints("tb_regular tb_base_tax tb_gain_tax")
    taxes = [regular >= 0, base_tax >= 0, gain_tax >= 0]
    capped = lesser_tax(regular, base_tax, gain_tax)
    prove("preferential rates never exceed regular tax and always add up", [*taxes, Not(And(
        capped["incomeTaxCents"] <= regular, capped["incomeTaxCents"] <= base_tax + gain_tax,
        capped["ordinaryTaxCents"] + capped["preferentialTaxCents"] == capped["incomeTaxCents"],
    ))])
    expect_counterexample("preferential worksheet without the regular tax cap", [
        *taxes, lesser_tax(regular, base_tax, gain_tax, clamp=False)["incomeTaxCents"] > regular,
    ])
    taxable, gain, unrecaptured, collectibles, line10, ceiling = Ints("tb_line18 tb_gain tb_1250 tb_28 tb_line10 tb_ceiling")
    groups = resolve_regular_form_1116_rate_groups_model(taxable, gain, unrecaptured, collectibles, line10, ceiling)
    slices = schedule_d_slices(taxable, gain, unrecaptured, collectibles, ceiling, line10)
    domain = [taxable >= 0, gain > 0, ceiling >= 0]
    prove("Form 1116 rate groups are the Schedule D Tax Worksheet slices", [
        *domain, Or(unrecaptured > 0, collectibles > 0),
        Not(And(*[groups[key] == slices[part] for key, part in zip(GROUPS, ("ltcg", "slice25", "slice28"), strict=True)])),
    ])
    prove("25 and 28 percent groups appear only with their own gains", [*domain, Not(And(
        Implies(unrecaptured <= 0, groups[GROUPS[1]] == 0), Implies(collectibles <= 0, groups[GROUPS[2]] == 0),
        groups[GROUPS[1]] + groups[GROUPS[2]] <= _max0(line10),
    ))])


def proof():
    prove_marginal_bands()
    prove_tax_table_rows()
    prove_gain_worksheets()


def rate_table(rows):
    rates, den = scaled_rates([rate for _, rate in rows])
    return [IntVal(top) for top, _ in rows[:-1]], rates, den


def expected(case):
    kind, mode, taxable = case["kind"], case.get("mode", "cents"), IntVal(case["taxable"])
    if kind == "taxTable":
        on_table = mode == "wholeDollar" and case["taxable"] < 10_000_000
        return {"midpoint": scalar(z3_midpoint(taxable)), "line16": scalar(z3_midpoint(taxable)) if on_table else None}
    if kind == "foreignCreditGroups":
        given = [IntVal(case[key]) for key in ("gain", "unrecaptured", "collectibles", "line10", "ceiling24")]
        return concrete_values(resolve_regular_form_1116_rate_groups_model(taxable, *given))
    ordinary = rate_table(case["ordinary"])
    if kind == "regularTax":
        return scalar(regular_tax(taxable, *ordinary, mode))
    if kind in ("marginal", "rateSchedule", "stacked"):
        return scalar(band_tax(taxable, IntVal(case.get("offset", 0)), *ordinary, mode, per_band=kind == "stacked"))
    gain = IntVal(case["gain"])
    unrecaptured, collectibles = IntVal(case.get("unrecaptured", 0)), IntVal(case.get("collectibles", 0))
    line10 = IntVal(case["line10"]) if "line10" in case else gain
    return concrete_values(worksheet_tax(taxable, gain, unrecaptured, collectibles, line10, ordinary, rate_table(case["gains"]), mode))
