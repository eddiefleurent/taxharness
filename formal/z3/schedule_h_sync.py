"""Full Z3 model, proofs, and certified Bun-sync cases for src/tax/schedule-h.ts."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not, Or

from common import OASDI_BASES, ROUNDING_MODES, _line_nonneg, _max0, _min2, _round_nonneg, concrete_values, expect_counterexample, prove

SCHEDULE_H_FUTA_CAP = 700_000
SCHEDULE_H_FUTA_QTR = 100_000
SCHEDULE_H_THRESHOLDS = {2022: 240_000, 2023: 260_000, 2024: 270_000, 2025: 280_000, 2026: 300_000}


def schedule_h_full_model(
    threshold,
    wage_base,
    use_emps,
    agg_cash,
    agg_has_futa_wages, agg_futa_wages,
    in_futa_applies,
    in_has_max_q, in_max_q,
    e1_cash, e1_has_fw, e1_fw, e1_has_mq, e1_mq, e1_fa,
    e2_present, e2_cash, e2_has_fw, e2_fw, e2_has_mq, e2_mq, e2_fa,
    has_credit_bps, credit_bps,
    ss_med_wh, fed_wh,
    mode: str,
    mutant: str | None = None,
):
    e1_c = _line_nonneg(e1_cash, mode)
    e2_c = If(e2_present, _line_nonneg(e2_cash, mode), IntVal(0))
    emp_cash_sum = _line_nonneg(e1_cash + If(e2_present, e2_cash, IntVal(0)), mode)
    agg_c = _line_nonneg(agg_cash, mode)
    cash_wages = If(use_emps, emp_cash_sum, agg_c)

    e1_sub = e1_c >= threshold
    e2_sub = And(e2_present, e2_c >= threshold)
    ss_med_exempt = If(use_emps, Not(Or(e1_sub, e2_sub)), agg_c < threshold)

    emp_ss_raw = (
        _min2(If(e1_sub, e1_c, IntVal(0)) + If(e2_sub, e2_c, IntVal(0)), wage_base)
        if mutant == "household_ss_cap"
        else If(e1_sub, _min2(e1_c, wage_base), IntVal(0)) + If(e2_sub, _min2(e2_c, wage_base), IntVal(0))
    )
    emp_med_raw = If(e1_sub, e1_c, IntVal(0)) + If(e2_sub, e2_c, IntVal(0))
    ss_taxable = If(ss_med_exempt, IntVal(0), If(use_emps, emp_ss_raw, _min2(agg_c, wage_base)))
    med_taxable = If(ss_med_exempt, IntVal(0), If(use_emps, emp_med_raw, agg_c))
    ss_tax = If(ss_med_exempt, IntVal(0), _round_nonneg(ss_taxable * 124, 1000, mode))
    med_tax = If(ss_med_exempt, IntVal(0), _round_nonneg(med_taxable * 29, 1000, mode))

    # Employer-level FUTA applies & quarterly threshold
    emp_any_fa = Or(e1_fa == 1, And(e2_present, e2_fa == 1))
    emp_futa_applies_state = If(
        in_futa_applies != -1,
        in_futa_applies,
        If(And(use_emps, emp_any_fa), IntVal(1), IntVal(-1)),
    )

    e1_f = _line_nonneg(If(e1_has_fw, e1_fw, e1_cash), mode)
    e2_f = If(e2_present, _line_nonneg(If(e2_has_fw, e2_fw, e2_cash), mode), IntVal(0))
    emp_any_mq = Or(e1_has_mq, And(e2_present, e2_has_mq))
    e1_q_contrib = If(e1_has_mq, _min2(_line_nonneg(e1_mq, mode), e1_f), e1_f)
    e2_q_contrib = If(e2_present, If(e2_has_mq, _min2(_line_nonneg(e2_mq, mode), e2_f), e2_f), IntVal(0))
    e1_known_q = If(e1_has_mq, _min2(_line_nonneg(e1_mq, mode), e1_f), IntVal(0))
    e2_known_q = If(And(e2_present, e2_has_mq), _min2(_line_nonneg(e2_mq, mode), e2_f), IntVal(0))

    has_emp_max_q = If(use_emps, Or(in_has_max_q, emp_any_mq), in_has_max_q)
    emp_max_q = If(
        in_has_max_q,
        _line_nonneg(in_max_q, mode),
        e1_q_contrib + e2_q_contrib,
    )
    agg_f = _line_nonneg(If(agg_has_futa_wages, agg_futa_wages, agg_c), mode)
    emp_f_total = If(use_emps, e1_f + e2_f, agg_f)

    if mutant == "per_employee_futa_gate":
        qtr_gate = If(
            use_emps,
            Or(e1_q_contrib >= SCHEDULE_H_FUTA_QTR, e2_q_contrib >= SCHEDULE_H_FUTA_QTR),
            If(in_has_max_q, _line_nonneg(in_max_q, mode), agg_f) >= SCHEDULE_H_FUTA_QTR,
        )
    else:
        qtr_gate = If(has_emp_max_q, emp_max_q, emp_f_total) >= IntVal(SCHEDULE_H_FUTA_QTR)

    futa_applies = If(
        emp_futa_applies_state == 1,
        BoolVal(True),
        If(emp_futa_applies_state == 0, BoolVal(False), qtr_gate),
    )
    known_q = If(use_emps, e1_known_q + e2_known_q, IntVal(0))
    futa_assumed = And(
        futa_applies,
        emp_futa_applies_state == -1,
        Not(in_has_max_q),
        known_q < IntVal(SCHEDULE_H_FUTA_QTR),
        emp_f_total >= IntVal(SCHEDULE_H_FUTA_QTR),
        emp_f_total < IntVal(4 * SCHEDULE_H_FUTA_QTR),
    )

    cap = IntVal(SCHEDULE_H_FUTA_CAP)
    emp_futa_taxable = (e1_f + e2_f) if mutant == "drop_futa_cap" else (_min2(e1_f, cap) + _min2(e2_f, cap))
    agg_futa_taxable = agg_f if mutant == "drop_futa_cap" else _min2(agg_f, cap)
    futa_taxable = If(Not(futa_applies), IntVal(0), If(use_emps, emp_futa_taxable, agg_futa_taxable))
    futa_qtr_exempt = And(futa_taxable == 0, cash_wages > 0)

    raw_credit = If(has_credit_bps, credit_bps, IntVal(540))
    eff_credit = raw_credit if mutant == "drop_credit_cap" else _min2(raw_credit, IntVal(540))
    futa_net_bps = _max0(IntVal(600) - eff_credit)
    futa_tax = _round_nonneg(futa_taxable * futa_net_bps, 10_000, mode)
    wh = _line_nonneg(ss_med_wh, mode)
    fwh = _line_nonneg(fed_wh, mode)
    total_tax = ss_tax + med_tax + futa_tax + fwh

    fields = dict(
        thresholdCents=threshold,
        wageBaseCents=wage_base,
        cashWagesCents=cash_wages,
        socialSecurityMedicareExempt=ss_med_exempt,
        ssTaxableWagesCents=ss_taxable,
        medicareTaxableWagesCents=med_taxable,
        socialSecurityTaxCents=ss_tax,
        medicareTaxCents=med_tax,
        futaTaxableWagesCents=futa_taxable,
        futaQuarterlyExempt=futa_qtr_exempt,
        hasAssumedFlag=futa_assumed,
        futaTaxCents=futa_tax,
        futaNetRateBps=futa_net_bps,
        withheldCents=wh,
        federalIncomeTaxWithheldCents=fwh,
        totalTaxCents=total_tax,
        netTaxCents=total_tax,
    )

    law = And(
        ss_taxable >= 0,
        Implies(use_emps, ss_taxable <= IntVal(2) * wage_base),
        Implies(And(use_emps, e1_c >= wage_base, e2_present, e2_c >= wage_base), ss_taxable == IntVal(2) * wage_base),
        Implies(Not(use_emps), ss_taxable <= wage_base),
        Implies(And(use_emps, in_futa_applies == -1, Not(emp_any_fa), Not(in_has_max_q), e1_has_mq, e2_present, e2_has_mq, e1_q_contrib + e2_q_contrib >= SCHEDULE_H_FUTA_QTR), futa_applies),
        Implies(use_emps, futa_taxable <= IntVal(2) * cap),
        Implies(Not(use_emps), futa_taxable <= cap),
        futa_net_bps >= 60,
        futa_net_bps <= 600,
        total_tax == ss_tax + med_tax + futa_tax + fwh,
    )
    return fields, law


def prove_schedule_h_sync() -> None:
    iv = Ints("sh_ac sh_af sh_mq sh_e1c sh_e1f sh_e1q sh_e2c sh_e2f sh_e2q sh_cb sh_wh sh_fwh")
    fa_in, fa1, fa2 = Ints("sh_fai sh_fa1 sh_fa2")
    bv = [Bool(f"sh_b{k}") for k in range(9)]
    dom = [
        *[And(x >= 0, x <= 25_000_000) for x in iv[:9]],
        And(iv[9] >= 0, iv[9] <= 600),
        And(iv[10] >= 0, iv[10] <= 2_000_000),
        And(iv[11] >= 0, iv[11] <= 2_000_000),
        Or(fa_in == -1, fa_in == 0, fa_in == 1),
        Or(fa1 == -1, fa1 == 0, fa1 == 1),
        Or(fa2 == -1, fa2 == 0, fa2 == 1),
    ]
    for mode in ROUNDING_MODES:
        args = (
            IntVal(280_000), IntVal(OASDI_BASES[2025]),
            bv[0], iv[0], bv[1], iv[1], fa_in, bv[2], iv[2],
            iv[3], bv[3], iv[4], bv[4], iv[5], fa1,
            bv[5], iv[6], bv[6], iv[7], bv[7], iv[8], fa2,
            bv[8], iv[9], iv[10], iv[11], mode,
        )
        _, law = schedule_h_full_model(*args)
        prove(f"schedule-h full {mode}", [*dom, Not(law)])
        for mut in ("household_ss_cap", "per_employee_futa_gate", "drop_futa_cap", "drop_credit_cap"):
            _, bad = schedule_h_full_model(*args, mutant=mut)
            expect_counterexample(f"schedule-h full {mode} {mut}", [*dom, Not(bad)])


def schedule_h_sync_cases() -> list[dict]:
    base = [
        # Aggregate mode: empty employees array fallback, below/at/above SS threshold, year fallback (2027 -> 2026 = 300k), 2022..2026
        {"year": 2025, "cash": 0, "emps": []},
        {"year": 2025, "cash": 500_000, "emps": []},
        {"year": 2025, "cash": 1},
        {"year": 2025, "cash": 279_999},
        {"year": 2025, "cash": 280_000, "ssWh": 10_050, "fedWh": 20_050},
        {"year": 2026, "cash": 299_999},
        {"year": 2027, "cash": 300_000},
        {"year": 2022, "cash": 240_000},
        # Aggregate OASDI cap, FUTA wage cap (699_999, 700_000, 700_001), FUTA quarterly threshold (99_999, 100_000, 399_999, 400_000)
        {"year": 2025, "cash": 18_000_000},
        {"year": 2025, "cash": 99_999},
        {"year": 2025, "cash": 100_000},
        {"year": 2025, "cash": 399_999},
        {"year": 2025, "cash": 400_000},
        {"year": 2025, "cash": 700_001},
        {"year": 2025, "cash": 700_000, "futaWages": 699_999},
        {"year": 2025, "cash": 500_000, "futaWages": 80_000},
        # Aggregate explicit futaApplies (true/false), explicit maxQuarterlyFutaWagesCents (below/at threshold)
        {"year": 2025, "cash": 50_000, "futaApplies": True},
        {"year": 2025, "cash": 500_000, "futaApplies": False},
        {"year": 2025, "cash": 500_000, "maxQ": 99_999},
        {"year": 2025, "cash": 200_000, "maxQ": 100_000},
        # State unemployment credit rate bps: undefined (540), 539, 540, 541 (capped at 540), 0 (net 600), 600 (capped at 540 -> 60)
        {"year": 2025, "cash": 500_000, "creditBps": 539},
        {"year": 2025, "cash": 500_000, "creditBps": 541},
        {"year": 2025, "cash": 500_000, "creditBps": 0},
        {"year": 2025, "cash": 500_000, "creditBps": 600},
        # Multi-employee mode: both below threshold, one above/one below, both above OASDI cap
        {"year": 2025, "emps": [{"cash": 200_000}, {"cash": 279_999}]},
        {"year": 2025, "emps": [{"cash": 280_000}, {"cash": 100_000}]},
        {"year": 2025, "emps": [{"cash": 18_000_000}, {"cash": 18_000_000}]},
        # Multi-employee FUTA: employer-level aggregate quarterly sum (60k + 40k = 100k >= 100k; 59_999 + 40_000 < 100k)
        {"year": 2025, "emps": [{"cash": 150_000, "maxQ": 60_000}, {"cash": 150_000, "maxQ": 40_000}]},
        {"year": 2025, "emps": [{"cash": 150_000, "maxQ": 59_999}, {"cash": 150_000, "maxQ": 40_000}]},
        # Multi-employee FUTA: mixed maxQ (one known < 100k, one unknown -> triggers futaQuarterlyAssumed!), and known >= 100k (no assumed)
        {"year": 2025, "emps": [{"cash": 100_000, "maxQ": 50_000}, {"cash": 150_000}]},
        {"year": 2025, "emps": [{"cash": 100_000, "maxQ": 99_999}, {"cash": 150_000}]},
        {"year": 2025, "emps": [{"cash": 150_000, "maxQ": 100_000}, {"cash": 150_000}]},
        # Multi-employee exempt worker (futaWages: 0) capping maxQ contribution & explicit futaApplies on employee / employer
        {"year": 2025, "emps": [{"cash": 300_000, "futaWages": 0, "maxQ": 200_000}, {"cash": 80_000, "maxQ": 80_000}]},
        {"year": 2025, "emps": [{"cash": 50_000, "futaApplies": True}, {"cash": 20_000}]},
        {"year": 2025, "emps": [{"cash": 50_000, "futaApplies": False}, {"cash": 20_000}]},
        {"year": 2025, "futaApplies": False, "emps": [{"cash": 500_000, "futaApplies": True}]},
        {"year": 2025, "maxQ": 50_000, "emps": [{"cash": 500_000, "maxQ": 200_000}]},
        {"year": 2025, "emps": [{"cash": 800_000, "futaWages": 750_000}, {"cash": 400_000}]},
    ]
    return [{"mode": mode, **r} for mode in ROUNDING_MODES for r in base]


def _tri(val) -> int:
    return 1 if val is True else (0 if val is False else -1)


def schedule_h_sync_expected(case: dict) -> dict:
    year = case["year"]
    threshold = SCHEDULE_H_THRESHOLDS.get(year, SCHEDULE_H_THRESHOLDS[2026])
    wage_base = OASDI_BASES.get(year, OASDI_BASES[2026])
    emps = case.get("emps") or []
    use_emps = len(emps) > 0
    e1 = emps[0] if len(emps) >= 1 else {}
    e2 = emps[1] if len(emps) >= 2 else {}
    fields, _ = schedule_h_full_model(
        IntVal(threshold),
        IntVal(wage_base),
        BoolVal(use_emps),
        IntVal(case.get("cash", 0)),
        BoolVal("futaWages" in case), IntVal(case.get("futaWages", 0)),
        IntVal(_tri(case.get("futaApplies"))),
        BoolVal("maxQ" in case), IntVal(case.get("maxQ", 0)),
        IntVal(e1.get("cash", 0)), BoolVal("futaWages" in e1), IntVal(e1.get("futaWages", 0)),
        BoolVal("maxQ" in e1), IntVal(e1.get("maxQ", 0)), IntVal(_tri(e1.get("futaApplies"))),
        BoolVal(len(emps) >= 2), IntVal(e2.get("cash", 0)), BoolVal("futaWages" in e2), IntVal(e2.get("futaWages", 0)),
        BoolVal("maxQ" in e2), IntVal(e2.get("maxQ", 0)), IntVal(_tri(e2.get("futaApplies"))),
        BoolVal("creditBps" in case), IntVal(case.get("creditBps", 540)),
        IntVal(case.get("ssWh", 0)), IntVal(case.get("fedWh", 0)),
        case["mode"],
    )
    v = concrete_values(fields)
    for k in ("socialSecurityMedicareExempt", "futaQuarterlyExempt", "hasAssumedFlag"):
        v[k] = bool(v[k])
    return v
