"""Z3 proofs, mutant counterexamples, and Bun sync replay for src/tax/core/form-8962-helpers.ts."""

from __future__ import annotations

import json
import math
import subprocess
from pathlib import Path

from z3 import And, BoolVal, If, Implies, Int, IntVal, Not

from common import ROOT, CheckError, concrete_values, expect_counterexample, prove

IRA_TIERS = (
    (0, 150, 0, 0),
    (150, 200, 0, 200),
    (200, 250, 200, 400),
    (250, 300, 400, 600),
    (300, 400, 600, 850),
)
STATUTORY_2026_TIERS = (
    (0, 133, 210, 210),
    (133, 150, 314, 419),
    (150, 200, 419, 660),
    (200, 250, 660, 844),
    (250, 300, 844, 996),
    (300, 400, 996, 996),
)
REPAYMENT_CAPS = {
    2022: {"single": (32_500, 82_500, 140_000), "other": (65_000, 165_000, 280_000)},
    2023: {"single": (35_000, 90_000, 150_000), "other": (70_000, 180_000, 300_000)},
    2024: {"single": (37_500, 95_000, 157_500), "other": (75_000, 190_000, 315_000)},
    2025: {"single": (37_500, 97_500, 162_500), "other": (75_000, 195_000, 325_000)},
    2026: None,
}


def _interp_tiers_z3(clamped, tiers, at_or_above_val, mutant: str | None = None):
    expr = IntVal(at_or_above_val)
    for lo, hi, start_bps, end_bps in reversed(tiers):
        if start_bps == end_bps:
            val = IntVal(start_bps)
        else:
            span = hi - lo
            delta = end_bps - start_bps
            offset = clamped - lo
            if mutant == "truncate_interp":
                val = IntVal(start_bps) + (delta * offset) / span
            else:
                val = IntVal(start_bps) + (2 * delta * offset + span) / (2 * span)
        expr = If(And(clamped >= lo, clamped < hi), val, expr)
    return expr


def _applicable_figure_model(tax_year: int, fpl_floor, is_gt_400, is_eq_400, mutant: str | None = None):
    has_cliff = tax_year == 2026
    tiers = STATUTORY_2026_TIERS if has_cliff else IRA_TIERS
    at_or_above = -1 if has_cliff else 850
    clamped = If(fpl_floor < 0, IntVal(0), fpl_floor)
    tier_bps = _interp_tiers_z3(clamped, tiers, at_or_above, mutant)
    at_400_bps = IntVal(tiers[-1][3]) if has_cliff else IntVal(at_or_above)
    if mutant == "cliff_at_400":
        at_400_bps = IntVal(at_or_above)
    bps = If(is_gt_400, IntVal(at_or_above), If(is_eq_400, at_400_bps, tier_bps))
    expected_tier = _interp_tiers_z3(clamped, tiers, at_or_above)
    expected_400 = IntVal(tiers[-1][3]) if has_cliff else IntVal(at_or_above)
    law = And(
        Implies(is_gt_400, bps == at_or_above),
        Implies(And(Not(is_gt_400), is_eq_400), bps == expected_400),
        Implies(And(Not(is_gt_400), Not(is_eq_400)), And(bps >= 0, bps <= 1000, bps == expected_tier)),
    )
    return dict(bps=bps), law


def _repayment_cap_model(tax_year: int, tier: str, fpl_pct, mutant: str | None = None):
    year_caps = REPAYMENT_CAPS[tax_year]
    if year_caps is None:
        cap = IntVal(-1)
        law = cap == -1
        return dict(cap=cap), law
    u200, u300, u400 = year_caps[tier]
    over_400 = fpl_pct > 400 if mutant == "wrong_400_boundary" else fpl_pct >= 400
    cap = If(over_400, IntVal(-1), If(fpl_pct < 200, IntVal(u200), If(fpl_pct < 300, IntVal(u300), IntVal(u400))))
    law = And(
        Implies(fpl_pct >= 400, cap == -1),
        Implies(fpl_pct < 200, cap == u200),
        Implies(And(fpl_pct >= 200, fpl_pct < 300), cap == u300),
        Implies(And(fpl_pct >= 300, fpl_pct < 400), cap == u400),
    )
    return dict(cap=cap), law


