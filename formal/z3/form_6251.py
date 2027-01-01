"""Z3 proofs and concrete evaluator for Forms 6251 (AMT) and 8801 (Prior Year Minimum Tax Credit)."""

from __future__ import annotations

from z3 import And as And, Implies as Implies, Int as Int, Ints as Ints, Not as Not, Or as Or
from common import ROUNDING_MODES as ROUNDING_MODES

from z3 import BoolVal, If, IntVal

from common import _line_nonneg, _max0, _min2, _round_nonneg, concrete_values
from form_1116 import form_1116_model

AMT_RATES = (26, 28)
LTCG_RATES = (0, 15, 20)

AMT_PARAMS: dict[tuple[int, str], tuple[int, int, int, int]] = {
    (2022, "mfj"): (11_810_000, 107_980_000, 20_610_000, 25),
    (2022, "single"): (7_590_000, 53_990_000, 20_610_000, 25),
    (2022, "hoh"): (7_590_000, 53_990_000, 20_610_000, 25),
    (2022, "mfs"): (5_905_000, 53_990_000, 10_305_000, 25),
    (2023, "mfj"): (12_650_000, 115_630_000, 22_070_000, 25),
    (2023, "single"): (8_130_000, 57_815_000, 22_070_000, 25),
    (2023, "hoh"): (8_130_000, 57_815_000, 22_070_000, 25),
    (2023, "mfs"): (6_325_000, 57_815_000, 11_035_000, 25),
    (2024, "mfj"): (13_330_000, 121_870_000, 23_260_000, 25),
    (2024, "single"): (8_570_000, 60_935_000, 23_260_000, 25),
    (2024, "hoh"): (8_570_000, 60_935_000, 23_260_000, 25),
    (2024, "mfs"): (6_665_000, 60_935_000, 11_630_000, 25),
    (2025, "mfj"): (13_700_000, 125_270_000, 23_910_000, 25),
    (2025, "single"): (8_810_000, 62_635_000, 23_910_000, 25),
    (2025, "hoh"): (8_810_000, 62_635_000, 23_910_000, 25),
    (2025, "mfs"): (6_850_000, 62_635_000, 11_955_000, 25),
    (2026, "mfj"): (14_020_000, 100_000_000, 24_450_000, 50),
    (2026, "single"): (9_010_000, 50_000_000, 24_450_000, 50),
    (2026, "hoh"): (9_010_000, 50_000_000, 24_450_000, 50),
    (2026, "mfs"): (7_010_000, 50_000_000, 12_225_000, 50),
}

KIDDIE_AMT_ADDON: dict[int, int] = {
    2022: 820_000,
    2023: 880_000,
    2024: 925_000,
    2025: 955_000,
    2026: 975_000,
}

def _amt_schedule_tax_z3(excess, rate28_threshold, mode: str):
    r_low, r_high = AMT_RATES
    low_slice = _min2(excess, rate28_threshold)
    high_slice = _max0(excess - rate28_threshold)
    num = low_slice * r_low + high_slice * r_high
    return _round_nonneg(num, 100, mode)


def _pref_bracket_tax_z3(amount, offset, l1, l2, mode: str):
    start = offset
    end = offset + amount
    s1_left = If(start > l1, start, l1)
    s1_right = If(end < l2, end, l2)
    s15 = _max0(s1_right - s1_left)
    s2_left = If(start > l2, start, l2)
    s20 = _max0(end - s2_left)
    if mode == "cents":
        return _round_nonneg(s15 * 15 + s20 * 20, 100, "cents")
    return _round_nonneg(s15 * 15, 100, "wholeDollar") + _round_nonneg(s20 * 20, 100, "wholeDollar")


