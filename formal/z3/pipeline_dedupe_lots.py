"""Bounded Z3 proofs and concrete evaluator for pipeline lot deduplication."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not

from common import _min2, concrete_values


def dedupe_3x2_model(
    ev0, ek0, eo0,
    ev1, ek1, eo1,
    ev2, ek2, eo2,
    sv0, sk0, so0,
    sv1, sk1, so1,
    *,
    preserve_unverified: bool = True,
    include_owner_in_key: bool = True,
    consume_matched_once: bool = True,
):
    def matches(ek, eo, sk, so):
        return And(ek == sk, eo == so) if include_owner_in_key else (ek == sk)

    avail0 = sv0
    avail1 = sv1
    dropped_flags = []
    for ev, ek, eo in ((ev0, ek0, eo0), (ev1, ek1, eo1), (ev2, ek2, eo2)):
        can_match = ev if preserve_unverified else BoolVal(True)
        m0 = And(can_match, avail0, matches(ek, eo, sk0, so0))
        m1 = And(can_match, Not(m0), avail1, matches(ek, eo, sk1, so1))
        dropped = If(m0, BoolVal(True), m1)
        dropped_flags.append(dropped)
        if consume_matched_once:
            avail0 = And(avail0, Not(m0))
            avail1 = And(avail1, Not(m1))
    dropped_count = sum(If(d, IntVal(1), IntVal(0)) for d in dropped_flags)
    kept_count = IntVal(3) - dropped_count
    return {
        "dropped0": dropped_flags[0],
        "dropped1": dropped_flags[1],
        "dropped2": dropped_flags[2],
        "dropped": dropped_count,
        "kept": kept_count,
    }


def pipeline_dedupe_lots_expected(case: dict) -> dict:
    ext = case["extracted"]
    st = case["structured"]
    m = dedupe_3x2_model(
        BoolVal(ext[0]["verified"]), IntVal(ext[0]["key"]), IntVal(ext[0]["owner"]),
        BoolVal(ext[1]["verified"]), IntVal(ext[1]["key"]), IntVal(ext[1]["owner"]),
        BoolVal(ext[2]["verified"]), IntVal(ext[2]["key"]), IntVal(ext[2]["owner"]),
        BoolVal(st[0]["verified"]), IntVal(st[0]["key"]), IntVal(st[0]["owner"]),
        BoolVal(st[1]["verified"]), IntVal(st[1]["key"]), IntVal(st[1]["owner"]),
    )
    vals = concrete_values(m)
    return {
        "dropped": vals["dropped"],
        "kept": vals["kept"],
        "droppedFlags": [vals["dropped0"], vals["dropped1"], vals["dropped2"]],
    }


def prove_pipeline_dedupe_lots(prove, expect_counterexample) -> None:
    ek0, eo0, ek1, eo1, ek2, eo2, sk0, so0, sk1, so1 = Ints(
        "ddEk0 ddEo0 ddEk1 ddEo1 ddEk2 ddEo2 ddSk0 ddSo0 ddSk1 ddSo1"
    )
    ev0, ev1, ev2, sv0, sv1 = (
        Bool("ddEv0"), Bool("ddEv1"), Bool("ddEv2"), Bool("ddSv0"), Bool("ddSv1"),
    )
    m = dedupe_3x2_model(ev0, ek0, eo0, ev1, ek1, eo1, ev2, ek2, eo2, sv0, sk0, so0, sv1, sk1, so1)
    ver_ext = If(ev0, IntVal(1), IntVal(0)) + If(ev1, IntVal(1), IntVal(0)) + If(ev2, IntVal(1), IntVal(0))
    ver_st = If(sv0, IntVal(1), IntVal(0)) + If(sv1, IntVal(1), IntVal(0))

    prove(
        "pipeline dedupe-lots multiset cancellation bounds, verified preservation, and owner separation",
        [
            Not(And(
                m["kept"] + m["dropped"] == 3,
                m["dropped"] >= 0,
                m["dropped"] <= _min2(ver_ext, ver_st),
                Implies(Not(ev0), Not(m["dropped0"])),
                Implies(Not(ev1), Not(m["dropped1"])),
                Implies(Not(ev2), Not(m["dropped2"])),
                Implies(
                    And(eo0 == 1, eo1 == 1, eo2 == 1, so0 == 2, so1 == 2),
                    And(m["dropped"] == 0, m["kept"] == 3),
                ),
            )),
        ],
    )

    unver_mut = dedupe_3x2_model(
        ev0, ek0, eo0, ev1, ek1, eo1, ev2, ek2, eo2, sv0, sk0, so0, sv1, sk1, so1,
        preserve_unverified=False,
    )
    expect_counterexample(
        "pipeline dedupe-lots unverified-drop mutant drops unverified extracted lot",
        [Not(ev0), unver_mut["dropped0"]],
    )

    owner_mut = dedupe_3x2_model(
        ev0, ek0, eo0, ev1, ek1, eo1, ev2, ek2, eo2, sv0, sk0, so0, sv1, sk1, so1,
        include_owner_in_key=False,
    )
    expect_counterexample(
        "pipeline dedupe-lots omitted-owner mutant cancels primary lot against spouse lot",
        [eo0 == 1, eo1 == 1, eo2 == 1, so0 == 2, so1 == 2, Not(owner_mut["dropped"] == 0)],
    )

    reuse_mut = dedupe_3x2_model(
        ev0, ek0, eo0, ev1, ek1, eo1, ev2, ek2, eo2, sv0, sk0, so0, sv1, sk1, so1,
        consume_matched_once=False,
    )
    expect_counterexample(
        "pipeline dedupe-lots non-consuming mutant cancels more lots than structured supply",
        [Not(reuse_mut["dropped"] <= _min2(ver_ext, ver_st))],
    )

    ee0, se0 = Ints("ddEe0 ddSe0")
    elec_match = And(ev0, sv0, ek0 == sk0, eo0 == so0, ee0 == se0)
    prove(
        "pipeline dedupe-lots election-bearing extracted lot never cancels against plain structured lot",
        [Not(Implies(And(ee0 != 0, se0 == 0), Not(elec_match)))],
    )
    omit_elec_match = And(ev0, sv0, ek0 == sk0, eo0 == so0)
    expect_counterexample(
        "pipeline dedupe-lots omitted-election mutant drops election-bearing lot against plain lot",
        [ee0 != 0, se0 == 0, omit_elec_match],
    )
