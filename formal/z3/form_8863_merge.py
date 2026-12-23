"""Bounded Z3 proofs and concrete evaluator for Form 8863 student merge and key-order invariance."""

from __future__ import annotations

from z3 import And, BoolVal, If, Implies, Ints, IntVal, Not

from common import _min2, concrete_values

MAX_STUDENTS = 20


def student_key_match(
    name_a,
    ssn_a,
    order_a,
    name_b,
    ssn_b,
    order_b,
    *,
    canonical_order: bool = True,
):
    fields_eq = And(name_a == name_b, ssn_a == ssn_b)
    return fields_eq if canonical_order else And(fields_eq, order_a == order_b)


def form_8863_merge_2_model(
    base_count,
    b_name,
    b_ssn,
    b_ord,
    i0_name,
    i0_ssn,
    i0_ord,
    i1_name,
    i1_ssn,
    i1_ord,
    *,
    canonical_order: bool = True,
    enforce_cap: bool = True,
    dedupe_within_incoming: bool = True,
):
    has_base = base_count > 0
    dup0 = And(
        has_base,
        student_key_match(b_name, b_ssn, b_ord, i0_name, i0_ssn, i0_ord, canonical_order=canonical_order),
    )
    dup1_base = And(
        has_base,
        student_key_match(b_name, b_ssn, b_ord, i1_name, i1_ssn, i1_ord, canonical_order=canonical_order),
    )
    dup1_inc = (
        student_key_match(i0_name, i0_ssn, i0_ord, i1_name, i1_ssn, i1_ord, canonical_order=canonical_order)
        if dedupe_within_incoming
        else BoolVal(False)
    )
    add0 = Not(dup0)
    add1 = And(Not(dup1_base), Not(dup1_inc))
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
    }


def form_8863_merge_expected(case: dict) -> dict:
    b = case["baseSample"]
    inc = case["incoming"]
    m = form_8863_merge_2_model(
        IntVal(case["baseCount"]),
        IntVal(b["name"]),
        IntVal(b["ssn"]),
        IntVal(b["order"]),
        IntVal(inc[0]["name"]),
        IntVal(inc[0]["ssn"]),
        IntVal(inc[0]["order"]),
        IntVal(inc[1]["name"]),
        IntVal(inc[1]["ssn"]),
        IntVal(inc[1]["order"]),
    )
    vals = concrete_values(m)
    return {
        "finalCount": vals["finalCount"],
        "overflow": vals["overflow"],
    }


def prove_form_8863_merge(prove, expect_counterexample) -> None:
    base_count, b_name, b_ssn, b_ord, i0_name, i0_ssn, i0_ord, i1_name, i1_ssn, i1_ord = Ints(
        "m8Base m8BName m8BSsn m8BOrd m8I0Name m8I0Ssn m8I0Ord m8I1Name m8I1Ssn m8I1Ord"
    )
    domain = And(base_count >= 0, base_count <= MAX_STUDENTS)
    m = form_8863_merge_2_model(
        base_count, b_name, b_ssn, b_ord, i0_name, i0_ssn, i0_ord, i1_name, i1_ssn, i1_ord
    )
    swapped = form_8863_merge_2_model(
        base_count, b_name, b_ssn, b_ord, i0_name, i0_ssn, IntVal(1) - i0_ord, i1_name, i1_ssn, IntVal(1) - i1_ord
    )

    prove(
        "form 8863 merge enforces 20-student cap, overflow trigger, deduplication, and key-order invariance",
        [
            domain,
            Not(
                And(
                    m["finalCount"] >= base_count,
                    m["finalCount"] <= MAX_STUDENTS,
                    m["overflow"] == And(m["added"] > 0, base_count + m["added"] > MAX_STUDENTS),
                    m["finalCount"] == swapped["finalCount"],
                    m["overflow"] == swapped["overflow"],
                    Implies(And(base_count > 0, i0_name == b_name, i0_ssn == b_ssn), Not(m["add0"])),
                    Implies(And(i1_name == i0_name, i1_ssn == i0_ssn), Not(m["add1"])),
                )
            ),
        ],
    )

    mut_order = form_8863_merge_2_model(
        base_count, b_name, b_ssn, b_ord, i0_name, i0_ssn, i0_ord, i1_name, i1_ssn, i1_ord,
        canonical_order=False,
    )
    expect_counterexample(
        "form 8863 merge key-order-sensitive mutant fails to deduplicate identical student with reordered details",
        [domain, base_count == 20, i0_name == b_name, i0_ssn == b_ssn, i0_ord != b_ord, Not(m["overflow"]), mut_order["overflow"]],
    )

    mut_cap = form_8863_merge_2_model(
        base_count, b_name, b_ssn, b_ord, i0_name, i0_ssn, i0_ord, i1_name, i1_ssn, i1_ord,
        enforce_cap=False,
    )
    expect_counterexample(
        "form 8863 merge uncapped mutant exceeds 20-student cap",
        [domain, mut_cap["finalCount"] > MAX_STUDENTS],
    )

    mut_inc = form_8863_merge_2_model(
        base_count, b_name, b_ssn, b_ord, i0_name, i0_ssn, i0_ord, i1_name, i1_ssn, i1_ord,
        dedupe_within_incoming=False,
    )
    expect_counterexample(
        "form 8863 merge duplicate-incoming mutant adds identical incoming student twice",
        [domain, base_count == 0, i1_name == i0_name, i1_ssn == i0_ssn, mut_inc["added"] == 2],
    )