def prove_form_8962_helpers() -> None:
    for year in (2025, 2026):
        f1, f2 = Int(f"f8962_f1_{year}"), Int(f"f8962_f2_{year}")
        pre = [f1 >= -20, f1 <= 450]
        _, law = _applicable_figure_model(year, f1, f1 > 400, f1 == 400)
        prove(f"Form 8962 applicableFigureBpsFor ({year})", [*pre, Not(law)])
        m1, _ = _applicable_figure_model(year, f1, BoolVal(False), f1 == 400)
        m2, _ = _applicable_figure_model(year, f2, BoolVal(False), f2 == 400)
        prove(
            f"Form 8962 applicableFigureBpsFor monotonicity 0..400 ({year})",
            [f1 >= 0, f2 >= f1, f2 <= 400, Not(m1["bps"] <= m2["bps"])],
        )
        _, mut_trunc = _applicable_figure_model(year, f1, f1 > 400, f1 == 400, "truncate_interp")
        expect_counterexample(f"Form 8962 applicableFigureBpsFor truncate_interp ({year})", [*pre, Not(mut_trunc)])

    f26 = Int("f8962_cliff_2026")
    _, mut_cliff = _applicable_figure_model(2026, f26, f26 > 400, f26 == 400, "cliff_at_400")
    expect_counterexample("Form 8962 applicableFigureBpsFor cliff_at_400 (2026)", [f26 >= 0, f26 <= 450, Not(mut_cliff)])

    for year in (2022, 2023, 2024, 2025, 2026):
        for tier in ("single", "other"):
            fp = Int(f"f8962_cap_{year}_{tier}")
            _, cap_law = _repayment_cap_model(year, tier, fp)
            prove(f"Form 8962 repaymentCapCentsFor ({year} {tier})", [fp >= 0, fp <= 500, Not(cap_law)])
    fp_mut = Int("f8962_cap_mut")
    _, cap_mut = _repayment_cap_model(2025, "single", fp_mut, "wrong_400_boundary")
    expect_counterexample("Form 8962 repaymentCapCentsFor wrong_400_boundary", [fp_mut >= 0, fp_mut <= 500, Not(cap_mut)])


def form_8962_helpers_sync_cases() -> list[dict]:
    cases: list[dict] = []
    for year in (2022, 2023, 2024, 2025, 2026):
        for fpl in (-5, 0, 100, 132, 133, 134, 141, 149, 150, 150.9, 151, 175, 199, 200, 225, 249, 250, 275, 299, 300, 301, 350, 399, 399.9, 400, 400.1, 401):
            cases.append(dict(kind="applicableFigure", taxYear=year, fplPercent=fpl))
        for tier in ("single", "other"):
            for fpl in (0, 199, 200, 250, 299, 300, 399, 400, 401):
                cases.append(dict(kind="repaymentCap", taxYear=year, tier=tier, fplPercent=fpl))
    return cases


def form_8962_helpers_sync_expected(case: dict) -> dict:
    kind = case["kind"]
    if kind == "applicableFigure":
        fpl = case["fplPercent"]
        fields, _ = _applicable_figure_model(
            case["taxYear"],
            IntVal(math.floor(fpl)),
            BoolVal(fpl > 400),
            BoolVal(fpl == 400),
        )
        val = concrete_values(fields)["bps"]
        return dict(bps=None if val < 0 else val)
    if kind == "repaymentCap":
        fields, _ = _repayment_cap_model(case["taxYear"], case["tier"], IntVal(int(case["fplPercent"])))
        val = concrete_values(fields)["cap"]
        return dict(capCents=None if val < 0 else val)
    raise CheckError(3, f"unknown form_8962_helpers case kind {kind}")


def replay_form_8962_helpers() -> None:
    cases = form_8962_helpers_sync_cases()
    runner = Path(__file__).with_name("bun_sync_form_8962_helpers.js")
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
        raise CheckError(3, f"form-8962-helpers Bun replay failed: {exc}") from exc
    if result.returncode:
        raise CheckError(3, f"form-8962-helpers Bun replay failed: {result.stderr or result.stdout}")
    rows = json.loads(result.stdout)
    if len(rows) != len(cases):
        raise CheckError(3, f"form-8962-helpers incomplete replay: {len(rows)} of {len(cases)} rows")
    for case, got in zip(cases, rows, strict=True):
        want = form_8962_helpers_sync_expected(case)
        if json.dumps(got, sort_keys=True) != json.dumps(want, sort_keys=True):
            raise CheckError(3, f"form-8962-helpers engine drift {case}: engine {got} model {want}")
    print(f"  form-8962-helpers replay: {len(cases)} engine cases")
