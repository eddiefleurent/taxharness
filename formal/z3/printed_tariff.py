"""Z3 proofs and concrete evaluators for printed-tariff tax table combinators."""

from __future__ import annotations

from z3 import And, If, Ints, IntVal, Not

from common import CheckError, concrete_cents, expect_counterexample, ordered_edges, prove, z3_abs

SIMPLIFY_TACTIC = ("simplify", "propagate-values", "solve-eqs", "smt")

def printed_tariff_midpoint_model(
    ti,
    band_w,
    ceiling,
    zero_below=0,
    first_w=None,
    first_ceil=None,
    *,
    clamp_zero: bool = True,
    use_midpoint: bool = True,
):
    if first_w is not None and first_ceil is not None:
        active_w = If(ti < first_ceil, first_w, band_w)
    else:
        active_w = band_w
    band_start = (ti / active_w) * active_w
    snapped = band_start + active_w / 2 if use_midpoint else band_start
    in_table = If(ti < zero_below, IntVal(0), snapped)
    body = If(ti >= ceiling, ti, in_table)
    return If(ti <= 0, IntVal(0), body) if clamp_zero else body


def printed_tariff_bracket_tax_model(income, edges, rates_millionths, rounding: str):
    if rounding not in ("wholeDollar", "cents", "perBracket"):
        raise CheckError(1, f"unknown printed tariff rounding {rounding}")
    total_millionths = IntVal(0)
    per_bracket_cents = IntVal(0)
    for index, rate in enumerate(rates_millionths):
        low = IntVal(0) if index == 0 else edges[index - 1]
        if index == len(rates_millionths) - 1:
            width = If(income > low, income - low, IntVal(0))
        else:
            high = edges[index]
            upper = If(income < high, income, high)
            width = If(upper > low, upper - low, IntVal(0))
        slice_millionths = width * IntVal(rate)
        if rounding == "perBracket":
            per_bracket_cents = per_bracket_cents + (2 * slice_millionths + 1_000_000) / 2_000_000
        else:
            total_millionths = total_millionths + slice_millionths
    if rounding == "perBracket":
        return per_bracket_cents
    if rounding == "wholeDollar":
        return ((total_millionths + 50_000_000) / 100_000_000) * 100
    return (2 * total_millionths + 1_000_000) / 2_000_000


def printed_tariff_model(
    ti,
    edges,
    rates_millionths,
    band_w,
    ceiling,
    zero_below=0,
    first_w=None,
    first_ceil=None,
    above_rounding: str = "wholeDollar",
    *,
    clamp_zero: bool = True,
    use_midpoint: bool = True,
):
    eff = printed_tariff_midpoint_model(
        ti, band_w, ceiling, zero_below, first_w, first_ceil,
        clamp_zero=clamp_zero, use_midpoint=use_midpoint,
    )
    table_tax = printed_tariff_bracket_tax_model(eff, edges, rates_millionths, "wholeDollar")
    above_tax = printed_tariff_bracket_tax_model(eff, edges, rates_millionths, above_rounding)
    in_table_tax = If(ti < ceiling, table_tax, above_tax)
    return If(ti <= 0, IntVal(0), in_table_tax) if clamp_zero else in_table_tax


def printed_tariff_expected(case: dict) -> dict[str, int]:
    edges = [IntVal(edge) for edge in case["edgesCents"]]
    rates = case["ratesMillionths"]
    ti = IntVal(case["taxableIncomeCents"])
    band_w = IntVal(case["bandWidthCents"])
    ceiling = IntVal(case["tableCeilingCents"])
    zero_below = IntVal(case.get("zeroBelowCents", 0))
    first_w = IntVal(case["firstBandWidthCents"]) if "firstBandWidthCents" in case else None
    first_ceil = IntVal(case["firstBandCeilingCents"]) if "firstBandCeilingCents" in case else None
    above_rounding = case.get("aboveCeilingRounding", "wholeDollar")
    mid = printed_tariff_midpoint_model(ti, band_w, ceiling, zero_below, first_w, first_ceil)
    tax = printed_tariff_model(ti, edges, rates, band_w, ceiling, zero_below, first_w, first_ceil, above_rounding)
    if "flatTaxCents" in case:
        tax = If(mid > 0, IntVal(case["flatTaxCents"]), IntVal(0))
    return concrete_cents({"midpointCents": mid, "taxCents": tax})


