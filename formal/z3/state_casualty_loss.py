"""Z3 proofs and Bun replay for casualty losses in states that kept the pre-2018 rule.

Anchored on `src/tax/states/casualty-loss.ts` (2017 Form 4684 lines 10 to 18, IT-196 line 20, N-11 Worksheet A-5, AR4684):
- Each event loses $100, whether or not a disaster was declared; gains and then 10% of AGI come off the total
- Theft of income-producing property is deducted in full
"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from z3 import And, BoolVal, If, Implies, Ints, IntVal, Not

from anchors import AnchorDrift, check_snippets
from common import ROOT, ROUNDING_MODES, CheckError, concrete_values, expect_counterexample, prove, read, z3_line, zmax
from state_anchor_definitions import STATE_CASUALTY_LOSS_ANCHORS
from z3_rounding import z3_round_half_up_nonneg

EVENT_FLOOR, FEDERAL_FLOOR = 10_000, 50_000
MUTANTS = (
    "declared_only", "one_event_floor", "federal_event_floor", "ignores_gains", "skips_agi_floor",
    "keeps_elected_event", "floors_investment_theft", "drops_personal_theft", "single_field_keeps_federal_floor",
)


def _ten_percent(agi, mode: str):
    base = zmax(IntVal(0), agi)
    return z3_round_half_up_nonneg(base, 10) if mode == "cents" else 100 * z3_round_half_up_nonneg(base, 1_000)


def _personal(losses, gains, agi, mode: str, mutant: str | None = None):
    """losses: (amount, declared, elected to the prior year, theft) for each event."""
    floor = FEDERAL_FLOOR if mutant == "federal_event_floor" else EVENT_FLOOR
    raw = IntVal(0)
    for amount, declared, elected, theft in losses:
        counted = And(
            BoolVal(True) if mutant == "keeps_elected_event" else Not(elected),
            declared if mutant == "declared_only" else BoolVal(True),
            Not(theft) if mutant == "drops_personal_theft" else BoolVal(True),
        )
        raw = raw + If(counted, amount if mutant == "one_event_floor" else zmax(IntVal(0), amount - floor), 0)
    if mutant == "one_event_floor":
        raw = zmax(IntVal(0), raw - floor)
    agi_floor = IntVal(0) if mutant == "skips_agi_floor" else _ten_percent(agi, mode)
    return zmax(IntVal(0), raw - (IntVal(0) if mutant == "ignores_gains" else gains) - agi_floor)


def prove_state_casualty_loss() -> None:
    try:
        check_snippets(STATE_CASUALTY_LOSS_ANCHORS, {path: read(path) for path in STATE_CASUALTY_LOSS_ANCHORS})
    except AnchorDrift as exc:
        raise CheckError(3, str(exc)) from exc

    first, second, gains, agi, higher_agi = Ints("scl_first scl_second scl_gains scl_agi scl_higher_agi")
    no, yes = BoolVal(False), BoolVal(True)
    losses = [(first, no, no, no), (second, yes, no, no)]
    domain = [first >= 0, second >= 0, gains >= 0, agi >= 0, higher_agi >= agi]
    for mode in ROUNDING_MODES:
        allowed = _personal(losses, gains, agi, mode)
        law = And(
            allowed >= 0,
            allowed <= first + second,
            Implies(And(first <= EVENT_FLOOR, second <= EVENT_FLOOR), allowed == 0),
            Implies(first + second <= gains, allowed == 0),
            _personal(losses, gains, higher_agi, mode) <= allowed,
            Implies(allowed > 0, 10 * (first + second - gains - allowed) >= agi - (500 if mode == "wholeDollar" else 5)),
        )
        prove(f"state casualty loss is bounded and falls as AGI rises ({mode})", [*domain, Not(law)])
        declared = [(first, yes, no, no), (second, yes, no, no)]
        prove(f"state casualty loss ignores the disaster declaration ({mode})", [*domain, _personal(declared, gains, agi, mode) != allowed])
        for mutant in ("declared_only", "one_event_floor", "federal_event_floor", "ignores_gains", "skips_agi_floor"):
            expect_counterexample(f"state casualty loss {mutant} ({mode})", [*domain, _personal(losses, gains, agi, mode, mutant) != allowed])


def expected(vector: dict, mutant: str | None = None) -> dict:
    mode, single = vector["mode"], vector.get("singleField", 0)
    losses = [(IntVal(e["loss"]), BoolVal(e["declared"]), BoolVal(e["elected"]), BoolVal(False)) for e in vector["events"]]
    losses += [
        (zmax(IntVal(0), IntVal(t["basis"] - t["insurance"])), BoolVal(False), BoolVal(False), BoolVal(True))
        for t in vector["thefts"] if not t["profit"]
    ]
    investment = IntVal(vector["investmentTheft"])
    if not vector["events"] and not vector["thefts"]:
        net = z3_line(IntVal(single), mode)
        restored = net + (EVENT_FLOOR if mutant == "single_field_keeps_federal_floor" else FEDERAL_FLOOR)
        losses, investment = [(If(net > 0, restored, 0), BoolVal(True), BoolVal(False), BoolVal(False))], IntVal(0)
    personal = _personal(losses, IntVal(vector["gains"]), IntVal(vector["agi"]), mode, mutant)
    if mutant == "floors_investment_theft":
        investment = zmax(IntVal(0), investment - _ten_percent(IntVal(vector["agi"]), mode))
    def group(declared, theft):
        return sum((If(And(d == declared, t == theft, Not(e)), zmax(0, a - EVENT_FLOOR), 0)
                    for a, d, e, t in losses), IntVal(0))
    total = personal + investment
    return concrete_values(dict(personalCents=personal, incomeProducingCents=investment, totalCents=total,
                                declaredCents=group(True, False), undeclaredCents=group(False, False),
                                theftCents=group(False, True), gainsCents=vector["gains"], schedule=total > 0))


def _event(loss: int, declared: bool = False, elected: bool = False) -> dict:
    return dict(loss=loss, declared=declared, elected=elected)


def _vector(mode: str, **fields) -> dict:
    return dict(mode=mode, events=[], thefts=[], investmentTheft=0, gains=0, agi=8_000_000) | fields


def cases() -> list[dict]:
    scenarios = (
        dict(events=[_event(2_050_000)]),
        dict(events=[_event(2_050_000, True)], agi=8_123_455),
        dict(events=[_event(900_000), _event(900_000, True), _event(9_900)], gains=300_000),
        dict(events=[_event(2_050_000, True, True), _event(1_000_000)]),
        dict(events=[_event(500_000)], gains=900_000, agi=0),
        dict(events=[_event(10_000), _event(10_100)], agi=-500_000),
        dict(thefts=[dict(basis=2_210_000, insurance=200_000, profit=False)]),
        dict(thefts=[dict(basis=2_210_000, insurance=200_000, profit=True)], investmentTheft=2_010_000),
        dict(thefts=[dict(basis=100_000, insurance=250_000, profit=False)], agi=0),
        dict(events=[_event(1_500_000)], thefts=[dict(basis=400_000, insurance=0, profit=True)], investmentTheft=400_000, singleField=700_000),
        dict(singleField=1, missingForm=True, agi=0),
        dict(events=[_event(10_001)], agi=0),
        dict(singleField=2_000_000),
        dict(singleField=2_000_049, agi=1_234_567),
        dict(),
    )
    return [_vector(mode, **scenario) for mode in ROUNDING_MODES for scenario in scenarios]


def replay_state_casualty_loss() -> None:
    rows = [dict(vector=v, expected=expected(v)) for v in cases()]
    for mutant in MUTANTS:
        if not any(expected(row["vector"], mutant) != row["expected"] for row in rows):
            raise CheckError(3, f"State casualty loss replay does not distinguish {mutant} mutant")
    try:
        completed = subprocess.run(
            ["bun", str(Path(__file__).with_name("bun_sync_state_casualty_loss.js"))],
            input=json.dumps(dict(rows=rows)), cwd=ROOT, capture_output=True, text=True, timeout=60,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise CheckError(3, f"State casualty loss Bun invocation failed: {exc}") from exc
    if completed.returncode:
        raise CheckError(3, f"State casualty loss Bun replay failed: {completed.stderr}")
    if json.loads(completed.stdout) != [row["expected"] for row in rows]:
        raise CheckError(3, f"State casualty loss incomplete replay: {completed.stdout} != {len(rows)}")
    print(f"  State casualty loss replay: {len(rows)} cases across {len(ROUNDING_MODES)} rounding modes")
