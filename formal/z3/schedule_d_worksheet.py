"""Z3 proofs, concrete evaluator, and replay cases for IRS Schedule D Tax Worksheet."""

from __future__ import annotations

from z3 import And, BoolVal, If, Int, Ints, IntVal, Not, Or

from common import (
    L_PCT, O_PCT, ROUNDING_MODES, bracket_num_z3, concrete_cents,
    expect_counterexample, ordered_edges, prove, z3_round_half_up_nonneg,
)
from qdcg import ordinary_wd_z3, pref_wd_z3, qdcg_model


def _max0(x):
    return If(x > 0, x, IntVal(0))


def _min2(a, b):
    return If(a < b, a, b)


def _max2(a, b):
    return If(a > b, a, b)


def round_slice_rate_z3(slice_cents, rate_num: int, rate_den: int, mode: str):
    num = slice_cents * IntVal(rate_num)
    if mode == "cents":
        return z3_round_half_up_nonneg(num, rate_den)
    return ((num + IntVal(50 * rate_den)) / IntVal(100 * rate_den)) * IntVal(100)


def schedule_d_slices(taxable, gain, s1250_raw, rate28_raw, ceiling24, line10_cap=None):
    total_ncg = _min2(taxable, gain)
    ncg = _max0(gain)
    rate_gain_cap = ncg if line10_cap is None else _min2(ncg, _max0(line10_cap))
    s1250 = _min2(rate_gain_cap, _max0(s1250_raw))
    rate28 = _min2(rate_gain_cap - s1250, _max0(rate28_raw))
    ancg = ncg - s1250 - rate28
    ltcg = _min2(taxable, ancg)
    ord_ti = _max0(taxable - ncg)
    ord_base = _max2(ord_ti, _min2(ceiling24, taxable - ltcg))
    absorbed = ncg + ord_base - taxable
    slice25 = _max0(s1250 - absorbed)
    slice28 = taxable - ord_base - ltcg - slice25
    return {
        "total_ncg": total_ncg,
        "s1250": s1250,
        "rate28": rate28,
        "ltcg": ltcg,
        "ord_ti": ord_ti,
        "ord_base": ord_base,
        "slice25": slice25,
        "slice28": slice28,
    }


def _clamp_worksheet(regular, ord_part, pref_part, *, clamp: bool = True):
    total = ord_part + pref_part
    use_regular = And(BoolVal(clamp), regular < total)
    return (
        If(use_regular, regular, ord_part),
        If(use_regular, IntVal(0), pref_part),
        If(use_regular, regular, total),
    )


def schedule_d_worksheet_model(
    taxable, gain, s1250_raw, rate28_raw, ordinary_edges, ltcg_edges, mode: str, *, clamp: bool = True, line10_cap=None
):
    fast_path = And(s1250_raw <= 0, rate28_raw <= 0)
    qdcg = qdcg_model(taxable, gain, ordinary_edges, ltcg_edges, mode, clamp=clamp)
    slices = schedule_d_slices(taxable, gain, s1250_raw, rate28_raw, ordinary_edges[3], line10_cap)
    if mode == "cents":
        regular = z3_round_half_up_nonneg(bracket_num_z3(taxable, IntVal(0), ordinary_edges, O_PCT, False), 100)
        ord_part = z3_round_half_up_nonneg(bracket_num_z3(slices["ord_base"], IntVal(0), ordinary_edges, O_PCT, False), 100)
        ltcg_tax = z3_round_half_up_nonneg(bracket_num_z3(slices["ltcg"], slices["ord_base"], ltcg_edges, L_PCT, False), 100)
    else:
        regular = ordinary_wd_z3(taxable, ordinary_edges)
        ord_part = ordinary_wd_z3(slices["ord_base"], ordinary_edges)
        ltcg_tax = pref_wd_z3(slices["ltcg"], slices["ord_base"], ltcg_edges)
    s1250_tax = round_slice_rate_z3(slices["slice25"], 1, 4, mode)
    rate28_tax = round_slice_rate_z3(slices["slice28"], 7, 25, mode)
    pref_part = ltcg_tax + s1250_tax + rate28_tax
    c_ord, c_pref, c_inc = _clamp_worksheet(regular, ord_part, pref_part, clamp=clamp)
    no_ncg = slices["total_ncg"] <= 0
    ws_ord = If(no_ncg, regular, c_ord)
    ws_pref = If(no_ncg, IntVal(0), c_pref)
    ws_inc = If(no_ncg, regular, c_inc)
    return {
        "ordinaryTaxCents": If(fast_path, qdcg["ordinaryTaxCents"], ws_ord),
        "preferentialTaxCents": If(fast_path, qdcg["preferentialTaxCents"], ws_pref),
        "incomeTaxCents": If(fast_path, qdcg["incomeTaxCents"], ws_inc),
        "regular": regular,
        "slices": slices,
    }


