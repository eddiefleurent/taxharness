"""Deferred credit and deduction roll-forward mappings with engine replay."""

import json
import subprocess
from pathlib import Path

from z3 import And, BoolVal, If, Implies, Ints, IntVal, Not, Or, simplify

from common import ROOT, _max0, _min2, expect_counterexample, prove
from form_8839 import ADOPTION_CARRYFORWARD_YEARS, ADOPTION_PARAMS, form_8839_model

INTEREST_WITNESSES = (
    (90_000, 30_000, 0, 20_000),
    (90_000, 30_000, 45_000, 100_000),
    (90_000, 100_000, 0, 50_000),
    (90_000, 0, 0, 90_000),
)

MORTGAGE_WITNESSES = (
    (1_000, 300, 400, 500, 0),
    (1_000, 300, 400, 500, 500),
    (1_000, 300, 400, 500, 1_000),
    (1_000, 300, 400, 500, 1_200),
    (1_000, 300, 400, 500, 1_500),
    (1_000, 300, 400, 500, 1_900),
    (1_000, 300, 400, 500, 2_200),
)

ADOPTION_WITNESSES = (
    (2025, 2021, 2023, 600, 400, 700, 200),
    (2022, 2018, 2020, 500, 700, 500, 300),
    (2024, 2019, 2022, 400, 300, 200, 100),
    (2024, 2018, 2022, 400, 300, 100, 0),
)


def _interest_years(opening, income_one, expense_one, income_two, *, clamp=True, seed="closing"):
    def close(balance, limit):
        room = _max0(limit) if clamp else limit
        return balance - _min2(balance, room)

    first = close(opening, income_one - expense_one)
    second = close({"closing": first, "original": opening, "dropped": IntVal(0)}[seed], income_two)
    return first, second


def _prove_investment_interest() -> None:
    opening, income_one, expense_one, income_two = Ints("opening income_one expense_one income_two")
    bounds = [opening >= 0, income_one >= 0, expense_one >= 0, income_two >= 0]
    room_one, room_two = _max0(income_one - expense_one), _max0(income_two)

    def law(first, second):
        return And(
            0 <= second, second <= first, first <= opening,
            opening - first <= room_one, Implies(first > 0, opening - first == room_one),
            first - second <= room_two, Implies(second > 0, first - second == room_two),
        )

    chain = (opening, income_one, expense_one, income_two)
    prove("Investment interest two-year carryforward law", [*bounds, Not(law(*_interest_years(*chain)))])
    for label, mutant in (
        ("negative income limit unclamped", {"clamp": False}),
        ("second year reopens the original balance", {"seed": "original"}),
        ("second year drops the carryforward", {"seed": "dropped"}),
    ):
        expect_counterexample(f"Investment interest {label}", [*bounds, Not(law(*_interest_years(*chain, **mutant)))])


def _mortgage_ladder(current, three, two, one, used):
    def take(balance, room):
        return If(room < balance, room, balance)

    used_current = take(current, used)
    used_three = take(three, used - used_current)
    used_two = take(two, used - used_current - used_three)
    used_one = take(one, used - used_current - used_three - used_two)
    return {
        "used_current": used_current,
        "used_three": used_three,
        "used_two": used_two,
        "used_one": used_one,
        "next_three": two - used_two,
        "next_two": one - used_one,
        "next_one": current - used_current,
        "expired": three - used_three,
        "used": used,
    }


def _prove_mortgage_ladder() -> None:
    three, two, one, current, used = Ints("mcc_three mcc_two mcc_one mcc_current mcc_used")
    bounds = [three >= 0, two >= 0, one >= 0, current >= 0, used >= 0, used <= current + three + two + one]
    m = _mortgage_ladder(current, three, two, one, used)
    next_three, next_two, next_one = m["next_three"], m["next_two"], m["next_one"]
    expired = m["expired"]
    total = three + two + one + current
    prove("Form 8396 ladder conserves cents", [*bounds, next_three + next_two + next_one + expired + used != total])
    prove("Form 8396 ladder stays nonnegative", [*bounds, Or(next_three < 0, next_two < 0, next_one < 0, expired < 0)])
    for label, antecedent, consequent in (
        ("uses three-year bucket only after exhausting current year", m["used_three"] > 0, m["used_current"] == current),
        ("uses two-year bucket only after exhausting three-year bucket", m["used_two"] > 0, m["used_three"] == three),
        ("uses one-year bucket only after exhausting two-year bucket", m["used_one"] > 0, m["used_two"] == two),
    ):
        prove(f"Form 8396 ladder {label}", [*bounds, Not(Implies(antecedent, consequent))])
    expect_counterexample("Form 8396 unshifted ladder", [*bounds, three + next_two + next_one + expired + used != total])


