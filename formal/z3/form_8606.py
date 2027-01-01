"""Z3 proofs and concrete evaluators for Forms 8606 and 5329 retirement distributions."""

from __future__ import annotations

from z3 import And, BoolVal, If, Implies, Ints, IntVal, Not

from common import ROUNDING_MODES, _line_nonneg, _min2, _round_nonneg, concrete_values
from form_8606_roth import prove_roth_part_iii_gate

def form_8606_model(
    nd_basis,
    prior_basis,
    year_end,
    dist,
    conv,
    mode: str,
    *,
    reported_conv=0,
    ratio_vars=None,
    cap_dist_remaining: bool = True,
    cap_conv_amount: bool = True,
    cap_ratio_one: bool = True,
    use_year_end_den: bool = False,
):
    nd_l = _line_nonneg(nd_basis, mode)
    pb_l = _line_nonneg(prior_basis, mode)
    ye_l = _line_nonneg(year_end, mode)
    dist_l = _line_nonneg(dist, mode)
    explicit_conv = _line_nonneg(conv, mode)
    conv_l = If(explicit_conv > 0, explicit_conv, reported_conv)
    total_basis = nd_l + pb_l
    total_ira = ye_l + dist_l + conv_l
    den_raw = ye_l if use_year_end_den else total_ira
    active = And(den_raw > 0, total_basis > 0)
    den = If(den_raw > 0, den_raw, 1)
    r_num = _min2(total_basis, total_ira) if cap_ratio_one else total_basis
    if ratio_vars is not None:
        r_conv, r_dist, rem_c, rem_d, q_conv_d, q_dist_d = ratio_vars
        if mode == "cents":
            ratio_constraints = And(
                2 * den * r_conv + rem_c == 2 * conv_l * r_num + den,
                rem_c >= 0, rem_c < 2 * den,
                2 * den * r_dist + rem_d == 2 * dist_l * r_num + den,
                rem_d >= 0, rem_d < 2 * den,
            )
            r_conv_val, r_dist_val = r_conv, r_dist
        else:
            ratio_constraints = And(
                100 * den * q_conv_d + rem_c == conv_l * r_num + 50 * den,
                rem_c >= 0, rem_c < 100 * den,
                100 * den * q_dist_d + rem_d == dist_l * r_num + 50 * den,
                rem_d >= 0, rem_d < 100 * den,
            )
            r_conv_val, r_dist_val = 100 * q_conv_d, 100 * q_dist_d
    else:
        ratio_constraints = BoolVal(True)
        r_conv_val = _round_nonneg(conv_l * r_num, den, mode)
        r_dist_val = _round_nonneg(dist_l * r_num, den, mode)
    conv_cap = _min2(conv_l, total_basis) if cap_conv_amount else total_basis
    nt_conv = If(active, _min2(conv_cap, r_conv_val), 0)
    rem_basis = total_basis - nt_conv
    dist_cap = _min2(dist_l, rem_basis) if cap_dist_remaining else dist_l
    nt_dist = If(active, _min2(dist_cap, r_dist_val), 0)
    tax_conv = conv_l - nt_conv
    tax_dist = dist_l - nt_dist
    total_nt = nt_conv + nt_dist
    total_tax = tax_conv + tax_dist
    ending_basis = total_basis - total_nt
    return {
        "ratioConstraints": ratio_constraints,
        "nondeductibleBasisCents": nd_l,
        "priorBasisCents": pb_l,
        "totalBasisCents": total_basis,
        "yearEndTraditionalIraValueCents": ye_l,
        "traditionalIraDistributionsCents": dist_l,
        "rothConversionCents": conv_l,
        "totalIraValueCents": total_ira,
        "nontaxableConversionCents": nt_conv,
        "taxableConversionCents": tax_conv,
        "nontaxableDistributionCents": nt_dist,
        "taxableTraditionalIraDistributionsCents": tax_dist,
        "remainingBasisCarryforwardCents": ending_basis,
        "totalNt": total_nt,
        "totalTax": total_tax,
    }


FORM_8606_OUTPUT_KEYS = (
    "nondeductibleBasisCents",
    "priorBasisCents",
    "totalBasisCents",
    "yearEndTraditionalIraValueCents",
    "traditionalIraDistributionsCents",
    "rothConversionCents",
    "totalIraValueCents",
    "nontaxableConversionCents",
    "taxableConversionCents",
    "nontaxableDistributionCents",
    "taxableTraditionalIraDistributionsCents",
    "remainingBasisCarryforwardCents",
)