def schedule_d_worksheet_expected(
    taxable: int, gain: int, s1250: int, rate28: int, ordinary: list[int], ltcg: list[int], mode: str, line10_cap: int | None = None
) -> dict[str, int]:
    res = schedule_d_worksheet_model(
        IntVal(taxable), IntVal(gain), IntVal(s1250), IntVal(rate28),
        [IntVal(e) for e in ordinary], [IntVal(e) for e in ltcg],
        mode,
        line10_cap=None if line10_cap is None else IntVal(line10_cap),
    )
    return concrete_cents({
        "ordinaryTaxCents": res["ordinaryTaxCents"],
        "preferentialTaxCents": res["preferentialTaxCents"],
        "incomeTaxCents": res["incomeTaxCents"],
    })


def _prove_slice_invariants() -> None:
    ti, ncg, s1250, r28, c24 = Ints("sdTi sdNcg sd1250 sd28 sdC24")
    dom = And(ti >= 0, ncg >= 0, c24 > 0)
    s0 = schedule_d_slices(ti, ncg, s1250, r28, c24)
    prove(
        "schedule_d_worksheet slices are non-negative and partition taxable income",
        [dom, Not(And(
            s0["ord_base"] >= 0,
            s0["ltcg"] >= 0,
            s0["slice25"] >= 0,
            s0["slice28"] >= 0,
            s0["ord_base"] + s0["ltcg"] + s0["slice25"] + s0["slice28"] == ti,
        ))],
    )
    s_ti = schedule_d_slices(ti + 1, ncg, s1250, r28, c24)
    prove(
        "schedule_d_worksheet taxable+1 step advances exactly one slice by 1",
        [dom, Not(And(
            s_ti["ord_base"] >= s0["ord_base"],
            s_ti["ltcg"] >= s0["ltcg"],
            s_ti["slice25"] >= s0["slice25"],
            s_ti["slice28"] >= s0["slice28"],
            (s_ti["ord_base"] - s0["ord_base"])
            + (s_ti["ltcg"] - s0["ltcg"])
            + (s_ti["slice25"] - s0["slice25"])
            + (s_ti["slice28"] - s0["slice28"]) == 1,
        ))],
    )
    s_joint = schedule_d_slices(ti + 1, ncg + 1, s1250, r28, c24)
    prove(
        "schedule_d_worksheet joint taxable+1 gain+1 step holds ord_base/slice25/slice28 fixed when gain >= s1250 + rate28",
        [dom, s1250 >= 0, r28 >= 0, ncg >= s1250 + r28, ti >= ncg, Not(And(
            s_joint["ord_base"] == s0["ord_base"],
            s_joint["ltcg"] == s0["ltcg"] + 1,
            s_joint["slice25"] == s0["slice25"],
            s_joint["slice28"] == s0["slice28"],
        ))],
    )
    line11 = _max0(s1250) + _max0(r28)
    line12 = _min2(ncg, line11)
    line13 = ncg - line12
    line14 = _max0(ti - line13)
    line18 = _max0(ti - ncg)
    line20 = _min2(line14, c24)
    line21 = _max2(line18, line20)
    line24 = _min2(ti, line13)
    line39 = _max0(ncg + line21 - ti)
    line40 = _max0(_min2(ncg, _max0(s1250)) - line39)
    line43 = _max0(ti - (line21 + line24 + line40))
    prove(
        "schedule_d_worksheet slices match literal IRS Schedule D Tax Worksheet Lines 10-43 including ti < ncg",
        [dom, Not(And(
            s0["ord_base"] == line21,
            s0["ltcg"] == line24,
            s0["slice25"] == line40,
            s0["slice28"] == line43,
        ))],
    )


def _prove_rate_and_clamp_lemmas() -> None:
    x = Int("sdSliceX")
    for mode in ROUNDING_MODES:
        for label, num, den in (("25pct", 1, 4), ("28pct", 7, 25)):
            t0 = round_slice_rate_z3(x, num, den, mode)
            t1 = round_slice_rate_z3(x + 1, num, den, mode)
            prove(
                f"schedule_d_worksheet {mode} {label} slice tax is nonnegative and monotone",
                [x >= 0, Not(And(t0 >= 0, t1 >= t0))],
            )
    reg, reg2, op, op2, pp, pp2 = Ints("sdReg sdReg2 sdOp sdOp2 sdPp sdPp2")
    o1, p1, i1 = _clamp_worksheet(reg, op, pp, clamp=True)
    _, _, i2 = _clamp_worksheet(reg2, op2, pp2, clamp=True)
    nonneg = And(reg >= 0, op >= 0, pp >= 0)
    prove(
        "schedule_d_worksheet clamp preserves nonnegativity, conservation, and regular-tax upper bound",
        [nonneg, Not(And(o1 >= 0, p1 >= 0, i1 >= 0, o1 + p1 == i1, i1 <= reg))],
    )
    prove(
        "schedule_d_worksheet clamp preserves monotonicity when regular, ordinary, and preferential taxes are nondecreasing",
        [nonneg, reg2 >= reg, op2 >= op, pp2 >= pp, Not(i2 >= i1)],
    )


