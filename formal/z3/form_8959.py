"""Z3 proofs and concrete evaluator for Form 8959 Additional Medicare Tax."""

from __future__ import annotations

from z3 import And, If, Implies, Ints, IntVal, Not

from common import ROUNDING_MODES, _line_nonneg, _max0, _round_nonneg, concrete_cents

FORM_8959_THRESHOLDS: dict[str, int] = {
    "mfj": 25_000_000,
    "single": 20_000_000,
    "hoh": 20_000_000,
    "mfs": 12_500_000,
}


def form_8959_model(
    medicare_wages,
    medicare_withheld,
    se_net_earnings,
    status: str,
    mode: str,
    *,
    rrta_compensation=None,
    split_threshold: bool = True,
    clamp_withholding: bool = True,
    enforce_mfs_threshold: bool = True,
):
    if rrta_compensation is None:
        rrta_compensation = IntVal(0)
    wages_l = _line_nonneg(medicare_wages, mode)
    rrta_l = _line_nonneg(rrta_compensation, mode)
    wh_l = _line_nonneg(medicare_withheld, mode)
    base_wh = _round_nonneg(wages_l * 145, 10_000, mode)
    raw_addl_wh = wh_l - base_wh
    addl_wh = If(wh_l > 0, _max0(raw_addl_wh) if clamp_withholding else raw_addl_wh, IntVal(0))

    thr_val = FORM_8959_THRESHOLDS["single"] if (status == "mfs" and not enforce_mfs_threshold) else FORM_8959_THRESHOLDS[status]
    thr = IntVal(thr_val)

    wage_excess = _max0(wages_l - thr)
    wage_tax = _round_nonneg(wage_excess * 9, 1_000, mode)
    rem_thr = _max0(thr - wages_l) if split_threshold else thr
    se_excess = _max0(se_net_earnings - rem_thr)
    se_tax = _round_nonneg(se_excess * 9, 1_000, mode)
    rrta_excess = _max0(rrta_l - thr)
    rrta_tax = _round_nonneg(rrta_excess * 9, 1_000, mode)
    total_tax = wage_tax + se_tax + rrta_tax
    return {
        "medicareWagesCents": wages_l,
        "rrtaCompensationCents": rrta_l,
        "wageTaxCents": wage_tax,
        "selfEmploymentTaxCents": se_tax,
        "rrtaTaxCents": rrta_tax,
        "additionalMedicareTaxCents": total_tax,
        "additionalMedicareWithheldCents": addl_wh,
        "remainingThresholdCents": rem_thr,
        "thresholdCents": thr,
    }


def form_8959_expected(case: dict) -> dict[str, int]:
    wages = sum(w.get("box5MedicareWagesCents", 0 if w.get("rrtaCompensationCents") else w["box1WagesCents"]) for w in case["w2s"])
    rrta = sum(w.get("rrtaCompensationCents", 0) for w in case["w2s"])
    withheld = sum(w.get("box6MedicareWithheldCents", 0) for w in case["w2s"])
    model = form_8959_model(
        IntVal(wages),
        IntVal(withheld),
        IntVal(case["seNetEarnings"]),
        case["status"],
        case["mode"],
        rrta_compensation=IntVal(rrta),
    )
    vals = concrete_cents(model)
    return {
        "medicareWagesCents": vals["medicareWagesCents"],
        "rrtaCompensationCents": vals["rrtaCompensationCents"],
        "wageTaxCents": vals["wageTaxCents"],
        "selfEmploymentTaxCents": vals["selfEmploymentTaxCents"],
        "rrtaTaxCents": vals["rrtaTaxCents"],
        "additionalMedicareTaxCents": vals["additionalMedicareTaxCents"],
        "additionalMedicareWithheldCents": vals["additionalMedicareWithheldCents"],
    }


