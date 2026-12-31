"""Z3 proofs and concrete evaluator for Form 2210 underpayment safe harbor and installments."""

from __future__ import annotations

from z3 import Implies as Implies, Int as Int, Ints as Ints, Not as Not
from common import ROUNDING_MODES as ROUNDING_MODES

from fractions import Fraction

from z3 import And, BoolVal, If, IntVal, Or, simplify

from common import _line_nonneg, _line_signed, _max0, _min2, _round_nonneg, concrete_values

FORM_2210_DE_MINIMIS_CENTS = 100_000

def form_2210_model(
    total_tax,
    actc,
    excess_ss,
    prior_tax,
    prior_agi,
    agi_threshold,
    withheld,
    estimated,
    mode: str,
    strict_agi: bool = True,
    strict_deminimis: bool = True,
    use_min_required: bool = True,
    *,
    other_refundable=0,
    prior_is_joint: bool = False,
    current_is_joint: bool = False,
    alloc_ratio_num=1,
    alloc_ratio_den=1,
    spouse_prior_tax=0,
    apply_box_e_allocation: bool = True,
    apply_box_e_spouse_sum: bool = True,
    require_prior_less_for_box_e: bool = True,
):
    cur_tax = _max0(total_tax - actc - other_refundable)
    raw_p_tax = _line_nonneg(prior_tax, mode)
    joint_separate_change = prior_is_joint != current_is_joint
    if prior_is_joint and not current_is_joint and apply_box_e_allocation:
        p_tax = _round_nonneg(raw_p_tax * alloc_ratio_num, alloc_ratio_den, mode)
    elif not prior_is_joint and current_is_joint and apply_box_e_spouse_sum:
        p_tax = raw_p_tax + _line_nonneg(spouse_prior_tax, mode)
    else:
        p_tax = raw_p_tax
    p_agi = _line_signed(IntVal(0) if prior_agi is None else prior_agi, mode)
    high_income = (p_agi > agi_threshold) if strict_agi else (p_agi >= agi_threshold)
    cur_thr = _round_nonneg(cur_tax * 9, 10, mode)
    prior_thr = If(high_income, _round_nonneg(p_tax * 11, 10, mode), p_tax)
    box_e = And(BoolVal(joint_separate_change), prior_thr < cur_thr) if require_prior_less_for_box_e else BoolVal(joint_separate_change)
    required = _min2(cur_thr, prior_thr) if use_min_required else If(cur_thr > prior_thr, cur_thr, prior_thr)
    tax_after_wh = _max0(cur_tax - withheld - excess_ss)
    de_minimis = (tax_after_wh < FORM_2210_DE_MINIMIS_CENTS) if strict_deminimis else (tax_after_wh <= FORM_2210_DE_MINIMIS_CENTS)
    total_paid = withheld + excess_ss + estimated
    meets_cur = total_paid >= cur_thr
    meets_prior = total_paid >= prior_thr
    safe = Or(de_minimis, meets_cur, meets_prior)
    shortfall = If(de_minimis, 0, _max0(required - total_paid))
    return {
        "currentYearTaxCents": cur_tax,
        "priorYearTaxCents": p_tax,
        "priorYearAgiCents": p_agi,
        "highIncomeAgiThresholdCents": agi_threshold,
        "priorYearSafeHarborPercent": If(high_income, IntVal(110), IntVal(100)),
        "highIncome": high_income,
        "currentYearThresholdCents": cur_thr,
        "priorYearThresholdCents": prior_thr,
        "requiredAnnualPaymentCents": required,
        "taxAfterWithholdingCents": tax_after_wh,
        "totalPaidCents": total_paid,
        "deMinimisExempt": de_minimis,
        "meetsCurrentYearSafeHarbor": meets_cur,
        "meetsPriorYearSafeHarbor": meets_prior,
        "safeHarborMet": safe,
        "shortfallCents": shortfall,
        "boxETriggered": box_e,
    }


