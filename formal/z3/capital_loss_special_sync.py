"""Full Z3 model, proofs, and certified Bun-sync cases for src/tax/capital-loss-special.ts."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not, Or

from common import ROUNDING_MODES, _line_nonneg, concrete_values, expect_counterexample, prove
from sync_dates import date_before_z3, date_key_z3, valid_date_z3

TERM_CODES = {None: 0, "short": 1, "long": 2}
MUTANTS = ("inclusive_anniversary", "ignore_acquired_date", "bad_debt_as_long_term", "positive_schedule_d_sign")


def _worthless_is_long(entry: dict, tax_year, mutant: str | None):
    threshold = (tax_year - 1) * 10_000 + 1231
    key = date_key_z3(entry["date"])
    by_date = key <= threshold if mutant == "inclusive_anniversary" else key < threshold
    has_date = BoolVal(False) if mutant == "ignore_acquired_date" else entry["dated"]
    return If(has_date, by_date, entry["term"] != 1)


def _total(amounts: list):
    return sum(amounts, IntVal(0))


def capital_loss_special_full_model(worthless: list[dict], debts: list[dict], tax_year, mode: str, mutant: str | None = None):
    losses = [_line_nonneg(entry["basis"], mode) for entry in worthless]
    is_long = [_worthless_is_long(entry, tax_year, mutant) for entry in worthless]
    debt_losses = [_line_nonneg(entry["basis"], mode) for entry in debts]
    long_loss = _total([If(flag, loss, 0) for flag, loss in zip(is_long, losses, strict=True)])
    short_loss = _total([If(flag, 0, loss) for flag, loss in zip(is_long, losses, strict=True)])
    debt_loss = _total(debt_losses)
    if mutant == "bad_debt_as_long_term":
        schedule_short, schedule_long = -short_loss, -(long_loss + debt_loss)
    else:
        schedule_short, schedule_long = -(short_loss + debt_loss), -long_loss
    if mutant == "positive_schedule_d_sign":
        schedule_short = -schedule_short
    kept = [loss > 0 for loss in losses]
    kept_debts = [loss > 0 for loss in debt_losses]
    totals = dict(
        present=Or(*kept, *kept_debts),
        worthlessShortTermLossCents=short_loss,
        worthlessLongTermLossCents=long_loss,
        badDebtShortTermLossCents=debt_loss,
        scheduleDShortTermLossCents=schedule_short,
        scheduleDLongTermLossCents=schedule_long,
        worthlessWarningCents=If(Or(*kept), short_loss + long_loss, -1),
        badDebtWarningCents=If(Or(*kept_debts), debt_loss, -1),
    )
    rows = [dict(kept=k, isLong=flag, lossCents=loss) for k, flag, loss in zip(kept, is_long, losses, strict=True)]
    debt_rows = [dict(kept=k, lossCents=loss) for k, loss in zip(kept_debts, debt_losses, strict=True)]
    # IRC 165(g) deems the sale on December 31, so "more than one year" means bought before the prior December 31.
    anniversary = (tax_year - 1, IntVal(12), IntVal(31))
    law = And(
        *[Implies(entry["dated"], flag == date_before_z3(entry["date"], anniversary)) for entry, flag in zip(worthless, is_long, strict=True)],
        *[Implies(Not(entry["dated"]), flag == (entry["term"] != 1)) for entry, flag in zip(worthless, is_long, strict=True)],
        schedule_short <= -debt_loss,
        schedule_long <= 0,
        -(schedule_short + schedule_long) == _total(losses) + debt_loss,
        Implies(_total(losses) == 0, schedule_long == 0),
        totals["present"] == (schedule_short + schedule_long != 0),
    )
    return totals, rows, debt_rows, law


def prove_capital_loss_special_sync() -> None:
    tax_year = Ints("cls_ty")[0]
    b1, y1, m1, d1, t1, b2, y2, m2, d2, t2, e1, e2 = Ints(
        "cls_b1 cls_y1 cls_m1 cls_d1 cls_t1 cls_b2 cls_y2 cls_m2 cls_d2 cls_t2 cls_e1 cls_e2"
    )
    worthless = [
        dict(basis=b1, date=(y1, m1, d1), dated=Bool("cls_h1"), term=t1),
        dict(basis=b2, date=(y2, m2, d2), dated=Bool("cls_h2"), term=t2),
    ]
    debts = [dict(basis=e1), dict(basis=e2)]
    dom = [
        And(tax_year >= 2022, tax_year <= 2026),
        *[And(x >= 0, x <= 50_000_000) for x in (b1, b2, e1, e2)],
        *[And(x >= 0, x <= 2) for x in (t1, t2)],
        *[And(y >= 1950, y <= 2026) for y in (y1, y2)],
        valid_date_z3(y1, m1, d1),
        valid_date_z3(y2, m2, d2),
    ]
    for mode in ROUNDING_MODES:
        *_, law = capital_loss_special_full_model(worthless, debts, tax_year, mode)
        prove(f"capital-loss-special full {mode}", [*dom, Not(law)])
        for mutant in MUTANTS:
            *_, broken = capital_loss_special_full_model(worthless, debts, tax_year, mode, mutant)
            expect_counterexample(f"capital-loss-special full {mode} {mutant}", [*dom, Not(broken)])


def capital_loss_special_sync_cases() -> list[dict]:
    anniversary = [
        {"basis": 100_000, "date": [2024, 12, 30], "term": "short"},
        {"basis": 200_050, "date": [2024, 12, 31], "term": "long"},
        {"basis": 300_000, "date": [2025, 1, 1]},
        {"basis": 400_000, "date": [2023, 6, 15], "term": "short"},
    ]
    base = [
        {},
        {"worthless": [], "debts": []},
        {"worthless": [{"basis": 0}], "debts": [{"basis": 0}]},
        {"worthless": anniversary},
        {"worthless": [{**anniversary[0]}], "year": 2024},
        {"worthless": [{"basis": 70_000}, {"basis": 80_000, "term": "short"}, {"basis": 90_000, "term": "long"}]},
        {"worthless": [{"basis": 60_000, "date": "unknown", "term": "short"}, {"basis": 65_000, "date": "unknown"}]},
        {"debts": [{"basis": 250_050, "desc": "Loan to supplier", "loaned": True}, {"basis": 0}, {"basis": 10_000}]},
        {"worthless": [{"basis": 1}]},
        {"worthless": [{"basis": 1, "term": "short"}]},
        {"debts": [{"basis": 1, "desc": "   "}]},
        {"worthless": [{"basis": 0}, {"basis": 150_000, "date": [2025, 3, 1]}], "debts": [{"basis": 75_000}]},
        {"worthless": [{"basis": 150_000}], "debts": [{"basis": 0}]},
        {"worthless": [{"basis": 0}], "debts": [{"basis": 150_000}]},
    ]
    return [{"mode": mode, "year": 2025, **row} for mode in ROUNDING_MODES for row in base]


def _entry_z3(entry: dict) -> dict:
    raw = entry.get("date")
    dated = isinstance(raw, list)
    return dict(
        basis=IntVal(entry["basis"]),
        date=tuple(IntVal(part) for part in (raw if dated else (2000, 1, 1))),
        dated=BoolVal(dated),
        term=IntVal(TERM_CODES[entry.get("term")]),
    )


def capital_loss_special_sync_expected(case: dict) -> dict:
    worthless = case.get("worthless") or []
    debts = case.get("debts") or []
    totals, rows, debt_rows, _ = capital_loss_special_full_model(
        [_entry_z3(entry) for entry in worthless],
        [dict(basis=IntVal(entry["basis"])) for entry in debts],
        IntVal(case["year"]),
        case["mode"],
    )
    out = concrete_values(totals)
    out["worthless"] = [
        dict(isLong=row["isLong"], lossCents=row["lossCents"], hasDate="date" in entry, deemedYear=case["year"])
        for entry, row in ((entry, concrete_values(row)) for entry, row in zip(worthless, rows, strict=True))
        if row["kept"]
    ]
    out["debts"] = [
        dict(lossCents=row["lossCents"], hasDate=bool(entry.get("loaned")), defaultDescription=not (entry.get("desc") or "").strip())
        for entry, row in ((entry, concrete_values(row)) for entry, row in zip(debts, debt_rows, strict=True))
        if row["kept"]
    ]
    return out
