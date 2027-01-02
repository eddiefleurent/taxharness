"""Bounded Z3 proofs and concrete evaluator for pipeline 1099-R keys and info-return deduplication."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not, Or

from common import concrete_values


def form1099r_pair_model(
    fed_base_eq,
    exc_eq,
    disaster_eq,
    disability_eq,
    state_a_present,
    state_b_present,
    state_eq,
    same_doc,
    *,
    include_tax_attrs: bool = True,
    include_state_in_federal_key: bool = False,
):
    fed_core_eq = And(fed_base_eq, exc_eq, disaster_eq, disability_eq) if include_tax_attrs else fed_base_eq
    fed_key_eq = And(fed_core_eq, state_eq) if include_state_in_federal_key else fed_core_eq
    dedup_key_eq = And(fed_key_eq, state_eq)
    state_copy_superseded = And(
        Not(dedup_key_eq),
        fed_key_eq,
        same_doc,
        Or(And(Not(state_a_present), state_b_present), And(state_a_present, Not(state_b_present))),
    )
    collapsed = Or(dedup_key_eq, state_copy_superseded)
    kept = If(collapsed, IntVal(1), IntVal(2))
    return {
        "fedKeyEq": fed_key_eq,
        "dedupKeyEq": dedup_key_eq,
        "kept": kept,
        "dropped": IntVal(2) - kept,
    }


def dedupe_by_3_model(
    k0,
    id0,
    k1,
    id1,
    k2,
    id2,
    *,
    include_identity: bool = True,
):
    def same(ka, ida, kb, idb):
        return And(ka == kb, ida == idb) if include_identity else (ka == kb)

    keep0 = BoolVal(True)
    keep1 = Not(same(k1, id1, k0, id0))
    keep2 = And(Not(same(k2, id2, k0, id0)), Not(same(k2, id2, k1, id1)))
    kept = (
        If(keep0, IntVal(1), IntVal(0))
        + If(keep1, IntVal(1), IntVal(0))
        + If(keep2, IntVal(1), IntVal(0))
    )
    return {
        "kept": kept,
        "dropped": IntVal(3) - kept,
        "keep0": keep0,
        "keep1": keep1,
        "keep2": keep2,
    }


def form1099int_pair_model(
    fed_base_eq,
    bond_issuer_state_eq,
    state_a_present,
    state_b_present,
    state_eq,
    same_doc,
    *,
    include_bond_issuer_state: bool = True,
):
    fed_key_eq = And(fed_base_eq, bond_issuer_state_eq) if include_bond_issuer_state else fed_base_eq
    dedup_key_eq = And(fed_key_eq, state_eq)
    state_copy_superseded = And(
        Not(dedup_key_eq),
        fed_key_eq,
        same_doc,
        Or(And(Not(state_a_present), state_b_present), And(state_a_present, Not(state_b_present))),
    )
    collapsed = Or(dedup_key_eq, state_copy_superseded)
    kept = If(collapsed, IntVal(1), IntVal(2))
    return {
        "fedKeyEq": fed_key_eq,
        "dedupKeyEq": dedup_key_eq,
        "kept": kept,
        "dropped": IntVal(2) - kept,
    }


def form1099div_pair_model(
    fed_base_eq,
    in_state_exempt_eq,
    us_territory_exempt_eq,
    in_state_muni_pct_eq,
    us_treasury_pct_eq,
    state_a_present,
    state_b_present,
    state_eq,
    same_doc,
    *,
    include_state_exemption_attrs: bool = True,
):
    fed_key_eq = (
        And(fed_base_eq, in_state_exempt_eq, us_territory_exempt_eq, in_state_muni_pct_eq, us_treasury_pct_eq)
        if include_state_exemption_attrs
        else fed_base_eq
    )
    dedup_key_eq = And(fed_key_eq, state_eq)
    state_copy_superseded = And(
        Not(dedup_key_eq),
        fed_key_eq,
        same_doc,
        Or(And(Not(state_a_present), state_b_present), And(state_a_present, Not(state_b_present))),
    )
    collapsed = Or(dedup_key_eq, state_copy_superseded)
    kept = If(collapsed, IntVal(1), IntVal(2))
    return {
        "fedKeyEq": fed_key_eq,
        "dedupKeyEq": dedup_key_eq,
        "kept": kept,
        "dropped": IntVal(2) - kept,
    }


def pipeline_dedupe_expected(case: dict) -> dict:
    if case["kind"] == "1099r_pair":
        m = form1099r_pair_model(
            BoolVal(case["fedBaseEq"]),
            BoolVal(case["excEq"]),
            BoolVal(case["disasterEq"]),
            BoolVal(case["disabilityEq"]),
            BoolVal(case["stateAPresent"]),
            BoolVal(case["stateBPresent"]),
            BoolVal(case["stateEq"]),
            BoolVal(case["sameDoc"]),
        )
        vals = concrete_values(m)
        return {
            "dedupKeyEq": vals["dedupKeyEq"],
            "kept": vals["kept"],
            "dropped": vals["dropped"],
        }
    if case["kind"] == "1099int_pair":
        m = form1099int_pair_model(
            BoolVal(case["fedBaseEq"]),
            BoolVal(case["bondIssuerStateEq"]),
            BoolVal(case["stateAPresent"]),
            BoolVal(case["stateBPresent"]),
            BoolVal(case["stateEq"]),
            BoolVal(case["sameDoc"]),
        )
        vals = concrete_values(m)
        return {
            "dedupKeyEq": vals["dedupKeyEq"],
            "kept": vals["kept"],
            "dropped": vals["dropped"],
        }
    if case["kind"] == "1099div_pair":
        m = form1099div_pair_model(
            BoolVal(case["fedBaseEq"]),
            BoolVal(case["inStateExemptEq"]),
            BoolVal(case["usTerritoryExemptEq"]),
            BoolVal(case["inStateMuniPctEq"]),
            BoolVal(case["usTreasuryPctEq"]),
            BoolVal(case["stateAPresent"]),
            BoolVal(case["stateBPresent"]),
            BoolVal(case["stateEq"]),
            BoolVal(case["sameDoc"]),
        )
        vals = concrete_values(m)
        return {
            "dedupKeyEq": vals["dedupKeyEq"],
            "kept": vals["kept"],
            "dropped": vals["dropped"],
        }
    rows = case["rows"]
    m = dedupe_by_3_model(
        IntVal(rows[0]["key"]),
        IntVal(rows[0]["identity"]),
        IntVal(rows[1]["key"]),
        IntVal(rows[1]["identity"]),
        IntVal(rows[2]["key"]),
        IntVal(rows[2]["identity"]),
    )
    vals = concrete_values(m)
    return {"kept": vals["kept"], "dropped": vals["dropped"]}


def prove_pipeline_dedupe(prove, expect_counterexample) -> None:
    fed_base_eq, exc_eq, disaster_eq, disability_eq, st_a, st_b, state_eq, same_doc = (
        Bool("pdFedEq"),
        Bool("pdExcEq"),
        Bool("pdDisEq"),
        Bool("pdDsaEq"),
        Bool("pdStA"),
        Bool("pdStB"),
        Bool("pdStEq"),
        Bool("pdSameDoc"),
    )
    pair = form1099r_pair_model(fed_base_eq, exc_eq, disaster_eq, disability_eq, st_a, st_b, state_eq, same_doc)
    prove(
        "pipeline dedupe 1099-R key preserves distinct tax attributes while allowing same-doc state-copy supersession",
        [
            Not(
                And(
                    pair["kept"] + pair["dropped"] == 2,
                    Implies(Or(Not(exc_eq), Not(disaster_eq), Not(disability_eq)), And(Not(pair["dedupKeyEq"]), pair["kept"] == 2)),
                    Implies(
                        And(fed_base_eq, exc_eq, disaster_eq, disability_eq, same_doc, Not(st_a), st_b, Not(state_eq)),
                        And(pair["fedKeyEq"], Not(pair["dedupKeyEq"]), pair["kept"] == 1),
                    ),
                )
            )
        ],
    )

    bond_eq = Bool("pdBondEq")
    int_pair = form1099int_pair_model(fed_base_eq, bond_eq, st_a, st_b, state_eq, same_doc)
    prove(
        "pipeline dedupe 1099-INT key preserves distinct bondIssuerState while allowing same-doc state-copy supersession",
        [
            Not(
                And(
                    int_pair["kept"] + int_pair["dropped"] == 2,
                    Implies(Not(bond_eq), And(Not(int_pair["dedupKeyEq"]), int_pair["kept"] == 2)),
                    Implies(
                        And(fed_base_eq, bond_eq, same_doc, Not(st_a), st_b, Not(state_eq)),
                        And(int_pair["fedKeyEq"], Not(int_pair["dedupKeyEq"]), int_pair["kept"] == 1),
                    ),
                )
            )
        ],
    )

    in_st_eq, terr_eq, muni_pct_eq, treas_pct_eq = (
        Bool("pdInStEq"),
        Bool("pdTerrEq"),
        Bool("pdMuniPctEq"),
        Bool("pdTreasPctEq"),
    )
    div_pair = form1099div_pair_model(
        fed_base_eq, in_st_eq, terr_eq, muni_pct_eq, treas_pct_eq, st_a, st_b, state_eq, same_doc
    )
    prove(
        "pipeline dedupe 1099-DIV key preserves distinct state-exemption attributes while allowing same-doc state-copy supersession",
        [
            Not(
                And(
                    div_pair["kept"] + div_pair["dropped"] == 2,
                    Implies(
                        Or(Not(in_st_eq), Not(terr_eq), Not(muni_pct_eq), Not(treas_pct_eq)),
                        And(Not(div_pair["dedupKeyEq"]), div_pair["kept"] == 2),
                    ),
                    Implies(
                        And(fed_base_eq, in_st_eq, terr_eq, muni_pct_eq, treas_pct_eq, same_doc, Not(st_a), st_b, Not(state_eq)),
                        And(div_pair["fedKeyEq"], Not(div_pair["dedupKeyEq"]), div_pair["kept"] == 1),
                    ),
                )
            )
        ],
    )

    k0, id0, k1, id1, k2, id2 = Ints("pdK0 pdId0 pdK1 pdId1 pdK2 pdId2")
    info = dedupe_by_3_model(k0, id0, k1, id1, k2, id2)
    prove(
        "pipeline dedupe-info-returns dedupeBy conservation, bounds, and identity separation",
        [
            Not(
                And(
                    info["kept"] + info["dropped"] == 3,
                    info["kept"] >= 1,
                    info["kept"] <= 3,
                    Implies(And(id0 != id1, id0 != id2, id1 != id2), And(info["kept"] == 3, info["dropped"] == 0)),
                    Implies(And(k0 == k1, id0 == id1, k1 == k2, id1 == id2), And(info["kept"] == 1, info["dropped"] == 2)),
                )
            )
        ],
    )

    mut_1099r = form1099r_pair_model(
        fed_base_eq, exc_eq, disaster_eq, disability_eq, st_a, st_b, state_eq, same_doc,
        include_tax_attrs=False,
    )
    expect_counterexample(
        "pipeline dedupe omitted-1099R-attributes mutant silently collapses distinct exception/disaster/disability records",
        [fed_base_eq, state_eq, Not(exc_eq), mut_1099r["kept"] == 1],
    )

    mut_state_in_fed = form1099r_pair_model(
        fed_base_eq, exc_eq, disaster_eq, disability_eq, st_a, st_b, state_eq, same_doc,
        include_state_in_federal_key=True,
    )
    expect_counterexample(
        "pipeline dedupe state-in-federal-key mutant breaks same-doc state-copy supersession",
        [fed_base_eq, exc_eq, disaster_eq, disability_eq, same_doc, Not(st_a), st_b, Not(state_eq), mut_state_in_fed["kept"] == 2],
    )

    mut_1099int = form1099int_pair_model(
        fed_base_eq, bond_eq, st_a, st_b, state_eq, same_doc,
        include_bond_issuer_state=False,
    )
    expect_counterexample(
        "pipeline dedupe omitted-1099INT-bondIssuerState mutant silently collapses distinct bond-issuer records",
        [fed_base_eq, state_eq, Not(bond_eq), mut_1099int["kept"] == 1],
    )

    mut_1099div = form1099div_pair_model(
        fed_base_eq, in_st_eq, terr_eq, muni_pct_eq, treas_pct_eq, st_a, st_b, state_eq, same_doc,
        include_state_exemption_attrs=False,
    )
    expect_counterexample(
        "pipeline dedupe omitted-1099DIV-state-exemption mutant silently collapses distinct state-exemption records",
        [fed_base_eq, state_eq, Not(in_st_eq), mut_1099div["kept"] == 1],
    )

    mut_id = dedupe_by_3_model(k0, id0, k1, id1, k2, id2, include_identity=False)
    expect_counterexample(
        "pipeline dedupe-info-returns omitted-identity mutant collapses distinct-identity records",
        [k0 == k1, id0 != id1, mut_id["keep1"] == BoolVal(False)],
    )