def form_2210_installments_model(
    required_annual,
    annualized_q,
    est_q,
    wh_q,
    total_wh,
    excess_ss,
    mode: str,
    *,
    use_ai: bool = True,
    use_detailed_wh: bool = True,
    apply_wh_residual: bool = True,
    credit_late_payment: bool = False,
):
    rounded_wh = [_line_nonneg(w, mode) for w in wh_q]
    wh_residual = (total_wh - sum(rounded_wh)) if apply_wh_residual else IntVal(0)
    withheld_all = total_wh + excess_ss
    withheld_shares = []
    for i in range(4):
        if use_detailed_wh:
            ess_share = _round_nonneg(excess_ss * (i + 1), 4, mode) - _round_nonneg(excess_ss * i, 4, mode)
            share = rounded_wh[i] + (wh_residual if i == 3 else 0) + ess_share
        else:
            share = _round_nonneg(withheld_all * (i + 1), 4, mode) - _round_nonneg(withheld_all * i, 4, mode)
        withheld_shares.append(share)

    prior_due = IntVal(0)
    paid_to_date = IntVal(0)
    installments = []
    for i in range(4):
        quarter = i + 1
        regular_cum = _round_nonneg(required_annual * quarter, 4, mode)
        ai_cum = _round_nonneg(_line_nonneg(annualized_q[i], mode) * 9 * quarter, 40, mode) if use_ai else regular_cum
        due = _max0(_min2(regular_cum, ai_cum) - prior_due)
        est_paid = _line_nonneg(est_q[i], mode)
        if credit_late_payment and i == 0:
            est_paid = est_paid + _line_nonneg(est_q[1], mode)
        paid = withheld_shares[i] + est_paid
        prior_due = prior_due + due
        paid_to_date = paid_to_date + paid
        underpayment = _max0(prior_due - paid_to_date)
        installments.append({
            "regularCum": regular_cum,
            "aiCum": ai_cum,
            "requiredCents": due,
            "requiredToDate": prior_due,
            "paidCents": paid,
            "paidToDate": paid_to_date,
            "underpaymentCents": underpayment,
        })
    return {"withheldShares": withheld_shares, "installments": installments}


FORM_2210_OUTPUT_KEYS = (
    "currentYearTaxCents",
    "priorYearTaxCents",
    "priorYearAgiCents",
    "highIncomeAgiThresholdCents",
    "priorYearSafeHarborPercent",
    "currentYearThresholdCents",
    "priorYearThresholdCents",
    "requiredAnnualPaymentCents",
    "taxAfterWithholdingCents",
    "totalPaidCents",
    "deMinimisExempt",
    "meetsCurrentYearSafeHarbor",
    "meetsPriorYearSafeHarbor",
    "safeHarborMet",
    "shortfallCents",
    "boxETriggered",
)


def form_2210_expected(case: dict) -> dict:
    mode = case["mode"]
    prior_status = case.get("priorStatus", case["status"])
    threshold = 7_500_000 if case["status"] == "mfs" else 15_000_000
    ratio = case.get("allocRatio")
    ratio_frac = Fraction(str(ratio)) if ratio is not None else Fraction(1, 1)
    base = form_2210_model(
        IntVal(case["totalTax"]),
        IntVal(case["actc"]),
        IntVal(case["excessSs"]),
        IntVal(case["priorTax"]),
        None if case.get("priorAgi") is None else IntVal(case["priorAgi"]),
        IntVal(threshold),
        IntVal(case["withheld"]),
        IntVal(case["estimated"]),
        mode,
        other_refundable=IntVal(case.get("otherRefundable", 0)),
        prior_is_joint=prior_status == "mfj",
        current_is_joint=case["status"] == "mfj",
        alloc_ratio_num=IntVal(ratio_frac.numerator),
        alloc_ratio_den=IntVal(ratio_frac.denominator),
        spouse_prior_tax=IntVal(case.get("spousePriorTax", 0)),
    )
    out = concrete_values({k: base[k] for k in FORM_2210_OUTPUT_KEYS})
    has_quarterly = (
        "quarterly" in case
        or (case["estimated"] == 0 and ("quarterlyWithholding" in case or "annualized" in case))
    )
    if has_quarterly:
        est_vals = list(case["quarterly"]) if "quarterly" in case else [0, 0, 0, 0]
        detailed_wh = case.get("quarterlyWithholding")
        use_detailed = (
            detailed_wh is not None
            and simplify(_line_nonneg(IntVal(sum(detailed_wh)), mode)).as_long() == case["withheld"]
        )
        wh_vals = list(detailed_wh) if use_detailed else [0, 0, 0, 0]
        use_ai = "annualized" in case
        ai_vals = list(case["annualized"]) if use_ai else [0, 0, 0, 0]
        inst = form_2210_installments_model(
            IntVal(out["requiredAnnualPaymentCents"]),
            [IntVal(v) for v in ai_vals],
            [IntVal(v) for v in est_vals],
            [IntVal(v) for v in wh_vals],
            IntVal(case["withheld"]),
            IntVal(case["excessSs"]),
            mode,
            use_ai=use_ai,
            use_detailed_wh=use_detailed,
        )
        installments = [
            concrete_values({k: q[k] for k in ("requiredCents", "paidCents", "underpaymentCents")})
            for q in inst["installments"]
        ]
        out["installments"] = installments
        out["safeHarborMet"] = out["deMinimisExempt"] or all(q["underpaymentCents"] == 0 for q in installments)
    return out


