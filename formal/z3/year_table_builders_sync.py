"""Published federal year tables, proofs, and certified Bun-sync cases for src/tax/core/params-years-builders.ts."""

from __future__ import annotations

from z3 import And, If, Implies, Ints, IntVal, Not

from capital_assets_sync_common import bounded, scalar
from common import _max0, expect_counterexample, prove, z3_round_half_up_nonneg
from individual_return_sync_common import STATUSES

RATES = (0.10, 0.12, 0.22, 0.24, 0.32, 0.35, 0.37)
CARE_STAGES_PRE_2026 = ((1_500_000, 200_000, 20),)
CARE_STAGES_2026 = ((1_500_000, 200_000, 35), (7_500_000, 200_000, 20))
CARE_STAGES_2026_JOINT = ((1_500_000, 200_000, 35), (15_000_000, 400_000, 20))
MUTANTS = ("single_stage", "no_floor")


def care_percentage_z3(agi, stages, start: int, mutant: str | None = None):
    """IRC 21(a)(2): one point per step or part of a step above each stage threshold, down to that stage's floor."""
    percent = IntVal(start)
    for at, step, floor in stages[:1] if mutant == "single_stage" else stages:
        steps = (_max0(agi - at) + step - 1) / step
        lowered = percent - steps
        percent = If(agi > at, lowered if mutant == "no_floor" else If(lowered > floor, lowered, floor), percent)
    return percent


def cents_z3(ten_thousandths):
    """Dollar amounts carried to four decimals, half-up to the cent."""
    return z3_round_half_up_nonneg(ten_thousandths, 100)


def prove_year_table_builders_sync() -> None:
    agi, amount = Ints("yt_agi yt_ten_thousandths")
    dom = [bounded(0, 100_000_000, agi)]
    for label, stages, end in (("general", CARE_STAGES_2026, 10_300_000), ("joint", CARE_STAGES_2026_JOINT, 20_600_000)):
        def care_law(mutant: str | None, m_stages=stages, m_end: int = end):
            percent = care_percentage_z3(agi, m_stages, 50, mutant)
            return And(percent <= 50, percent >= 20, Implies(agi <= 1_500_000, percent == 50), Implies(agi > m_end, percent == 20))

        prove(f"2026 dependent-care percentage falls from 50 to 20 {label}", [*dom, Not(care_law(None))])
        for mutant in MUTANTS:
            expect_counterexample(f"2026 dependent-care percentage {label} {mutant}", [*dom, Not(care_law(mutant))])
    prove("dollar parameters land on the nearest cent", [amount >= 0, Not(And(100 * cents_z3(amount) - amount <= 50, amount - 100 * cents_z3(amount) < 50))])
    senior = _max0(IntVal(600_000) - z3_round_half_up_nonneg(_max0(agi - 7_500_000) * 6, 100))
    prove("senior deduction is gone at 175,000 of modified AGI", [*dom, Not(And(senior <= 600_000, Implies(agi >= 17_500_000, senior == 0)))])


def _brackets(edges, rates) -> list[dict]:
    return [{"upToCents": edge, "rate": rate} for edge, rate in zip((*edges, None), rates, strict=True)]


def _care(exclusion: int, percent: int, separate: bool, stages) -> dict:
    return {
        "oneLimit": 300_000, "twoLimit": 600_000, "exclLimit": exclusion, "deemedOne": 25_000, "deemedTwo": 50_000, "maxRate": percent, "mfsNeedsEx": separate,
        "stages": [{"at": at, "step": step, "floor": floor} for at, step, floor in stages],
    }


def _capped(allowed: bool, most: int, at: int, drop: int) -> dict:
    return {"ok": allowed, "max": most, "at": at, "step": 100_000, "drop": drop}


def _schedule_1a(status: str, charity: int) -> dict:
    joint, separate = status == "mfj", status == "mfs"
    start = 30_000_000 if joint else 15_000_000
    none = _capped(False, 0, 0, 0)
    return {
        "tips": none if separate else _capped(True, 2_500_000, start, 10_000),
        "overtime": none if separate else _capped(True, 2_500_000 if joint else 1_250_000, start, 10_000),
        "senior": {"ok": not separate, "per": 0 if separate else 600_000, "maxN": 0 if separate else 2 if joint else 1, "at": 0 if separate else start // 2, "rate": 0.06},
        "auto": _capped(True, 1_000_000, 20_000_000 if joint else 10_000_000, 20_000), "charityCap": charity,
    }


def _tables() -> dict:
    return {
        "rates": list(RATES),
        "fixedSalt": {status: {"capCents": 500_000 if status == "mfs" else 1_000_000, "floorCents": 500_000 if status == "mfs" else 1_000_000} for status in STATUSES},
        "carePre2026": {status: _care(250_000 if status == "mfs" else 500_000, 35, status == "mfs", CARE_STAGES_PRE_2026) for status in STATUSES},
        "care2026": {
            status: _care(375_000 if status == "mfs" else 750_000, 50, status == "mfs", CARE_STAGES_2026_JOINT if status == "mfj" else CARE_STAGES_2026) for status in STATUSES
        },
        "scheduleOneA2025": {status: _schedule_1a(status, 0) for status in STATUSES},
        "scheduleOneA2026": {status: _schedule_1a(status, 200_000 if status == "mfj" else 100_000) for status in STATUSES},
    }


def year_table_builders_sync_expected(case: dict):
    if case["kind"] == "tables":
        return _tables()
    if case["kind"] == "dollars":
        whole, _, decimals = case["dollars"].partition(".")
        return scalar(cents_z3(IntVal(int(whole + decimals.ljust(4, "0")))))
    if case["kind"] == "salt":
        limit = {"thresholdCents": case["threshold"] * 100, "rate": case["rate"]}
        return {"capCents": case["cap"] * 100, "floorCents": case["floor"] * 100, "phaseDown": {**limit, **({"separateReturnHalf": True} if case.get("half") else {})}}
    if case["kind"] == "aged":
        return {status: 100 * (case["married"] if status in ("mfj", "mfs") else case["unmarried"]) for status in STATUSES}
    ordinary, gains = ([edge * 100 for edge in case[key]] for key in ("ordinary", "gains"))
    (threshold, phase_in), (exemption, phaseout, rate28) = case["qbi"], case["amt"]
    return {
        "standardDeductionCents": case["standard"] * 100, "ordinaryBrackets": _brackets(ordinary, RATES), "ltcgBrackets": _brackets(gains, (0, 0.15, 0.2)),
        "qbiThresholdCents": threshold * 100, "qbiPhaseInRangeCents": phase_in * 100,
        "amt": {"exemptionCents": exemption * 100, "phaseoutThresholdCents": phaseout * 100, "rate28ThresholdCents": rate28 * 100},
    }


def year_table_builders_sync_cases() -> list[dict]:
    salt = {"kind": "salt", "cap": 40_400, "floor": 10_000, "threshold": 505_000, "rate": 0.3}
    return [
        {"kind": "tables"}, *[{"kind": "dollars", "dollars": text} for text in ("0", "0.29", "1.15", "9932.4", "10918.2", "1000000", "0.005", "0.0049")],
        salt, {**salt, "half": False}, {**salt, "half": True}, {"kind": "aged", "married": 1_650, "unmarried": 2_050},
        {
            "kind": "status", "standard": 16_100, "ordinary": [12_400, 50_400, 105_700, 201_775, 256_225, 640_600], "gains": [49_450, 545_500],
            "qbi": [201_750, 75_000], "amt": [90_100, 500_000, 244_500],
        },
    ]
