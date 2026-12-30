"""Bounded Z3 proofs and concrete evaluator for Form 8949 whole-dollar paired-box allocation."""

from __future__ import annotations

from z3 import And, If, Implies, Int, Ints, IntVal, Not

from common import _max0, _min2, concrete_values, z3_signed_dollars

FORM_8949_ROWS = 11


def allocate_whole_dollars_3_model(x0, x1, x2, *, largest_remainder: bool = True):
    if not largest_remainder:
        return [z3_signed_dollars(x0, 1), z3_signed_dollars(x1, 1), z3_signed_dollars(x2, 1)]
    xs = [x0, x1, x2]
    floors = [(x / 100) * 100 for x in xs]
    rems = [x % 100 for x in xs]
    target = z3_signed_dollars(x0 + x1 + x2, 1)
    steps = (target - (floors[0] + floors[1] + floors[2])) / 100
    allocated = []
    for i in range(3):
        ahead = IntVal(0)
        for j in range(3):
            if j == i:
                continue
            cond = (rems[j] > rems[i]) if j > i else (rems[j] >= rems[i])
            ahead = ahead + If(cond, IntVal(1), IntVal(0))
        allocated.append(floors[i] + If(ahead < steps, IntVal(100), IntVal(0)))
    return allocated


def form_8949_3lot_columns_model(
    p0, p1, p2, b0, b1, b2, a0, a1, a2, *, largest_remainder: bool = True, gain_sign: int = 1
):
    procs = allocate_whole_dollars_3_model(p0, p1, p2, largest_remainder=largest_remainder)
    bases = allocate_whole_dollars_3_model(b0, b1, b2, largest_remainder=largest_remainder)
    adjs = allocate_whole_dollars_3_model(a0, a1, a2, largest_remainder=largest_remainder)
    gains = [procs[i] - bases[i] + gain_sign * adjs[i] for i in range(3)]
    return {
        "proceeds": procs,
        "basis": bases,
        "adjustment": adjs,
        "gainLoss": gains,
        "totalProceeds": procs[0] + procs[1] + procs[2],
        "totalBasis": bases[0] + bases[1] + bases[2],
        "totalAdjustment": adjs[0] + adjs[1] + adjs[2],
        "totalGainLoss": gains[0] + gains[1] + gains[2],
    }


def page_sizes(count, pages: int, *, rows: int = FORM_8949_ROWS):
    """A Form 8949 page prints eleven lots, and each box continues on its own copy."""
    return [_min2(IntVal(rows), _max0(count - rows * page)) for page in range(pages)]


def form_8949_pages_expected(case: dict) -> dict:
    out: dict = {"overflow": []}
    for part, term, box in (("I", "short", "A"), ("II", "long", "E")):
        count = case[term]
        needed = concrete_values({"v": (IntVal(count) + FORM_8949_ROWS - 1) / FORM_8949_ROWS})["v"]
        sizes = list(concrete_values(dict(enumerate(page_sizes(IntVal(count), needed)))).values())
        starts = [sum(sizes[:page]) for page in range(needed)]
        out[term] = [
            {"box": box, "lots": list(range(start, start + size)), "proceedsCents": sum(range(start + 1, start + size + 1)) * 100}
            for start, size in zip(starts, sizes, strict=True)
        ]
        if needed > 1:
            out["overflow"].append({"part": part, "box": box, "count": count})
    return out


def form_8949_allocation_expected(case: dict) -> dict:
    if "lots" not in case:
        return form_8949_pages_expected(case)
    lots = [
        {**lot, "costBasisCents": lot["corrected"], "adjustmentCents": lot.get("washSaleDisallowedCents", 0)}
        if "corrected" in lot else lot
        for lot in case["lots"]
    ]
    p0, p1, p2 = (IntVal(lots[i]["proceedsCents"]) for i in range(3))
    b0, b1, b2 = (IntVal(lots[i]["costBasisCents"]) for i in range(3))
    a0, a1, a2 = (IntVal(lots[i]["adjustmentCents"]) for i in range(3))
    if case["mode"] == "cents":
        rows = [
            {
                "proceedsCents": lots[i]["proceedsCents"],
                "basisCents": lots[i]["costBasisCents"],
                "adjustmentCents": lots[i]["adjustmentCents"],
                "gainLossCents": lots[i]["proceedsCents"] - lots[i]["costBasisCents"] + lots[i]["adjustmentCents"],
            }
            for i in range(3)
        ]
        return {"rows": rows, "totals": {key: sum(row[key] for row in rows) for key in rows[0]}}
    m = form_8949_3lot_columns_model(p0, p1, p2, b0, b1, b2, a0, a1, a2)
    flat = {}
    for i in range(3):
        flat[f"p{i}"] = m["proceeds"][i]
        flat[f"b{i}"] = m["basis"][i]
        flat[f"a{i}"] = m["adjustment"][i]
        flat[f"g{i}"] = m["gainLoss"][i]
    flat.update({key: z3_signed_dollars(terms[0] + terms[1] + terms[2], 1) for key, terms in (("p", (p0, p1, p2)), ("b", (b0, b1, b2)), ("a", (a0, a1, a2)))})
    vals = concrete_values(flat)
    return {
        "rows": [
            {
                "proceedsCents": vals[f"p{i}"],
                "basisCents": vals[f"b{i}"],
                "adjustmentCents": vals[f"a{i}"],
                "gainLossCents": vals[f"g{i}"],
            }
            for i in range(3)
        ],
        "totals": {"proceedsCents": vals["p"], "basisCents": vals["b"], "adjustmentCents": vals["a"], "gainLossCents": vals["p"] - vals["b"] + vals["a"]},
    }