def form_2210_schedule_ai_model(
    period_agi,
    period_itemized,
    std_ded,
    qbi_q,
    sched1a_q,
    line14_tax,
    period_se,
    period_w2_ss,
    oasdi_cap,
    other_tax,
    credits,
    mode: str,
    *,
    is_mfs: bool = False,
    spouse_itemizes: bool = False,
    apply_mfs_zero_std: bool = True,
    cap_se_ss: bool = True,
    floor_line19: bool = True,
):
    factors = ((4, 1), (24, 10), (3, 2), (1, 1))
    prorations = ((1, 4), (5, 12), (2, 3), (1, 1))
    ss_rates = ((496, 1000), (2976, 10000), (186, 1000), (124, 1000))
    med_rates = ((116, 1000), (696, 10000), (435, 10000), (29, 1000))
    line7_val = IntVal(0) if (is_mfs and spouse_itemizes and apply_mfs_zero_std) else _line_nonneg(std_ded, mode)
    periods = []
    for i in range(4):
        f_num, f_den = factors[i]
        p_num, p_den = prorations[i]
        s_num, s_den = ss_rates[i]
        m_num, m_den = med_rates[i]
        l1 = _line_nonneg(period_agi[i], mode)
        l3 = _round_nonneg(l1 * f_num, f_den, mode)
        l4 = _line_nonneg(period_itemized[i], mode)
        l6 = _round_nonneg(l4 * f_num, f_den, mode)
        l7 = line7_val
        l8 = If(l6 >= l7, l6, l7)
        l9 = _line_nonneg(qbi_q[i], mode) + _line_nonneg(sched1a_q[i], mode)
        l10 = l8 + l9
        l11 = l3 - l10
        l13 = _max0(l11)
        l14 = _line_nonneg(line14_tax[i], mode)
        l28 = _line_nonneg(period_se[i], mode)
        ann_se = _round_nonneg(l28 * f_num, f_den, mode)
        l29 = _round_nonneg(oasdi_cap * p_num, p_den, mode)
        l30 = _line_nonneg(period_w2_ss[i], mode)
        l31 = _max0(l29 - l30)
        ss_base = _min2(l28, l31) if cap_se_ss else l28
        has_se = ann_se >= 40_000
        l33 = If(has_se, _round_nonneg(ss_base * s_num, s_den, mode), IntVal(0))
        l35 = If(has_se, _round_nonneg(l28 * m_num, m_den, mode), IntVal(0))
        l36 = l33 + l35
        l15 = l36
        l16 = _line_nonneg(other_tax[i], mode)
        l17 = l14 + l15 + l16
        l18 = _line_nonneg(credits[i], mode)
        l19 = _max0(l17 - l18) if floor_line19 else (l17 - l18)
        periods.append({
            "line1": l1,
            "line3": l3,
            "line4": l4,
            "line6": l6,
            "line7": l7,
            "line8": l8,
            "line9": l9,
            "line10": l10,
            "line11": l11,
            "line12": 0,
            "line13": l13,
            "line14": l14,
            "line15": l15,
            "line16": l16,
            "line17": l17,
            "line18": l18,
            "line19": l19,
            "line28": l28,
            "line29": l29,
            "line30": l30,
            "line31": l31,
            "line33": l33,
            "line35": l35,
            "line36": l36,
        })
    return periods


def prove_form_2210(*args, **kwargs):
    from form_2210_proofs import prove_form_2210 as _prove

    return _prove(*args, **kwargs)