def prove_form_8959(prove, expect_counterexample) -> None:
    w1, w2, wh1, wh2, se1, se2 = Ints("f8959W1 f8959W2 f8959Wh1 f8959Wh2 f8959Se1 f8959Se2")
    dom = [w1 >= 0, wh1 >= 0, se1 >= 0]

    for mode in ROUNDING_MODES:
        for status, thr in FORM_8959_THRESHOLDS.items():
            m1 = form_8959_model(w1, wh1, se1, status, mode)
            m_w = form_8959_model(w2, wh1, se1, status, mode)
            m_se = form_8959_model(w1, wh1, se2, status, mode)
            m_wh = form_8959_model(w1, wh2, se1, status, mode)
            prove(
                f"form-8959 {status} {mode} non-negativity, threshold splitting, and withholding bounds",
                [
                    *dom,
                    Not(And(
                        m1["wageTaxCents"] >= 0,
                        m1["selfEmploymentTaxCents"] >= 0,
                        m1["additionalMedicareTaxCents"] == m1["wageTaxCents"] + m1["selfEmploymentTaxCents"],
                        m1["additionalMedicareWithheldCents"] >= 0,
                        m1["additionalMedicareWithheldCents"] <= _line_nonneg(wh1, mode),
                        Implies(_line_nonneg(wh1, mode) == 0, m1["additionalMedicareWithheldCents"] == 0),
                        Implies(m1["medicareWagesCents"] <= thr, m1["wageTaxCents"] == 0),
                        Implies(m1["medicareWagesCents"] >= thr, m1["remainingThresholdCents"] == 0),
                        Implies(m1["medicareWagesCents"] >= thr,
                                m1["selfEmploymentTaxCents"] == _round_nonneg(se1 * 9, 1_000, mode)),
                        Implies(m1["medicareWagesCents"] < thr,
                                m1["selfEmploymentTaxCents"] == _round_nonneg(
                                    _max0(se1 - (thr - m1["medicareWagesCents"])) * 9, 1_000, mode)),
                        Implies(m1["medicareWagesCents"] + se1 <= thr, m1["additionalMedicareTaxCents"] == 0),
                    )),
                ],
            )
            prove(
                f"form-8959 {status} {mode} monotonicity in wages, SE earnings, and withholding",
                [
                    *dom,
                    w2 >= w1,
                    se2 >= se1,
                    wh2 >= wh1,
                    Not(And(
                        m1["wageTaxCents"] <= m_w["wageTaxCents"],
                        m1["selfEmploymentTaxCents"] <= m_w["selfEmploymentTaxCents"],
                        m1["additionalMedicareTaxCents"] <= m_w["additionalMedicareTaxCents"],
                        m1["selfEmploymentTaxCents"] <= m_se["selfEmploymentTaxCents"],
                        m1["additionalMedicareTaxCents"] <= m_se["additionalMedicareTaxCents"],
                        m1["additionalMedicareWithheldCents"] <= m_wh["additionalMedicareWithheldCents"],
                    )),
                ],
            )

    # The unsplit-threshold mutant must falsify the exact rounding-aware split law
    # proved above: SE tax applies only above the threshold remaining after wages.
    no_split = form_8959_model(w1, wh1, se1, "single", "cents", split_threshold=False)
    split_law = And(
        Implies(no_split["medicareWagesCents"] >= 20_000_000,
                no_split["selfEmploymentTaxCents"] == _round_nonneg(se1 * 9, 1_000, "cents")),
        Implies(no_split["medicareWagesCents"] < 20_000_000,
                no_split["selfEmploymentTaxCents"] == _round_nonneg(
                    _max0(se1 - (20_000_000 - no_split["medicareWagesCents"])) * 9, 1_000, "cents")),
    )
    expect_counterexample(
        "form-8959 unsplit SE threshold mutant falsifies the rounding-aware split law",
        [*dom, Not(split_law)],
    )
    unclamped_wh = form_8959_model(w1, wh1, se1, "single", "cents", clamp_withholding=False)
    expect_counterexample(
        "form-8959 unclamped excess withholding can turn negative",
        [*dom, Not(unclamped_wh["additionalMedicareWithheldCents"] >= 0)],
    )
    bad_mfs = form_8959_model(w1, wh1, se1, "mfs", "cents", enforce_mfs_threshold=False)
    good_mfs = form_8959_model(w1, wh1, se1, "mfs", "cents")
    expect_counterexample(
        "form-8959 using $200k threshold for MFS under-taxes above $125k",
        [*dom, w1 > 12_500_000, Not(bad_mfs["wageTaxCents"] == good_mfs["wageTaxCents"])],
    )