def prove_schedule_d_worksheet() -> None:
    _prove_slice_invariants()
    _prove_rate_and_clamp_lemmas()
    ordinary_edges, ordinary_order = ordered_edges(["sdo1", "sdo2", "sdo3", "sdo4", "sdo5", "sdo6"])
    ltcg_edges, ltcg_order = ordered_edges(["sdl1", "sdl2"])
    ti, ncg, s1250, r28 = Ints("sdmTi sdmNcg sdm1250 sdm28")
    dom = And(ordinary_order, ltcg_order, ti >= 0, ncg >= 0)
    for mode in ROUNDING_MODES:
        ws = schedule_d_worksheet_model(ti, ncg, s1250, r28, ordinary_edges, ltcg_edges, mode, clamp=True)
        qdcg = qdcg_model(ti, ncg, ordinary_edges, ltcg_edges, mode, clamp=True)
        prove(
            f"schedule_d_worksheet {mode} is nonnegative, conserved, and clamped by regular tax",
            [dom, Not(And(
                ws["ordinaryTaxCents"] >= 0,
                ws["preferentialTaxCents"] >= 0,
                ws["incomeTaxCents"] >= 0,
                ws["ordinaryTaxCents"] + ws["preferentialTaxCents"] == ws["incomeTaxCents"],
                ws["incomeTaxCents"] <= ws["regular"],
            ))],
        )
        prove(
            f"schedule_d_worksheet {mode} fast path matches QDCG when s1250 <= 0 and rate28 <= 0",
            [dom, s1250 <= 0, r28 <= 0, Not(And(
                ws["ordinaryTaxCents"] == qdcg["ordinaryTaxCents"],
                ws["preferentialTaxCents"] == qdcg["preferentialTaxCents"],
                ws["incomeTaxCents"] == qdcg["incomeTaxCents"],
            ))],
        )
        ws_open = schedule_d_worksheet_model(ti, ncg, s1250, r28, ordinary_edges, ltcg_edges, mode, clamp=False)
        expect_counterexample(
            f"schedule_d_worksheet {mode} without regular-tax clamp",
            [dom, Or(s1250 > 0, r28 > 0), ws_open["incomeTaxCents"] > ws_open["regular"]],
            180_000,
        )