def _adoption_chain(year, old_origin, new_origin, old_amount, new_amount, limit_one, limit_two):
    first = form_8839_model(
        [(old_origin, old_amount, BoolVal(True)), (new_origin, new_amount, BoolVal(True))],
        [], IntVal(0), limit_one, year, "single", "cents",
    )
    carried_old = If(
        IntVal(year + 1) - old_origin <= ADOPTION_CARRYFORWARD_YEARS,
        first["remPrior"][0],
        IntVal(0),
    )
    carried_new = If(
        IntVal(year + 1) - new_origin <= ADOPTION_CARRYFORWARD_YEARS,
        first["remPrior"][1],
        IntVal(0),
    )
    second = form_8839_model(
        [(old_origin, carried_old, BoolVal(True)), (new_origin, carried_new, BoolVal(True))],
        [], IntVal(0), limit_two, year + 1, "single", "cents",
    )
    return first, second, carried_old, carried_new


def _prove_adoption_window() -> None:
    old_origin, new_origin = Ints("f8839OldOrigin f8839NewOrigin")
    old_amount, new_amount = Ints("f8839OldAmount f8839NewAmount")
    limit_one, limit_two = Ints("f8839LimitOne f8839LimitTwo")
    for year in sorted(ADOPTION_PARAMS)[:-1]:
        bounds = [
            old_amount >= 0, new_amount >= 0, limit_one >= 0, limit_two >= 0,
            old_origin < new_origin, new_origin < IntVal(year),
        ]
        first, second, carried_old, carried_new = _adoption_chain(
            year, old_origin, new_origin, old_amount, new_amount, limit_one, limit_two,
        )
        accounted = (
            sum(
                (y[key] for y in (first, second)
                 for key in ("nonrefundableCreditCents", "lapsedCarryforwardCents", "expiredCarryforwardCents")),
                IntVal(0),
            )
            + second["carryforwardOutCents"]
        )
        fifo = Implies(
            And(
                second["usedPrior"][1] > 0,
                IntVal(year + 1) - old_origin <= ADOPTION_CARRYFORWARD_YEARS,
            ),
            first["usedPrior"][0] + second["usedPrior"][0] == old_amount,
        )
        handoff = And(
            first["carryforwardOutCents"] == carried_old + carried_new,
            second["carryforwardInCents"] == carried_old + carried_new,
        )
        prove(
            f"Form 8839 {year} two-vintage multi-year conservation, handoff and FIFO ordering",
            [*bounds, Not(And(accounted == old_amount + new_amount, handoff, fifo))],
        )
        fifth = form_8839_model(
            [(IntVal(year - ADOPTION_CARRYFORWARD_YEARS), old_amount, BoolVal(True))],
            [], IntVal(0), limit_one, year, "single", "cents",
        )
        sixth = form_8839_model(
            [(IntVal(year - ADOPTION_CARRYFORWARD_YEARS), old_amount, BoolVal(True))],
            [], IntVal(0), limit_one, year + 1, "single", "cents",
        )
        prove(
            f"Form 8839 {year} fifth-year lapse and sixth-year expiry",
            [
                old_amount >= 0, limit_one >= 0,
                Not(And(
                    fifth["nonrefundableCreditCents"] + fifth["lapsedCarryforwardCents"] == old_amount,
                    fifth["carryforwardOutCents"] == 0,
                    sixth["expiredCarryforwardCents"] == old_amount,
                    sixth["nonrefundableCreditCents"] == 0,
                    sixth["carryforwardOutCents"] == 0,
                )),
            ],
        )
    first_mut = form_8839_model(
        [(IntVal(2019), old_amount, BoolVal(True))], [], IntVal(0), limit_one, 2024, "single", "cents",
    )
    second_mut = form_8839_model(
        [(IntVal(2019), first_mut["remPrior"][0], BoolVal(True))],
        [], IntVal(0), limit_two, 2025, "single", "cents",
    )
    spent = (
        first_mut["nonrefundableCreditCents"] + first_mut["lapsedCarryforwardCents"]
        + second_mut["nonrefundableCreditCents"] + second_mut["expiredCarryforwardCents"]
    )
    expect_counterexample("Form 8839 reseeds a lapsed fifth-year vintage", [
        old_amount > 0, limit_one >= 0, limit_two >= 0, Not(spent == old_amount),
    ])


