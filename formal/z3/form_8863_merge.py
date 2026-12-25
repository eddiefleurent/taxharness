"""Bounded Z3 proofs and concrete evaluator for Form 8863 student merge and key-order invariance."""

from __future__ import annotations

from z3 import And, BoolVal, If, Implies, Ints, IntVal, Not, Or

from common import _min2, concrete_values

MAX_STUDENTS = 20


def name_only_identity(name, ssn):
    return And(ssn == 0, name > 0)


def students_conflict(exp_a, cred_a, inst_a, exp_b, cred_b, inst_b):
    return Or(exp_a != exp_b, cred_a != cred_b, inst_a != inst_b)


def student_key_match(
    name_a,
    ssn_a,
    order_a,
    exp_a,
    cred_a,
    inst_a,
    name_b,
    ssn_b,
    order_b,
    exp_b,
    cred_b,
    inst_b,
    *,
    canonical_order: bool = True,
):
    both_ssn = And(ssn_a > 0, ssn_b > 0, ssn_a == ssn_b)
    both_name_only = And(ssn_a == 0, ssn_b == 0, name_a > 0, name_b > 0, name_a == name_b)
    both_fallback = And(
        ssn_a == 0,
        ssn_b == 0,
        name_a == 0,
        name_b == 0,
        exp_a == exp_b,
        cred_a == cred_b,
        inst_a == inst_b,
    )
    fields_eq = Or(both_ssn, both_name_only, both_fallback)
    return fields_eq if canonical_order else And(fields_eq, order_a == order_b)


def form_8863_merge_2_model(
    base_count,
    b_name,
    b_ssn,
    b_ord,
    b_exp,
    b_cred,
    b_inst,
    i0_name,
    i0_ssn,
    i0_ord,
    i0_exp,
    i0_cred,
    i0_inst,
    i1_name,
    i1_ssn,
    i1_ord,
    i1_exp,
    i1_cred,
    i1_inst,
    *,
    canonical_order: bool = True,
    enforce_cap: bool = True,
    dedupe_within_incoming: bool = True,
    preserve_name_only_initial_dups: bool = True,
):
    has_base = base_count > 0
    dup0_base = And(
        has_base,
        student_key_match(
            b_name, b_ssn, b_ord, b_exp, b_cred, b_inst,
            i0_name, i0_ssn, i0_ord, i0_exp, i0_cred, i0_inst,
            canonical_order=canonical_order,
        ),
    )
    add0 = Not(dup0_base)
    conflict0 = And(dup0_base, students_conflict(b_exp, b_cred, b_inst, i0_exp, i0_cred, i0_inst))

    dup1_base = And(
        has_base,
        student_key_match(
            b_name, b_ssn, b_ord, b_exp, b_cred, b_inst,
            i1_name, i1_ssn, i1_ord, i1_exp, i1_cred, i1_inst,
            canonical_order=canonical_order,
        ),
    )
    raw_dup1_inc = (
        student_key_match(
            i0_name, i0_ssn, i0_ord, i0_exp, i0_cred, i0_inst,
            i1_name, i1_ssn, i1_ord, i1_exp, i1_cred, i1_inst,
            canonical_order=canonical_order,
        )
        if dedupe_within_incoming
        else BoolVal(False)
    )
    dup1_inc = And(add0, raw_dup1_inc)
    i1_conflicts_i0 = students_conflict(i0_exp, i0_cred, i0_inst, i1_exp, i1_cred, i1_inst)
    keep_name_only_dup = (
        And(Not(has_base), dup1_inc, name_only_identity(i1_name, i1_ssn), Not(i1_conflicts_i0))
        if preserve_name_only_initial_dups
        else BoolVal(False)
    )
    add1 = If(has_base, And(Not(dup1_base), Not(dup1_inc)), Or(Not(dup1_inc), keep_name_only_dup))
    dup_warn = keep_name_only_dup
    conflict1_base = And(dup1_base, students_conflict(b_exp, b_cred, b_inst, i1_exp, i1_cred, i1_inst))
    conflict1_inc = And(Not(dup1_base), dup1_inc, Not(keep_name_only_dup), i1_conflicts_i0)
    conflict_warn = Or(conflict0, conflict1_base, conflict1_inc)

    added = If(add0, IntVal(1), IntVal(0)) + If(add1, IntVal(1), IntVal(0))
    overflow = And(added > 0, base_count + added > MAX_STUDENTS)
    uncapped = base_count + added
    capped = If(base_count >= MAX_STUDENTS, base_count, _min2(IntVal(MAX_STUDENTS), uncapped))
    final_count = capped if enforce_cap else uncapped
    return {
        "added": added,
        "overflow": overflow,
        "finalCount": final_count,
        "add0": add0,
        "add1": add1,
        "duplicateWarning": dup_warn,
        "conflictWarning": conflict_warn,
    }