def form_8606_expected(case: dict) -> dict:
    res = form_8606_model(
        IntVal(case["ndBasis"]),
        IntVal(case["priorBasis"]),
        IntVal(case["yearEnd"]),
        IntVal(case["distributions"]),
        IntVal(case["rothConversion"]),
        case["mode"],
        reported_conv=IntVal(case["reported1099R"]),
    )
    return concrete_values({k: res[k] for k in FORM_8606_OUTPUT_KEYS})


def retirement_model(
    imported_early,
    imported_simple,
    imported_other,
    manual_ira,
    pension,
    nt_dist_r,
    mode: str,
    *,
    pen_vars=None,
    dedup_covered: bool = True,
):
    covered_gross = imported_early + imported_simple + imported_other
    reconciled = If(covered_gross > manual_ira, covered_gross, manual_ira)
    gross_ira = _line_nonneg(reconciled, mode)
    tax_ira = gross_ira - nt_dist_r
    capped_simple = _min2(imported_simple, gross_ira)
    total_early_gross = _min2(gross_ira, imported_early + imported_simple)
    den = If(gross_ira > 0, gross_ira, 1)
    if pen_vars is not None:
        s_q, s_rem, t_q, t_rem = pen_vars
        if mode == "cents":
            pen_eq = And(
                2 * den * s_q + s_rem == 2 * tax_ira * capped_simple + den,
                s_rem >= 0, s_rem < 2 * den,
                2 * den * t_q + t_rem == 2 * tax_ira * total_early_gross + den,
                t_rem >= 0, t_rem < 2 * den,
            )
            simple_taxable = If(gross_ira > 0, s_q, 0)
            total_early_taxable = If(gross_ira > 0, t_q, 0)
        else:
            pen_eq = And(
                100 * den * s_q + s_rem == tax_ira * capped_simple + 50 * den,
                s_rem >= 0, s_rem < 100 * den,
                100 * den * t_q + t_rem == tax_ira * total_early_gross + 50 * den,
                t_rem >= 0, t_rem < 100 * den,
            )
            simple_taxable = If(gross_ira > 0, 100 * s_q, 0)
            total_early_taxable = If(gross_ira > 0, 100 * t_q, 0)
    else:
        pen_eq = BoolVal(True)
        simple_taxable = If(gross_ira > 0, _round_nonneg(tax_ira * capped_simple, den, mode), 0)
        total_early_taxable = If(gross_ira > 0, _round_nonneg(tax_ira * total_early_gross, den, mode), 0)
    ten_pct_taxable = total_early_taxable - simple_taxable
    early_at_10 = ten_pct_taxable
    early_at_25 = simple_taxable
    penalized = early_at_10 + early_at_25
    penalty = _round_nonneg(early_at_10, 10, mode) + _round_nonneg(early_at_25, 4, mode)
    pens_l = _line_nonneg(pension, mode)
    double_add = IntVal(0) if dedup_covered else _line_nonneg(covered_gross, mode)
    total_taxable = tax_ira + pens_l + double_add
    return {
        "penEq": pen_eq,
        "grossIra": gross_ira,
        "taxIra": tax_ira,
        "simpleTaxable": simple_taxable,
        "tenPctTaxable": ten_pct_taxable,
        "penalized": penalized,
        "totalTaxable": total_taxable,
        "pensL": pens_l,
        "penalty": penalty,
    }


