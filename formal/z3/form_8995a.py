"""Z3 proofs and concrete evaluators for Form 8995-A QBI (single-trade and multi-trade)."""

from __future__ import annotations

from common import ROUNDING_MODES as ROUNDING_MODES, _abs as _abs, _alloc_prop_z3 as _alloc_prop_z3, _line_nonneg as _line_nonneg, _line_signed as _line_signed, _max0 as _max0, _min2 as _min2, _round_div_rel as _round_div_rel, _round_nonneg as _round_nonneg, concrete_values as concrete_values

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not, Or, sat

from common import (
    CheckError, concrete_cents, expect_counterexample,
    prove, solve, z3_apply, z3_line, z3_round_half_up_nonneg, zmax, zmin,
)

def qbi_z3(
    case: dict,
    mode: str,
    order: str = "scale_then_net",
    tentative_on: str = "net",
    cap: bool = True,
    year_has_min_qbi: bool = False,
    min_qbi_cap: bool = False,
    strand_prior_sstb: bool = True,
):
    if order not in ("scale_then_net", "net_then_scale"):
        raise CheckError(1, f"unknown QBI order {order}")
    if tentative_on not in ("net", "pre_net"):
        raise CheckError(1, f"unknown QBI tentative base {tentative_on}")
    taxable = case["taxable"]
    gain = case["gain"]
    phase = case["phase"]
    sstb = case["sstb"]
    mat_part = case.get("matPart", BoolVal(False))
    excess = taxable - case["threshold"]
    current = case["scheduleC"] - case["halfSe"] - case.get("seRetirement", IntVal(0)) - case.get("seHealth", IntVal(0))
    lined_prior = z3_line(case["prior"], mode)
    lined_prior_sstb = z3_line(case.get("priorSstb", IntVal(0)), mode)
    prior_sstb_input = zmin(zmax(IntVal(0), lined_prior_sstb), zmax(IntVal(0), lined_prior))
    stranded_prior_sstb = If(sstb, IntVal(0), prior_sstb_input) if strand_prior_sstb else IntVal(0)
    applicable_prior = lined_prior - stranded_prior_sstb

    def scale(cents):
        identity = z3_apply(cents, 1, 1, mode)
        partial = z3_apply(cents, phase - excess, phase, mode)
        return If(Or(Not(sstb), excess <= 0), identity, If(excess >= phase, 0, partial))

    scaled_current = scale(current)
    scaled_wages = scale(z3_line(case["wages"], mode))
    scaled_ubia = scale(z3_line(case["ubia"], mode))
    net = scale(current - applicable_prior) if order == "net_then_scale" else scaled_current - applicable_prior
    carry = If(net < 0, -net, IntVal(0)) + stranded_prior_sstb
    tentative_base = scaled_current if tentative_on == "pre_net" else net
    tentative = If(tentative_base > 0, z3_apply(tentative_base, 1, 5, mode), 0)
    wage_limit = z3_apply(scaled_wages, 1, 2, mode)
    wage_ubia = z3_apply(scaled_wages, 1, 4, mode) + z3_apply(scaled_ubia, 1, 40, mode)
    greater = If(wage_limit > wage_ubia, wage_limit, wage_ubia)
    limited = If(tentative < greater, tentative, greater)
    in_phase = And(excess > 0, excess < phase)
    delta = tentative - greater
    phased = If(
        And(in_phase, tentative > greater),
        tentative - z3_apply(delta, excess, phase, mode),
        0,
    )
    business = If(excess <= 0, tentative, If(limited > phased, limited, phased))
    component = business + z3_apply(case["reit"], 1, 5, mode)
    income_base = If(taxable - gain > 0, taxable - gain, 0)
    limit = z3_apply(income_base, 1, 5, mode)
    if cap:
        std_deduction = If(component < limit, If(component > 0, component, 0), If(limit > 0, limit, 0))
    else:
        std_deduction = If(component > 0, component, 0)
    min_ded = If(
        And(BoolVal(year_has_min_qbi), mat_part, net >= 100_000),
        zmin(taxable, IntVal(40_000)) if min_qbi_cap else IntVal(40_000),
        0,
    )
    deduction = zmax(min_ded, std_deduction)
    return {
        "scaled": scaled_current,
        "current": current,
        "net": net,
        "carry": carry,
        "tentative": tentative,
        "business": business,
        "phased": phased,
        "limit": limit,
        "stdDeduction": std_deduction,
        "minDeduction": min_ded,
        "deduction": deduction,
        "excess": excess,
        "prior": lined_prior,
        "priorSstb": lined_prior_sstb,
        "applicablePrior": applicable_prior,
        "strandedSstb": stranded_prior_sstb,
    }


