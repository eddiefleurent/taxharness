"""Bounded Z3 proofs and concrete evaluator for excess-basis gain routing and IRC 1231 netting with the 1231(c) lookback."""

from __future__ import annotations

from z3 import And, If, Ints, IntVal, Not

from common import concrete_values
from form_7203 import form_7203_expected
from passthrough_cases import _loan, _p, _s


def _max0(value):
    return If(value > 0, value, IntVal(0))


def _min(a, b):
    return If(a < b, a, b)


def section_1231_netting(net, prior, *, lookback: bool = True):
    """IRC 1231(a) nets gains and losses; 1231(c) treats net gain as ordinary up to prior 5-year nonrecaptured losses."""
    gain = _max0(net)
    recaptured = _min(gain, _max0(prior)) if lookback else IntVal(0)
    return {"scheduleD": gain - recaptured, "ordinary": _min(net, IntVal(0)) + recaptured, "recaptured": recaptured}


def _basis_gains(case: dict) -> dict:
    out = {"short": 0, "long": 0, "ordinary": 0}
    for s in case["sCorps"]:
        r = form_7203_expected(s)
        out["long" if s.get("long", True) else "short"] += r["gain"]
        for gain, character in zip(r["gain34"], r["characters"], strict=True):
            key = {"ordinary": "ordinary", "capital_long": "long", "capital_short": "short"}[character]
            out[key] += gain
    for p in case["partnerships"]:
        out["long" if p.get("long", True) else "short"] += form_7203_expected(p)["gain"]
    return out


def pass_through_gains_expected(case: dict) -> dict:
    gains = _basis_gains(case)
    n = section_1231_netting(IntVal(case["net1231"]), IntVal(case["prior"]))
    v = concrete_values({key: n[key] for key in ("scheduleD", "ordinary", "recaptured")})
    k1_gain = sum(case["passiveGains"])
    return {
        "basis": [gains["short"], gains["long"], gains["ordinary"]],
        "netting": [v["scheduleD"], v["ordinary"], v["recaptured"]],
        "passive": [case["passiveIncome"] - k1_gain, case["passiveIncome"] - k1_gain, max(0, case["passiveIncome"] - k1_gain)],
    }


def pass_through_gains_cases() -> list[dict]:
    def c(s_corps=(), partnerships=(), net1231=0, prior=0, passive_income=0, passive_gains=()):
        return {
            "sCorps": list(s_corps), "partnerships": list(partnerships), "net1231": net1231, "prior": prior,
            "passiveIncome": passive_income, "passiveGains": list(passive_gains),
        }

    short_s = {**_s(100_000, 0, 250_000, 0, [], []), "long": False}
    return [
        c([_s(100_000, 0, 250_000, 0, [], [])], net1231=500_000, prior=200_000),
        c([short_s], net1231=150_000, prior=200_000),
        c([_s(0, 1_200_000, 0, 0, [], [_loan(2_000_000, 500_000, repay=1_000_000)])], net1231=-90_000, prior=50_000),
        c([_s(0, 0, 0, 0, [], [_loan(2_000_000, 500_000, repay=1_000_000, kind="open_account")])], net1231=1, prior=1),
        c([_s(0, 0, 0, 0, [], [_loan(3_000_000, 500_000, repay=400_000, kind="open_account", held=False)])], net1231=2, prior=1),
        c([_s(0, 0, 0, 0, [], [_loan(2_000_000, 500_000, repay=1_000_000, held=False)])], net1231=0, prior=7),
        c(partnerships=[_p(100_000, 0, 400_000, 0, [])], net1231=-5, prior=0),
        c(partnerships=[{**_p(100_000, 50_000, 400_000, 0, []), "long": False}, _p(0, 0, 10, 0, [])], net1231=10, prior=-3),
        c(passive_income=500_000, passive_gains=[120_000]),
        c(passive_income=500_000, passive_gains=[300_000, 250_000]),
        c(passive_income=400_000),
        c(passive_income=10, passive_gains=[1]),
    ]


def prove_pass_through_gains(prove, expect_counterexample) -> None:
    net, prior = Ints("ptgNet ptgPrior")
    bound = 10**9
    domain = And(net >= -bound, net <= bound, prior >= 0, prior <= bound)
    n = section_1231_netting(net, prior)
    prove(
        "IRC 1231 netting splits the net result between Schedule D and ordinary income without losing a cent",
        [domain, Not(n["scheduleD"] + n["ordinary"] == net)],
    )
    prove(
        "IRC 1231(c) recaptures no more net gain as ordinary than the prior five years' nonrecaptured losses",
        [domain, Not(And(n["recaptured"] >= 0, n["recaptured"] <= prior, n["scheduleD"] >= 0))],
    )
    prove(
        "a net IRC 1231 loss stays ordinary and never reaches Schedule D",
        [domain, net < 0, Not(And(n["scheduleD"] == 0, n["ordinary"] == net))],
    )
    m = section_1231_netting(net, prior, lookback=False)
    expect_counterexample(
        "IRC 1231 mutant without the 1231(c) lookback sends recaptured gain to Schedule D",
        [domain, m["scheduleD"] > n["scheduleD"]],
    )
