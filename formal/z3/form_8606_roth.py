"""Z3 proofs for the Form 8606 Part III Roth distribution (Code J/T) warning and readiness gate."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Int, Not, Or


def roth_part_iii_gate_model(
    gross,
    has_box2a,
    is_excess,
    has_j_or_t,
    *,
    require_positive_gross: bool = True,
    require_missing_box2a: bool = True,
    excess_takes_precedence: bool = True,
    block_roth_basis: bool = True,
    advisory_excess: bool = True,
):
    missing_trigger = And(
        gross > 0 if require_positive_gross else BoolVal(True),
        Not(has_box2a) if require_missing_box2a else BoolVal(True),
    )
    excess_warn = And(missing_trigger, is_excess)
    roth_basis_warn = And(
        missing_trigger,
        Not(is_excess) if excess_takes_precedence else BoolVal(True),
        has_j_or_t,
    )
    is_blocking = If(roth_basis_warn, BoolVal(block_roth_basis), BoolVal(False))
    if not advisory_excess:
        is_blocking = If(excess_warn, BoolVal(True), is_blocking)
    return excess_warn, roth_basis_warn, is_blocking


def prove_roth_part_iii_gate(prove, expect_counterexample) -> None:
    gross = Int("roth_gate_gross")
    has_box2a = Bool("roth_gate_has_box2a")
    is_excess = Bool("roth_gate_is_excess")
    has_j_or_t = Bool("roth_gate_has_j_or_t")
    domain = gross >= 0

    def law(excess_warn, roth_basis_warn, is_blocking):
        return And(
            Implies(roth_basis_warn, And(gross > 0, Not(has_box2a), Not(is_excess), has_j_or_t, is_blocking)),
            Implies(excess_warn, And(gross > 0, Not(has_box2a), is_excess, Not(roth_basis_warn), Not(is_blocking))),
            Implies(Or(gross == 0, has_box2a), And(Not(excess_warn), Not(roth_basis_warn), Not(is_blocking))),
            (roth_basis_warn == And(gross > 0, Not(has_box2a), Not(is_excess), has_j_or_t)),
        )

    prove(
        "form-8606 Roth Code J/T warning and readiness partition",
        [domain, Not(law(*roth_part_iii_gate_model(gross, has_box2a, is_excess, has_j_or_t)))],
    )
    mutants = (
        ("without positive-gross guard", {"require_positive_gross": False}),
        ("without omitted-box2a guard", {"require_missing_box2a": False}),
        ("without excess-return precedence", {"excess_takes_precedence": False}),
        ("without blocking readiness for Roth basis warning", {"block_roth_basis": False}),
        ("treating excess-return missing Box 2a as blocking", {"advisory_excess": False}),
    )
    for label, kwargs in mutants:
        expect_counterexample(
            f"form-8606 Roth Code J/T gate mutant {label}",
            [domain, Not(law(*roth_part_iii_gate_model(gross, has_box2a, is_excess, has_j_or_t, **kwargs)))],
        )