def entered_or_extracted(entered, extracted):
    """An amount the filer enters replaces the amount read from Schedule C and Form 4562."""
    return If(entered > 0, entered, extracted)


def qbi_expected(case: dict) -> dict[str, int]:
    z3_case = {
        "taxable": IntVal(case["taxable"]),
        "gain": IntVal(case["gain"]),
        "scheduleC": IntVal(case["scheduleC"]),
        "halfSe": IntVal(case["halfSe"]),
        "seRetirement": IntVal(case.get("seRetirement", 0)),
        "seHealth": IntVal(case.get("seHealth", 0)),
        "prior": IntVal(case["prior"]),
        "priorSstb": IntVal(case.get("priorSstb", 0)),
        "wages": entered_or_extracted(IntVal(case["wages"]), IntVal(case.get("extractedWages", 0))),
        "ubia": entered_or_extracted(IntVal(case["ubia"]), IntVal(case.get("extractedUbia", 0))),
        "reit": IntVal(case["reit"]),
        "threshold": IntVal(case["threshold"]),
        "phase": IntVal(case["phase"]),
        "sstb": BoolVal(case["sstb"]),
        "matPart": BoolVal(case.get("matPart", False)),
    }
    res = qbi_z3(z3_case, case["mode"], year_has_min_qbi=case["year"] >= 2026)
    return concrete_cents({
        "qbiDeductionCents": res["deduction"],
        "qbiLossCarryforwardOutCents": res["carry"],
        "qbiSstbLossCarryforwardOutCents": res["strandedSstb"],
    })


def qbi_symbols():
    taxable, gain, schedule_c, half_se, prior, prior_sstb, wages, ubia, reit, threshold, phase = Ints(
        "ti gain schedC halfSe prior priorSstb wages ubia reit threshold phase"
    )
    case = {
        "taxable": taxable,
        "gain": gain,
        "scheduleC": schedule_c,
        "halfSe": half_se,
        "prior": prior,
        "priorSstb": prior_sstb,
        "wages": wages,
        "ubia": ubia,
        "reit": reit,
        "threshold": threshold,
        "phase": phase,
        "sstb": Bool("sstb"),
        "matPart": Bool("qbiMatPart"),
    }
    domain = And(
        taxable >= 0,
        gain >= 0,
        prior >= 0,
        prior_sstb >= 0,
        wages >= 0,
        ubia >= 0,
        reit >= 0,
        half_se >= 0,
        phase > 0,
        threshold >= 0,
    )
    return case, domain


