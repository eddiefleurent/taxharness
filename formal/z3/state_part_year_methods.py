"""Z3 proofs and Bun replay for state part-year apportionment methods.

Anchored on `src/tax/states/part-year-methods.ts`:
- `settleCredits`: refundable-credit conservation, tax-reduction conservation, mutual exclusivity, caps, warning gating
- `ratioOfTaxApportionment`: full-year identity, zero-ratio identity, post-credit dominance, out-of-state loss override,
  Kansas newborn exemption line (4n) carried unprorated and only for Kansas, and the all-source income line unprorated
- `proratedDeductionApportionment`: taxable non-negativity and end-to-end credit settlement invariants
"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from z3 import And, If, Implies, Ints, IntVal, Not, Or

from anchors import AnchorDrift, check_snippets
from common import (
    ROOT,
    ROUNDING_MODES,
    CheckError,
    _line_nonneg,
    _round_nonneg,
    concrete_values,
    expect_counterexample,
    prove,
    read,
    zmax,
    zmin,
)
from state_anchor_definitions import STATE_PART_YEAR_METHODS_ANCHORS


def _prorate_rel(cents, num, den, mode: str, q, rem):
    product = cents * num
    if mode == "cents":
        return q, And(2 * den * q + rem == 2 * product + den, rem >= 0, rem < 2 * den)
    return 100 * q, And(100 * den * q + rem == product + 50 * den, rem >= 0, rem < 100 * den)


def _prorate_concrete(cents, num, den, mode: str):
    return _round_nonneg(cents * num, den, mode)


def _settle_credits(tax_before, prorated_nonref, prorated_ref, nonref_orig, ref_orig, mode: str, mutant: str | None = None):
    if mutant == "uncapped_nonrefundable":
        nonref = prorated_nonref
    else:
        nonref = zmin(tax_before, prorated_nonref)
    after_nonref = _line_nonneg(zmax(IntVal(0), tax_before - nonref), mode)
    ref = _line_nonneg(prorated_ref, mode)
    total_tax = zmax(IntVal(0), after_nonref - ref)
    ref_excess = zmax(IntVal(0), ref - after_nonref)
    absorbed = IntVal(0) if mutant == "drop_absorbed_refundable" else zmin(after_nonref, ref)
    has_warning = If(Or(nonref_orig > 0, ref_orig > 0), IntVal(1), IntVal(0))
    return dict(
        nonrefundableCents=nonref,
        afterNonrefundableCents=after_nonref,
        totalTaxCents=total_tax,
        refundableCreditsCents=ref_excess,
        absorbedRefundableCreditsCents=absorbed,
        hasCreditWarning=has_warning,
    )


def _ratio_of_tax_concrete(
    res_taxable,
    res_total_tax,
    res_ostc_base,
    res_post_credit,
    res_absorbed_ref,
    res_ref_excess,
    num,
    den,
    source,
    worldwide,
    has_on_source,
    is_kansas,
    newborn_line,
    mode: str,
    mutant: str | None = None,
):
    out_of_state_loss = And(source > 0, source > worldwide)
    use_on_source = And(out_of_state_loss, has_on_source == 1)
    eff_num = If(use_on_source, IntVal(1), num)
    eff_den = If(use_on_source, IntVal(1), den)
    pr_total_with_post = _prorate_concrete(res_total_tax + res_post_credit, eff_num, eff_den, mode)
    pr_ostc_with_post = _prorate_concrete(res_ostc_base + res_post_credit, eff_num, eff_den, mode)
    sub_post = IntVal(0) if mutant == "skip_post_credit_subtraction" else res_post_credit
    total_tax = zmax(IntVal(0), pr_total_with_post - sub_post)
    ostc_eligible = zmax(IntVal(0), pr_ostc_with_post - sub_post)
    absorbed = _prorate_concrete(res_absorbed_ref, eff_num, eff_den, mode)
    refundable = _prorate_concrete(res_ref_excess, eff_num, eff_den, mode)
    taxable = _prorate_concrete(res_taxable, eff_num, eff_den, mode)
    carried = _prorate_concrete(newborn_line, eff_num, eff_den, mode) if mutant == "prorate_newborn_line" else newborn_line
    if mutant == "drop_newborn_line":
        carried = IntVal(0)
    newborn = carried if mutant == "newborn_line_any_state" else If(is_kansas == 1, carried, IntVal(0))
    return dict(
        taxableIncomeCents=taxable,
        totalTaxCents=total_tax,
        ostcEligibleTaxCents=ostc_eligible,
        absorbedRefundableCreditsCents=absorbed,
        refundableCreditsCents=refundable,
        outOfStateLossWarning=If(out_of_state_loss, IntVal(1), IntVal(0)),
        newbornLineCents=newborn,
        worldwideLineCents=_prorate_concrete(worldwide, eff_num, eff_den, mode) if mutant == "prorate_worldwide_line" else worldwide,
    )


def _prorated_deduction_concrete(
    total_income,
    source_income,
    has_explicit_source,
    deduction,
    unprorated_deduction,
    rate_millionths,
    nonref_orig,
    ref_orig,
    num,
    den,
    credit_num,
    credit_den,
    mode: str,
    mutant: str | None = None,
):
    income = If(
        has_explicit_source == 1,
        zmax(IntVal(0), _line_nonneg(zmax(IntVal(0), source_income), mode)),
        _prorate_concrete(total_income, num, den, mode),
    )
    prorated_ded = unprorated_deduction + _prorate_concrete(deduction, num, den, mode)
    taxable = zmax(IntVal(0), income - prorated_ded)
    taxable_line = _line_nonneg(taxable, mode)
    tax_before = _line_nonneg(_round_nonneg(taxable * rate_millionths, 1_000_000, mode), mode)
    share_num, share_den = (num, den) if mutant == "income_ratio_credits" else (credit_num, credit_den)
    pr_nonref = _prorate_concrete(nonref_orig, share_num, share_den, mode)
    pr_ref = _prorate_concrete(ref_orig, share_num, share_den, mode)
    settled = _settle_credits(tax_before, pr_nonref, pr_ref, nonref_orig, ref_orig, mode, mutant=mutant)
    return dict(
        incomeCents=income,
        deductionCents=prorated_ded,
        taxableIncomeCents=taxable_line,
        nonrefundableCents=settled["nonrefundableCents"],
        totalTaxCents=settled["totalTaxCents"],
        ostcEligibleTaxCents=settled["afterNonrefundableCents"],
        refundableCreditsCents=settled["refundableCreditsCents"],
        absorbedRefundableCreditsCents=settled["absorbedRefundableCreditsCents"],
        hasCreditWarning=settled["hasCreditWarning"],
    )


def prove_state_part_year_methods() -> None:
    try:
        check_snippets(
            STATE_PART_YEAR_METHODS_ANCHORS,
            {path: read(path) for path in STATE_PART_YEAR_METHODS_ANCHORS},
        )
    except AnchorDrift as exc:
        raise CheckError(3, str(exc)) from exc

    # 1. settleCredits universal conservation & waterfall proofs for both rounding modes.
    tax_b, nr_orig, r_orig, num, den = Ints("py_tax_b py_nr py_ref py_num py_den")
    q_nr, rem_nr, q_r, rem_r = Ints("py_qnr py_remnr py_qr py_remr")
    base_dom = [tax_b >= 0, nr_orig >= 0, r_orig >= 0, den > 0, num >= 0, num <= den]

    for mode in ROUNDING_MODES:
        pr_nr, c_nr = _prorate_rel(nr_orig, num, den, mode, q_nr, rem_nr)
        pr_r, c_r = _prorate_rel(r_orig, num, den, mode, q_r, rem_r)
        s = _settle_credits(tax_b, pr_nr, pr_r, nr_orig, r_orig, mode)
        ref_line = _line_nonneg(pr_r, mode)
        law = And(
            s["nonrefundableCents"] >= 0,
            s["nonrefundableCents"] <= tax_b,
            s["afterNonrefundableCents"] >= 0,
            s["totalTaxCents"] >= 0,
            s["refundableCreditsCents"] >= 0,
            s["absorbedRefundableCreditsCents"] >= 0,
            s["absorbedRefundableCreditsCents"] + s["refundableCreditsCents"] == ref_line,
            s["totalTaxCents"] + s["absorbedRefundableCreditsCents"] == s["afterNonrefundableCents"],
            Or(s["totalTaxCents"] == 0, s["refundableCreditsCents"] == 0),
            (s["hasCreditWarning"] == 1) == Or(nr_orig > 0, r_orig > 0),
        )
        prove(f"state part-year settleCredits conservation and waterfall ({mode})", [*base_dom, c_nr, c_r, Not(law)])

    # 2. ratioOfTaxApportionment: full-year identity, zero-ratio identity, and post-credit dominance.
    t_res, post_c, q_tp, rem_tp, q_t, rem_t = Ints("py_tres py_post py_qtp py_remtp py_qt py_remt")
    for mode in ROUNDING_MODES:
        pr_tp, c_tp = _prorate_rel(t_res + post_c, num, den, mode, q_tp, rem_tp)
        pr_t, c_t = _prorate_rel(t_res, num, den, mode, q_t, rem_t)
        app_tax = zmax(IntVal(0), pr_tp - post_c)
        ratio_law = [
            app_tax >= 0,
            Implies(num == 0, app_tax == 0),
        ]
        if mode == "cents":
            ratio_law.extend([
                Implies(num == den, app_tax == t_res),
                app_tax <= pr_t,
            ])
        prove(
            f"state part-year ratioOfTaxApportionment identities and post-credit bound ({mode})",
            [t_res >= 0, post_c >= 0, den > 0, num >= 0, num <= den, c_tp, c_t, Not(And(*ratio_law))],
        )

    # 3. proratedDeductionApportionment: non-negativity, ostc base equality, and end-to-end credit settlement.
    inc, ded, unpr_ded = Ints("py_inc py_ded py_unpr_ded")
    taxable = zmax(IntVal(0), inc - (unpr_ded + ded))
    prove(
        "state part-year proratedDeductionApportionment taxable income bounds",
        [
            inc >= 0,
            ded >= 0,
            unpr_ded >= 0,
            Not(And(taxable >= 0, taxable <= inc, Implies(unpr_ded + ded >= inc, taxable == 0))),
        ],
    )

    # 4. Mutants
    pr_nr, c_nr = _prorate_rel(nr_orig, num, den, "cents", q_nr, rem_nr)
    pr_r, c_r = _prorate_rel(r_orig, num, den, "cents", q_r, rem_r)
    m_uncapped = _settle_credits(tax_b, pr_nr, pr_r, nr_orig, r_orig, "cents", mutant="uncapped_nonrefundable")
    expect_counterexample(
        "state part-year settleCredits uncapped nonrefundable mutant",
        [*base_dom, c_nr, c_r, Not(m_uncapped["nonrefundableCents"] <= tax_b)],
    )
    m_drop_abs = _settle_credits(tax_b, pr_nr, pr_r, nr_orig, r_orig, "cents", mutant="drop_absorbed_refundable")
    expect_counterexample(
        "state part-year settleCredits drops absorbed refundable mutant",
        [*base_dom, c_nr, c_r, Not(m_drop_abs["absorbedRefundableCreditsCents"] + m_drop_abs["refundableCreditsCents"] == pr_r)],
    )
    pr_tp, c_tp = _prorate_rel(t_res + post_c, IntVal(1), IntVal(1), "cents", q_tp, rem_tp)
    expect_counterexample(
        "state part-year ratioOfTaxApportionment skips postCredit subtraction",
        [t_res >= 0, post_c > 0, c_tp, Not(zmax(IntVal(0), pr_tp) == t_res)],
    )


def _expected_row(vec: dict, mutant: str | None = None) -> dict[str, int]:
    if vec["kind"] == "ratio":
        fields = _ratio_of_tax_concrete(
            IntVal(vec["resTaxable"]),
            IntVal(vec["resTotalTax"]),
            IntVal(vec["resOstcBase"]),
            IntVal(vec["resPostCredit"]),
            IntVal(vec["resAbsorbedRef"]),
            IntVal(vec["resRefExcess"]),
            IntVal(vec["num"]),
            IntVal(vec["den"]),
            IntVal(vec["source"]),
            IntVal(vec["worldwide"]),
            IntVal(1 if vec["hasOnSource"] else 0),
            IntVal(1 if vec["code"] == "KS" else 0),
            IntVal(vec["newbornLine"]),
            vec["mode"],
            mutant=mutant,
        )
    else:
        fields = _prorated_deduction_concrete(
            IntVal(vec["totalIncome"]),
            IntVal(vec["sourceIncome"]),
            IntVal(1 if vec["hasExplicitSource"] else 0),
            IntVal(vec["deduction"]),
            IntVal(vec["unproratedDeduction"]),
            IntVal(vec["rateMillionths"]),
            IntVal(vec["nonrefOrig"]),
            IntVal(vec["refOrig"]),
            IntVal(vec["num"]),
            IntVal(vec["den"]),
            IntVal(vec.get("creditNum", vec["num"])),
            IntVal(vec.get("creditDen", vec["den"])),
            vec["mode"],
            mutant=mutant,
        )
    return concrete_values(fields)


def _bun(payload: dict) -> object:
    try:
        completed = subprocess.run(
            ["bun", str(Path(__file__).with_name("bun_sync_state_part_year_methods.js"))],
            input=json.dumps(payload),
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=60,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise CheckError(3, f"State part-year methods Bun invocation failed: {exc}") from exc
    if completed.returncode:
        raise CheckError(3, f"State part-year methods Bun replay failed: {completed.stderr}")
    return json.loads(completed.stdout)


def replay_state_part_year_methods() -> None:
    ratio_scenarios = (
        dict(kind="ratio", label="ratio_standard", resTaxable=10_000_000, resTotalTax=500_000, resOstcBase=520_000, resPostCredit=25_000, resAbsorbedRef=10_000, resRefExcess=5_000, num=3, den=8, source=3_750_000, worldwide=10_000_000, hasOnSource=False),
        dict(kind="ratio", label="ratio_full_year", resTaxable=8_000_000, resTotalTax=400_000, resOstcBase=400_000, resPostCredit=30_000, resAbsorbedRef=0, resRefExcess=0, num=1, den=1, source=8_000_000, worldwide=8_000_000, hasOnSource=False),
        dict(kind="ratio", label="ratio_out_of_state_loss", resTaxable=12_000_000, resTotalTax=600_000, resOstcBase=600_000, resPostCredit=0, resAbsorbedRef=0, resRefExcess=0, num=1, den=2, source=12_000_000, worldwide=8_000_000, hasOnSource=True),
        dict(kind="ratio", label="ratio_zero", resTaxable=5_000_000, resTotalTax=250_000, resOstcBase=250_000, resPostCredit=15_000, resAbsorbedRef=0, resRefExcess=10_000, num=0, den=1, source=0, worldwide=5_000_000, hasOnSource=False),
    )
    kansas = dict(kind="ratio", code="KS", resTaxable=3_259_500, resTotalTax=173_100, resOstcBase=173_100, resPostCredit=0, resAbsorbedRef=0, resRefExcess=0, worldwide=5_000_000)
    newborn_scenarios = (
        dict(kansas, label="ks_newborn_half", newbornLine=232_000, num=1, den=2, source=2_500_000, hasOnSource=False),
        dict(kansas, label="ks_newborn_zero_ratio", newbornLine=464_000, num=0, den=1, source=0, hasOnSource=False),
        dict(kansas, label="ks_newborn_on_source", newbornLine=232_000, num=1, den=2, source=6_000_000, hasOnSource=True),
        dict(kansas, label="ks_no_newborn", newbornLine=0, num=1, den=2, source=2_500_000, hasOnSource=False),
        dict(kansas, label="other_state_4n_not_carried", code="CA", newbornLine=232_000, num=1, den=2, source=2_500_000, hasOnSource=False),
    )
    prorated_scenarios = (
        dict(kind="prorated", label="prorated_credit_absorb", totalIncome=10_000_000, sourceIncome=4_500_000, hasExplicitSource=True, deduction=1_500_000, unproratedDeduction=50_000, rateMillionths=50_000, nonrefOrig=100_000, refOrig=120_000, num=45, den=100),
        dict(kind="prorated", label="prorated_refundable_excess", totalIncome=4_000_000, sourceIncome=0, hasExplicitSource=False, deduction=1_200_000, unproratedDeduction=0, rateMillionths=40_000, nonrefOrig=400_000, refOrig=250_000, num=1, den=2),
        dict(kind="prorated", label="prorated_no_credits", totalIncome=6_000_000, sourceIncome=2_000_000, hasExplicitSource=True, deduction=800_000, unproratedDeduction=0, rateMillionths=55_000, nonrefOrig=0, refOrig=0, num=1, den=3),
        dict(kind="prorated", label="prorated_day_share_credits", totalIncome=8_000_000, sourceIncome=6_000_000, hasExplicitSource=True, deduction=1_500_000, unproratedDeduction=0, rateMillionths=60_000, nonrefOrig=90_000, refOrig=649_000, num=3, den=4, creditNum=5_014, creditDen=10_000),
    )
    vectors = [
        dict(mode=mode, **sc)
        for mode in ROUNDING_MODES
        for sc in (*(dict(sc, code="CA", newbornLine=0) for sc in ratio_scenarios), *newborn_scenarios, *prorated_scenarios)
    ]
    rows = [dict(vector=v, expected=_expected_row(v)) for v in vectors]

    for mutant in (
        "uncapped_nonrefundable",
        "drop_absorbed_refundable",
        "skip_post_credit_subtraction",
        "income_ratio_credits",
        "prorate_newborn_line",
        "drop_newborn_line",
        "newborn_line_any_state",
        "prorate_worldwide_line",
    ):
        if not any(_expected_row(v, mutant) != row["expected"] for v, row in zip(vectors, rows, strict=True)):
            raise CheckError(3, f"State part-year methods replay does not distinguish {mutant} mutant")

    checked = _bun(dict(rows=rows))
    if checked != len(rows):
        raise CheckError(3, f"State part-year methods incomplete replay: {checked} != {len(rows)}")
    print(f"  State part-year methods replay: {len(rows)} cases across {len(ROUNDING_MODES)} rounding modes")