def retirement_expected(case: dict) -> dict:
    mode = case["mode"]
    early1 = case.get("early1", 0)
    simple_s = case.get("simpleS", 0)
    other7 = case.get("other7", 0)
    covered_gross = early1 + simple_s + other7
    f8606 = form_8606_model(
        IntVal(case.get("ndBasis", 0)),
        IntVal(case["basis"]),
        IntVal(case["yearEnd"]),
        IntVal(max(covered_gross, case["entered"])),
        IntVal(case.get("rothConversion", 0)),
        mode,
    )
    ret = retirement_model(
        IntVal(early1),
        IntVal(simple_s),
        IntVal(other7),
        IntVal(case["entered"]),
        IntVal(case["pension"]),
        f8606["nontaxableDistributionCents"],
        mode,
    )
    sp = case.get("spouse")
    includes_spouse = case.get("status", "single") == "mfj"
    if sp is not None and includes_spouse:
        sp_early1 = sp.get("early1", 0)
        sp_simple_s = sp.get("simpleS", 0)
        sp_other7 = sp.get("other7", 0)
        sp_covered = sp_early1 + sp_simple_s + sp_other7
        sp_f8606 = form_8606_model(
            IntVal(sp.get("ndBasis", 0)),
            IntVal(sp.get("basis", 0)),
            IntVal(sp.get("yearEnd", 0)),
            IntVal(max(sp_covered, sp.get("entered", 0))),
            IntVal(sp.get("rothConversion", 0)),
            mode,
        )
        sp_ret = retirement_model(
            IntVal(sp_early1),
            IntVal(sp_simple_s),
            IntVal(sp_other7),
            IntVal(sp.get("entered", 0)),
            IntVal(sp.get("pension", 0)),
            sp_f8606["nontaxableDistributionCents"],
            mode,
        )
        early_10 = _line_nonneg(ret["tenPctTaxable"] + sp_ret["tenPctTaxable"], mode)
        early_25 = _line_nonneg(ret["simpleTaxable"] + sp_ret["simpleTaxable"], mode)
        penalized = early_10 + early_25
        penalty = _round_nonneg(early_10, 10, mode) + _round_nonneg(early_25, 4, mode)
        taxable = (
            f8606["taxableConversionCents"]
            + ret["taxIra"]
            + sp_f8606["taxableConversionCents"]
            + sp_ret["taxIra"]
            + _line_nonneg(IntVal(case["pension"] + sp.get("pension", 0)), mode)
        )
        return concrete_values({
            "taxable": taxable,
            "penalized": penalized,
            "penalty": penalty,
            "spouseForm8606Taxable": sp_f8606["taxableConversionCents"] + sp_f8606["taxableTraditionalIraDistributionsCents"],
            "spouseForm8606Carryforward": sp_f8606["remainingBasisCarryforwardCents"],
        })
    return concrete_values({
        "taxable": f8606["taxableConversionCents"] + ret["totalTaxable"],
        "penalized": ret["penalized"],
        "penalty": ret["penalty"],
        "spouseForm8606Taxable": IntVal(0),
        "spouseForm8606Carryforward": IntVal(0),
    })


