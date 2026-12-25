"""Full Z3 model, proofs, and certified Bun-sync cases for src/tax/section-1045.ts."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not, Or

from common import _max0, _min2, concrete_values, expect_counterexample, prove
from sync_dates import add_months_z3, date_before_z3, date_key_z3, ordinal_day_z3, valid_date_z3

WINDOW_DAYS = 60
PLACEHOLDER_DATE = (2000, 1, 1)
DATE_KEYS = ("acquired", "sold", "replaced")
MUTANTS = ("six_months_inclusive", "window_61_days", "window_before_sale", "ignore_qsbs_gate", "drop_basis_reduction", "defer_loss")


def _held_more_than_six_months(acquired, sold, mutant: str | None):
    target = date_key_z3(add_months_z3(acquired, 6))
    return date_key_z3(sold) >= target if mutant == "six_months_inclusive" else date_key_z3(sold) > target


def section_1045_lot_model(lot: dict, mutant: str | None = None):
    proceeds, basis, cost, adjustment = lot["proceeds"], lot["basis"], lot["cost"], lot["adjustment"]
    days = ordinal_day_z3(*lot["replaced"]) - ordinal_day_z3(*lot["sold"])
    latest = WINDOW_DAYS + 1 if mutant == "window_61_days" else WINDOW_DAYS
    in_window = days <= latest if mutant == "window_before_sale" else And(days >= 0, days <= latest)
    window = Or(Not(And(lot["has_sold"], lot["has_replaced"])), in_window)
    held = Or(Not(And(lot["has_acquired"], lot["has_sold"])), _held_more_than_six_months(lot["acquired"], lot["sold"], mutant))
    gain = proceeds - basis + adjustment
    qsbs = BoolVal(True) if mutant == "ignore_qsbs_gate" else lot["qsbs"]
    qualified = And(qsbs, held, window) if mutant == "defer_loss" else And(qsbs, gain > 0, held, window)
    recognized = If(qualified, _min2(gain, _max0(proceeds - cost)), _max0(gain))
    deferred = If(qualified, _max0(gain - recognized), 0)
    replacement_basis = cost if mutant == "drop_basis_reduction" else _max0(cost - deferred)
    already_reported = And(lot["code_r"], lot["has_adjustment"])
    rolled = And(cost > 0, Not(already_reported))
    coded = And(rolled, deferred > 0)
    row = dict(
        realizedGainCents=gain,
        replacementCostCents=cost,
        deferredGainCents=deferred,
        recognizedGainCents=recognized,
        replacementAdjustedBasisCents=replacement_basis,
        within60DayWindow=window,
        heldMoreThanSixMonths=held,
        qualified=qualified,
        relinquishedSource=If(lot["has_issuer"], 1, If(lot["has_symbol"], 2, 3)),
        replacementSource=If(lot["has_new_issuer"], 4, If(lot["has_issuer"], 1, If(lot["has_symbol"], 2, 3))),
    )
    outcome = dict(
        rolled=rolled,
        adjustmentCents=If(coded, adjustment - deferred, adjustment),
        codeB=lot["code_b"],
        codeR=Or(lot["code_r"], coded),
        notQsbsWarning=And(rolled, Not(lot["qsbs"])),
        holdingWarning=And(rolled, Not(held)),
        windowWarning=And(rolled, Not(window)),
    )
    law_held = Implies(
        And(lot["has_acquired"], lot["has_sold"]),
        held == date_before_z3(add_months_z3(lot["acquired"], 6), lot["sold"]),
    )
    dated_window = And(lot["has_sold"], lot["has_replaced"])
    law = And(
        law_held,
        Implies(dated_window, window == And(Not(date_before_z3(lot["replaced"], lot["sold"])), days <= 60)),
        Implies(And(deferred > 0, dated_window), Not(date_before_z3(lot["replaced"], lot["sold"]))),
        Implies(Not(lot["qsbs"]), deferred == 0),
        recognized + deferred == _max0(gain),
        Implies(qualified, And(gain > 0, recognized == _min2(gain, _max0(proceeds - cost)))),
        Implies(And(basis >= adjustment, qualified), deferred <= cost),
        Implies(And(basis >= adjustment, cost > 0), replacement_basis + deferred == cost),
        Implies(rolled, outcome["adjustmentCents"] == adjustment - deferred),
    )
    return row, outcome, law


def prove_section_1045_sync() -> None:
    lot: dict = {key: Ints(f"s1045_{key}")[0] for key in ("proceeds", "basis", "cost", "adjustment")}
    lot |= {key: tuple(Ints(f"s1045_{key}_y s1045_{key}_m s1045_{key}_d")) for key in DATE_KEYS}
    flags = ("qsbs", "has_adjustment", "code_b", "code_r", "has_issuer", "has_symbol", "has_new_issuer")
    lot |= {key: Bool(f"s1045_{key}") for key in (*flags, *(f"has_{key}" for key in DATE_KEYS))}
    dom = [
        *[And(lot[key] >= 0, lot[key] <= 500_000_000) for key in ("proceeds", "basis", "cost")],
        And(lot["adjustment"] >= -10_000_000, lot["adjustment"] <= 10_000_000),
        *[And(lot[key][0] >= 1990, lot[key][0] <= 2030, valid_date_z3(*lot[key])) for key in DATE_KEYS],
    ]
    _, _, law = section_1045_lot_model(lot)
    prove("section-1045 rollover eligibility and basis conservation", [*dom, Not(law)])
    for mutant in MUTANTS:
        _, _, broken = section_1045_lot_model(lot, mutant)
        expect_counterexample(f"section-1045 {mutant}", [*dom, Not(broken)])


def section_1045_sync_cases() -> list[dict]:
    base = {
        "proceeds": 9_000_000, "basis": 2_000_000, "cost": 6_000_000, "qsbs": True,
        "acquired": [2024, 8, 15], "sold": [2025, 2, 16], "replaced": [2025, 3, 1],
    }
    plain = {"proceeds": 500_000, "basis": 100_000}
    singles = [
        {**base},
        {**base, "sold": [2025, 2, 15]},
        {**base, "acquired": [2024, 3, 10], "sold": [2024, 9, 11], "replaced": [2024, 9, 11]},
        {**base, "acquired": [2024, 3, 10], "sold": [2024, 9, 10], "replaced": [2024, 9, 9]},
        {**base, "acquired": [2023, 12, 20], "sold": [2024, 6, 21], "replaced": [2024, 6, 22]},
        {**base, "acquired": [2024, 6, 5], "sold": [2024, 12, 6], "replaced": [2024, 12, 7]},
        {**base, "acquired": [2024, 6, 5], "sold": [2024, 12, 5], "replaced": [2024, 12, 7]},
        {**base, "acquired": [2020, 1, 1], "replaced": [2025, 4, 17]},
        {**base, "acquired": [2020, 1, 1], "replaced": [2025, 4, 18]},
        {**base, "acquired": [2020, 1, 1], "replaced": [2025, 2, 15]},
        {**base, "acquired": [2020, 1, 1], "sold": [2024, 1, 15], "replaced": [2024, 3, 15]},
        {**base, "acquired": None},
        {**base, "sold": None},
        {**base, "replaced": None},
        {**base, "acquired": "unknown"},
        {**base, "sold": "unknown"},
        {**base, "replaced": "unknown"},
        {**base, "qsbs": False},
        {**base, "qsbs": False, "acquired": [2025, 1, 2], "replaced": [2025, 9, 1]},
        {**base, "acquired": [2025, 1, 2]},
        {**base, "replaced": [2025, 9, 1]},
        {**base, "acquired": [2025, 1, 2], "replaced": [2025, 9, 1]},
        {**base, "basis": 9_500_000},
        {**base, "basis": 9_000_000},
        {**base, "basis": 8_999_999},
        {**base, "basis": 0},
        {**base, "cost": 9_000_000},
        {**base, "cost": 12_000_000},
        {**base, "cost": 1_000_000},
        {**base, "cost": 2_000_001},
        {**base, "basis": 0, "cost": 1},
        {**base, "acquired": [2025, 1, 2], "qsbsAcquired": [2021, 5, 5], "issuer": True, "symbol": True, "newIssuer": True},
        {**base, "symbol": True},
        {**base, "adjustment": -500_000, "code": "B"},
        {**base, "code": "R"},
        {**base, "adjustment": -500_000, "code": "R"},
        {**plain},
        {**plain, "cost": 0},
    ]
    return [
        {"lots": []},
        *({"lots": [lot]} for lot in singles),
        {"lots": [{**plain}, {**base}, {**plain, "cost": 0}, {**base, "cost": 7_500_000, "issuer": True}]},
        {"lots": [{**base}, {**base, "basis": 0, "cost": 1}]},
        {"lots": [{**base, "adjustment": -500_000, "code": "R"}, {**base, "qsbs": False}]},
    ]


def _lot_z3(lot: dict) -> dict:
    code = lot.get("code", "")
    out: dict = {key: IntVal(lot.get(key, 0)) for key in ("proceeds", "basis", "cost", "adjustment")}
    dates = {"acquired": lot.get("qsbsAcquired", lot.get("acquired")), "sold": lot.get("sold"), "replaced": lot.get("replaced")}
    for key, raw in dates.items():
        usable = isinstance(raw, list)
        out[key] = tuple(IntVal(part) for part in (raw if usable else PLACEHOLDER_DATE))
        out[f"has_{key}"] = BoolVal(usable)
    return out | dict(
        qsbs=BoolVal(lot.get("qsbs", False)),
        has_adjustment=BoolVal("adjustment" in lot),
        code_b=BoolVal("B" in code),
        code_r=BoolVal("R" in code),
        has_issuer=BoolVal(lot.get("issuer", False)),
        has_symbol=BoolVal(lot.get("symbol", False)),
        has_new_issuer=BoolVal(lot.get("newIssuer", False)),
    )


def section_1045_sync_expected(case: dict) -> dict:
    models = [section_1045_lot_model(_lot_z3(lot)) for lot in case["lots"]]
    outcomes = [concrete_values(outcome) for _, outcome, _ in models]
    rolled = [(lot, row) for lot, (row, _, _), outcome in zip(case["lots"], models, outcomes, strict=True) if outcome["rolled"]]

    def total(key: str):
        return sum((row[key] for _, row in rolled), IntVal(0))

    totals = concrete_values(dict(
        totalRealizedGainCents=total("realizedGainCents"),
        totalDeferredGainCents=total("deferredGainCents"),
        totalRecognizedGainCents=total("recognizedGainCents"),
        totalReplacementBasisCents=total("replacementAdjustedBasisCents"),
    ))
    return dict(
        lots=[{key: outcome[key] for key in ("adjustmentCents", "codeB", "codeR")} for outcome in outcomes],
        summary=dict(
            totals,
            lots=[
                dict(
                    concrete_values(row),
                    hasTackedDate=(lot.get("qsbsAcquired") or lot.get("acquired")) is not None,
                    hasReplacementDate=lot.get("replaced") is not None,
                )
                for lot, row in rolled
            ],
        ) if rolled else None,
        warnings=dict(
            {key: sum(outcome[f"{key}Warning"] for outcome in outcomes) for key in ("notQsbs", "holding", "window")},
            statementCents=totals["totalDeferredGainCents"] if totals["totalDeferredGainCents"] > 0 else -1,
        ),
    )