def schedule_d_worksheet_cases(tables: list[dict]) -> list[dict]:
    cases: list[dict] = []
    for table in tables:
        c24 = table["ordinary"][3]
        l0, l15 = table["ltcg"]
        for mode in ROUNDING_MODES:
            rows = (
                (c24 + 35_000_000, 40_000_000, 5_000_000, 0),
                (10_000_000, 8_000_000, 0, 4_000_000),
                (c24 + 12_000_000, 15_000_000, 4_000_000, 5_000_000),
                (c24 + 4_000_000, 9_000_000, 3_000_000, 3_000_000),
                (l0 + 3_000_000, 6_000_000, 0, 3_000_000),
                (l15 + 2_000_000, 35_000_000, 5_000_000, 2_000_000),
                (5_000_000, 0, 1_000_000, 500_000),
                (10_000_000, 2_000_000, 500_000, 500_000),
                (9_997_500, 3_000_000, 1_000_000, 1_000_000),
                (8_000_000, 4_000_000, 0, 0),
                (8_000_000, 4_000_000, -100, 500_000),
                (8_000_000, 4_000_000, 500_000, -100),
                (2_000_000, 1_000_000, 1_500_000, 1_500_000),
                (c24 + 2_000_003, 5_000_003, 2_000_002, 2_000_001),
                (0, 100_000, 10_000, 0),
                (c24 + 100_000, 100_000, 0, 2),
                (c24 + 100_000, 100_002, 100_000, 0),
                (l15 + 2, l15 + 2, 10_000, 0),
                (c24 + 2, c24 + 2, 10_000, 2),
            )
            for ti, ncg, s1250, rate28 in rows:
                cases.append({
                    "year": table["year"],
                    "status": table["status"],
                    "mode": mode,
                    "ti": ti,
                    "ncg": ncg,
                    "s1250": s1250,
                    "rate28": rate28,
                })
    for mode in ROUNDING_MODES:
        cases.extend([
            {"year": 2025, "status": "single", "mode": mode, "ti": 58_000_000, "ncg": 40_000_000, "s1250": 5_000_000, "rate28": 0},
            {"year": 2025, "status": "single", "mode": mode, "ti": 10_000_000, "ncg": 8_000_000, "s1250": 0, "rate28": 4_000_000},
            {"year": 2025, "status": "single", "mode": mode, "ti": 22_000_000, "ncg": 10_000_000, "s1250": 5_000_000, "rate28": 0},
            {"year": 2025, "status": "mfj", "mode": mode, "ti": 10_000_000, "ncg": 2_000_000, "s1250": 500_000, "rate28": 500_000},
            {"year": 2025, "status": "mfj", "mode": mode, "ti": 11_730_000, "ncg": 2_000_000, "s1250": 500_000, "rate28": 500_000},
            {"year": 2022, "status": "mfs", "mode": mode, "ti": 1_005, "ncg": 1, "s1250": 1, "rate28": 0},
            {"year": 2022, "status": "mfs", "mode": mode, "ti": 100_005, "ncg": 1, "s1250": 0, "rate28": 1},
            {"year": 2025, "status": "single", "mode": mode, "ti": 0, "ncg": 100_000, "s1250": 50_000, "rate28": 50_000},
            {"year": 2025, "status": "single", "mode": mode, "ti": 100_000, "ncg": -1, "s1250": 50_000, "rate28": 0},
            {"year": 2025, "status": "single", "mode": mode, "ti": 20_000_000, "ncg": 5_000_000, "s1250": 2, "rate28": 2},
            {"year": 2025, "status": "single", "mode": mode, "ti": 25_000_000, "ncg": 5_000_000, "s1250": 2_000_002, "rate28": 2_000_002},
            {"year": 2025, "status": "single", "mode": mode, "ti": 62_635_002, "ncg": 1, "s1250": 1, "rate28": 0},
            {"year": 2025, "status": "single", "mode": mode, "ti": 5_004_900, "ncg": 4_900, "s1250": 100, "rate28": 0},
            {"year": 2025, "status": "single", "mode": mode, "ti": 30_000_000, "ncg": 5_000_000, "s1250": 3_000_000, "rate28": 3_000_000},
            {"year": 2025, "status": "single", "mode": mode, "ti": 5_000_000, "ncg": 8_000_000, "s1250": 3_000_000, "rate28": 4_000_000},
            {"year": 2025, "status": "single", "mode": mode, "ti": 25_000_000, "ncg": 30_000_000, "s1250": 10_000_000, "rate28": 10_000_000},
            {"year": 2025, "status": "single", "mode": mode, "ti": 30_000_000, "ncg": 32_000_000, "s1250": 25_000_000, "rate28": 5_000_000},
            {"year": 2025, "status": "single", "mode": mode, "ti": 35_000_000, "ncg": 40_000_000, "s1250": 10_000_000, "rate28": 25_000_000},
            {"year": 2025, "status": "single", "mode": mode, "ti": 30_000_000, "ncg": 0, "s1250": 1_000_000, "rate28": 0},
            {"year": 2025, "status": "single", "mode": mode, "ti": 30_000_000, "ncg": 5_000_002, "s1250": 0, "rate28": 2_000_002},
            {"year": 2025, "status": "single", "mode": mode, "ti": 30_000_000, "ncg": 2_000_003, "s1250": 1_000_000, "rate28": 0},
            {"year": 2025, "status": "single", "mode": mode, "ti": 4_835_004, "ncg": 4_835_004, "s1250": 1, "rate28": 0},
            {"year": 2025, "status": "single", "mode": mode, "ti": 4_839_000, "ncg": 5_000, "s1250": 1, "rate28": 0},
            {"year": 2025, "status": "single", "mode": mode, "ti": 4_835_003, "ncg": 100, "s1250": 0, "rate28": 1},
            {"year": 2025, "status": "single", "mode": mode, "ti": 4_835_003, "ncg": 100, "s1250": 1, "rate28": 0},
            {"year": 2025, "status": "single", "mode": mode, "ti": 4_835_003, "ncg": 4_835_004, "s1250": 0, "rate28": 1},
            {"year": 2025, "status": "single", "mode": mode, "ti": 50_000_000, "ncg": 15_000_000, "s1250": 8_000_000, "rate28": 6_000_000, "line10Cap": 10_000_000},
            {"year": 2025, "status": "single", "mode": mode, "ti": 30_000_000, "ncg": 5_000_000, "s1250": 3_000_000, "rate28": 3_000_000, "line10Cap": 8_000_000},
            {"year": 2025, "status": "single", "mode": mode, "ti": 30_000_000, "ncg": 5_000_004, "s1250": 1_000_000, "rate28": 0, "line10Cap": 0},
            {"year": 2025, "status": "single", "mode": mode, "ti": 30_000_000, "ncg": 5_000_004, "s1250": 1_000_000, "rate28": 0, "line10Cap": -5},
        ])
    return cases
