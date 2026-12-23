"""Z3 proofs and concrete evaluator for IRC 1244 small business stock loss."""

from __future__ import annotations

from z3 import And, If, Implies, Ints, IntVal, Not

from common import ROUNDING_MODES, _line_nonneg, _max0, _min2, concrete_cents

SECTION_1244_CAPS: dict[str, int] = {
    "single": 5_000_000,
    "hoh": 5_000_000,
    "mfs": 5_000_000,
    "mfj": 10_000_000,
    "qss": 5_000_000,
}


def section_1244_two_lot_model(
    proceeds_a,
    basis_a,
    is_long_a: bool,
    proceeds_b,
    basis_b,
    is_long_b: bool,
    status: str,
    mode: str,
    *,
    long_first: bool = True,
):
    cap = IntVal(SECTION_1244_CAPS[status])
    pa, ba = _line_nonneg(proceeds_a, mode), _line_nonneg(basis_a, mode)
    pb, bb = _line_nonneg(proceeds_b, mode), _line_nonneg(basis_b, mode)
    loss_a = _max0(ba - pa)
    loss_b = _max0(bb - pb)
    total_loss = loss_a + loss_b
    long_total = (loss_a if is_long_a else IntVal(0)) + (loss_b if is_long_b else IntVal(0))
    short_total = (loss_a if not is_long_a else IntVal(0)) + (loss_b if not is_long_b else IntVal(0))
    if long_first:
        long_ord = _min2(long_total, cap)
        short_ord = _min2(short_total, cap - long_ord)
    else:
        # Buggy raw input order: allocate cap to A first, then B
        ord_a = _min2(loss_a, cap)
        ord_b = _min2(loss_b, cap - ord_a)
        long_ord = (ord_a if is_long_a else IntVal(0)) + (ord_b if is_long_b else IntVal(0))
        short_ord = (ord_a if not is_long_a else IntVal(0)) + (ord_b if not is_long_b else IntVal(0))
    ordinary = long_ord + short_ord
    excess_lt = long_total - long_ord
    excess_st = short_total - short_ord
    total_excess = excess_st + excess_lt
    return {
        "statutoryOrdinaryCapCents": cap,
        "totalQualifiedLossCents": total_loss,
        "ordinaryLossAllowedCents": ordinary,
        "form4797OrdinaryLossCents": If(ordinary == 0, IntVal(0), -ordinary),
        "excessShortTermCapitalLossCents": excess_st,
        "excessLongTermCapitalLossCents": excess_lt,
        "totalExcessCapitalLossCents": total_excess,
        "scheduleDShortTermLossCents": If(excess_st == 0, IntVal(0), -excess_st),
        "scheduleDLongTermLossCents": If(excess_lt == 0, IntVal(0), -excess_lt),
    }


def section_1244_expected(case: dict) -> dict | None:
    losses = case["losses"]
    if not losses:
        return None
    mode = case["mode"]
    status_key = "qss" if case.get("qss", False) else case["status"]
    cap = SECTION_1244_CAPS[status_key]
    prepared = []
    for idx, item in enumerate(losses):
        p = concrete_cents({"v": _line_nonneg(IntVal(item["proceedsCents"]), mode)})["v"]
        b = concrete_cents({"v": _line_nonneg(IntVal(item["costBasisCents"]), mode)})["v"]
        loss = max(0, b - p)
        prepared.append((idx, item["description"], item["term"], p, b, loss))
    total_loss = sum(x[5] for x in prepared)
    if total_loss <= 0:
        return None
    order = sorted(
        prepared,
        key=lambda x: (0 if x[2] == "long" else 1, x[1], -x[5], -x[4], x[3]),
    )
    rem = cap
    ord_by_idx: dict[int, int] = {}
    for idx, _desc, _term, _p, _b, loss in order:
        o = min(loss, rem)
        ord_by_idx[idx] = o
        rem -= o
    ordinary = sum(ord_by_idx.values())
    excess_st = sum(x[5] - ord_by_idx[x[0]] for x in prepared if x[2] == "short")
    excess_lt = sum(x[5] - ord_by_idx[x[0]] for x in prepared if x[2] == "long")
    total_excess = excess_st + excess_lt
    return {
        "statutoryOrdinaryCapCents": cap,
        "totalQualifiedLossCents": total_loss,
        "ordinaryLossAllowedCents": ordinary,
        "form4797OrdinaryLossCents": 0 if ordinary == 0 else -ordinary,
        "excessShortTermCapitalLossCents": excess_st,
        "excessLongTermCapitalLossCents": excess_lt,
        "totalExcessCapitalLossCents": total_excess,
        "scheduleDShortTermLossCents": 0 if excess_st == 0 else -excess_st,
        "scheduleDLongTermLossCents": 0 if excess_lt == 0 else -excess_lt,
        "entriesOrdinary": [ord_by_idx[x[0]] for x in prepared],
    }


def prove_section_1244(prove, expect_counterexample) -> None:
    pa, ba, pb, bb = Ints("s1244Pa s1244Ba s1244Pb s1244Bb")
    dom = [pa >= 0, ba >= 0, pb >= 0, bb >= 0]
    for mode in ROUNDING_MODES:
        for status, cap in SECTION_1244_CAPS.items():
            fwd = section_1244_two_lot_model(pa, ba, False, pb, bb, True, status, mode)
            rev = section_1244_two_lot_model(pb, bb, True, pa, ba, False, status, mode)
            prove(
                f"section-1244 {status} {mode} conservation, cap, and permutation invariance",
                [
                    *dom,
                    Not(And(
                        fwd["ordinaryLossAllowedCents"] >= 0,
                        fwd["ordinaryLossAllowedCents"] <= cap,
                        fwd["ordinaryLossAllowedCents"] + fwd["totalExcessCapitalLossCents"] == fwd["totalQualifiedLossCents"],
                        fwd["excessShortTermCapitalLossCents"] == rev["excessShortTermCapitalLossCents"],
                        fwd["excessLongTermCapitalLossCents"] == rev["excessLongTermCapitalLossCents"],
                        fwd["ordinaryLossAllowedCents"] == rev["ordinaryLossAllowedCents"],
                        Implies(fwd["totalQualifiedLossCents"] <= cap, fwd["totalExcessCapitalLossCents"] == 0),
                    )),
                ],
            )
        # Mutant: sequential raw-order allocation breaks permutation invariance
        bad_fwd = section_1244_two_lot_model(pa, ba, False, pb, bb, True, "single", mode, long_first=False)
        bad_rev = section_1244_two_lot_model(pb, bb, True, pa, ba, False, "single", mode, long_first=False)
        expect_counterexample(
            f"section-1244 mutant order-dependent cap allocation {mode}",
            [*dom, Not(bad_fwd["excessShortTermCapitalLossCents"] == bad_rev["excessShortTermCapitalLossCents"])],
        )
