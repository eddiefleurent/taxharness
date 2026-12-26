"""Certified Bun-sync cases for src/tax/form-4684.ts."""

from __future__ import annotations

from common import ROUNDING_MODES


def _prop(basis: int, reimbursed: int, before: int, after: int, acquired: str | None = None, description: str | None = None) -> dict:
    return {
        "costOrAdjustedBasisCents": basis, "insuranceOrReimbursementCents": reimbursed, "fmvBeforeCents": before, "fmvAfterCents": after,
        **({"dateAcquired": acquired} if acquired else {}), **({"description": description} if description else {}),
    }


def _event(*properties: dict, federal: bool = True, state: bool = False, qualified: bool = False, elect: bool = False, relief: int = 0, included: bool = False, **extra) -> dict:
    return {
        "federallyDeclaredDisaster": federal, "stateDeclaredDisaster": state, "isQualifiedDisasterLoss": qualified, "electPriorYear165i": elect,
        "irc139ReliefCents": relief, "insuranceIncludesIrc139Relief": included, "properties": list(properties), **extra,
    }


def _theft(basis: int, reimbursed: int, before: int, after: int, term: str = "long", category: str = "business", profit: bool = True, total: bool = False, **extra) -> dict:
    return {**_prop(basis, reimbursed, before, after), "holdingPeriod": term, "propertyCategory": category, "profitMotivated": profit, "isTotalLossOrTheft": total, **extra}


