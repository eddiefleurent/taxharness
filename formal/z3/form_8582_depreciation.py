"""Bounded Z3 proofs and concrete evaluator for Schedule E Form 4562 depreciation routing."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not, Or

from common import concrete_values, zmax


def schedule_e_depreciation_2prop_model(
    dep0,
    roy0,
    exc0,
    dep1,
    roy1,
    exc1,
    linked_idx,
    linked_cents,
    unlinked_cents,
    *,
    warn_oob: bool = True,
    unify_multi_max: bool = True,
):
    has_linked = linked_cents > 0
    oob = And(has_linked, Or(linked_idx < 0, linked_idx >= 2))
    oob_warning = oob if warn_oob else BoolVal(False)

    to_p0 = And(has_linked, linked_idx == 0, Not(roy0))
    to_p1 = And(has_linked, linked_idx == 1, Not(roy1))
    routed0 = If(to_p0, linked_cents, IntVal(0))
    routed1 = If(to_p1, linked_cents, IntVal(0))
    init0 = If(to_p0, zmax(dep0, linked_cents), dep0)
    init1 = If(to_p1, zmax(dep1, linked_cents), dep1)

    redirected = If(And(has_linked, Not(to_p0), Not(to_p1)), linked_cents, IntVal(0))
    pool = unlinked_cents + redirected

    nr_count = If(roy0, IntVal(0), IntVal(1)) + If(roy1, IntVal(0), IntVal(1))
    pool_pos = pool > 0
    all_royalty = And(pool_pos, nr_count == 0)
    single_nr = And(pool_pos, nr_count == 1)
    multi_nr = And(pool_pos, nr_count == 2)

    single_idx = If(Not(roy0), IntVal(0), IntVal(1))
    elig0 = Not(exc0)
    elig1 = Not(exc1)
    p0_clean = And(elig0, dep0 == 0, routed0 == 0)
    p1_clean = And(elig1, dep1 == 0, routed1 == 0)
    p0_zero = And(elig0, dep0 == 0)
    p1_zero = And(elig1, dep1 == 0)
    multi_idx = If(
        p0_clean,
        IntVal(0),
        If(
            p1_clean,
            IntVal(1),
            If(
                p0_zero,
                IntVal(0),
                If(p1_zero, IntVal(1), If(elig0, IntVal(0), If(elig1, IntVal(1), IntVal(0)))),
            ),
        ),
    )

    def multi_val(dep, init, routed):
        return zmax(dep, routed + pool) if unify_multi_max else init + pool

    final0 = If(
        And(single_nr, single_idx == 0),
        zmax(dep0, routed0 + pool),
        If(And(multi_nr, multi_idx == 0), multi_val(dep0, init0, routed0), init0),
    )
    final1 = If(
        And(single_nr, single_idx == 1),
        zmax(dep1, routed1 + pool),
        If(And(multi_nr, multi_idx == 1), multi_val(dep1, init1, routed1), init1),
    )
    addl_rental = If(all_royalty, -pool, IntVal(0))
    unlinked_warning = Or(all_royalty, multi_nr)
    any_warning = Or(oob_warning, unlinked_warning)
    return {
        "final0": final0,
        "final1": final1,
        "additionalRentalCents": addl_rental,
        "oobWarning": oob_warning,
        "anyWarning": any_warning,
        "pool": pool,
    }


def form_8582_depreciation_expected(case: dict) -> dict:
    props = case["props"]
    m = schedule_e_depreciation_2prop_model(
        IntVal(props[0]["depreciationCents"]),
        BoolVal(props[0]["isRoyalty"]),
        BoolVal(props[0]["isExcluded"]),
        IntVal(props[1]["depreciationCents"]),
        BoolVal(props[1]["isRoyalty"]),
        BoolVal(props[1]["isExcluded"]),
        IntVal(case["linkedIdx"]),
        IntVal(case["linkedCents"]),
        IntVal(case["unlinkedCents"]),
    )
    vals = concrete_values(m)
    return {
        "depreciation": [vals["final0"], vals["final1"]],
        "additionalRentalCents": vals["additionalRentalCents"],
        "hasWarning": vals["anyWarning"],
    }


def prove_form_8582_depreciation(prove, expect_counterexample) -> None:
    dep0, dep1, linked_idx, linked_cents, unlinked_cents = Ints(
        "s8Dep0 s8Dep1 s8Idx s8Linked s8Unlinked"
    )
    roy0, exc0, roy1, exc1 = Bool("s8Roy0"), Bool("s8Exc0"), Bool("s8Roy1"), Bool("s8Exc1")
    domain = And(dep0 >= 0, dep1 >= 0, linked_cents >= 0, unlinked_cents >= 0)

    m = schedule_e_depreciation_2prop_model(
        dep0, roy0, exc0, dep1, roy1, exc1, linked_idx, linked_cents, unlinked_cents
    )
    single_p0 = schedule_e_depreciation_2prop_model(
        dep0, BoolVal(False), BoolVal(False), IntVal(0), BoolVal(True), BoolVal(False),
        linked_idx, linked_cents, unlinked_cents,
    )
    multi_p0 = schedule_e_depreciation_2prop_model(
        dep0, BoolVal(False), BoolVal(False), dep1, BoolVal(False), BoolVal(False),
        linked_idx, linked_cents, unlinked_cents,
    )

    prove(
        "form 8582 depreciation preserves manual floors, protects royalties, warns OOB, and aligns single/multi routing",
        [
            domain,
            Not(
                And(
                    m["final0"] >= dep0,
                    m["final1"] >= dep1,
                    Implies(roy0, m["final0"] == dep0),
                    Implies(roy1, m["final1"] == dep1),
                    Implies(And(linked_cents > 0, Or(linked_idx < 0, linked_idx >= 2)), m["oobWarning"]),
                    Implies(And(linked_cents > 0, Or(linked_idx < 0, linked_idx >= 2)), m["anyWarning"]),
                    Implies(
                        And(dep1 > 0, Or(linked_idx == 0, linked_idx < 0, linked_idx >= 2)),
                        single_p0["final0"] == multi_p0["final0"],
                    ),
                    Implies(
                        And(dep0 > 0, dep1 == 0, linked_cents == 0, unlinked_cents > 0),
                        And(multi_p0["final0"] == dep0, multi_p0["final1"] == unlinked_cents),
                    ),
                )
            ),
        ],
    )

    mut_oob = schedule_e_depreciation_2prop_model(
        dep0, roy0, exc0, dep1, roy1, exc1, linked_idx, linked_cents, unlinked_cents,
        warn_oob=False,
    )
    expect_counterexample(
        "form 8582 depreciation silent-OOB mutant redirects out-of-bounds index without warning",
        [domain, linked_cents > 0, linked_idx == 2, Not(roy0), roy1, Not(mut_oob["anyWarning"])],
    )

    mut_asym = schedule_e_depreciation_2prop_model(
        dep0, BoolVal(False), BoolVal(False), dep1, BoolVal(False), BoolVal(False),
        linked_idx, linked_cents, unlinked_cents,
        unify_multi_max=False,
    )
    expect_counterexample(
        "form 8582 depreciation asymmetric multi-property additive mutant diverges from single-property max rule",
        [domain, linked_idx == 0, dep0 > 0, dep1 > 0, unlinked_cents > 0, single_p0["final0"] != mut_asym["final0"]],
    )
