"""Full Z3 model, proofs, and certified Bun-sync cases for src/tax/involuntary-conversion.ts."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not, Or

from common import ROUNDING_MODES, _line_nonneg, _max0, _min2, concrete_values, expect_counterexample, prove

PROPERTY_TYPES = ("principal_residence", "business_or_investment", "condemned_real_property", "other_personal")
RESIDENCE, BUSINESS, CONDEMNED, OTHER_PERSONAL = range(4)
SECTION_121_CAP = {"single": 25_000_000, "hoh": 25_000_000, "mfs": 25_000_000, "mfj": 50_000_000}
AMOUNT_KEYS = ("gross", "unscheduled", "basis", "expenses", "replacement")
MUTANTS = (
    "drop_disaster_gate", "drop_section121_coordination", "uncapped_section121", "recognize_without_replacement",
    "drop_basis_reduction", "condemned_two_years",
)


def involuntary_conversion_full_model(x: dict, mode: str, mutant: str | None = None):
    gross, unscheduled, basis, expenses, replacement = (_line_nonneg(x[key], mode) for key in AMOUNT_KEYS)
    kind, disaster, elect, short = x["kind"], x["disaster"], x["elect"], x["short"]
    residence = kind == RESIDENCE
    present = Or(gross != 0, unscheduled != 0, basis != 0, replacement != 0)

    eligible = residence if mutant == "drop_disaster_gate" else And(residence, disaster)
    excluded = If(eligible, _min2(gross, unscheduled), 0)
    period = If(And(residence, disaster), 4, If(kind == CONDEMNED, 2 if mutant == "condemned_two_years" else 3, 2))
    realized = _max0(gross - excluded - expenses)
    gain = _max0(realized - basis)
    entered_121 = _line_nonneg(x["entered121"], mode)
    if mutant != "uncapped_section121":
        entered_121 = _min2(entered_121, x["cap121"])
    allowed_121 = If(residence, If(x["has_entered121"], entered_121, x["home_sale121"]), 0)
    if mutant == "drop_section121_coordination":
        allowed_121 = IntVal(0)
    coordinated = _min2(gain, allowed_121)
    gain_after = _max0(gain - coordinated)
    required = _max0(realized - coordinated)
    shortfall = _max0(required - replacement)
    limited = _min2(gain_after, shortfall)
    deferred_recognition = limited if mutant == "recognize_without_replacement" else If(replacement == 0, 0, limited)
    recognized = If(elect, deferred_recognition, gain_after)
    deferred = _max0(gain_after - recognized)
    reduced = replacement if mutant == "drop_basis_reduction" else _max0(replacement - deferred)

    casualty_gain = _max0(gross - basis)
    personal = Or(residence, kind == OTHER_PERSONAL)
    business = kind == BUSINESS
    ask_short = x["ask_short"]
    fields = dict(
        conversionYear=x["year"],
        replacementPeriodYears=period,
        replacementDeadlineYear=x["year"] + period,
        grossProceedsCents=gross,
        excludedUnscheduledContentsCents=excluded,
        conversionExpensesCents=expenses,
        amountRealizedCents=realized,
        adjustedBasisCents=basis,
        realizedGainCents=gain,
        coordinatedSection121ExclusionCents=coordinated,
        gainAfterSection121Cents=gain_after,
        amountRequiredToReinvestCents=required,
        replacementPropertyCostCents=replacement,
        recognizedGainCents=recognized,
        recognizedShortTermGainCents=If(short, recognized, 0),
        recognizedLongTermGainCents=If(short, 0, recognized),
        deferredGainCents=deferred,
        replacementPropertyBasisCents=reduced,
        ineligibleContentsWarning=And(Not(eligible), unscheduled > 0),
        deadlineWarningCents=If(deferred > 0, deferred, -1),
        sectionACents=If(personal, casualty_gain, 0),
        sectionBShortTermCents=If(And(business, ask_short), casualty_gain, 0),
        sectionBLongTermCents=If(And(business, Not(ask_short)), casualty_gain, 0),
    )
    law = And(
        recognized + deferred + coordinated == gain,
        Implies(Not(And(residence, disaster)), excluded == 0),
        Implies(And(residence, disaster), excluded == _min2(gross, unscheduled)),
        period == If(And(residence, disaster), 4, If(kind == CONDEMNED, 3, 2)),
        coordinated <= If(residence, x["cap121"], 0),
        Implies(And(residence, x["has_entered121"], entered_121 >= gain, x["cap121"] >= gain), coordinated == gain),
        Implies(And(elect, replacement == 0), recognized == 0),
        Implies(And(elect, replacement >= required), recognized == 0),
        Implies(Not(elect), deferred == 0),
        Implies(elect, recognized <= shortfall),
        Implies(replacement > 0, And(deferred <= replacement, reduced == replacement - deferred)),
        Implies(replacement == 0, reduced == 0),
        fields["sectionACents"] + fields["sectionBShortTermCents"] + fields["sectionBLongTermCents"] == If(kind == CONDEMNED, 0, casualty_gain),
    )
    return present, fields, law


def prove_involuntary_conversion_sync() -> None:
    names = ("kind", "year", "entered121", "home_sale121", "cap121", *AMOUNT_KEYS)
    flags = ("disaster", "elect", "short", "ask_short", "has_entered121")
    x = {name: Ints(f"ic_{name}")[0] for name in names} | {name: Bool(f"ic_{name}") for name in flags}
    dom = [
        And(x["kind"] >= 0, x["kind"] <= 3),
        And(x["year"] >= 1990, x["year"] <= 2100),
        Or(x["cap121"] == 25_000_000, x["cap121"] == 50_000_000),
        And(x["entered121"] >= 0, x["entered121"] <= 100_000_000),
        And(x["home_sale121"] >= 0, x["home_sale121"] <= x["cap121"]),
        *[And(x[key] >= 0, x[key] <= 200_000_000) for key in AMOUNT_KEYS],
    ]
    for mode in ROUNDING_MODES:
        _, _, law = involuntary_conversion_full_model(x, mode)
        prove(f"involuntary-conversion full {mode}", [*dom, Not(law)])
        for mutant in MUTANTS:
            _, _, broken = involuntary_conversion_full_model(x, mode, mutant)
            expect_counterexample(f"involuntary-conversion full {mode} {mutant}", [*dom, Not(broken)])


def involuntary_conversion_sync_cases() -> list[dict]:
    home = {"kind": RESIDENCE, "disaster": True, "gross": 60_000_050, "basis": 20_000_000}
    shop = {"kind": BUSINESS, "disaster": False, "gross": 9_000_000, "basis": 4_000_000}
    bare = {"kind": BUSINESS, "disaster": False}
    base = [
        {"absent": True},
        {**bare},
        {**bare, "expenses": 5_000},
        *[{**bare, key: 1} for key in ("gross", "unscheduled", "basis", "replacement")],
        *[{**bare, key: 100_000} for key in ("gross", "unscheduled", "basis", "replacement")],
        {**home, "unscheduled": 1_500_000, "expenses": 400_000, "replacement": 30_000_000},
        {**home, "unscheduled": 1_500_000, "entered121": 5_000_000, "replacement": 50_000_000},
        {**home, "entered121": 90_000_000, "replacement": 1_000_000},
        {**home, "entered121": 90_000_000, "status": "mfj"},
        {**home, "homeSale121": 12_000_000, "replacement": 35_000_000, "elect": False},
        {**home, "homeSale121": 12_000_000, "entered121": 3_000_000},
        {**home, "disaster": False, "unscheduled": 1_500_000},
        {**home, "gross": 1_000_000, "unscheduled": 2_500_000},
        {**home, "gross": 9_000_000, "basis": 0, "entered121": 20_000_000},
        {**home, "kind": OTHER_PERSONAL, "homeSale121": 12_000_000, "unscheduled": 50_000, "askShort": True},
        {**shop, "replacement": 6_000_000, "short": True, "askShort": True},
        {**shop, "replacement": 9_000_000, "conversionYear": 2023},
        {**shop, "replacement": 1, "elect": False},
        {**shop, "replacement": 1},
        {**shop, "replacement": 8_999_999},
        {**shop, "basis": 0, "replacement": 2_000_000},
        {**shop, "kind": CONDEMNED, "disaster": True, "replacement": 7_000_000, "elect": False},
        {**shop, "kind": CONDEMNED, "gross": 3_000_000, "askShort": True},
        {**shop, "gross": 3_000_000, "expenses": 3_500_000, "askShort": True},
        {**home, "gross": 3_000_000, "expenses": 100_000},
        {**shop, "basis": 8_999_999},
    ]
    return [{"mode": mode, "year": 2025, "status": "single", **row} for mode in ROUNDING_MODES for row in base]


def involuntary_conversion_sync_expected(case: dict) -> dict:
    x = {key: IntVal(case.get(key, 0)) for key in AMOUNT_KEYS} | dict(
        kind=IntVal(case.get("kind", 0)),
        year=IntVal(case.get("conversionYear", case["year"])),
        disaster=BoolVal(case.get("disaster", False)),
        elect=BoolVal(case.get("elect", True)),
        short=BoolVal(case.get("short", False)),
        ask_short=BoolVal(case.get("askShort", False)),
        has_entered121=BoolVal("entered121" in case),
        entered121=IntVal(case.get("entered121", 0)),
        home_sale121=IntVal(case.get("homeSale121", 0)),
        cap121=IntVal(SECTION_121_CAP[case["status"]]),
    )
    present, fields, _ = involuntary_conversion_full_model(x, case["mode"])
    if case.get("absent") or not concrete_values({"present": present})["present"]:
        return {"present": False, "sectionACents": 0, "sectionBShortTermCents": 0, "sectionBLongTermCents": 0}
    return {"present": True, "facts": [case.get("kind", 0), case.get("disaster", False), case.get("elect", True)], **concrete_values(fields)}