def form_4684_casualty_sync_cases() -> list[dict]:
    def case(section_a=(), section_b=(), relief: int = 0, agi: int = 7_000_055, year: int = 2025, mode: str = "cents", offsets: dict | None = None) -> dict:
        entry = {"sectionAEvents": list(section_a), "sectionBEvents": list(section_b), "irc139DisasterReliefCents": relief}
        return {"input": entry, "agi": agi, "taxYear": year, "mode": mode, "offsets": offsets}

    loss = _prop(2_000_050, 300_049, 5_000_000, 1_000_000, "2020-03-01", "Home")
    small_loss = _prop(900_000, 0, 700_075, 100_000)
    long_gain = _prop(100_000, 700_150, 900_000, 50_000, "2019-01-01", "Boat")
    short_gain = _prop(200_000, 533_350, 600_000, 20_000, "2024-09-15")
    dated = {"disasterDate": "2025-08-01", "femaDisasterCode": "DR-4827-FL", "description": "Storm"}
    one_cent_loss, one_cent_gain = _prop(1, 0, 1, 0), _prop(500, 501, 9_000, 3_000)
    flags = [
        dict(federal=federal, state=state, qualified=qualified, elect=elect)
        for federal in (True, False) for state in (True, False) for qualified in (True, False) for elect in (True, False)
    ]
    rows = [
        {**case(), "input": None}, case(), case(relief=1), case(relief=5_000), case([_event(one_cent_loss)]), case([], [_theft(1, 0, 1, 0)]),
        case([_event(_prop(0, 0, 0, 0), federal=False)]), case([_event(one_cent_gain)]), case([], [_theft(500, 501, 9_000, 3_000)]),
        case([_event(_prop(10_001, 0, 90_000, 0))], agi=0), case([_event(_prop(10_001, 0, 90_000, 0), federal=False)]), case([_event(_prop(10_000, 0, 90_000, 0), federal=False)]),
        case([_event(_prop(50_001, 0, 90_000, 0), qualified=True)]), case([_event(_prop(50_000, 0, 90_000, 0), qualified=True)]),
        case([], [_theft(1, 0, 1, 0, profit=False)]), case([], [_theft(0, 0, 0, 0, profit=False)]), case([], [_theft(500, 0, 400, 400, profit=False)]),
        case([_event(_prop(500, 900, 400, 100), relief=1, included=True)]), case([_event(_prop(500, 900, 400, 100), relief=0, included=True)]),
        case([_event(_prop(500, 900, 400, 100), relief=300, included=False)]), case([], [_theft(500, 501, 9_000, 3_000, total=True)]),
        case([_event(_prop(500, 501, 0, 0, "2025-01-02"), disasterDate="2025-08-01")]),
        case([_event(_prop(500, 501, 0, 0, "2025-01-02"), _prop(500, 501, 0, 0), disasterDate="2025-08-01")]),
        *[case([_event(small_loss, federal=False, state=True), _event(long_gain)], year=year) for year in (2025, 2026)],
    ]
    for mode in ROUNDING_MODES:
        for year in (2024, 2025, 2026):
            rows += [case([_event(loss, small_loss, **flag, **dated)], year=year, mode=mode) for flag in flags]
            rows.append(case([_event(loss, qualified=True), _event(small_loss), _event(small_loss, federal=False, state=True), _event(loss, federal=False), _event(long_gain, **dated)], year=year, mode=mode))
        rows += [case([_event(long_gain, short_gain, **flag, **dated), _event(small_loss, federal=False)], mode=mode) for flag in flags[:10]]
        rows += [
            case([_event(short_gain, **dated), _event(small_loss)], mode=mode), case([_event(long_gain, **dated), _event(small_loss)], mode=mode),
            case([_event(long_gain, short_gain, short_gain, **dated)], mode=mode, offsets={"sectionACents": 400_075, "sectionBShortTermCents": 0, "sectionBLongTermCents": 0}),
            case([_event(long_gain, short_gain, **dated)], mode=mode, offsets={"sectionACents": 90_000_000, "sectionBShortTermCents": 5, "sectionBLongTermCents": 7}),
            case([_event(_prop(1_000_000, 0, 1_300_000, 0), relief=123_456)], relief=50_050, mode=mode, agi=-50_000),
            case([_event(_prop(100_000, 900_000, 0, 0), _prop(800_000, 500_000, 700_000, 0), _prop(50_000, 60_000, 0, 0), relief=1_250_050, included=True)], mode=mode),
            case([_event(_prop(10_000, 600_000, 0, 0)), _event(_prop(600_000, 0, 600_000, 0))], mode=mode),
            case([_event(_prop(5_000_000, 0, 6_000_000, 0))], mode=mode, agi=900_000_000), case([_event(_prop(5_000_000, 0, 6_000_000, 0))], mode=mode, agi=0),
            case([_event(_prop(700_000, 0, 900_000, 0), qualified=True), _event(_prop(700_000, 0, 900_000, 0)), _event(_prop(0, 400_000, 0, 0))], mode=mode),
            case([_event(_prop(700_000, 0, 900_000, 0), qualified=True), _event(_prop(0, 400_000, 0, 0))], mode=mode),
        ]
        rows += [
            case([_event(_prop(10_000, 400_000, 0, 0, acquired), _prop(10_000, 200_000, 0, 0, "2001-01-01"), **({"disasterDate": when} if when else {}))], mode=mode)
            for acquired, when in ((None, "2025-08-01"), ("2024-08-01", None), ("2024-08-01", "2025-08-01"), ("2024-08-01", "2025-08-02"), ("2025-09-01", "2025-08-01"), ("2025-08-01", "2025-08-01"))
        ]
        kinds = [(term, category) for term in ("short", "long") for category in ("income_producing", "business")]
        every = [_theft(1_000_000 + 77_777 * index, 100_049, 900_000 + 99_999 * index, 120_000, term, category) for index, (term, category) in enumerate(kinds)]
        gains = [_theft(100_000, 1_600_150, 5_000, 1_000, term) for term in ("short", "long")]
        rows += [case([], group, mode=mode) for group in (every, [*every, *gains], [*every, *gains, *gains], gains, every[:2], every[2:], [every[2], gains[1]], [every[3], gains[1]])]
        rows += [
            case([], [*every, *gains], mode=mode, offsets={"sectionACents": 10, "sectionBShortTermCents": 300_050, "sectionBLongTermCents": 200_050}),
            case([], gains, mode=mode, offsets={"sectionACents": 0, "sectionBShortTermCents": 90_000_000, "sectionBLongTermCents": 90_000_000}),
            case([], [_theft(500_000, 0, 700_000, 0, "long", "income_producing"), _theft(100_000, 600_000, 0, 0)], mode=mode),
            case([], [_theft(500_000, 0, 700_000, 0, total=True, profit=profit, dateAcquired="2020-01-01", discoveryYear=2025, description="Tools") for profit in (True, False)], mode=mode),
            case([], [_theft(500_000, 50_000, 300_000, 0, total=total) for total in (True, False)], mode=mode),
        ]
    return rows
