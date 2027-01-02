"""Z3 proofs, mutant counterexamples, and Bun sync replay for src/tax/core/health-giving-calculators.ts."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from z3 import And, Bool, BoolVal, If, Implies, Int, IntVal, Not, Or

from common import ROOT, CheckError, _max0, _min2, concrete_values, expect_counterexample, prove

LTC_AGE_CAPS = {
    2022: (45_000, 85_000, 169_000, 451_000, 564_000),
    2023: (48_000, 89_000, 179_000, 477_000, 596_000),
    2024: (47_000, 88_000, 176_000, 471_000, 588_000),
    2025: (48_000, 90_000, 180_000, 481_000, 602_000),
    2026: (50_000, 93_000, 186_000, 496_000, 620_000),
}
ABLE_POVERTY_CAPS = {
    2022: {"contiguous": 1_288_000, "alaska": 1_609_000, "hawaii": 1_482_000},
    2023: {"contiguous": 1_359_000, "alaska": 1_699_000, "hawaii": 1_563_000},
    2024: {"contiguous": 1_458_000, "alaska": 1_821_000, "hawaii": 1_677_000},
    2025: {"contiguous": 1_506_000, "alaska": 1_881_000, "hawaii": 1_731_000},
    2026: {"contiguous": 1_565_000, "alaska": 1_955_000, "hawaii": 1_799_000},
}


def _ltc_cap_expr(tax_year: int, has_age, age, mutant: str | None = None):
    c40, c50, c60, c70, c71 = LTC_AGE_CAPS[tax_year]
    b40 = age < 40 if mutant == "strict_40" else age <= 40
    return If(
        Or(Not(has_age), b40),
        IntVal(c40),
        If(age <= 50, IntVal(c50), If(age <= 60, IntVal(c60), If(age <= 70, IntVal(c70), IntVal(c71)))),
    )


def _cap_ltc_model(tax_year: int, premiums, has_age, age, qualified, prior_used, mutant: str | None = None):
    paid = _max0(premiums)
    annual = _ltc_cap_expr(tax_year, has_age, age, mutant)
    rem_unqual = _max0(annual - prior_used)
    rem_qual = _max0(annual - prior_used) if mutant == "drop_prior_clamp" else _max0(annual - _max0(prior_used))
    bypass = Or(Not(qualified), paid <= 0)
    remaining = If(bypass, rem_unqual, rem_qual)
    allowed = If(bypass, IntVal(0), _min2(paid, remaining))
    disallowed = If(bypass, paid, paid - allowed)
    expected_annual = _ltc_cap_expr(tax_year, has_age, age)
    expected_rem = If(bypass, _max0(expected_annual - prior_used), _max0(expected_annual - _max0(prior_used)))
    law = And(
        annual == expected_annual,
        remaining == expected_rem,
        allowed >= 0,
        disallowed >= 0,
        allowed + disallowed == paid,
        allowed <= remaining,
        Implies(Not(qualified), And(allowed == 0, disallowed == paid)),
        Implies(paid <= 0, And(allowed == 0, disallowed == 0)),
        Implies(And(qualified, paid > 0), And(remaining <= annual, allowed == _min2(paid, remaining))),
    )
    return dict(annualCapCents=annual, remainingCapCents=remaining, allowedCents=allowed, disallowedCents=disallowed), law


def _able_cap_model(tax_year: int, juris_idx, mutant: str | None = None):
    table = ABLE_POVERTY_CAPS[tax_year]
    alaska = IntVal(table["contiguous"]) if mutant == "alaska_uses_contiguous" else IntVal(table["alaska"])
    cap = If(juris_idx == 1, alaska, If(juris_idx == 2, IntVal(table["hawaii"]), IntVal(table["contiguous"])))
    law = And(
        Implies(juris_idx == 1, cap == table["alaska"]),
        Implies(juris_idx == 2, cap == table["hawaii"]),
        Implies(And(juris_idx != 1, juris_idx != 2), cap == table["contiguous"]),
    )
    return dict(capCents=cap), law


def prove_health_giving_calculators() -> None:
    for year in (2022, 2023, 2024, 2025, 2026):
        a1, a2 = Int(f"ltc_a1_{year}"), Int(f"ltc_a2_{year}")
        prove(
            f"Health-giving ltcAnnualCapForAgeCents monotonicity ({year})",
            [a1 >= 0, a2 >= a1, a2 <= 120, Not(_ltc_cap_expr(year, BoolVal(True), a1) <= _ltc_cap_expr(year, BoolVal(True), a2))],
        )
        prem, prior = Int(f"ltc_prem_{year}"), Int(f"ltc_prior_{year}")
        has_age, qual = Bool(f"ltc_ha_{year}"), Bool(f"ltc_q_{year}")
        pre = [prem >= -10_000, prem <= 1_000_000, a1 >= 0, a1 <= 120, prior >= -10_000, prior <= 1_000_000]
        _, law = _cap_ltc_model(year, prem, has_age, a1, qual, prior)
        prove(f"Health-giving capLtcPremiumsCents ({year})", [*pre, Not(law)])
        j = Int(f"able_j_{year}")
        _, able_law = _able_cap_model(year, j)
        prove(f"Health-giving ablePovertyLineCapCents ({year})", [j >= 0, j <= 2, Not(able_law)])

    prem, age, prior = Int("ltc_m_prem"), Int("ltc_m_age"), Int("ltc_m_prior")
    has_age, qual = Bool("ltc_m_ha"), Bool("ltc_m_q")
    pre_m = [prem >= -10_000, prem <= 1_000_000, age >= 0, age <= 120, prior >= -10_000, prior <= 1_000_000]
    _, mut_40 = _cap_ltc_model(2025, prem, has_age, age, qual, prior, "strict_40")
    expect_counterexample("Health-giving ltcAnnualCapForAgeCents strict_40", [*pre_m, Not(mut_40)])
    _, mut_prior = _cap_ltc_model(2025, prem, has_age, age, qual, prior, "drop_prior_clamp")
    expect_counterexample("Health-giving capLtcPremiumsCents drop_prior_clamp", [*pre_m, Not(mut_prior)])
    jm = Int("able_jm")
    _, mut_able = _able_cap_model(2025, jm, "alaska_uses_contiguous")
    expect_counterexample("Health-giving ablePovertyLineCapCents alaska_uses_contiguous", [jm >= 0, jm <= 2, Not(mut_able)])


def health_giving_calculators_sync_cases() -> list[dict]:
    cases: list[dict] = []
    for year in (2022, 2023, 2024, 2025, 2026):
        for age in (None, 30, 40, 41, 50, 51, 60, 61, 70, 71):
            cases.append(dict(kind="ltcAnnualCap", taxYear=year, age=age))
        for juris in (None, "contiguous", "alaska", "hawaii"):
            cases.append(dict(kind="ableCap", taxYear=year, jurisdiction=juris))
    for paid, age, year, qual, prior, use_defaults in (
        (-500, 45, 2025, True, 0, False),
        (0, 45, 2025, True, 0, False),
        (0, 45, 2025, True, 100_000, False),
        (0, 45, 2025, True, -5_000, False),
        (50_000, 45, 2025, True, 0, True),
        (100_000, 45, 2025, True, 0, False),
        (100_000, 45, 2025, False, 0, False),
        (100_000, 45, 2025, False, 20_000, False),
        (100_000, 45, 2025, False, 200_000, False),
        (100_000, 45, 2025, False, -5_000, False),
        (100_000, 45, 2025, True, -5_000, False),
        (100_000, 45, 2025, True, 30_000, False),
        (50_000, 45, 2025, True, 30_000, False),
        (100_000, 45, 2025, True, 90_000, False),
        (100_000, 45, 2025, True, 150_000, False),
        (500_000, None, 2026, True, 10_000, False),
        (700_000, 75, 2026, True, 100_000, False),
    ):
        cases.append(dict(kind="capLtc", paid=paid, age=age, taxYear=year, qualified=qual, prior=prior, useDefaults=use_defaults))
    return cases


def health_giving_calculators_sync_expected(case: dict) -> dict:
    kind = case["kind"]
    if kind == "ltcAnnualCap":
        age = case["age"]
        cap = _ltc_cap_expr(case["taxYear"], BoolVal(age is not None), IntVal(0 if age is None else age))
        return concrete_values(dict(annualCapCents=cap))
    if kind == "capLtc":
        age = case["age"]
        fields, _ = _cap_ltc_model(
            case["taxYear"],
            IntVal(case["paid"]),
            BoolVal(age is not None),
            IntVal(0 if age is None else age),
            BoolVal(case["qualified"]),
            IntVal(case["prior"]),
        )
        return concrete_values(fields)
    if kind == "ableCap":
        jmap = {"contiguous": 0, None: 0, "alaska": 1, "hawaii": 2}
        fields, _ = _able_cap_model(case["taxYear"], IntVal(jmap[case["jurisdiction"]]))
        return concrete_values(fields)
    raise CheckError(3, f"unknown health_giving_calculators case kind {kind}")


def replay_health_giving_calculators() -> None:
    cases = health_giving_calculators_sync_cases()
    runner = Path(__file__).with_name("bun_sync_health_giving_calculators.js")
    try:
        result = subprocess.run(
            ["bun", str(runner)],
            input=json.dumps(cases),
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=120,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise CheckError(3, f"health-giving-calculators Bun replay failed: {exc}") from exc
    if result.returncode:
        raise CheckError(3, f"health-giving-calculators Bun replay failed: {result.stderr or result.stdout}")
    rows = json.loads(result.stdout)
    if len(rows) != len(cases):
        raise CheckError(3, f"health-giving-calculators incomplete replay: {len(rows)} of {len(cases)} rows")
    for case, got in zip(cases, rows, strict=True):
        want = health_giving_calculators_sync_expected(case)
        if json.dumps(got, sort_keys=True) != json.dumps(want, sort_keys=True):
            raise CheckError(3, f"health-giving-calculators engine drift {case}: engine {got} model {want}")
    print(f"  health-giving-calculators replay: {len(cases)} engine cases")
