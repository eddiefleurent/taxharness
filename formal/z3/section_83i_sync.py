"""Full Z3 model, proofs, and certified Bun-sync cases for src/tax/section-83i.ts."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not, Or

from common import concrete_values, expect_counterexample, prove

PLANS = ("rsu", "espp", "iso", "nso", "83i")
ABSENT = IntVal(-1)


def section_83i_full_model(box12_gg, box12_hh, has_83i_fact, has_other_fact, shortfalls: list, mutant: str | None = None):
    hh_active = box12_hh >= 0 if mutant == "warn_on_zero_hh" else box12_hh > 0
    if mutant == "any_fact_suppresses_gg":
        suppressed = Or(has_83i_fact, has_other_fact)
    elif mutant == "fact_ignored":
        suppressed = BoolVal(False)
    else:
        suppressed = has_83i_fact
    hh_reported = If(hh_active, box12_hh, ABSENT)
    gg_reported = If(And(box12_gg > 0, Not(suppressed)), box12_gg, ABSENT)
    reported = [If(amount > 0, amount, ABSENT) for amount in shortfalls]
    v_plans = shortfalls if mutant == "gg_plan_uses_code_v" else shortfalls[:-1]
    fields = dict(
        hhReportedCents=hh_reported,
        ggReportedCents=gg_reported,
        **{f"{plan}ShortfallCents": amount for plan, amount in zip(PLANS, reported, strict=True)},
        codeVCount=sum(If(amount > 0, IntVal(1), IntVal(0)) for amount in v_plans),
        codeGGCount=IntVal(0) if mutant == "gg_plan_uses_code_v" else If(shortfalls[-1] > 0, IntVal(1), IntVal(0)),
    )
    law = And(
        (hh_reported == ABSENT) == (box12_hh == 0),
        Implies(box12_hh > 0, hh_reported == box12_hh),
        Implies(has_83i_fact, gg_reported == ABSENT),
        Implies(And(box12_gg > 0, Not(has_83i_fact)), gg_reported == box12_gg),
        Implies(box12_gg == 0, gg_reported == ABSENT),
        And(*[(out == ABSENT) == (amount == 0) for out, amount in zip(reported, shortfalls, strict=True)]),
        (fields["codeGGCount"] == 1) == (shortfalls[-1] > 0),
        fields["codeVCount"] + fields["codeGGCount"] == sum(If(out >= 0, IntVal(1), IntVal(0)) for out in reported),
    )
    return fields, law


def prove_section_83i_sync() -> None:
    gg, hh, *shortfalls = Ints("s83_gg s83_hh s83_rsu s83_espp s83_iso s83_nso s83_i83")
    has_83i, has_other = Bool("s83_fact"), Bool("s83_other")
    dom = [And(x >= 0, x <= 100_000_000) for x in (gg, hh, *shortfalls)]
    _, law = section_83i_full_model(gg, hh, has_83i, has_other, shortfalls)
    prove("section-83i warning gates and code routing", [*dom, Not(law)])
    for mutant in ("warn_on_zero_hh", "any_fact_suppresses_gg", "fact_ignored", "gg_plan_uses_code_v"):
        _, broken = section_83i_full_model(gg, hh, has_83i, has_other, shortfalls, mutant)
        expect_counterexample(f"section-83i {mutant}", [*dom, Not(broken)])


def section_83i_sync_cases() -> list[dict]:
    none = [0, 0, 0, 0, 0]
    return [
        {"gg": 0, "hh": 0, "facts": [], "shortfalls": none},
        {"gg": 1, "hh": 1, "facts": [], "shortfalls": [1, 1, 1, 1, 1]},
        {"gg": 2_500_050, "hh": 7_500_025, "facts": ["rsu"], "shortfalls": [100, 0, 300, 0, 0]},
        {"gg": 2_500_050, "hh": 0, "facts": ["83i"], "shortfalls": [0, 200, 0, 400, 0]},
        {"gg": 0, "hh": 5_000, "facts": ["rsu"], "shortfalls": [0, 0, 0, 0, 123_456]},
        {"gg": 900, "hh": 0, "facts": ["rsu", "83i"], "shortfalls": [11, 22, 33, 44, 55]},
        {"gg": 0, "hh": 0, "facts": ["83i"], "shortfalls": [50, 0, 0, 0, 0]},
    ]


def section_83i_sync_expected(case: dict) -> dict:
    fields, _ = section_83i_full_model(
        IntVal(case["gg"]),
        IntVal(case["hh"]),
        BoolVal("83i" in case["facts"]),
        BoolVal(any(plan != "83i" for plan in case["facts"])),
        [IntVal(amount) for amount in case["shortfalls"]],
    )
    return concrete_values(fields)
