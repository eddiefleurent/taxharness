"""Z3 proofs and Bun sync replay for Form 461 excess business loss, QBI shared SE deduction allocation, and Schedule 8812 Worksheet B credit calculators."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from z3 import And, BoolVal, If, Implies, Int, Ints, IntVal, Not, Or, Sum, simplify

from common import (
    ROOT, ROUNDING_MODES, CheckError, _line_nonneg, _line_signed,
    _max0, _min2, _round_nonneg, concrete_values, expect_counterexample, prove,
)

# IRC § 461(l)(3)(A) annual excess business loss thresholds (cents).
FORM_461_THRESHOLDS: dict[int, dict[str, int]] = {
    2022: {"mfj": 54_000_000, "single": 27_000_000, "hoh": 27_000_000, "mfs": 27_000_000, "qss": 27_000_000},
    2023: {"mfj": 57_800_000, "single": 28_900_000, "hoh": 28_900_000, "mfs": 28_900_000, "qss": 28_900_000},
    2024: {"mfj": 61_000_000, "single": 30_500_000, "hoh": 30_500_000, "mfs": 30_500_000, "qss": 30_500_000},
    2025: {"mfj": 62_600_000, "single": 31_300_000, "hoh": 31_300_000, "mfs": 31_300_000, "qss": 31_300_000},
    2026: {"mfj": 51_200_000, "single": 25_600_000, "hoh": 25_600_000, "mfs": 25_600_000, "qss": 25_600_000},
}

DEP_8812_LAW: dict[int, tuple[int, int, int]] = {
    2024: (200_000, 50_000, 170_000),
    2025: (220_000, 50_000, 170_000),
    2026: (220_000, 50_000, 170_000),
}


def _min_many(items):
    acc = items[0]
    for item in items[1:]:
        acc = _min2(acc, item)
    return acc


def k1_nonpassive_net(income, loss, section179, mode: str, *, ignore_section179: bool = False):
    income, loss, section179 = (_line_nonneg(value, mode) for value in (income, loss, section179))
    return income - loss - (0 if ignore_section179 else section179)


def _form_461_model(values, year: int, status: str, mode: str, mutant: str | None = None, k1_net=IntVal(0)):
    sched_c, sched_f, sched_e_bus, sched_e_tot, cap, bus_cap, mtm, f4797, pre_nol, post_nol = values
    threshold = IntVal(FORM_461_THRESHOLDS[year][status])
    includes_spouse = status == "mfj"

    c_line = _line_signed(sched_c, mode)
    f_line = _line_signed(sched_f, mode)
    e_bus = _line_signed(sched_e_bus, mode)
    mtm_line = _line_signed(mtm, mode)
    f4797_line = _line_signed(f4797, mode)
    f4797_other = f4797_line - mtm_line
    line3 = cap
    bus_cap_pos = _max0(_line_signed(bus_cap, mode))
    inc_bus_cap = bus_cap_pos if mutant == "omit_business_cap_gain_cap" else _min2(bus_cap_pos, _max0(line3))

    net_bus_inc = c_line + f_line + e_bus + mtm_line + f4797_other + inc_bus_cap
    net_bus_loss = _max0(-net_bus_inc)
    ebl = _max0(net_bus_loss - threshold)

    line2 = c_line
    line4 = f4797_line
    line5 = sched_e_tot
    line6 = f_line
    line8 = IntVal(0)
    line9 = line2 + line3 + line4 + line5 + line6 + line8

    non_bus_cap = _max0(line3 - inc_bus_cap)
    non_bus_e = line5 - e_bus
    line10 = non_bus_cap + _max0(non_bus_e)
    line11 = _max0(-line3) + _max0(-non_bus_e)
    line12 = line10 - line11
    line13 = -line12
    line14 = net_bus_inc
    line15 = threshold
    line16 = line14 + line15

    single_thresh = FORM_461_THRESHOLDS[year]["single"]
    if mutant == "wrong_mfj_one_line_cutoff" and includes_spouse:
        cutoff = FORM_461_THRESHOLDS[year][status] // 2
    else:
        cutoff = single_thresh // 2

    min_line = _min_many([line2, line3, line4, line5, line6, line8])
    one_line_hit = BoolVal(False) if (year < 2024 or mutant == "omit_one_line_test") else (min_line < -cutoff)
    required = Or(ebl > 0, one_line_hit)

    add_ebl = IntVal(0) if mutant == "omit_nol_merge_add" else ebl
    merged_post = If(ebl > 0, post_nol + add_ebl, post_nol)
    merged_total = If(ebl > 0, pre_nol + post_nol + add_ebl, pre_nol + post_nol)

    fields = {
        "line2Cents": line2,
        "line3Cents": line3,
        "line4Cents": line4,
        "line5Cents": line5,
        "line6Cents": line6,
        "line8Cents": line8,
        "line9Cents": line9,
        "line10Cents": line10,
        "line11Cents": line11,
        "line12Cents": line12,
        "line13Cents": line13,
        "line14Cents": line14,
        "line15Cents": line15,
        "line16Cents": line16,
        "thresholdCents": threshold,
        "scheduleCNetProfitCents": c_line,
        "scheduleFNetProfitCents": f_line,
        "scheduleENonpassiveK1Cents": k1_net,
        "scheduleERentalAndPassiveCents": e_bus - k1_net,
        "scheduleEBusinessNetCents": e_bus,
        "section475fTraderMtmOrdinaryCents": mtm_line,
        "traderMtmOrdinaryCents": mtm_line,
        "form4797OrdinaryCents": f4797_line,
        "form4797OtherOrdinaryCents": f4797_other,
        "netBusinessIncomeCents": net_bus_inc,
        "netBusinessLossCents": net_bus_loss,
        "excessBusinessLossCents": ebl,
        "addBackCents": ebl,
        "schedule1Line8pCents": ebl,
        "nolCarryforwardCents": ebl,
        "carryforwardOutCents": ebl,
        "required": If(required, IntVal(1), IntVal(0)),
        "mergedPost2017CarryforwardOutCents": merged_post,
        "mergedCarryforwardOutCents": merged_total,
    }

    true_inc_cap = _min2(bus_cap_pos, _max0(line3))
    true_net_inc = c_line + f_line + e_bus + f4797_line + true_inc_cap
    true_ebl = _max0(-true_net_inc - threshold)
    true_cutoff = single_thresh // 2
    true_req = Or(true_ebl > 0, And(BoolVal(year >= 2024), min_line < -true_cutoff))
    law = And(
        line9 + line13 == line14,
        line14 == true_net_inc,
        line16 == line14 + threshold,
        ebl == true_ebl,
        ebl >= 0,
        ebl == _max0(-line16),
        required == true_req,
        merged_post == post_nol + true_ebl,
        merged_total == pre_nol + post_nol + true_ebl,
    )
    return fields, law


def _hamilton_z3(total, weights, unit, mutant: str | None = None):
    w_sum = sum(weights)
    if w_sum == 0:
        return [IntVal(0) for _ in weights]
    eff_unit = IntVal(1) if mutant == "ignore_unit_divisibility" else If(total % unit == 0, unit, IntVal(1))
    total_units = total / eff_unit
    floors = [total_units * w / w_sum for w in weights]
    rems = [total_units * w - f * w_sum for f, w in zip(floors, weights)]
    leftover = total_units - sum(floors)
    if mutant == "drop_leftover":
        return [f * eff_unit for f in floors]
    shares = []
    for i, w in enumerate(weights):
        if w == 0:
            shares.append(IntVal(0))
            continue
        beaten = [
            If(Or(rems[j] > rems[i], And(rems[j] == rems[i], j < i)), 1, 0)
            for j, wj in enumerate(weights)
            if j != i and wj > 0
        ]
        rank = Sum(beaten) if beaten else IntVal(0)
        shares.append(eff_unit * (floors[i] + If(rank < leftover, 1, 0)))
    return shares


def _worksheet_b_model(values, mutant: str | None = None):
    tax_avail, credit_after_po, tent_actc, f8396_avail, f8839_avail, f5695_p1_avail = values
    if mutant == "omit_nonrefundable_reserve":
        reserved = IntVal(0)
    else:
        reserved = _max0(credit_after_po - tent_actc)

    limit_8396 = _max0(tax_avail - reserved)
    if mutant == "swap_8396_8839_order":
        c_8839 = _min2(f8839_avail, limit_8396)
        limit_8839, limit_after_8839 = limit_8396, _max0(limit_8396 - c_8839)
        c_8396 = _min2(f8396_avail, limit_after_8839)
        limit_5695 = _max0(limit_after_8839 - c_8396)
    else:
        c_8396 = _min2(f8396_avail, limit_8396)
        limit_8839 = _max0(limit_8396 - c_8396)
        c_8839 = _min2(f8839_avail, limit_8839)
        limit_5695 = _max0(limit_8839 - c_8839)
    c_5695 = _min2(f5695_p1_avail, limit_5695)

    cf_applied = c_8396 + c_8839 + c_5695
    line13 = tax_avail if mutant == "omit_line13_reduction" else _max0(tax_avail - cf_applied)
    final_ctc = _min2(credit_after_po, line13)
    unused_ctc = credit_after_po - final_ctc
    final_actc = _min2(unused_ctc, tent_actc)

    fields = {
        "reservedNonrefundableTaxCents": reserved,
        "mortgageInterestCreditCents": c_8396,
        "adoptionTaxLimitCents": limit_8839,
        "adoptionNonrefundableCreditCents": c_8839,
        "form5695PartICreditCents": c_5695,
        "line13TaxLimitCents": line13,
        "childTaxCreditAndOdcCents": final_ctc,
        "additionalChildTaxCreditCents": final_actc,
    }
    true_reserved = _max0(credit_after_po - tent_actc)
    true_8396 = _min2(f8396_avail, _max0(tax_avail - true_reserved))
    law = And(
        c_8396 >= 0,
        c_8839 >= 0,
        c_5695 >= 0,
        c_8396 == true_8396,
        cf_applied <= _max0(tax_avail - true_reserved),
        final_ctc + cf_applied <= tax_avail,
        final_ctc + final_actc <= credit_after_po,
        Implies(tax_avail >= true_reserved, final_ctc + final_actc == credit_after_po),
    )
    return fields, law


_FORM_461_VECTORS = (
    # (sched_c, sched_f, sched_e_bus, sched_e_tot, cap, bus_cap, mtm, f4797, pre_nol, post_nol)
    (-40_000_000, 0, 0, 0, 0, 0, 0, 0, 0, 1_000_000),
    (-16_000_000, 0, 0, 0, 0, 0, 0, 0, 500_000, 0),
    (-15_650_000, 0, 0, 0, 0, 0, 0, 0, 0, 0),
    (-15_650_001, 0, 0, 0, 0, 0, 0, 0, 0, 0),
    (-35_000_000, 2_000_000, -1_000_000, -2_500_000, 5_000_000, 8_000_000, 1_000_000, 3_000_000, 0, 250_000),
    (-35_000_000, 0, 0, 1_000_000, -300_000, 2_000_000, 0, -500_000, 100_000, 200_000),
    (5_000_000, -20_000_000, 10_000_000, 10_000_000, 0, 0, 0, 0, 0, 0),
    (-65_000_050, 1_000_025, 0, 0, 0, 0, 0, 0, 0, 0),
)

_HAMILTON_VECTORS = (
    # (total_cents, weights, unit_cents)
    (1_000_000, (1, 1, 1), 1),
    (1_000_000, (1, 1, 1), 100),
    (10_000, (3, 1, 0), 100),
    (10_050, (3, 1, 2), 100),
    (0, (5, 3, 2), 1),
    (707_500, (10_000_000, 5_000_000, 2_500_000), 1),
    (707_500, (10_000_000, 5_000_000, 2_500_000), 100),
    (100, (1, 2, 3), 1),
)

_WORKSHEET_B_CASES = (
    # (year, status, mode, children, others, wages, tax_avail, m_paid, m_rate, adopt_cf, solar_cost)
    (2025, "single", "cents", 2, 0, 4_000_000, 400_000, 500_000, 20, 100_000, 500_000),
    (2025, "single", "wholeDollar", 2, 0, 4_000_000, 400_000, 500_000, 20, 100_000, 500_000),
    (2025, "mfj", "cents", 1, 1, 3_500_000, 250_000, 1_000_000, 20, 200_000, 0),
    (2025, "single", "cents", 2, 0, 4_000_000, 100_000, 0, 0, 300_000, 400_000),
    (2024, "hoh", "cents", 1, 0, 3_000_000, 200_000, 400_000, 20, 0, 0),
    (2025, "single", "cents", 0, 0, 4_000_000, 400_000, 0, 0, 0, 3_000_000),
    (2025, "single", "wholeDollar", 0, 0, 4_000_000, 400_000, 0, 0, 0, 3_000_000),
    (2025, "single", "cents", 1, 0, 3_000_000, 300_000, 0, 0, 0, 0),  # non-Worksheet-B branch
)


def _prove_form_461() -> None:
    xs = Ints("f461_c f461_f f461_eb f461_et f461_cap f461_bcap f461_mtm f461_4797 f461_pre f461_post")
    domain = [And(x >= -200_000_000, x <= 200_000_000) for x in xs[:8]] + [
        And(x >= 0, x <= 100_000_000) for x in xs[8:]
    ]
    for year in (2022, 2023, 2024, 2025, 2026):
        for status in ("single", "mfj", "hoh", "mfs", "qss"):
            for mode in ROUNDING_MODES:
                _, law = _form_461_model(xs, year, status, mode)
                prove(f"Form461 {year} {status} {mode}", [*domain, Not(law)])
    for mutant, year, status in (
        ("omit_business_cap_gain_cap", 2025, "single"),
        ("omit_one_line_test", 2025, "single"),
        ("wrong_mfj_one_line_cutoff", 2025, "mfj"),
        ("omit_nol_merge_add", 2025, "single"),
    ):
        _, broken = _form_461_model(xs, year, status, "cents", mutant=mutant)
        expect_counterexample(f"Form461 mutant {mutant}", [*domain, Not(broken)])
    k1 = income, loss, section179 = Ints("f461_k1_income f461_k1_loss f461_k1_179")
    net = k1_nonpassive_net(*k1, "cents")
    positive = [value > 0 for value in k1]
    prove("Form461 nonpassive K-1 section 179 lowers Schedule E income in full", [*positive, net + loss + section179 != income])
    expect_counterexample("Form461 K-1 net without section 179", [*positive, k1_nonpassive_net(*k1, "cents", ignore_section179=True) > net])


def _prove_qbi_hamilton() -> None:
    total = Int("qbi_h_total")
    domain = [And(total >= 0, total <= 100_000_000)]
    for unit_val in (1, 100):
        unit = IntVal(unit_val)
        for idx, weights in enumerate(((1, 1, 1), (3, 1, 0), (10_000_000, 5_000_000, 2_500_000), (1, 2, 3))):
            shares = _hamilton_z3(total, weights, unit)
            w_sum = sum(weights)
            eff = If(total % unit == 0, unit, IntVal(1))
            law = And(
                sum(shares) == total,
                *[And(s >= 0, s <= total, s % eff == 0) for s in shares],
                *[s == 0 for s, w in zip(shares, weights) if w == 0],
                *[
                    And(w_sum * s - total * w < eff * w_sum, w_sum * s - total * w > -eff * w_sum)
                    for s, w in zip(shares, weights)
                ],
            )
            prove(f"QbiHamilton unit={unit_val} weights#{idx}", [*domain, Not(law)])
    # Mutants
    for mutant, unit_val in (("drop_leftover", 1), ("ignore_unit_divisibility", 100)):
        unit = IntVal(unit_val)
        weights = (1, 1, 1)
        shares = _hamilton_z3(total, weights, unit, mutant=mutant)
        eff = If(total % unit == 0, unit, IntVal(1))
        law = And(sum(shares) == total, *[s % eff == 0 for s in shares])
        expect_counterexample(f"QbiHamilton mutant {mutant}", [*domain, Not(law)])


def _prove_worksheet_b() -> None:
    xs = Ints("wb_tax wb_ctc wb_actc wb_8396 wb_8839 wb_5695")
    domain = [And(x >= 0, x <= 100_000_000) for x in xs] + [xs[2] <= xs[1]]
    _, law = _worksheet_b_model(xs)
    prove("Schedule8812WorksheetB conservation & ACTC protection", [*domain, Not(law)])
    for mutant in ("omit_nonrefundable_reserve", "omit_line13_reduction", "swap_8396_8839_order"):
        _, broken = _worksheet_b_model(xs, mutant=mutant)
        expect_counterexample(f"Schedule8812WorksheetB mutant {mutant}", [*domain, Not(broken)])


def prove_business_loss_qbi_credit_calculators() -> None:
    _prove_form_461()
    _prove_qbi_hamilton()
    _prove_worksheet_b()
    print("  business_loss_qbi_credit_calculators: Form 461, QBI Hamilton, and Schedule 8812 Worksheet B proved")


def _worksheet_b_expected_case(row) -> dict[str, int]:
    year, status, mode, children, others, wages, tax_avail, m_paid, m_rate, adopt_cf, solar_cost = row
    ctc_each, odc_each, max_actc = DEP_8812_LAW[year]
    credit_after_po = children * ctc_each + others * odc_each
    earned_above = max(0, wages - 250_000)
    earned_lim = concrete_values({"v": _round_nonneg(IntVal(earned_above) * 15, 100, mode)})["v"]
    tent_actc = min(credit_after_po, children * max_actc, earned_lim) if children > 0 else 0
    f8396_avail = (
        concrete_values({"v": _round_nonneg(_line_nonneg(IntVal(m_paid), mode) * m_rate, 100, mode)})["v"]
        if m_paid > 0
        else 0
    )
    f8839_avail = concrete_values({"v": _line_nonneg(IntVal(adopt_cf), mode)})["v"]
    f5695_avail = (
        concrete_values({"v": _round_nonneg(_line_nonneg(IntVal(solar_cost), mode) * 30, 100, mode)})["v"]
        if solar_cost > 0 and year <= 2025
        else 0
    )
    has_wb = m_paid > 0 or adopt_cf > 0 or solar_cost > 0
    if not has_wb:
        ctc = min(credit_after_po, tax_avail)
        actc = min(credit_after_po - ctc, tent_actc)
        return {
            "mortgageInterestCreditCents": 0,
            "adoptionNonrefundableCreditCents": 0,
            "form5695PartICreditCents": 0,
            "childTaxCreditAndOdcCents": ctc,
            "additionalChildTaxCreditCents": actc,
        }
    fields, _ = _worksheet_b_model(
        [IntVal(v) for v in (tax_avail, credit_after_po, tent_actc, f8396_avail, f8839_avail, f5695_avail)]
    )
    res = concrete_values(fields)
    return {
        "mortgageInterestCreditCents": res["mortgageInterestCreditCents"],
        "adoptionNonrefundableCreditCents": res["adoptionNonrefundableCreditCents"],
        "form5695PartICreditCents": res["form5695PartICreditCents"],
        "childTaxCreditAndOdcCents": res["childTaxCreditAndOdcCents"],
        "additionalChildTaxCreditCents": res["additionalChildTaxCreditCents"],
    }


def replay_business_loss_qbi_credit_calculators() -> None:
    cases: list[dict] = []
    for year in (2023, 2024, 2025, 2026):
        for status in ("single", "mfj", "qss"):
            for mode in ROUNDING_MODES:
                for vec in _FORM_461_VECTORS:
                    fields, _ = _form_461_model([IntVal(v) for v in vec], year, status, mode)
                    cases.append({"kind": "form461", "year": year, "status": status, "mode": mode, "values": list(vec), "expected": concrete_values(fields)})
    for total, weights, unit in _HAMILTON_VECTORS:
        shares = _hamilton_z3(IntVal(total), weights, IntVal(unit))
        cases.append({"kind": "qbi_hamilton", "total": total, "weights": list(weights), "unit": unit, "expected": {"shares": [simplify(s).as_long() for s in shares]}})
    for row in _WORKSHEET_B_CASES:
        cases.append({"kind": "worksheet_b", "params": list(row), "expected": _worksheet_b_expected_case(row)})

    runner = Path(__file__).with_name("bun_sync_business_loss_qbi_credit.js")
    try:
        result = subprocess.run(["bun", str(runner)], input=json.dumps(cases), cwd=ROOT, capture_output=True, text=True, timeout=120)
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise CheckError(3, f"Form 461, QBI, and Worksheet B Bun replay failed: {exc}") from exc
    if result.returncode or result.stdout.strip() != str(len(cases)):
        raise CheckError(3, f"Form 461, QBI, and Worksheet B engine drift: {result.stderr or result.stdout}")
    print(f"  business_loss_qbi_credit_calculators replay: {len(cases)} engine cases")