def prove_qbi(tables: list[dict]) -> None:
    if len(tables) != 20 or any(table["phase"] <= 0 or table["threshold"] <= 0 for table in tables):
        raise CheckError(3, "drift: QBI phase rows are not available to the proof")
    component, floor_ti, floor_gain = Ints("comp floorTi floorGain")
    floor_base = If(floor_ti - floor_gain > 0, floor_ti - floor_gain, 0)
    floor_limit = z3_round_half_up_nonneg(floor_base, 5)
    floor_deduction = If(
        component < floor_limit,
        If(component > 0, component, 0),
        If(floor_limit > 0, floor_limit, 0),
    )
    floor = floor_base / 5
    result, solver = solve([floor_ti >= 0, floor_gain >= 0, floor_deduction > floor])
    if result != sat:
        raise CheckError(4, "CHANGED finding qbi-floor: half-up no longer exceeds floor(0.20 * base)")
    model = solver.model()
    print(
        "finding: qbi floor(0.20 * base) is false under half-up rounding -> "
        + " ".join(f"{decl.name()}={model[decl]}" for decl in sorted(model.decls(), key=lambda item: item.name()))
    )

    case, domain = qbi_symbols()
    for mode, label in (("cents", "cents"), ("wholeDollar", "whole-dollar")):
        live = qbi_z3(case, mode)
        prove(
            f"qbi {label} deduction is between 0 and the rounded 20 percent income limit",
            [domain, Not(And(live["deduction"] >= 0, live["deduction"] <= live["limit"], live["limit"] >= 0))],
        )
    cents = qbi_z3(case, "cents")
    phaseout = And(case["sstb"], cents["excess"] >= case["phase"])
    phaseout_theorem = And(cents["carry"] == case["prior"], cents["business"] == 0, cents["scaled"] == 0)
    prove(
        "qbi full SSTB phase-out keeps the prior loss and zeroes the business component",
        [domain, phaseout, Not(phaseout_theorem)],
    )
    net_then_scale = qbi_z3(case, "cents", order="net_then_scale")
    expect_counterexample(
        "qbi netting the prior loss before Schedule A scaling",
        [domain, case["sstb"], net_then_scale["excess"] >= case["phase"], Not(And(
            net_then_scale["carry"] == case["prior"],
            net_then_scale["business"] == 0,
            net_then_scale["scaled"] == 0,
        ))],
    )
    dollars = qbi_z3(case, "wholeDollar")
    prove(
        "qbi whole-dollar full SSTB phase-out keeps the rounded prior loss and zeroes the business component",
        [domain, case["sstb"], dollars["excess"] >= case["phase"], Not(And(
            dollars["carry"] == dollars["prior"],
            dollars["business"] == 0,
            dollars["scaled"] == 0,
        ))],
    )
    prove(
        "qbi Part II on a nonpositive net business result is zero, after Schedule A and Schedule C",
        [domain, cents["net"] <= 0, Not(cents["business"] == 0)],
    )
    pre_net = qbi_z3(case, "cents", tentative_on="pre_net")
    expect_counterexample(
        "qbi taking 20 percent before subtracting the prior loss",
        [domain, pre_net["net"] <= 0, Not(pre_net["business"] == 0)],
    )
    prove(
        "qbi whole-dollar Part II on a nonpositive net business result is zero",
        [domain, dollars["net"] <= 0, Not(dollars["business"] == 0)],
    )
    uncapped = qbi_z3(case, "cents", cap=False)
    expect_counterexample(
        "qbi without the taxable-income limit",
        [domain, Not(And(
            uncapped["deduction"] >= 0,
            uncapped["deduction"] <= uncapped["limit"],
            uncapped["limit"] >= 0,
        ))],
    )
    band = And(domain, case["sstb"], cents["excess"] > 0, cents["excess"] < case["phase"])
    current = cents["current"]
    scaled = cents["scaled"]
    prove(
        "qbi partial SSTB percentage keeps the sign of current QBI and does not increase its magnitude",
        [band, Not(And(
            Implies(current >= 0, And(scaled >= 0, scaled <= current)),
            Implies(current <= 0, And(scaled <= 0, scaled >= current)),
        ))],
    )
    want_carry = If(case["prior"] - scaled > 0, case["prior"] - scaled, 0)
    prove(
        "qbi partial SSTB carryforward out equals max(0, prior - scaled current QBI)",
        [band, Not(cents["carry"] == want_carry)],
    )
    prove(
        "qbi partial SSTB business component stays between 0 and the tentative 20 percent",
        [band, Not(And(cents["business"] >= 0, cents["business"] <= cents["tentative"]))],
    )
    prove(
        "qbi phased-in component never exceeds the tentative 20 percent of net QBI",
        [domain, cents["excess"] > 0, cents["excess"] < case["phase"], Not(cents["phased"] <= cents["tentative"])],
    )
    dollar_band = And(domain, case["sstb"], dollars["excess"] > 0, dollars["excess"] < case["phase"])
    prove(
        "qbi whole-dollar partial SSTB business component stays between 0 and the tentative 20 percent",
        [dollar_band, Not(And(dollars["business"] >= 0, dollars["business"] <= dollars["tentative"]))],
    )
    mat_part = case["matPart"]
    for mode, label in (("cents", "cents"), ("wholeDollar", "whole-dollar")):
        qbi_2026 = qbi_z3(case, mode, year_has_min_qbi=True)
        prove(
            f"qbi 2026 {label} $400 minimum deduction meets statutory floor and never reduces standard QBI",
            [domain, Not(And(
                qbi_2026["deduction"] >= qbi_2026["stdDeduction"],
                qbi_2026["deduction"] <= zmax(case["taxable"], IntVal(40_000)),
                Implies(And(mat_part, qbi_2026["net"] >= 100_000), qbi_2026["deduction"] >= 40_000),
                Implies(Or(Not(mat_part), qbi_2026["net"] < 100_000), qbi_2026["deduction"] == qbi_2026["stdDeduction"]),
            ))],
        )
    qbi_2026_capped = qbi_z3(case, "cents", year_has_min_qbi=True, min_qbi_cap=True)
    expect_counterexample(
        "qbi 2026 minimum wrongly capped by taxable income",
        [domain, Not(Implies(And(mat_part, qbi_2026_capped["net"] >= 100_000), qbi_2026_capped["deduction"] >= 40_000))],
    )
    for mode, label in (("cents", "cents"), ("wholeDollar", "whole-dollar")):
        live_sstb = qbi_z3(case, mode)
        want_stranded = zmin(live_sstb["priorSstb"], live_sstb["prior"])
        prove(
            f"qbi {label} single-trade prior SSTB loss stranding and non-SSTB isolation",
            [domain, Not(And(
                live_sstb["strandedSstb"] >= 0,
                live_sstb["strandedSstb"] <= live_sstb["prior"],
                live_sstb["strandedSstb"] <= live_sstb["priorSstb"],
                live_sstb["strandedSstb"] <= live_sstb["carry"],
                Implies(case["sstb"], And(
                    live_sstb["strandedSstb"] == 0,
                    live_sstb["applicablePrior"] == live_sstb["prior"],
                )),
                Implies(Not(case["sstb"]), And(
                    live_sstb["strandedSstb"] == want_stranded,
                    live_sstb["applicablePrior"] == live_sstb["prior"] - want_stranded,
                    live_sstb["net"] == live_sstb["scaled"] - (live_sstb["prior"] - want_stranded),
                )),
            ))],
        )
    unstranded = qbi_z3(case, "cents", strand_prior_sstb=False)
    expect_counterexample(
        "qbi single-trade letting non-SSTB consume prior SSTB loss",
        [domain, Not(case["sstb"]), case["priorSstb"] > 0, case["prior"] >= case["priorSstb"],
         unstranded["net"] < unstranded["scaled"] - (case["prior"] - case["priorSstb"])],
    )
    retirement, health = Ints("qbiSeRetirement qbiSeHealth")
    reduced = qbi_z3({**case, "seRetirement": retirement, "seHealth": health}, "cents")
    se_domain = [domain, Not(case["sstb"]), retirement >= 0, health >= 0]
    prove(
        "qbi Reg. 1.199A-3(b)(1)(vi) self-employed retirement and health deductions lower net QBI in full",
        [*se_domain, reduced["net"] != cents["net"] - retirement - health],
    )
    expect_counterexample("qbi leaving self-employed deductions in net QBI", [*se_domain, cents["net"] > reduced["net"]])

from form_8995a_multi import _signed_round_div as _signed_round_div, aggregation_assignment_z3 as aggregation_assignment_z3, qbi_multi_trade_expected as qbi_multi_trade_expected, qbi_multi_trade_model as qbi_multi_trade_model, trade_component_z3 as trade_component_z3  # noqa: E402
from form_8995a_proofs import prove_qbi_aggregation as prove_qbi_aggregation, prove_qbi_multi_trade as prove_qbi_multi_trade, prove_qbi_sstb_loss as prove_qbi_sstb_loss  # noqa: E402
