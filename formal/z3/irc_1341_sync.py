"""Full Z3 model, proofs, and certified Bun-sync cases for src/tax/irc-1341.ts."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not, Or

from common import (
    O_PCT, ROUNDING_MODES, _line_nonneg, _max0, _min2, _round_nonneg,
    bracket_num_z3, concrete_values, expect_counterexample, prove, z3_round_half_up_nonneg,
)
from qdcg import ordinary_wd_z3

IRC_1341_THRESHOLD_CENTS = 300_000
SINGLE_2025_EDGES = [1_192_500, 4_847_500, 10_335_000, 19_730_000, 25_052_500, 62_635_000]
SINGLE_2022_EDGES = [1_027_500, 4_177_500, 8_907_500, 17_005_000, 21_595_000, 53_990_000]
SINGLE_2023_EDGES = [1_100_000, 4_472_500, 9_537_500, 18_210_000, 23_125_000, 57_812_500]
SINGLE_2024_EDGES = [1_160_000, 4_715_000, 10_052_500, 19_195_000, 24_372_500, 60_935_000]
SPECIAL_FIELD_KEYS = (
    "publicSafety402l", "clergyTax", "scheduleF", "statutoryExclusions",
    "form2106", "form3903", "legalFeeAdjustments", "section501c18d", "irc1341", "scheduleJ",
)


def _ordinary_tax_z3(ti, edges, mode: str):
    if mode == "cents":
        return z3_round_half_up_nonneg(bracket_num_z3(ti, IntVal(0), edges, O_PCT, False), 100)
    return ordinary_wd_z3(ti, edges)


def _schedule_bracket_tax_z3(ti, edges, mode: str):
    num = bracket_num_z3(ti, IntVal(0), edges, O_PCT, False)
    if mode == "cents":
        return z3_round_half_up_nonneg(num, 100)
    return ((num + 5000) / 10000) * 100


def evaluate_irc_1341_z3(
    has_input,
    repaid_raw,
    prior_red_raw,
    baseline_tax,
    ded_path_tax,
    has_desc,
    mode: str,
    mutant: str | None = None,
):
    repaid = _line_nonneg(repaid_raw, mode)
    prior_red = _line_nonneg(prior_red_raw, mode)
    active = And(has_input, Not(And(repaid == 0, prior_red == 0)))
    above = repaid >= IntVal(IRC_1341_THRESHOLD_CENTS) if mutant == "threshold_gte" else repaid > IntVal(IRC_1341_THRESHOLD_CENTS)
    savings = _max0(baseline_tax - ded_path_tax)
    choose_credit = (
        And(prior_red > savings, prior_red > 0)
        if mutant == "strict_credit_tie"
        else And(prior_red >= savings, prior_red > 0)
    )
    if mutant == "always_deduction":
        choose_credit = BoolVal(False)
    is_none = And(active, Not(above))
    is_credit = And(active, above, choose_credit)
    is_ded = And(active, above, Not(choose_credit))
    method_code = If(Not(active), IntVal(0), If(is_none, IntVal(1), If(is_credit, IntVal(2), IntVal(3))))
    return dict(
        present=active,
        methodCode=method_code,
        repaidAmountCents=If(active, repaid, IntVal(0)),
        priorYearTaxReductionCents=If(active, prior_red, IntVal(0)),
        deductionTaxSavingsCents=If(And(active, above), savings, IntVal(0)),
        scheduleALine16DeductionCents=If(is_ded, repaid, IntVal(0)),
        schedule3Line13zCreditCents=If(is_credit, prior_red, IntVal(0)),
        taxBenefitCents=If(is_credit, prior_red, If(is_ded, savings, IntVal(0))),
        defaultDesc=And(active, Not(has_desc)),
        warnBelow=is_none,
        warnCredit=is_credit,
        warnDed=is_ded,
    )


def irc_1341_full_model(
    has_repay,
    repaid_raw,
    prior_red_raw,
    has_desc,
    agi,
    base_ded,
    obbb_ded,
    qbi_ded,
    use_custom_base_tax,
    custom_base_tax,
    custom_ded_tax,
    has_sch_j,
    sj_elected,
    sj_b1_ti, sj_b1_tax,
    sj_b2_ti, sj_b2_tax,
    sj_b3_ti, sj_b3_tax,
    sj_cur_ti,
    sj_base_ord,
    sj_base_pref,
    special_flags,
    mode: str,
    mutant: str | None = None,
):
    repaid = _line_nonneg(repaid_raw, mode)
    base_ti = _max0(agi - base_ded - obbb_ded - qbi_ded)
    ded_ti = _max0(agi - (base_ded + repaid) - obbb_ded - qbi_ded)
    calc_base_tax = _ordinary_tax_z3(base_ti, SINGLE_2025_EDGES, mode)
    calc_ded_tax = _ordinary_tax_z3(ded_ti, SINGLE_2025_EDGES, mode)
    b_tax = If(use_custom_base_tax, custom_base_tax, calc_base_tax)
    d_tax = If(use_custom_base_tax, custom_ded_tax, If(repaid > IntVal(IRC_1341_THRESHOLD_CENTS), calc_ded_tax, calc_base_tax))

    ev = evaluate_irc_1341_z3(has_repay, repaid_raw, prior_red_raw, b_tax, d_tax, has_desc, mode, mutant=mutant)
    resolved_ded = If(ev["methodCode"] == 3, base_ded + repaid, base_ded)

    # Schedule J (ordinary-only 2025 single slice for applyScheduleJTax)
    sj_base_inc = sj_base_ord + sj_base_pref
    sj_l1 = _max0(sj_cur_ti)
    sj_l2a = _min2(_line_nonneg(sj_elected, mode), sj_l1)
    sj_active = And(has_sch_j, sj_l2a > 0)
    sj_one_third = _round_nonneg(sj_l2a, 3, mode)
    sj_l4 = _ordinary_tax_z3(sj_l1 - sj_l2a, SINGLE_2025_EDGES, mode)
    b1_comb = _line_nonneg(sj_b1_ti, mode) + sj_one_third
    b2_comb = _line_nonneg(sj_b2_ti, mode) + sj_one_third
    b3_comb = _line_nonneg(sj_b3_ti, mode) + sj_one_third
    b1_t = If(b1_comb <= 0, IntVal(0), _schedule_bracket_tax_z3(b1_comb, SINGLE_2022_EDGES, mode))
    b2_t = If(b2_comb <= 0, IntVal(0), _schedule_bracket_tax_z3(b2_comb, SINGLE_2023_EDGES, mode))
    b3_t = If(b3_comb <= 0, IntVal(0), _schedule_bracket_tax_z3(b3_comb, SINGLE_2024_EDGES, mode))
    sj_l23 = _max0(sj_l4 + b1_t + b2_t + b3_t - (_line_nonneg(sj_b1_tax, mode) + _line_nonneg(sj_b2_tax, mode) + _line_nonneg(sj_b3_tax, mode)))
    sj_applied = And(sj_active, sj_l23 < sj_base_inc)
    sj_out_inc = If(sj_applied, sj_l23, sj_base_inc)
    sj_out_pref = sj_base_pref if mutant == "uncapped_sj_pref" else _min2(sj_out_inc, sj_base_pref)
    sj_out_ord = sj_out_inc - sj_out_pref

    fields = dict(
        **ev,
        resolvedDeductionCents=resolved_ded,
        sjApplied=sj_applied,
        sjIncomeTaxCents=sj_out_inc,
        sjPreferentialTaxCents=sj_out_pref,
        sjOrdinaryTaxCents=sj_out_ord,
        sjWarnCount=IntVal(0),
        specialMask=sum(If(flag, IntVal(1 << idx), IntVal(0)) for idx, flag in enumerate(special_flags)),
    )

    law = And(
        Implies(Not(has_repay), And(ev["methodCode"] == 0, resolved_ded == base_ded)),
        Implies(And(has_repay, repaid <= IntVal(IRC_1341_THRESHOLD_CENTS)), And(ev["taxBenefitCents"] == 0, ev["scheduleALine16DeductionCents"] == 0, ev["schedule3Line13zCreditCents"] == 0)),
        Implies(ev["present"], Or(ev["scheduleALine16DeductionCents"] == 0, ev["schedule3Line13zCreditCents"] == 0)),
        Implies(And(has_repay, repaid > IntVal(IRC_1341_THRESHOLD_CENTS)), ev["taxBenefitCents"] >= ev["deductionTaxSavingsCents"]),
        Implies(And(has_repay, repaid > IntVal(IRC_1341_THRESHOLD_CENTS)), ev["taxBenefitCents"] >= ev["priorYearTaxReductionCents"]),
        Implies(And(has_repay, repaid > IntVal(IRC_1341_THRESHOLD_CENTS), ev["priorYearTaxReductionCents"] == ev["deductionTaxSavingsCents"], ev["priorYearTaxReductionCents"] > 0), ev["methodCode"] == 2),
        sj_out_pref <= sj_out_inc,
        sj_out_ord + sj_out_pref == sj_out_inc,
        Implies(sj_applied, sj_out_inc < sj_base_inc),
    )
    return fields, law


def prove_irc_1341_sync() -> None:
    rep, pred, btax, dtax, sj_ti, sj_el, sj_ord, sj_pref = Ints(
        "i34_rep i34_pred i34_btax i34_dtax i34_sjti i34_sjel i34_sjord i34_sjpref"
    )
    hr, hd, hsj = Bool("i34_hr"), Bool("i34_hd"), Bool("i34_hsj")
    flags = [BoolVal(False)] * len(SPECIAL_FIELD_KEYS)
    dom = [
        And(rep >= 0, rep <= 2_000_000),
        And(pred >= 0, pred <= 2_000_000),
        And(btax >= 0, btax <= 2_000_000),
        And(dtax >= 0, dtax <= 2_000_000),
        And(sj_ti >= 0, sj_ti <= 2_000_000),
        And(sj_el >= 0, sj_el <= 2_000_000),
        And(sj_ord >= 0, sj_ord <= 2_000_000),
        And(sj_pref >= 0, sj_pref <= 2_000_000),
    ]
    for mode in ROUNDING_MODES:
        args = (
            hr, rep, pred, hd,
            IntVal(5_000_000), IntVal(1_500_000), IntVal(0), IntVal(0),
            BoolVal(True), btax, dtax,
            hsj, sj_el, IntVal(0), IntVal(0), IntVal(0), IntVal(0), IntVal(0), IntVal(0),
            sj_ti, sj_ord, sj_pref, flags, mode,
        )
        _, law = irc_1341_full_model(*args)
        prove(f"irc-1341 full {mode}", [*dom, Not(law)])
        for mut in ("threshold_gte", "strict_credit_tie", "always_deduction", "uncapped_sj_pref"):
            _, bad = irc_1341_full_model(*args, mutant=mut)
            expect_counterexample(f"irc-1341 full {mode} {mut}", [*dom, Not(bad)])


def irc_1341_sync_cases() -> list[dict]:
    base = [
        # No repayment input
        {"hasRepay": False, "agi": 6_000_000, "baseDed": 1_500_000},
        # Both repaid and priorRed zero -> undefined
        {"repaid": 0, "priorRed": 0, "agi": 6_000_000, "baseDed": 1_500_000},
        # Below & at exact $3,000 threshold (0 & priorRed>0, 299999, 300000 exact, 300001)
        {"repaid": 0, "priorRed": 50_000, "agi": 6_000_000, "baseDed": 1_500_000},
        {"repaid": 299_999, "priorRed": 100_000, "agi": 6_000_000, "baseDed": 1_500_000},
        {"repaid": 300_000, "priorRed": 100_000, "agi": 6_000_000, "baseDed": 1_500_000},
        {"repaid": 300_001, "priorRed": 10_000, "agi": 6_000_000, "baseDed": 1_500_000, "desc": "Bonus clawback"},
        {"repaid": 300_001, "priorRed": 100_000, "agi": 6_000_000, "baseDed": 1_500_000, "desc": "   "},
        # Credit vs deduction selection (credit > savings, credit == savings > 0, credit == 0 & savings == 0, credit < savings, baseline < dedTax)
        {"repaid": 1_000_000, "priorRed": 250_000, "customBase": 500_000, "customDed": 300_000},
        {"repaid": 1_000_000, "priorRed": 200_000, "customBase": 500_000, "customDed": 300_000},
        {"repaid": 1_000_000, "priorRed": 0, "customBase": 300_000, "customDed": 300_000},
        {"repaid": 1_000_000, "priorRed": 199_999, "customBase": 500_000, "customDed": 300_000},
        {"repaid": 1_000_000, "priorRed": 1, "customBase": 200_000, "customDed": 300_000},
        # resolveDeductionsWithIrc1341: obbb + qbi deductions active, taxable clamped at 0, deduction selected updates ded!
        {"repaid": 1_000_000, "priorRed": 50_000, "agi": 8_000_000, "baseDed": 1_500_000, "obbb": 500_000, "qbi": 600_000},
        {"repaid": 1_000_000, "priorRed": 500_000, "agi": 8_000_000, "baseDed": 1_500_000, "obbb": 500_000, "qbi": 600_000},
        {"repaid": 1_000_000, "priorRed": 10_000, "agi": 1_000_000, "baseDed": 800_000, "obbb": 200_000, "qbi": 500_000},
        # applyScheduleJTax: undefined, applied lowering tax with pref < incomeTax and pref > incomeTax!
        {
            "hasRepay": False, "agi": 6_000_000, "baseDed": 1_500_000,
            "sjBaseOrd": 200_000, "sjBasePref": 100_000,
        },
        {
            "hasRepay": False, "agi": 6_000_000, "baseDed": 1_500_000,
            "sj": {"elected": 3_000_000, "b1Ti": 0, "b1Tax": 0, "b2Ti": 0, "b2Tax": 0, "b3Ti": 0, "b3Tax": 0},
            "sjCurTi": 6_000_000, "sjBaseOrd": 700_000, "sjBasePref": 150_000,
        },
        {
            "hasRepay": False, "agi": 6_000_000, "baseDed": 1_500_000,
            "sj": {"elected": 3_000_000, "b1Ti": 0, "b1Tax": 0, "b2Ti": 0, "b2Tax": 0, "b3Ti": 0, "b3Tax": 0},
            "sjCurTi": 6_000_000, "sjBaseOrd": 100_000, "sjBasePref": 800_000,
        },
        # specialCasesFederalFields: all-off, all-on, and toggling individual fields
        {"hasRepay": False, "agi": 5_000_000, "baseDed": 1_500_000, "special": [False] * 10},
        {"hasRepay": False, "agi": 5_000_000, "baseDed": 1_500_000, "special": [True] * 10},
    ]
    return [{"mode": mode, **r} for mode in ROUNDING_MODES for r in base]


def irc_1341_sync_expected(case: dict) -> dict:
    has_repay = case.get("hasRepay", True)
    desc = case.get("desc")
    has_desc = bool(desc and desc.strip())
    use_custom = "customBase" in case
    sj = case.get("sj")
    flags = [BoolVal(bool(x)) for x in (case.get("special") or [False] * 10)]
    fields, _ = irc_1341_full_model(
        BoolVal(has_repay),
        IntVal(case.get("repaid", 0)),
        IntVal(case.get("priorRed", 0)),
        BoolVal(has_desc),
        IntVal(case.get("agi", 0)),
        IntVal(case.get("baseDed", 0)),
        IntVal(case.get("obbb", 0)),
        IntVal(case.get("qbi", 0)),
        BoolVal(use_custom),
        IntVal(case.get("customBase", 0)),
        IntVal(case.get("customDed", 0)),
        BoolVal(sj is not None),
        IntVal((sj or {}).get("elected", 0)),
        IntVal((sj or {}).get("b1Ti", 0)), IntVal((sj or {}).get("b1Tax", 0)),
        IntVal((sj or {}).get("b2Ti", 0)), IntVal((sj or {}).get("b2Tax", 0)),
        IntVal((sj or {}).get("b3Ti", 0)), IntVal((sj or {}).get("b3Tax", 0)),
        IntVal(case.get("sjCurTi", 0)),
        IntVal(case.get("sjBaseOrd", 0)),
        IntVal(case.get("sjBasePref", 0)),
        flags,
        case["mode"],
    )
    v = concrete_values(fields)
    for k in ("present", "defaultDesc", "warnBelow", "warnCredit", "warnDed", "sjApplied"):
        v[k] = bool(v[k])
    return v