def prove_form_8606(prove, expect_counterexample) -> None:
    nd_basis, prior_basis, year_end, dist, conv = Ints("nd8606 pb8606 ye8606 dist8606 conv8606")
    ratio_vars = Ints("rconv8606 rdist8606 remc8606 remd8606 qcd8606 qdd8606")
    base_domain = And(nd_basis >= 0, prior_basis >= 0, year_end >= 0, dist >= 0, conv >= 0)

    for mode in ROUNDING_MODES:
        live = form_8606_model(nd_basis, prior_basis, year_end, dist, conv, mode, ratio_vars=ratio_vars)
        half_unit = 1 if mode == "cents" else 100
        prove(
            f"form-8606 {mode} basis conservation and bounds",
            [base_domain, live["ratioConstraints"], Not(And(
                live["nontaxableConversionCents"] >= 0,
                live["taxableConversionCents"] >= 0,
                live["nontaxableDistributionCents"] >= 0,
                live["taxableTraditionalIraDistributionsCents"] >= 0,
                live["remainingBasisCarryforwardCents"] >= 0,
                live["remainingBasisCarryforwardCents"] <= live["totalBasisCents"],
                Implies(live["totalBasisCents"] == 0, And(live["totalNt"] == 0, live["totalTax"] == live["rothConversionCents"] + live["traditionalIraDistributionsCents"])),
                Implies(live["totalIraValueCents"] == 0, And(live["totalNt"] == 0, live["remainingBasisCarryforwardCents"] == live["totalBasisCents"])),
            ))],
        )
        prove(
            f"form-8606 {mode} clean backdoor Roth",
            [base_domain, live["ratioConstraints"], Not(Implies(
                And(
                    live["yearEndTraditionalIraValueCents"] == 0,
                    live["traditionalIraDistributionsCents"] == 0,
                    live["rothConversionCents"] > 0,
                    live["totalBasisCents"] >= live["rothConversionCents"],
                ),
                And(
                    live["nontaxableConversionCents"] == live["rothConversionCents"],
                    live["taxableConversionCents"] == 0,
                ),
            ))],
        )
        prove(
            f"form-8606 {mode} exact rational pro-rata conversion bound",
            [base_domain, live["ratioConstraints"], Not(Implies(
                live["totalIraValueCents"] > 0,
                2 * live["totalIraValueCents"] * live["nontaxableConversionCents"]
                <= 2 * live["rothConversionCents"] * live["totalBasisCents"] + half_unit * live["totalIraValueCents"],
            ))],
        )
        prove(
            f"form-8606 {mode} exact rational pro-rata distribution bound",
            [base_domain, live["ratioConstraints"], Not(Implies(
                live["totalIraValueCents"] > 0,
                2 * live["totalIraValueCents"] * live["nontaxableDistributionCents"]
                <= 2 * live["traditionalIraDistributionsCents"] * live["totalBasisCents"] + half_unit * live["totalIraValueCents"],
            ))],
        )

    no_rem_cap = form_8606_model(nd_basis, prior_basis, year_end, dist, conv, "cents", ratio_vars=ratio_vars, cap_dist_remaining=False)
    expect_counterexample(
        "form-8606 without remaining-basis cap on distributions",
        [base_domain, no_rem_cap["ratioConstraints"], Not(no_rem_cap["remainingBasisCarryforwardCents"] >= 0)],
    )
    no_conv_cap = form_8606_model(
        nd_basis, prior_basis, year_end, dist, conv, "cents",
        ratio_vars=ratio_vars, cap_conv_amount=False, cap_ratio_one=False,
    )
    expect_counterexample(
        "form-8606 without ratio<=1 and conversion amount cap on nontaxable conversion",
        [base_domain, no_conv_cap["ratioConstraints"], Not(no_conv_cap["taxableConversionCents"] >= 0)],
    )
    year_end_den = form_8606_model(nd_basis, prior_basis, year_end, dist, conv, "cents", ratio_vars=ratio_vars, use_year_end_den=True)
    expect_counterexample(
        "form-8606 swapping total IRA value for year-end balance in pro-rata denominator",
        [
            base_domain, year_end_den["ratioConstraints"],
            Not(And(
                Implies(
                    And(
                        year_end_den["yearEndTraditionalIraValueCents"] == 0,
                        year_end_den["traditionalIraDistributionsCents"] == 0,
                        year_end_den["rothConversionCents"] > 0,
                        year_end_den["totalBasisCents"] >= year_end_den["rothConversionCents"],
                    ),
                    year_end_den["taxableConversionCents"] == 0,
                ),
                Implies(
                    year_end_den["totalIraValueCents"] > 0,
                    2 * year_end_den["totalIraValueCents"] * year_end_den["nontaxableConversionCents"]
                    <= 2 * year_end_den["rothConversionCents"] * year_end_den["totalBasisCents"] + year_end_den["totalIraValueCents"],
                ),
            )),
        ],
    )

    imported_early, imported_simple, imported_other, manual_ira, pension, nt_dist_r = Ints(
        "imp18606 impS8606 imp78606 manIra8606 pens8606 ntdist8606"
    )
    pen_vars = Ints("pensq8606 pensrem8606 pentq8606 pentrem8606")
    ret_domain = And(
        imported_early >= 0, imported_simple >= 0, imported_other >= 0,
        manual_ira >= 0, pension >= 0, nt_dist_r >= 0,
    )
    for mode in ROUNDING_MODES:
        ret = retirement_model(
            imported_early, imported_simple, imported_other, manual_ira, pension, nt_dist_r,
            mode, pen_vars=pen_vars,
        )
        prove(
            f"form-8606 {mode} calculateRetirementDistributions reconciles covered IRA once and splits mixed Code 1 + Code S nonnegatively",
            [ret_domain, nt_dist_r <= ret["grossIra"], ret["penEq"], Not(And(
                ret["taxIra"] >= 0,
                ret["simpleTaxable"] >= 0,
                ret["tenPctTaxable"] >= 0,
                ret["penalized"] >= 0,
                ret["penalized"] <= ret["taxIra"] + (0 if mode == "cents" else 100),
            ))],
        )
    dup_ret = retirement_model(
        imported_early, imported_simple, imported_other, manual_ira, pension, nt_dist_r,
        "cents", pen_vars=pen_vars, dedup_covered=False,
    )
    expect_counterexample(
        "form-8606 calculateRetirementDistributions adding covered 1099-R again after Form 8606",
        [ret_domain, nt_dist_r <= dup_ret["grossIra"], dup_ret["penEq"],
         Not(dup_ret["totalTaxable"] + nt_dist_r == dup_ret["grossIra"] + dup_ret["pensL"])],
    )
    for mode in ROUNDING_MODES:
        clean = form_8606_model(nd_basis, prior_basis, year_end, IntVal(0), conv, mode)
        swept = form_8606_model(nd_basis, prior_basis, year_end, dist, conv, mode)
        prove(
            f"form-8606 {mode} excluding non-traditional codes from line 7 preserves basis when no covered distributions",
            [base_domain, conv == 0, Not(And(
                clean["taxableTraditionalIraDistributionsCents"] == 0,
                clean["remainingBasisCarryforwardCents"] == clean["totalBasisCents"],
            ))],
        )
        expect_counterexample(
            f"form-8606 {mode} mutant sweeping excluded distribution into line 7 consumes basis",
            [base_domain, conv == 0, dist > 0, prior_basis > 0,
             Not(swept["remainingBasisCarryforwardCents"] == swept["totalBasisCents"])],
        )
    prove_roth_part_iii_gate(prove, expect_counterexample)