def _spec_tuple(spec: dict) -> tuple:
    return (
        IntVal(spec["name"]),
        IntVal(spec["ssn"]),
        IntVal(spec["order"]),
        IntVal(spec.get("exp", 400_000)),
        IntVal(spec.get("cred", 0)),
        IntVal(spec.get("inst", 1)),
    )


def form_8863_merge_expected(case: dict) -> dict:
    b = case["baseSample"]
    inc = case["incoming"]
    m = form_8863_merge_2_model(
        IntVal(case["baseCount"]),
        *_spec_tuple(b),
        *_spec_tuple(inc[0]),
        *_spec_tuple(inc[1]),
    )
    vals = concrete_values(m)
    return {
        "finalCount": vals["finalCount"],
        "overflow": vals["overflow"],
        "duplicateWarning": vals["duplicateWarning"],
        "conflictWarning": vals["conflictWarning"],
    }


def prove_form_8863_merge(prove, expect_counterexample) -> None:
    (
        base_count,
        b_name, b_ssn, b_ord, b_exp, b_cred, b_inst,
        i0_name, i0_ssn, i0_ord, i0_exp, i0_cred, i0_inst,
        i1_name, i1_ssn, i1_ord, i1_exp, i1_cred, i1_inst,
    ) = Ints(
        "m8Base "
        "m8BName m8BSsn m8BOrd m8BExp m8BCred m8BInst "
        "m8I0Name m8I0Ssn m8I0Ord m8I0Exp m8I0Cred m8I0Inst "
        "m8I1Name m8I1Ssn m8I1Ord m8I1Exp m8I1Cred m8I1Inst"
    )
    domain = And(
        base_count >= 0, base_count <= MAX_STUDENTS,
        b_name >= 0, b_ssn >= 0, i0_name >= 0, i0_ssn >= 0, i1_name >= 0, i1_ssn >= 0,
    )
    m = form_8863_merge_2_model(
        base_count,
        b_name, b_ssn, b_ord, b_exp, b_cred, b_inst,
        i0_name, i0_ssn, i0_ord, i0_exp, i0_cred, i0_inst,
        i1_name, i1_ssn, i1_ord, i1_exp, i1_cred, i1_inst,
    )
    swapped = form_8863_merge_2_model(
        base_count,
        b_name, b_ssn, b_ord, b_exp, b_cred, b_inst,
        i0_name, i0_ssn, IntVal(1) - i0_ord, i0_exp, i0_cred, i0_inst,
        i1_name, i1_ssn, IntVal(1) - i1_ord, i1_exp, i1_cred, i1_inst,
    )

    i0_i1_conflict = students_conflict(i0_exp, i0_cred, i0_inst, i1_exp, i1_cred, i1_inst)
    prove(
        "form 8863 merge enforces 20-student cap, overflow, dedupeInitial name-only preservation, conflicts, and key-order invariance",
        [
            domain,
            Not(
                And(
                    m["finalCount"] >= base_count,
                    m["finalCount"] <= MAX_STUDENTS,
                    m["overflow"] == And(m["added"] > 0, base_count + m["added"] > MAX_STUDENTS),
                    m["finalCount"] == swapped["finalCount"],
                    m["overflow"] == swapped["overflow"],
                    m["duplicateWarning"] == swapped["duplicateWarning"],
                    m["conflictWarning"] == swapped["conflictWarning"],
                    Implies(And(base_count > 0, i0_ssn > 0, b_ssn == i0_ssn), Not(m["add0"])),
                    Implies(And(i1_ssn > 0, i0_ssn == i1_ssn), Not(m["add1"])),
                    Implies(
                        And(base_count == 0, i0_ssn == 0, i1_ssn == 0, i0_name > 0, i1_name == i0_name, Not(i0_i1_conflict)),
                        And(m["add1"], m["duplicateWarning"], Not(m["conflictWarning"])),
                    ),
                    Implies(
                        And(base_count == 0, i0_ssn == 0, i1_ssn == 0, i0_name > 0, i1_name == i0_name, i0_i1_conflict),
                        And(Not(m["add1"]), Not(m["duplicateWarning"]), m["conflictWarning"]),
                    ),
                    Implies(base_count > 0, Not(m["duplicateWarning"])),
                )
            ),
        ],
    )

    mut_order = form_8863_merge_2_model(
        base_count,
        b_name, b_ssn, b_ord, b_exp, b_cred, b_inst,
        i0_name, i0_ssn, i0_ord, i0_exp, i0_cred, i0_inst,
        i1_name, i1_ssn, i1_ord, i1_exp, i1_cred, i1_inst,
        canonical_order=False,
    )
    expect_counterexample(
        "form 8863 merge key-order-sensitive mutant fails to deduplicate identical student with reordered details",
        [domain, base_count == 20, b_ssn > 0, i0_ssn == b_ssn, i0_ord != b_ord, Not(m["overflow"]), mut_order["overflow"]],
    )

    mut_cap = form_8863_merge_2_model(
        base_count,
        b_name, b_ssn, b_ord, b_exp, b_cred, b_inst,
        i0_name, i0_ssn, i0_ord, i0_exp, i0_cred, i0_inst,
        i1_name, i1_ssn, i1_ord, i1_exp, i1_cred, i1_inst,
        enforce_cap=False,
    )
    expect_counterexample(
        "form 8863 merge uncapped mutant exceeds 20-student cap",
        [domain, mut_cap["finalCount"] > MAX_STUDENTS],
    )

    mut_inc = form_8863_merge_2_model(
        base_count,
        b_name, b_ssn, b_ord, b_exp, b_cred, b_inst,
        i0_name, i0_ssn, i0_ord, i0_exp, i0_cred, i0_inst,
        i1_name, i1_ssn, i1_ord, i1_exp, i1_cred, i1_inst,
        dedupe_within_incoming=False,
    )
    expect_counterexample(
        "form 8863 merge duplicate-incoming mutant adds identical SSN student twice",
        [domain, base_count == 0, i0_ssn > 0, i1_ssn == i0_ssn, mut_inc["added"] == 2],
    )

    mut_drop_name_only = form_8863_merge_2_model(
        base_count,
        b_name, b_ssn, b_ord, b_exp, b_cred, b_inst,
        i0_name, i0_ssn, i0_ord, i0_exp, i0_cred, i0_inst,
        i1_name, i1_ssn, i1_ord, i1_exp, i1_cred, i1_inst,
        preserve_name_only_initial_dups=False,
    )
    expect_counterexample(
        "form 8863 merge unconditional-dedupe mutant drops identical name-only duplicate in dedupeInitial",
        [
            domain, base_count == 0, i0_ssn == 0, i1_ssn == 0, i0_name > 0, i1_name == i0_name,
            Not(i0_i1_conflict), m["added"] == 2, mut_drop_name_only["added"] == 1,
        ],
    )