def prove_form_8949_allocation(prove, expect_counterexample) -> None:
    x0, x1, x2 = Ints("f8949AllocX0 f8949AllocX1 f8949AllocX2")
    alloc = allocate_whole_dollars_3_model(x0, x1, x2)
    target = z3_signed_dollars(x0 + x1 + x2, 1)
    floors = [(x / 100) * 100 for x in (x0, x1, x2)]
    prove(
        "form-8949 paired-box 3-lot largest-remainder whole-dollar conservation and bounds",
        [
            Not(And(
                alloc[0] + alloc[1] + alloc[2] == target,
                alloc[0] % 100 == 0,
                alloc[1] % 100 == 0,
                alloc[2] % 100 == 0,
                alloc[0] >= floors[0],
                alloc[0] <= floors[0] + 100,
                alloc[1] >= floors[1],
                alloc[1] <= floors[1] + 100,
                alloc[2] >= floors[2],
                alloc[2] <= floors[2] + 100,
            )),
        ],
    )

    indep_mut = allocate_whole_dollars_3_model(x0, x1, x2, largest_remainder=False)
    expect_counterexample(
        "form-8949 independent per-lot rounding mutant breaks whole-dollar sum conservation",
        [Not(indep_mut[0] + indep_mut[1] + indep_mut[2] == target)],
    )

    p0, p1, p2, b0, b1, b2, a0, a1, a2 = Ints(
        "f8949P0 f8949P1 f8949P2 f8949B0 f8949B1 f8949B2 f8949A0 f8949A1 f8949A2"
    )
    cols = form_8949_3lot_columns_model(p0, p1, p2, b0, b1, b2, a0, a1, a2)
    prove(
        "form-8949 paired-box column totals and gain/loss identity",
        [
            p0 >= 0,
            p1 >= 0,
            p2 >= 0,
            b0 >= 0,
            b1 >= 0,
            b2 >= 0,
            Not(And(
                cols["totalProceeds"] == z3_signed_dollars(p0 + p1 + p2, 1),
                cols["totalBasis"] == z3_signed_dollars(b0 + b1 + b2, 1),
                cols["totalAdjustment"] == z3_signed_dollars(a0 + a1 + a2, 1),
                cols["totalGainLoss"] == cols["totalProceeds"] - cols["totalBasis"] + cols["totalAdjustment"],
                cols["gainLoss"][0] == cols["proceeds"][0] - cols["basis"][0] + cols["adjustment"][0],
                cols["gainLoss"][1] == cols["proceeds"][1] - cols["basis"][1] + cols["adjustment"][1],
                cols["gainLoss"][2] == cols["proceeds"][2] - cols["basis"][2] + cols["adjustment"][2],
            )),
        ],
    )

    sign_mut = form_8949_3lot_columns_model(p0, p1, p2, b0, b1, b2, a0, a1, a2, gain_sign=-1)
    expect_counterexample(
        "form-8949 inverted adjustment-sign mutant breaks gain/loss identity",
        [
            p0 >= 0,
            p1 >= 0,
            p2 >= 0,
            b0 >= 0,
            b1 >= 0,
            b2 >= 0,
            Not(sign_mut["totalGainLoss"] == sign_mut["totalProceeds"] - sign_mut["totalBasis"] + sign_mut["totalAdjustment"]),
        ],
    )
    count = Int("f8949PageCount")
    sizes = page_sizes(count, 4)
    paged = [count >= 0, count <= 4 * FORM_8949_ROWS]
    prove("form-8949 continuation pages print every lot once in full pages", [*paged, Not(And(
        sum(sizes) == count, *(size <= FORM_8949_ROWS for size in sizes),
        *(Implies(later > 0, earlier == FORM_8949_ROWS) for earlier, later in zip(sizes, sizes[1:], strict=False)),
    ))])
    crowded = page_sizes(count, 4, rows=FORM_8949_ROWS + 1)
    expect_counterexample("form-8949 twelve lots printed on one page", [*paged, crowded[0] > FORM_8949_ROWS])