def form_6251_model(
    iso,
    prior_mtc,
    ti_before_floor,
    ti,
    ncg,
    ded_addback,
    base_exemption,
    phaseout_threshold,
    rate28_threshold,
    phaseout_pct: int,
    ltcg_edges,
    applied_ftc,
    tax_after_ftc,
    ctc_odc,
    mode: str,
    exemption_floor: bool = True,
    amt_floor: bool = True,
    credit_cap: bool = True,
    senior=0,
    pab=0,
    include_pab: bool = True,
    married_separate: bool = False,
    care_credit=0,
    education_credit=0,
    savers_credit=0,
    adoption_credit=0,
    excess_aptc=0,
    include_care_in_net_reg: bool = True,
    amt_f1116_passive: dict | None = None,
    amt_deduction=0,
    reuse_regular_f1116_for_amt: bool = False,
    kiddie_cap=None,
):
    iso_l = _line_nonneg(iso, mode)
    pab_l = _line_nonneg(pab, mode)
    mtc_avail = _line_nonneg(prior_mtc, mode)
    raw_amti = ti_before_floor + ded_addback + senior + iso_l + (pab_l if include_pab else IntVal(0))
    mfs_start = phaseout_threshold + base_exemption * (100 // phaseout_pct)
    mfs_adjustment = (
        _min2(base_exemption, _round_nonneg(_max0(raw_amti - mfs_start) * phaseout_pct, 100, mode))
        if married_separate
        else IntVal(0)
    )
    amti = raw_amti + mfs_adjustment
    excess_phaseout = _max0(amti - phaseout_threshold)
    reduction = _round_nonneg(excess_phaseout * phaseout_pct, 100, mode)
    raw_exemption = base_exemption - reduction
    regular_exemption = _max0(raw_exemption) if exemption_floor else raw_exemption
    exemption = _min2(regular_exemption, kiddie_cap) if kiddie_cap is not None else regular_exemption
    amt_excess = _max0(amti - exemption)
    raw_amt_tax = _amt_schedule_tax_z3(amt_excess, rate28_threshold, mode)
    pref = _min2(amt_excess, _max0(ncg))
    ord_amt = amt_excess - pref
    reg_ord = _max0(ti - ncg)
    ord_part = _amt_schedule_tax_z3(ord_amt, rate28_threshold, mode)
    pref_part = _pref_bracket_tax_z3(pref, reg_ord, ltcg_edges[0], ltcg_edges[1], mode)
    tmt_before_ftc = If(pref > 0, _min2(raw_amt_tax, ord_part + pref_part), raw_amt_tax)
    amt_f1116_constraints = BoolVal(True)
    if amt_f1116_passive is not None and not reuse_regular_f1116_for_amt:
        raw_qdcg = amt_f1116_passive.get("qdcg")
        amt_qdcg = None
        if raw_qdcg is not None:
            amt_qdcg = {
                "foreignQdcg": raw_qdcg["foreignQdcg"],
                "worldwideNcg": raw_qdcg["worldwideNcg"],
                "l1": ltcg_edges[0],
                "l2": ltcg_edges[1],
                "topRate": 28,
                "mustAdjust": And(pref > 0, ord_part + pref_part < raw_amt_tax),
                "stackingBase": amt_excess,
                "rateBase": reg_ord,
                "adjustLine18": ord_amt > 0,
            }
            if "exception" in raw_qdcg:
                # Line 17: AMT taxable excess left after preferential income.
                amt_qdcg["exception"] = And(raw_qdcg["exception"], ord_amt <= rate28_threshold)
        amt_f1116 = form_1116_model(
            amt_f1116_passive["paid"],
            amt_f1116_passive["foreignPassive"],
            amti,
            tmt_before_ftc,
            mode,
            prior_carryforward=amt_f1116_passive.get("priorCarryforward", 0),
            worldwide_gross=_max0(amt_f1116_passive["worldwideGross"] + iso_l + pab_l),
            deduction=amt_deduction,
            home_mortgage_interest=amt_f1116_passive.get("homeMortgageInterest", 0),
            qdcg=amt_qdcg,
            alloc_ratio_vars=amt_f1116_passive.get("allocRatioVars"),
            ratio_vars=amt_f1116_passive.get("limRatioVars"),
        )
        amt_f1116_constraints = amt_f1116["ratioConstraints"]
        amt_ftc = amt_f1116["allowedCreditCents"]
    else:
        amt_ftc = _min2(tmt_before_ftc, _max0(applied_ftc))
    tmt = _max0(tmt_before_ftc - amt_ftc)
    raw_amt = tmt - tax_after_ftc
    amt = _max0(raw_amt) if amt_floor else raw_amt
    care_used = care_credit if include_care_in_net_reg else IntVal(0)
    other_nonref = care_used + education_credit + savers_credit + ctc_odc + adoption_credit
    net_reg_signed = tax_after_ftc + excess_aptc - other_nonref
    net_reg = _max0(net_reg_signed)
    credit_limit = _max0(net_reg_signed - tmt)
    mtc_used = _min2(mtc_avail, credit_limit) if credit_cap else mtc_avail
    mtc_out = mtc_avail - mtc_used
    return {
        "amtF1116Constraints": amt_f1116_constraints,
        "netCapitalGainCents": ncg,
        "isoBargainElementCents": iso_l,
        "privateActivityBondInterestCents": pab_l,
        "deductionAddBackCents": ded_addback,
        "seniorDeductionAddBackCents": senior,
        "rawAmti": raw_amti,
        "mfsStart": mfs_start,
        "amtiCents": amti,
        "mfsHighIncomeAdjustmentCents": mfs_adjustment,
        "baseExemptionCents": base_exemption,
        "exemptionReductionCents": reduction,
        "exemptionCents": exemption,
        "amtTaxableExcessCents": amt_excess,
        "tentativeMinimumTaxBeforeFtcCents": tmt_before_ftc,
        "amtForeignTaxCreditCents": amt_ftc,
        "tentativeMinimumTaxCents": tmt,
        "amtCents": amt,
        "priorYearAmtCreditAvailableCents": mtc_avail,
        "priorYearAmtCreditUsedCents": mtc_used,
        "amtCreditCarryforwardOutCents": mtc_out,
        "form8801NetRegularTaxCents": net_reg,
        "rawAmtTax": raw_amt_tax,
        "netReg": net_reg,
        "creditLimit": credit_limit,
    }


FORM_6251_OUTPUT_KEYS = (
    "netCapitalGainCents",
    "isoBargainElementCents",
    "privateActivityBondInterestCents",
    "deductionAddBackCents",
    "seniorDeductionAddBackCents",
    "amtiCents",
    "mfsHighIncomeAdjustmentCents",
    "baseExemptionCents",
    "exemptionReductionCents",
    "exemptionCents",
    "amtTaxableExcessCents",
    "tentativeMinimumTaxBeforeFtcCents",
    "amtForeignTaxCreditCents",
    "tentativeMinimumTaxCents",
    "amtCents",
    "priorYearAmtCreditAvailableCents",
    "priorYearAmtCreditUsedCents",
    "amtCreditCarryforwardOutCents",
    "form8801NetRegularTaxCents",
)


def form_6251_expected(case: dict, ltcg_edges: list[int]) -> dict | None:
    mode = case["mode"]
    base_ex, phase_thr, r28_thr, pct = AMT_PARAMS[(case["year"], case["status"])]
    ded_addback = (
        case["deduction"]
        if case["deductionUsed"] == "standard"
        else case["saltCapped"] - case.get("section68Reduction", 0)
    )
    amt_ded = 0 if case["deductionUsed"] == "standard" else max(0, case["deduction"] - ded_addback)
    raw_amt_f1116 = case.get("amtForm1116Passive")
    raw_amt_qdcg = raw_amt_f1116.get("qdcg") if raw_amt_f1116 is not None else None
    amt_f1116_arg = (
        {
            "paid": IntVal(raw_amt_f1116["foreignTaxPaidCents"]),
            "priorCarryforward": IntVal(raw_amt_f1116.get("priorCarryforwardCents", 0)),
            "foreignPassive": IntVal(raw_amt_f1116["foreignPassiveIncomeCents"]),
            "worldwideGross": IntVal(raw_amt_f1116["worldwideGrossIncomeCents"]),
            **({"qdcg": {
                "foreignQdcg": IntVal(raw_amt_qdcg["foreignQdcgCents"]),
                "worldwideNcg": IntVal(raw_amt_qdcg["worldwideNetCapitalGainCents"]),
            }} if raw_amt_qdcg is not None else {}),
        }
        if raw_amt_f1116 is not None
        else None
    )
    qsbs = _line_nonneg(IntVal(case.get("qsbs", 0)), mode)
    qsbs_cents = concrete_values({"v": qsbs})["v"]
    kiddie_applies = bool(case.get("kiddieTaxApplies", False))
    kiddie_cap_expr = None
    kiddie_cap_cents = None
    if kiddie_applies:
        earned = _line_nonneg(_max0(IntVal(case.get("childEarnedIncomeCents", 0))), mode)
        kiddie_cap_expr = earned + IntVal(KIDDIE_AMT_ADDON[case["year"]])
        kiddie_cap_cents = concrete_values({"v": kiddie_cap_expr})["v"]
    res = form_6251_model(
        IntVal(case["iso"]),
        IntVal(case["priorMtc"]),
        IntVal(case["tiBeforeFloor"]) + qsbs,
        IntVal(case["ti"]),
        IntVal(case["ncg"]),
        IntVal(ded_addback),
        IntVal(base_ex),
        IntVal(phase_thr),
        IntVal(r28_thr),
        pct,
        (IntVal(ltcg_edges[0]), IntVal(ltcg_edges[1])),
        IntVal(case["ftc"]),
        IntVal(case["taxAfterFtc"]),
        IntVal(case["ctcOdc"]),
        mode,
        senior=IntVal(case.get("senior", 0)),
        pab=IntVal(case.get("pab", 0) + sum(v for v in case.get("pabInts", []) if v is not None) + sum(case.get("pabDivs", []))),
        married_separate=case["status"] == "mfs",
        care_credit=IntVal(case.get("careCredit", 0)),
        education_credit=IntVal(case.get("eduCredit", 0)),
        savers_credit=IntVal(case.get("saversCredit", 0)),
        adoption_credit=IntVal(case.get("adoptionCredit", 0)),
        excess_aptc=IntVal(case.get("excessAptc", 0)),
        amt_f1116_passive=amt_f1116_arg,
        amt_deduction=IntVal(amt_ded),
        kiddie_cap=kiddie_cap_expr,
    )
    vals = concrete_values({
        "rawAmti": res["rawAmti"],
        **{k: res[k] for k in FORM_6251_OUTPUT_KEYS},
    })
    gate_ex = min(base_ex, kiddie_cap_cents) if kiddie_cap_cents is not None else base_ex
    if (
        vals["rawAmti"] <= gate_ex
        and vals["isoBargainElementCents"] == 0
        and vals["privateActivityBondInterestCents"] == 0
        and qsbs_cents == 0
        and vals["priorYearAmtCreditAvailableCents"] == 0
    ):
        return None
    del vals["rawAmti"]
    if raw_amt_f1116 is not None:
        vals["amtForm1116Baskets"] = {
            "passiveAllowedCreditCents": vals["amtForeignTaxCreditCents"],
            "generalAllowedCreditCents": 0,
            "foreignBranchAllowedCreditCents": 0,
            "section951aAllowedCreditCents": 0,
            "tentativeMinimumTaxCapCents": max(0, vals["tentativeMinimumTaxBeforeFtcCents"]),
            "tentativeMinimumTaxCapAppliedCents": 0,
        }
    return {**vals, "qsbsAmtPreferenceCents": qsbs_cents} if qsbs_cents > 0 else vals


def prove_form_6251(*args, **kwargs):
    from form_6251_proofs import prove_form_6251 as _prove

    return _prove(*args, **kwargs)