def _adoption_summary(model, origins, year):
    rem_vals = [simplify(model["remPrior"][i]) for i in range(len(origins))]
    origin_vals = [simplify(origin) for origin in origins]
    return {
        "nonrefundableCreditCents": simplify(model["nonrefundableCreditCents"]).as_long(),
        "lapsedCarryforwardCents": simplify(model["lapsedCarryforwardCents"]).as_long(),
        "expiredCarryforwardCents": simplify(model["expiredCarryforwardCents"]).as_long(),
        "carryforwardOutCents": simplify(model["carryforwardOutCents"]).as_long(),
        "carryforwardsOut": [
            {
                "originYear": origin_vals[i].as_long(),
                "amountCents": rem_vals[i].as_long(),
                "fromPriorJointReturn": True,
            }
            for i in range(len(origins))
            if rem_vals[i].as_long() > 0 and year + 1 - origin_vals[i].as_long() <= ADOPTION_CARRYFORWARD_YEARS
        ],
    }


def _adoption_chain_expected(witness) -> list[dict]:
    year, old_origin, new_origin, old_amount, new_amount, limit_one, limit_two = witness
    first, second, _, _ = _adoption_chain(
        year,
        IntVal(old_origin),
        IntVal(new_origin),
        IntVal(old_amount),
        IntVal(new_amount),
        IntVal(limit_one),
        IntVal(limit_two),
    )
    origins = [IntVal(old_origin), IntVal(new_origin)]
    return [_adoption_summary(first, origins, year), _adoption_summary(second, origins, year + 1)]


def _run_continuity_bun(action: str, rows: tuple | None = None) -> object:
    runner = Path(__file__).with_name("bun_sync_continuity.js")
    payload: dict[str, object] = {"action": action}
    if rows is not None:
        payload["rows"] = rows
    output = subprocess.check_output(["bun", str(runner)], cwd=ROOT, input=json.dumps(payload), text=True)
    return json.loads(output)


def _replay_mortgage_ladder() -> None:
    actual = _run_continuity_bun("mortgage_ladder", MORTGAGE_WITNESSES)
    expected = []
    for witness in MORTGAGE_WITNESSES:
        m = _mortgage_ladder(*map(IntVal, witness))
        expected.append([
            simplify(m[key]).as_long() for key in ("next_three", "next_two", "next_one", "expired", "used")
        ])
    if actual != expected:
        raise ValueError(f"Form 8396 ladder model disagrees with finalizeForm8396Credit: {actual} != {expected}")


def _replay_adoption_chain() -> None:
    actual = _run_continuity_bun("adoption_chain", ADOPTION_WITNESSES)
    expected = [_adoption_chain_expected(witness) for witness in ADOPTION_WITNESSES]
    if actual != expected:
        raise ValueError(f"Form 8839 multi-year chain disagrees with calculateAdoptionCredit: {actual} != {expected}")


def _replay_investment_interest() -> None:
    actual = _run_continuity_bun("investment_interest", INTEREST_WITNESSES)
    expected = [
        [simplify(v).as_long() for v in _interest_years(*map(IntVal, witness))] for witness in INTEREST_WITNESSES
    ]
    if actual != expected:
        raise ValueError(f"Investment interest model disagrees with rollForward: {actual} != {expected}")


def _replay() -> None:
    actual = _run_continuity_bun("deferred_credits")
    expected = [[101, 202, 909, 606, 808, 909, 1111, 1771000], [101, 202, 505, 0, 808, 909, 1111, 0]]
    if actual != expected:
        raise ValueError(f"Deferred carryforward replay did not conserve balances: {actual}")


def prove_deferred_credits() -> None:
    _prove_investment_interest()
    _prove_mortgage_ladder()
    _prove_adoption_window()
    _replay()
    _replay_investment_interest()
    _replay_mortgage_ladder()
    _replay_adoption_chain()
