"""Z3 proofs and concrete evaluator for Form 6781 (IRC 1256 40/60 split and straddle guard)."""

from __future__ import annotations

from z3 import And, If, Implies, Ints, IntVal, Not

from common import ROUNDING_MODES, _line_nonneg, _round_nonneg, concrete_cents


def _line_signed(x, mode: str):
    return If(x < 0, -_line_nonneg(-x, mode), _line_nonneg(x, mode))


def form_6781_model(
    loss1,
    gain1,
    loss2,
    gain2,
    adj_1099b,
    mode: str,
    *,
    short_num: int = 2,
    short_den: int = 5,
):
    l1 = _line_nonneg(loss1, mode)
    g1 = _line_nonneg(gain1, mode)
    l2 = _line_nonneg(loss2, mode)
    g2 = _line_nonneg(gain2, mode)
    total_loss = l1 + l2
    total_gain = g1 + g2
    line3 = total_gain - total_loss
    line4 = _line_signed(adj_1099b, mode)
    line5 = line3 + line4
    line7 = line5
    abs_net = If(line7 < 0, -line7, line7)
    st_mag = _round_nonneg(abs_net * short_num, short_den, mode)
    lt_mag = abs_net - st_mag
    line8 = If(st_mag == 0, IntVal(0), If(line7 < 0, -st_mag, st_mag))
    line9 = If(lt_mag == 0, IntVal(0), If(line7 < 0, -lt_mag, lt_mag))
    return {
        "line2TotalLossCents": total_loss,
        "line2TotalGainCents": total_gain,
        "line3NetGainLossCents": line3,
        "line4Form1099BAdjustmentsCents": line4,
        "line5CombinedGainLossCents": line5,
        "line7NetGainLossCents": line7,
        "line8ShortTermGainLossCents": line8,
        "line9LongTermGainLossCents": line9,
    }


def form_6781_expected(case: dict) -> dict | None:
    mode = case["mode"]
    contracts = case.get("contracts", [])
    direct_net = concrete_cents({"v": _line_signed(IntVal(case.get("netSection1256GainLossCents", 0)), mode)})["v"]
    adj = concrete_cents({"v": _line_signed(IntVal(case.get("form1099BAdjustmentsCents", 0)), mode)})["v"]
    has_straddle = (
        case.get("mixedStraddleElection", False)
        or case.get("straddleByStraddleElection", False)
        or case.get("mixedStraddleAccountElection", False)
    )
    if not contracts and direct_net == 0 and adj == 0 and not has_straddle:
        return None
    if contracts:
        l1 = contracts[0]["lossCents"]
        g1 = contracts[0]["gainCents"]
        l2 = contracts[1]["lossCents"] if len(contracts) > 1 else 0
        g2 = contracts[1]["gainCents"] if len(contracts) > 1 else 0
    else:
        l1 = -direct_net if direct_net < 0 else 0
        g1 = direct_net if direct_net > 0 else 0
        l2 = 0
        g2 = 0
    m = form_6781_model(IntVal(l1), IntVal(g1), IntVal(l2), IntVal(g2), IntVal(case.get("form1099BAdjustmentsCents", 0)), mode)
    vals = concrete_cents(m)
    vals["warningCodes"] = ["FORM_6781_STRADDLE_ELECTION_UNSUPPORTED"] if has_straddle else []
    return vals


def prove_form_6781(prove, expect_counterexample) -> None:
    l1, g1, l2, g2, adj = Ints("f6781L1 f6781G1 f6781L2 f6781G2 f6781Adj")
    dom = [l1 >= 0, g1 >= 0, l2 >= 0, g2 >= 0]
    for mode in ROUNDING_MODES:
        m = form_6781_model(l1, g1, l2, g2, adj, mode)
        net = m["line7NetGainLossCents"]
        st = m["line8ShortTermGainLossCents"]
        lt = m["line9LongTermGainLossCents"]
        prove(
            f"form-6781 {mode} 40/60 conservation, sign preservation, and symmetry",
            [
                *dom,
                Not(And(
                    st + lt == net,
                    Implies(net > 0, And(st >= 0, lt >= 0, st <= lt)),
                    Implies(net < 0, And(st <= 0, lt <= 0, lt <= st)),
                    Implies(net == 0, And(st == 0, lt == 0)),
                )),
            ],
        )
        # Mutant: swapping 40/60 to 60/40 violates |ST| <= |LT|
        bad = form_6781_model(l1, g1, l2, g2, adj, mode, short_num=3, short_den=5)
        expect_counterexample(
            f"form-6781 mutant 60/40 swap {mode}",
            [*dom, net > 0, Not(bad["line8ShortTermGainLossCents"] <= bad["line9LongTermGainLossCents"])],
        )