def printed_tariff_cases() -> list[dict]:
    cases: list[dict] = []
    mn_2026_single = [3_331_000, 10_943_000, 20_315_000]
    mn_2025_single = [3_257_000, 10_699_000, 19_863_000]
    mn_rates = [53_500, 68_000, 78_500, 98_500]
    for above_rounding in ("wholeDollar", "cents", "perBracket"):
        for ti in (
            -500, 0, 1, 5_000, 9_999, 10_000, 19_999, 3_330_999, 3_331_000,
            4_970_000, 4_975_000, 4_979_999, 4_980_000, 9_990_000, 9_999_999,
            10_000_000, 10_000_001, 15_000_000, 25_000_000,
        ):
            cases.append({
                "taxableIncomeCents": ti,
                "edgesCents": mn_2026_single,
                "ratesMillionths": mn_rates,
                "bandWidthCents": 10_000,
                "tableCeilingCents": 10_000_000,
                "zeroBelowCents": 0,
                "aboveCeilingRounding": above_rounding,
            })
    cases.append({
        "taxableIncomeCents": 8_505_000,
        "edgesCents": mn_2025_single,
        "ratesMillionths": mn_rates,
        "bandWidthCents": 10_000,
        "tableCeilingCents": 10_000_000,
        "zeroBelowCents": 0,
        "aboveCeilingRounding": "perBracket",
    })
    fed_like_edges = [1_160_000, 4_715_000]
    fed_like_rates = [100_000, 220_000, 370_000]
    for ti in (-100, 0, 1, 499, 500, 2_499, 2_500, 299_999, 300_000, 304_999, 305_000, 9_999_999, 10_000_000, 15_000_000):
        cases.append({
            "taxableIncomeCents": ti,
            "edgesCents": fed_like_edges,
            "ratesMillionths": fed_like_rates,
            "bandWidthCents": 5_000,
            "tableCeilingCents": 10_000_000,
            "zeroBelowCents": 500,
            "firstBandWidthCents": 2_500,
            "firstBandCeilingCents": 300_000,
            "aboveCeilingRounding": "wholeDollar",
        })
    cases.append({"taxableIncomeCents": 15_000_000, "edgesCents": mn_2026_single, "ratesMillionths": mn_rates,
                  "bandWidthCents": 10_000, "tableCeilingCents": 10_000_000, "zeroBelowCents": 0})
    for rate in (499_999, 1_000_000):
        cases.append({"taxableIncomeCents": 1, "edgesCents": [], "ratesMillionths": [rate], "bandWidthCents": 2,
                      "tableCeilingCents": 0, "zeroBelowCents": 0, "aboveCeilingRounding": "cents"})
    for ti in (0, 1, 499, 500, 99_999, 100_000):
        cases.append({"taxableIncomeCents": ti, "edgesCents": [], "ratesMillionths": [50_000], "bandWidthCents": 5_000,
                      "tableCeilingCents": 100_000, "zeroBelowCents": 500, "flatTaxCents": 999})
    return cases


