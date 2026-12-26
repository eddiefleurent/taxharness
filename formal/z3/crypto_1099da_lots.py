"""Bounded Z3 proofs and concrete evaluator for 1099-DA crypto wallet lot basis assignment."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not, Or

from common import _min2, concrete_values


def pro_rata_crypto_z3(total_cents, part_units, whole_units: int):
    return (total_cents * part_units * 2 + whole_units) / (whole_units * 2)


def missing_basis_predicate_z3(
    is_crypto,
    reported_1099b,
    proceeds,
    cost_basis,
    covered,
    has_basis_acq_id,
    *,
    check_basis_acq_id: bool = True,
):
    base = And(is_crypto, reported_1099b, proceeds > 0, cost_basis == 0, Not(covered))
    return And(base, Not(has_basis_acq_id)) if check_basis_acq_id else base


def wallet_two_lot_model(
    disp_wallet,
    disp_units,
    disp_sold_day,
    w1,
    d1,
    u1,
    c1,
    w2,
    d2,
    u2,
    c2,
    is_hifo,
    *,
    enforce_wallet_isolation: bool = True,
    invert_hifo: bool = False,
):
    elig1 = And(d1 <= disp_sold_day, u1 > 0, (w1 == disp_wallet) if enforce_wallet_isolation else BoolVal(True))
    elig2 = And(d2 <= disp_sold_day, u2 > 0, (w2 == disp_wallet) if enforce_wallet_isolation else BoolVal(True))
    # Cross-multiplied unit-cost comparison: c1/u1 vs c2/u2 without division.
    left = c1 * u2
    right = c2 * u1
    hifo_first_is_1 = (left < right) if invert_hifo else (left > right)
    fifo_first_is_1 = d1 <= d2
    first_is_1 = If(is_hifo, If(left != right, hifo_first_is_1, fifo_first_is_1), fifo_first_is_1)

    avail1 = If(elig1, u1, IntVal(0))
    avail2 = If(elig2, u2, IntVal(0))
    take1_a = _min2(disp_units, avail1)
    take2_a = _min2(disp_units - take1_a, avail2)
    take2_b = _min2(disp_units, avail2)
    take1_b = _min2(disp_units - take2_b, avail1)

    take1 = If(first_is_1, take1_a, take1_b)
    take2 = If(first_is_1, take2_a, take2_b)
    shortfall = disp_units - take1 - take2
    return {
        "firstIs1": first_is_1,
        "take1": take1,
        "take2": take2,
        "shortfall": shortfall,
    }


def basis_take_2disposal_model(cost_cents, take1, take2, whole_units: int, *, cumulative: bool = True):
    if cumulative:
        b1 = pro_rata_crypto_z3(cost_cents, take1, whole_units)
        b2 = pro_rata_crypto_z3(cost_cents, take1 + take2, whole_units) - b1
    else:
        b1 = pro_rata_crypto_z3(cost_cents, take1, whole_units)
        b2 = pro_rata_crypto_z3(cost_cents, take2, whole_units)
    rem = cost_cents - (b1 + b2)
    return {"b1": b1, "b2": b2, "remaining": rem}


def dust_absorption_model(needed, chunk_count, has_last_inventory, *, enforce_bound: bool = True):
    can_absorb = And(needed > 0, has_last_inventory, (needed * 2 <= chunk_count + 1) if enforce_bound else BoolVal(True))
    absorbed = If(can_absorb, needed, IntVal(0))
    shortfall = If(can_absorb, IntVal(0), needed)
    return {"absorbed": absorbed, "shortfall": shortfall, "didAbsorb": can_absorb}


def crypto_1099da_lots_expected(case: dict) -> dict:
    if case["kind"] == "missing_basis":
        pred = missing_basis_predicate_z3(
            BoolVal(case["isCrypto"]),
            BoolVal(case["reportedOn1099B"] is not False),
            IntVal(case["proceedsCents"]),
            IntVal(case["costBasisCents"]),
            BoolVal(case["covered"]),
            BoolVal(case["hasBasisAcquisitionId"]),
        )
        missing = concrete_values({"v": pred})["v"]
        return {"isMissingBasis": missing, "listedAsMissingBasis": missing}
    if case["kind"] == "wallet_order":
        m = wallet_two_lot_model(
            IntVal(case["dispWallet"]),
            IntVal(case["dispUnits"]),
            IntVal(case["dispSoldDay"]),
            IntVal(case["w1"]),
            IntVal(case["d1"]),
            IntVal(case["u1"]),
            IntVal(case["c1"]),
            IntVal(case["w2"]),
            IntVal(case["d2"]),
            IntVal(case["u2"]),
            IntVal(case["c2"]),
            BoolVal(case["method"] == "hifo"),
        )
        vals = concrete_values(m)
        return {"take1": vals["take1"], "take2": vals["take2"], "shortfall": vals["shortfall"]}
    if case["kind"] == "dust":
        m = dust_absorption_model(IntVal(case["needed"]), IntVal(case["chunkCount"]), BoolVal(case["hasLastInventory"]))
        vals = concrete_values(m)
        return {"absorbed": vals["absorbed"], "shortfall": vals["shortfall"]}
    m = basis_take_2disposal_model(IntVal(case["costCents"]), IntVal(case["take1"]), IntVal(case["take2"]), int(case["wholeUnits"]))
    vals = concrete_values(m)
    return {"b1": vals["b1"], "b2": vals["b2"], "remaining": vals["remaining"]}


def prove_crypto_1099da_lots(prove, expect_counterexample) -> None:
    dw, du, ds, w1, d1, u1, c1, w2, d2, u2, c2 = Ints("daDw daDu daDs daW1 daD1 daU1 daC1 daW2 daD2 daU2 daC2")
    is_hifo = Bool("daIsHifo")
    dom = [du > 0, u1 > 0, u2 > 0, c1 >= 0, c2 >= 0]
    m = wallet_two_lot_model(dw, du, ds, w1, d1, u1, c1, w2, d2, u2, c2, is_hifo)
    prove(
        "1099-DA wallet isolation, FIFO/HIFO ordering, and unit conservation",
        [
            *dom,
            Not(And(
                m["take1"] >= 0,
                m["take2"] >= 0,
                m["shortfall"] >= 0,
                m["take1"] <= u1,
                m["take2"] <= u2,
                m["take1"] + m["take2"] + m["shortfall"] == du,
                Implies(w1 != dw, m["take1"] == 0),
                Implies(w2 != dw, m["take2"] == 0),
                Implies(And(Not(is_hifo), w1 == dw, w2 == dw, d1 < d2, d2 <= ds, du <= u1), And(m["take1"] == du, m["take2"] == 0)),
                Implies(And(is_hifo, w1 == dw, w2 == dw, c1 * u2 > c2 * u1, d1 <= ds, d2 <= ds, du <= u1), And(m["take1"] == du, m["take2"] == 0)),
            )),
        ],
    )

    leak_mut = wallet_two_lot_model(dw, du, ds, w1, d1, u1, c1, w2, d2, u2, c2, is_hifo, enforce_wallet_isolation=False)
    expect_counterexample(
        "1099-DA cross-wallet leak mutant consumes acquisition from another wallet",
        [*dom, w1 != dw, d1 <= ds, Not(leak_mut["take1"] == 0)],
    )
    hifo_mut = wallet_two_lot_model(dw, du, ds, w1, d1, u1, c1, w2, d2, u2, c2, BoolVal(True), invert_hifo=True)
    expect_counterexample(
        "1099-DA inverted-HIFO mutant picks lower unit-cost lot first",
        [*dom, w1 == dw, w2 == dw, d1 <= ds, d2 <= ds, c1 * u2 > c2 * u1, du <= u1, Not(hifo_mut["take1"] == du)],
    )

    cost, t1, t2 = Ints("daCost daT1 daT2")
    for whole in (2, 3, 7, 10):
        bm = basis_take_2disposal_model(cost, t1, t2, whole)
        prove(
            f"1099-DA cumulative basis conservation across 2 disposals (whole={whole})",
            [
                cost >= 0,
                t1 >= 0,
                t2 >= 0,
                t1 + t2 <= whole,
                Not(And(
                    bm["b1"] >= 0,
                    bm["b2"] >= 0,
                    bm["remaining"] >= 0,
                    bm["b1"] + bm["b2"] + bm["remaining"] == cost,
                    Implies(t1 + t2 == whole, And(bm["remaining"] == 0, bm["b1"] + bm["b2"] == cost)),
                )),
            ],
        )

    noncum_mut = basis_take_2disposal_model(cost, t1, t2, 2, cumulative=False)
    expect_counterexample(
        "1099-DA non-cumulative basis take mutant breaks exact basis conservation",
        [cost >= 0, t1 >= 0, t2 >= 0, t1 + t2 == 2, Not(noncum_mut["remaining"] == 0)],
    )

    is_crypto, rep1099, covered, has_acq_id = Bool("daCrypto"), Bool("daRep1099"), Bool("daCovered"), Bool("daHasAcqId")
    proc, basis = Ints("daProc daBasis")
    pred = missing_basis_predicate_z3(is_crypto, rep1099, proc, basis, covered, has_acq_id)
    prove(
        "1099-DA missing-basis predicate requires unassigned basisAcquisitionId",
        [
            proc >= 0,
            basis >= 0,
            Not(And(
                Implies(has_acq_id, Not(pred)),
                Implies(covered, Not(pred)),
                Implies(Not(is_crypto), Not(pred)),
                Implies(Or(Not(rep1099), proc == 0, basis > 0), Not(pred)),
            )),
        ],
    )
    acq_mut = missing_basis_predicate_z3(is_crypto, rep1099, proc, basis, covered, has_acq_id, check_basis_acq_id=False)
    expect_counterexample(
        "1099-DA missing basisAcquisitionId check flags already-assigned lot",
        [proc >= 0, basis >= 0, has_acq_id, acq_mut],
    )

    needed, k = Ints("daNeeded daChunks")
    has_inv = Bool("daHasInv")
    dm = dust_absorption_model(needed, k, has_inv)
    prove(
        "1099-DA dust absorption bound and unit accounting",
        [
            needed >= 0,
            k >= 1,
            k <= 8,
            Not(And(
                dm["absorbed"] + dm["shortfall"] == needed,
                Implies(dm["didAbsorb"], And(dm["absorbed"] == needed, dm["absorbed"] <= (k + 1) / 2, dm["shortfall"] == 0)),
                Implies(Not(dm["didAbsorb"]), And(dm["absorbed"] == 0, dm["shortfall"] == needed)),
            )),
        ],
    )
    dust_mut = dust_absorption_model(needed, k, has_inv, enforce_bound=False)
    expect_counterexample(
        "1099-DA unbounded dust mutant absorbs arbitrary shortfall",
        [needed >= 0, k >= 1, k <= 8, dust_mut["didAbsorb"], Not(dust_mut["absorbed"] <= (k + 1) / 2)],
    )
