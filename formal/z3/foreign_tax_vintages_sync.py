"""IRC 904(c) carryforward vintages: ten succeeding years, oldest first, one ledger per Form 1116 category."""

from __future__ import annotations

from z3 import And, BoolVal, If, Implies, Int, Ints, IntVal, Not, Sum

from common import _line_nonneg, _max0, _min2, concrete_values, expect_counterexample, prove

CARRYFORWARD_YEARS = 10
MODES = ("cents", "wholeDollar")


def expired(return_year, vintage_year, *, window: int = CARRYFORWARD_YEARS):
    return return_year - vintage_year > window


def oldest_first(amounts, needed, *, reverse: bool = False):
    """Each vintage covers what the older ones could not, so its use never depends on a newer one."""
    def older(index):
        return amounts[index + 1:] if reverse else amounts[:index]

    return [_min2(amount, _max0(needed - Sum([IntVal(0), *older(index)]))) for index, amount in enumerate(amounts)]


def settlement(paid, allowed):
    """Credit above the current year's tax came from carryforwards. Current tax above the credit carries out."""
    return {"applied": _max0(allowed - paid), "excess": _max0(paid - allowed)}


def expected(case: dict) -> dict | None:
    entries = [entry for entry in case["entries"] if entry[0] == case["basket"]] if case["entries"] is not None else None
    if entries is None or (not entries and case["scalar"] > 0):
        return None
    years = list(dict.fromkeys(year for _, year, _ in entries))
    rounded = concrete_values({
        str(year): _line_nonneg(Sum([IntVal(0), *(IntVal(amount) for _, entry_year, amount in entries if entry_year == year)]), case["mode"])
        for year in years
    })
    held = [(year, rounded[str(year)]) for year in years if rounded[str(year)] > 0]
    lapsed = concrete_values({str(year): expired(IntVal(case["year"]), IntVal(year)) for year, _ in held})
    gone = [[year, amount] for year, amount in held if lapsed[str(year)]]
    active = sorted((year, amount) for year, amount in held if not lapsed[str(year)])
    flow = settlement(IntVal(case["paid"]), IntVal(case["allowed"]))
    used = oldest_first([IntVal(amount) for _, amount in active], flow["applied"])
    values = concrete_values({**flow, **{f"left{index}": amount - used[index] for index, (_, amount) in enumerate(active)}})
    remaining = [[year, values[f"left{index}"]] for index, (year, _) in enumerate(active)] + [[case["year"], values["excess"]]]
    gone_cents = sum(amount for _, amount in gone)
    return {
        "priorCents": sum(amount for _, amount in active),
        "expiredCents": gone_cents,
        "vintages": {
            "expiredVintages": gone, "expiredCents": gone_cents, "appliedCarryforwardCents": values["applied"],
            "currentExcessCents": values["excess"], "remainingVintages": [entry for entry in remaining if entry[1] > 0],
        },
        "expiredNoticeCents": gone_cents,
    }


def _row(entries, paid=100_000, allowed=100_000, **fields) -> dict:
    return {"year": 2025, "mode": "cents", "basket": "passive", "scalar": 0, "entries": entries, "paid": paid, "allowed": allowed, **fields}


def cases() -> list[dict]:
    def passive(*pairs):
        return [["passive", year, amount] for year, amount in pairs]

    ledger = passive((2014, 10_000), (2020, 30_000), (2015, 20_000), (2020, 10_000), (2024, 0)) + [["general", 2023, 50_000]]
    rows = [_row(None, scalar=scalar) for scalar in (0, 1)]
    rows += [_row(entries, scalar=scalar) for entries in ([], [["general", 2023, 500]], passive((2023, 500))) for scalar in (0, 1, 2)]
    rows += [_row(ledger, basket=basket) for basket in ("passive", "general", "foreignBranch", "section951a")]
    rows += [_row(ledger, paid=10_000, allowed=10_000 + applied) for applied in (0, 1, 19_999, 20_000, 20_001, 59_999, 60_000)]
    rows += [_row(ledger, paid=10_000 + excess, allowed=10_000) for excess in (1, 2, 5_000)]
    for year in (2022, 2025, 2026):
        rows += [_row(passive((year - age, 700)), year=year, paid=100, allowed=100 + used) for age in (1, 9, 10, 11, 12) for used in (0, 1, 700)]
    rows += [_row(passive((2014, amount), (2024, amount)), paid=5, allowed=5) for amount in (0, 1, 2)]
    rows += [_row(passive((2012, 7), (2013, 11), (2014, 13)), paid=5, allowed=5)]
    for mode in MODES:
        rows += [
            _row(passive((2024, amount), (2014, amount)), mode=mode, paid=0, allowed=0) for amount in (1, 49, 50, 51, 149, 150)
        ] + [_row(passive((2024, 30), (2024, 30), (2023, 49)), mode=mode, paid=0, allowed=100)]
    return rows


def proof() -> None:
    a, b, c, need, paid, allowed = Ints("ftv_a ftv_b ftv_c ftv_need ftv_paid ftv_allowed")
    amounts = [a, b, c]
    held = [amount >= 0 for amount in amounts] + [need >= 0, need <= a + b + c]
    used = oldest_first(amounts, need)
    prove("IRC 904(c) vintages conserve the credit and never use a newer year before an older one runs out", [*held, Not(And(
        Sum(used) == need, *(And(use >= 0, use <= amount) for use, amount in zip(used, amounts, strict=True)),
        Implies(used[1] > 0, used[0] == a), Implies(used[2] > 0, And(used[0] == a, used[1] == b)),
    ))])
    newest = oldest_first(amounts, need, reverse=True)
    expect_counterexample("newest vintage used while an older one remains", [*held, newest[2] > 0, newest[0] < a])
    flow = settlement(paid, allowed)
    prove("a year either uses carryforwards or adds one", [paid >= 0, allowed >= 0, Not(And(
        paid + flow["applied"] == allowed + flow["excess"], If(flow["applied"] > 0, flow["excess"] == 0, BoolVal(True)),
    ))])
    year, vintage = Int("ftv_year"), Int("ftv_vintage")
    prove("a vintage is usable in exactly ten succeeding years", [vintage < year, expired(year, vintage) != (year >= vintage + 11)])
    expect_counterexample("an eleventh carryforward year", [vintage < year, expired(year, vintage), Not(expired(year, vintage, window=11))])