def prove_printed_tariff() -> None:
    ti, ti1, ti2, k = Ints("ptTi ptTi1 ptTi2 ptK")
    e4, order4 = ordered_edges(["ptE1", "ptE2", "ptE3"])
    e3, order3 = ordered_edges(["ptF1", "ptF2"])
    mn_rates = (53_500, 68_000, 78_500, 98_500)
    fed_rates = (100_000, 220_000, 370_000)
    zero_rates = (0, 50_000, 100_000)

    for above_rounding in ("wholeDollar", "cents", "perBracket"):
        band_w = 10_000
        ceiling = 10_000_000
        max_rate = max(mn_rates)
        dev_bound = (max_rate * (band_w // 2) + 999_999) // 1_000_000 + 100
        t = printed_tariff_model(ti, e4, mn_rates, IntVal(band_w), IntVal(ceiling), IntVal(0), above_rounding=above_rounding)
        t1 = printed_tariff_model(ti1, e4, mn_rates, IntVal(band_w), IntVal(ceiling), IntVal(0), above_rounding=above_rounding)
        t2 = printed_tariff_model(ti2, e4, mn_rates, IntVal(band_w), IntVal(ceiling), IntVal(0), above_rounding=above_rounding)
        prove(
            f"printed tariff MN non-negativity [{above_rounding}]",
            [order4, Not(t >= 0)],
        )
        # Exhaustive partition of ti1 <= ti2 around ceiling:
        # (ti2 < ceiling) | (ti1 < ceiling <= ti2) | (ti1 >= ceiling).
        prove(
            f"printed tariff MN monotonicity [{above_rounding}, in-table]",
            [order4, ti1 <= ti2, ti2 < ceiling, Not(t1 <= t2)],
        )
        prove(
            f"printed tariff MN monotonicity [{above_rounding}, across-ceiling]",
            [order4, ti1 < ceiling, ti2 >= ceiling, Not(t1 <= t2)],
        )
        prove(
            f"printed tariff MN monotonicity [{above_rounding}, above-ceiling]",
            [order4, ti1 <= ti2, ti1 >= ceiling, Not(t1 <= t2)],
            tactic=SIMPLIFY_TACTIC,
        )
        prove(
            f"printed tariff MN band-constancy [{above_rounding}]",
            [order4, k >= 0, k < ceiling, k % band_w == 0, ti1 > 0, ti2 > 0, ti1 >= k, ti1 < k + band_w, ti2 >= k, ti2 < k + band_w, Not(t1 == t2)],
            tactic=SIMPLIFY_TACTIC if above_rounding == "cents" else None,
        )
        cont_above = printed_tariff_bracket_tax_model(ti, e4, mn_rates, above_rounding)
        prove(
            f"printed tariff MN exact agreement above ceiling [{above_rounding}]",
            [order4, ti >= ceiling, Not(t == cont_above)],
        )
        at_below_ceil = printed_tariff_model(IntVal(ceiling - 1), e4, mn_rates, IntVal(band_w), IntVal(ceiling), IntVal(0), above_rounding=above_rounding)
        at_ceil = printed_tariff_model(IntVal(ceiling), e4, mn_rates, IntVal(band_w), IntVal(ceiling), IntVal(0), above_rounding=above_rounding)
        prove(
            f"printed tariff MN bounded ceiling jump [{above_rounding}]",
            [order4, Not(And(at_ceil - at_below_ceil >= 0, at_ceil - at_below_ceil <= dev_bound))],
        )
        cont_wd = printed_tariff_bracket_tax_model(ti, e4, mn_rates, "wholeDollar")
        prove(
            f"printed tariff MN bounded deviation from wholeDollar bracket tax [{above_rounding}]",
            [order4, ti >= 0, Not(z3_abs(t - cont_wd) <= dev_bound)],
        )

    for rounding in ("wholeDollar", "cents", "perBracket"):
        prove(f"printed tariff bracket tax is zero without income [{rounding}]", [order4, ti <= 0, Not(printed_tariff_bracket_tax_model(ti, e4, mn_rates, rounding) == 0)])

    band_w50 = 5_000
    first_w25 = 2_500
    first_ceil = 300_000
    ceiling50 = 10_000_000
    zero_below = 500
    dev_bound50 = (max(fed_rates) * (band_w50 // 2) + 999_999) // 1_000_000 + 100
    t50 = printed_tariff_model(ti, e3, fed_rates, IntVal(band_w50), IntVal(ceiling50), IntVal(zero_below), IntVal(first_w25), IntVal(first_ceil), "wholeDollar")
    t50_1 = printed_tariff_model(ti1, e3, fed_rates, IntVal(band_w50), IntVal(ceiling50), IntVal(zero_below), IntVal(first_w25), IntVal(first_ceil), "wholeDollar")
    t50_2 = printed_tariff_model(ti2, e3, fed_rates, IntVal(band_w50), IntVal(ceiling50), IntVal(zero_below), IntVal(first_w25), IntVal(first_ceil), "wholeDollar")
    prove("printed tariff $50/$25 two-tier non-negativity", [order3, Not(t50 >= 0)])
    prove("printed tariff $50/$25 two-tier monotonicity", [order3, ti1 <= ti2, Not(t50_1 <= t50_2)])
    prove(
        "printed tariff $50 band-constancy above first tier",
        [order3, k >= first_ceil, k < ceiling50, k % band_w50 == 0, ti1 >= k, ti1 < k + band_w50, ti2 >= k, ti2 < k + band_w50, Not(t50_1 == t50_2)],
    )
    prove(
        "printed tariff $25 band-constancy in first tier",
        [order3, k >= first_w25, k < first_ceil, k % first_w25 == 0, ti1 >= k, ti1 < k + first_w25, ti2 >= k, ti2 < k + first_w25, Not(t50_1 == t50_2)],
    )
    cont50_wd = printed_tariff_bracket_tax_model(ti, e3, fed_rates, "wholeDollar")
    prove("printed tariff $50/$25 bounded deviation", [order3, ti >= 0, Not(z3_abs(t50 - cont50_wd) <= dev_bound50)])

    tz1 = printed_tariff_model(ti1, e3, zero_rates, IntVal(10_000), IntVal(10_000_000), IntVal(0), above_rounding="wholeDollar")
    tz2 = printed_tariff_model(ti2, e3, zero_rates, IntVal(10_000), IntVal(10_000_000), IntVal(0), above_rounding="wholeDollar")
    prove("printed tariff zero-rate bracket monotonicity [wholeDollar]", [order3, ti1 <= ti2, Not(tz1 <= tz2)])

    zero_mid_rates = (50_000, 0, 100_000)
    for above_rounding in ("cents", "perBracket"):
        top_tbl = printed_tariff_model(IntVal(9_999_999), e3, zero_mid_rates, IntVal(10_000), IntVal(10_000_000), IntVal(0), above_rounding=above_rounding)
        at_ceil_z = printed_tariff_model(IntVal(10_000_000), e3, zero_mid_rates, IntVal(10_000), IntVal(10_000_000), IntVal(0), above_rounding=above_rounding)
        zm1 = printed_tariff_model(ti1, e3, zero_mid_rates, IntVal(10_000), IntVal(10_000_000), IntVal(0), above_rounding=above_rounding)
        zm2 = printed_tariff_model(ti2, e3, zero_mid_rates, IntVal(10_000), IntVal(10_000_000), IntVal(0), above_rounding=above_rounding)
        prove(
            f"printed tariff ceiling-monotonicity guard guarantees global monotonicity [{above_rounding}, in-table]",
            [order3, top_tbl <= at_ceil_z, ti1 <= ti2, ti2 < 10_000_000, Not(zm1 <= zm2)],
        )
        prove(
            f"printed tariff ceiling-monotonicity guard guarantees global monotonicity [{above_rounding}, across-ceiling]",
            [order3, top_tbl <= at_ceil_z, ti1 < 10_000_000, ti2 >= 10_000_000, Not(zm1 <= zm2)],
            tactic=SIMPLIFY_TACTIC,
        )
        prove(
            f"printed tariff ceiling-monotonicity guard guarantees global monotonicity [{above_rounding}, above-ceiling]",
            [order3, top_tbl <= at_ceil_z, ti1 <= ti2, ti1 >= 10_000_000, Not(zm1 <= zm2)],
        )

    expect_counterexample(
        "printed tariff unaligned ceiling violates monotonicity across ceiling",
        [order4, ti1 <= ti2, Not(
            printed_tariff_model(ti1, e4, mn_rates, IntVal(10_000), IntVal(10_500), IntVal(0), above_rounding="wholeDollar")
            <= printed_tariff_model(ti2, e4, mn_rates, IntVal(10_000), IntVal(10_500), IntVal(0), above_rounding="wholeDollar")
        )],
    )
    mn_dev_bound = (max(mn_rates) * 5_000 + 999_999) // 1_000_000 + 100
    expect_counterexample(
        "printed tariff band-floor mutant violates half-band deviation bound",
        [order4, ti >= 0, Not(
            z3_abs(
                printed_tariff_model(ti, e4, mn_rates, IntVal(10_000), IntVal(10_000_000), IntVal(0), above_rounding="wholeDollar", use_midpoint=False)
                - printed_tariff_bracket_tax_model(ti, e4, mn_rates, "wholeDollar")
            ) <= mn_dev_bound
        )],
    )
    expect_counterexample(
        "printed tariff cents above-ceiling with 0% bracket violates ceiling monotonicity without guard",
        [order3, ti1 <= ti2, Not(
            printed_tariff_model(ti1, e3, zero_mid_rates, IntVal(10_000), IntVal(10_000_000), IntVal(0), above_rounding="cents")
            <= printed_tariff_model(ti2, e3, zero_mid_rates, IntVal(10_000), IntVal(10_000_000), IntVal(0), above_rounding="cents")
        )],
    )
