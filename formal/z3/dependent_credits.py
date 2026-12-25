"""Z3 proofs and model for Schedule 8812 dependent credits (CTC, ODC, ACTC)."""

from __future__ import annotations

from z3 import And, If, Implies, Int, Ints, IntVal, Not, Or

from common import ROUNDING_MODES, expect_counterexample, prove, rate_nonnegative, zmax, zmin

def phaseout_steps(excess, *, ceiling=True):
    step = 100_000
    return (excess + (step - 1 if ceiling else 0)) / step


def dependent_credits_model(year, agi, threshold, children, others, tax, wages, profit, half_se, mode: str, *,
                            payroll_tax=IntVal(0), line24=IntVal(0), ceiling=True, part_iib=True):
    has_dependents = children + others > 0
    active = And(year >= 2022, year <= 2026, has_dependents)
    excess = zmax(0, agi - threshold)
    reduction = 5_000 * phaseout_steps(excess, ceiling=ceiling)
    after_phaseout = zmax(0, If(year < 2025, 200_000, 220_000) * children + 50_000 * others - reduction)
    nonrefundable = zmin(after_phaseout, tax)
    unused = after_phaseout - nonrefundable
    refundable_limit = zmin(unused, If(year == 2022, 150_000, If(year == 2023, 160_000, 170_000)) * children)
    earned = zmax(0, wages + profit - half_se)
    earned_limit = rate_nonnegative(zmax(0, earned - 250_000), 15, 100, mode)
    part_iib_active = And(active, part_iib, children >= 3, earned_limit < refundable_limit)
    line25 = zmax(0, payroll_tax + half_se - line24)
    line26 = zmax(earned_limit, line25)
    actc = If(
        active,
        If(part_iib_active, zmin(refundable_limit, line26), zmin(refundable_limit, earned_limit)),
        0,
    )
    return {
        "unsupported": And(Or(year < 2022, year > 2026), has_dependents),
        "partIibActive": part_iib_active,
        "phaseoutReductionCents": If(active, reduction, 0),
        "nonrefundable": If(active, nonrefundable, 0),
        "actc": actc,
        "afterPhaseout": after_phaseout,
        "unused": unused,
        "earnedLimit": earned_limit,
        "refundableLimit": refundable_limit,
        "line25": line25,
    }


def prove_dependent_credits() -> None:
    excess = Int("magiExcess")
    steps = phaseout_steps(excess)
    phaseout_spec = And(
        steps >= 0, 100_000 * steps >= excess, 100_000 * (steps - 1) < excess,
        Implies(excess == 1, 5_000 * steps == 5_000),
        Implies(excess == 100_000, 5_000 * steps == 5_000),
        Implies(excess == 100_001, 5_000 * steps == 10_000),
    )
    prove("schedule-8812 exact $50 phase-out for each started $1,000 of MAGI excess", [
        excess >= 0, Not(phaseout_spec),
    ])
    expect_counterexample("schedule-8812 floor division misses a started phase-out step", [
        excess >= 0, 100_000 * phaseout_steps(excess, ceiling=False) < excess,
    ])
    year, agi, threshold, children, others, tax, wages, profit, half_se = variables = Ints(
        "taxYear agi threshold childCount odcCount taxAfterFTC wages profit halfSe"
    )
    payroll_tax, line24 = Ints("payrollTax line24")
    domain = [
        year >= 2022, year <= 2026, children >= 0, others >= 0, tax >= 0,
        wages >= 0, half_se >= 0, payroll_tax >= 0, line24 >= 0,
    ]
    for mode in ROUNDING_MODES:
        credit = dependent_credits_model(*variables, mode, payroll_tax=payroll_tax, line24=line24)
        prove(f"schedule-8812 {mode} bounds nonrefundable credit, ACTC, and Part II-B payroll alternative", [
            *domain, Not(And(
                credit["nonrefundable"] >= 0, credit["nonrefundable"] <= zmin(credit["afterPhaseout"], tax),
                credit["actc"] >= 0, credit["actc"] <= zmin(credit["unused"], 170_000 * children),
                Implies(And(children >= 3, credit["earnedLimit"] < credit["refundableLimit"]),
                        And(credit["actc"] >= credit["earnedLimit"], credit["actc"] <= credit["refundableLimit"])),
            )),
        ])
    without_iib = dependent_credits_model(*variables, "cents", payroll_tax=payroll_tax, line24=line24, part_iib=False)
    with_iib = dependent_credits_model(*variables, "cents", payroll_tax=payroll_tax, line24=line24, part_iib=True)
    expect_counterexample("schedule-8812 skipping Part II-B underpays 3+ child ACTC", [
        *domain, year == 2025, children >= 3, with_iib["earnedLimit"] < with_iib["refundableLimit"],
        with_iib["actc"] > without_iib["actc"],
    ])
    raw_2a, raw_2c, terr = Ints("s8812Raw2a s8812Raw2c s8812TerrAddBack")
    line_2b = Ints("s8812Line2b")[0]
    line_2d = line_2b + zmax(raw_2a + raw_2c, terr)
    unattributed = line_2d - raw_2a - line_2b - raw_2c
    territory_domain = [raw_2a >= 0, raw_2c >= 0, terr >= 0, line_2b >= 0]
    prove("schedule-8812 line 2d carries unattributed territory income without double-counting lines 2a and 2c", [
        *territory_domain,
        Not(And(
            unattributed >= 0,
            line_2d >= line_2b + terr,
            Implies(terr <= raw_2a + raw_2c, unattributed == 0),
            Implies(And(raw_2a == 0, raw_2c == 0), unattributed == terr),
        )),
    ])
    expect_counterexample("schedule-8812 additive territory add-back double-counts lines 2a and 2c", [
        *territory_domain, terr == raw_2a + raw_2c, line_2b + raw_2a + raw_2c + terr > line_2d,
    ])
