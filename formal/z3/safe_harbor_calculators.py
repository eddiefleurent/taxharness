"""Z3 proofs, mutant counterexamples, and Bun sync replay for src/tax/core/safe-harbor-calculators.ts."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from z3 import And, Bool, BoolVal, If, Implies, Int, IntVal, Not, Or

from common import (
    ROOT,
    CheckError,
    _line_nonneg,
    _max0,
    _min2,
    concrete_values,
    expect_counterexample,
    prove,
)
from z3_rounding import _alloc_prop_exact_z3

SMALL_LANDLORD_MAX_BUILDING_BASIS_CENTS = 100_000_000
SMALL_LANDLORD_MAX_GROSS_RECEIPTS_CENTS = 1_000_000_000
SMALL_LANDLORD_ANNUAL_CAP_CENTS = 1_000_000


def _annual_cap_expr(basis, mutant: str | None = None):
    two_pct = (basis * 4 + 100) / 200
    if mutant == "drop_annual_cap":
        return two_pct
    return _min2(two_pct, IntVal(SMALL_LANDLORD_ANNUAL_CAP_CENTS))


def _annual_cap_model(basis, mutant: str | None = None):
    cap = _annual_cap_expr(basis, mutant)
    law = And(
        cap >= 0,
        cap <= SMALL_LANDLORD_ANNUAL_CAP_CENTS,
        Implies(basis == 0, cap == 0),
        Implies(basis >= 50_000_000, cap == SMALL_LANDLORD_ANNUAL_CAP_CENTS),
    )
    return dict(annualCapCents=cap), law


def _safe_harbor_allowed_model(
    elected,
    raw_basis,
    raw_gross,
    raw_qualifying,
    other_maint,
    mode: str,
    mutant: str | None = None,
):
    basis = _line_nonneg(raw_basis, mode)
    gross = _line_nonneg(raw_gross, mode)
    qualifying = _line_nonneg(raw_qualifying, mode)
    gross_ok = BoolVal(True) if mutant == "drop_gross_receipts_cap" else gross <= SMALL_LANDLORD_MAX_GROSS_RECEIPTS_CENTS
    eligible = And(
        elected,
        basis > 0,
        qualifying > 0,
        basis <= SMALL_LANDLORD_MAX_BUILDING_BASIS_CENTS,
        gross_ok,
    )
    total_maint = other_maint + qualifying
    allowed = If(And(eligible, total_maint <= _annual_cap_expr(basis)), qualifying, IntVal(0))
    law = And(
        allowed >= 0,
        allowed <= qualifying,
        Implies(Not(elected), allowed == 0),
        Implies(Or(basis <= 0, qualifying <= 0), allowed == 0),
        Implies(basis > SMALL_LANDLORD_MAX_BUILDING_BASIS_CENTS, allowed == 0),
        Implies(gross > SMALL_LANDLORD_MAX_GROSS_RECEIPTS_CENTS, allowed == 0),
        Implies(total_maint > _annual_cap_expr(basis), allowed == 0),
        Implies(
            And(
                elected,
                basis > 0,
                qualifying > 0,
                basis <= SMALL_LANDLORD_MAX_BUILDING_BASIS_CENTS,
                gross <= SMALL_LANDLORD_MAX_GROSS_RECEIPTS_CENTS,
                total_maint <= _annual_cap_expr(basis),
            ),
            allowed == qualifying,
        ),
    )
    return dict(allowedCents=allowed), law


def _prorate_model(amount, rental_days, total_days, mutant: str | None = None):
    den = If(total_days > 0, total_days, IntVal(1))
    prorated = (amount * rental_days) / den if mutant == "truncate_instead_of_half_up" else (amount * rental_days * 2 + den) / (den * 2)
    out = If(
        Or(amount <= 0, rental_days <= 0, total_days <= 0),
        IntVal(0),
        If(rental_days >= total_days, amount, prorated),
    )
    exact_half_up = (amount * rental_days * 2 + den) / (den * 2)
    law = And(
        out >= 0,
        out <= _max0(amount),
        Implies(Or(amount <= 0, rental_days <= 0, total_days <= 0), out == 0),
        Implies(And(amount > 0, rental_days >= total_days, total_days > 0), out == amount),
        Implies(And(amount > 0, rental_days > 0, rental_days < total_days), out == exact_half_up),
    )
    return dict(proratedCents=out), law


def _cap_tier_model(a, b, c, allowed, mutant: str | None = None):
    total = a + b + c
    alloc_shares, _ = _alloc_prop_exact_z3(allowed, [a, b, c], "cents")
    if mutant == "drop_cap_passthrough":
        out = [a, b, c]
    else:
        out = [If(total <= allowed, raw, share) for raw, share in zip((a, b, c), alloc_shares, strict=True)]
    law = And(
        out[0] >= 0,
        out[1] >= 0,
        out[2] >= 0,
        out[0] <= a,
        out[1] <= b,
        out[2] <= c,
        Implies(total <= allowed, And(out[0] == a, out[1] == b, out[2] == c)),
        Implies(And(total > allowed, allowed >= 0), out[0] + out[1] + out[2] == allowed),
    )
    return dict(a=out[0], b=out[1], c=out[2]), law


def prove_safe_harbor_calculators() -> None:
    b1, b2 = Int("sh_b1"), Int("sh_b2")
    _, cap_law = _annual_cap_model(b1)
    prove("Safe-harbor smallLandlordAnnualCapCents", [b1 >= 0, b1 <= 200_000_000, Not(cap_law)])
    prove(
        "Safe-harbor smallLandlordAnnualCapCents monotonicity",
        [b1 >= 0, b2 >= b1, b2 <= 200_000_000, Not(_annual_cap_expr(b1) <= _annual_cap_expr(b2))],
    )
    _, cap_mut = _annual_cap_model(b1, "drop_annual_cap")
    expect_counterexample(
        "Safe-harbor smallLandlordAnnualCapCents drop_annual_cap",
        [b1 >= 0, b1 <= 200_000_000, Not(cap_mut)],
    )

    for mode in ("cents", "wholeDollar"):
        el = Bool(f"sh_el_{mode}")
        rb, rg, rq, om = Int(f"sh_rb_{mode}"), Int(f"sh_rg_{mode}"), Int(f"sh_rq_{mode}"), Int(f"sh_om_{mode}")
        pre = [rb >= 0, rb <= 150_000_000, rg >= 0, rg <= 1_500_000_000, rq >= 0, rq <= 2_000_000, om >= 0, om <= 2_000_000]
        _, sh_law = _safe_harbor_allowed_model(el, rb, rg, rq, om, mode)
        prove(f"Safe-harbor smallLandlordSafeHarborAllowedCents ({mode})", [*pre, Not(sh_law)])
        _, sh_mut = _safe_harbor_allowed_model(el, rb, rg, rq, om, mode, "drop_gross_receipts_cap")
        expect_counterexample(f"Safe-harbor smallLandlordSafeHarborAllowedCents drop_gross_receipts_cap ({mode})", [*pre, Not(sh_mut)])

    amt, r1, r2, tot = Int("pr_amt"), Int("pr_r1"), Int("pr_r2"), Int("pr_tot")
    pre_pr = [amt >= -10_000, amt <= 10_000_000, r1 >= -5, r1 <= 400, tot >= -5, tot <= 400]
    _, pr_law = _prorate_model(amt, r1, tot)
    prove("Safe-harbor prorateRentalDaysCents", [*pre_pr, Not(pr_law)])
    p1, _ = _prorate_model(amt, r1, tot)
    p2, _ = _prorate_model(amt, r2, tot)
    prove(
        "Safe-harbor prorateRentalDaysCents monotonicity",
        [amt >= 0, amt <= 10_000_000, r1 >= 0, r2 >= r1, r2 <= 366, tot >= 1, tot <= 366, Not(p1["proratedCents"] <= p2["proratedCents"])],
    )
    _, pr_mut = _prorate_model(amt, r1, tot, "truncate_instead_of_half_up")
    expect_counterexample("Safe-harbor prorateRentalDaysCents truncate_instead_of_half_up", [*pre_pr, Not(pr_mut)])

    a, b, c, allow = Int("ct_a"), Int("ct_b"), Int("ct_c"), Int("ct_allow")
    pre_ct = [a >= 0, a <= 500_000, b >= 0, b <= 500_000, c >= 0, c <= 500_000, allow >= 0, allow <= 1_000_000]
    _, ct_law = _cap_tier_model(a, b, c, allow)
    prove("Safe-harbor capTierAmounts", [*pre_ct, Not(ct_law)])
    _, ct_mut = _cap_tier_model(a, b, c, allow, "drop_cap_passthrough")
    expect_counterexample("Safe-harbor capTierAmounts drop_cap_passthrough", [*pre_ct, Not(ct_mut)])


def safe_harbor_calculators_sync_cases() -> list[dict]:
    cases: list[dict] = []
    for basis in (0, 25, 26, 75, 10_000_000, 49_999_999, 50_000_000, 75_000_000, 100_000_000):
        cases.append(dict(kind="annualCap", basis=basis))
    for mode in ("cents", "wholeDollar"):
        for sh, other in (
            (None, 0),
            (dict(electSafeHarbor=False, unadjustedBuildingBasisCents=20_000_000, averageAnnualGrossReceiptsCents=50_000_000, qualifyingMaintenanceAndImprovementsCents=100_000), 0),
            (dict(electSafeHarbor=True, unadjustedBuildingBasisCents=0, averageAnnualGrossReceiptsCents=50_000_000, qualifyingMaintenanceAndImprovementsCents=100_000), 0),
            (dict(electSafeHarbor=True, unadjustedBuildingBasisCents=20_000_000, averageAnnualGrossReceiptsCents=50_000_000, qualifyingMaintenanceAndImprovementsCents=0), 0),
            (dict(electSafeHarbor=True, unadjustedBuildingBasisCents=100_000_001, averageAnnualGrossReceiptsCents=50_000_000, qualifyingMaintenanceAndImprovementsCents=100_000), 0),
            (dict(electSafeHarbor=True, unadjustedBuildingBasisCents=100_000_000, averageAnnualGrossReceiptsCents=1_000_000_000, qualifyingMaintenanceAndImprovementsCents=1_000_000), 0),
            (dict(electSafeHarbor=True, unadjustedBuildingBasisCents=20_000_000, averageAnnualGrossReceiptsCents=1_000_000_001, qualifyingMaintenanceAndImprovementsCents=100_000), 0),
            (dict(electSafeHarbor=True, unadjustedBuildingBasisCents=20_000_000, averageAnnualGrossReceiptsCents=50_000_000, qualifyingMaintenanceAndImprovementsCents=300_050), 100_000),
            (dict(electSafeHarbor=True, unadjustedBuildingBasisCents=20_000_000, averageAnnualGrossReceiptsCents=50_000_000, qualifyingMaintenanceAndImprovementsCents=300_000), 100_000),
            (dict(electSafeHarbor=True, unadjustedBuildingBasisCents=20_000_000, averageAnnualGrossReceiptsCents=50_000_000, qualifyingMaintenanceAndImprovementsCents=300_001), 100_000),
            (dict(electSafeHarbor=True, unadjustedBuildingBasisCents=20_000_000, averageAnnualGrossReceiptsCents=50_000_000, qualifyingMaintenanceAndImprovementsCents=1), 0),
            (dict(electSafeHarbor=True, unadjustedBuildingBasisCents=1, averageAnnualGrossReceiptsCents=50_000_000, qualifyingMaintenanceAndImprovementsCents=100), 0),
        ):
            cases.append(dict(kind="safeHarborAllowed", mode=mode, sh=sh, other=other, useDefaultLine=mode == "cents"))
    for amount, rdays, tdays in (
        (0, 100, 200),
        (-100, 100, 200),
        (10_000, 0, 200),
        (10_000, 100, 0),
        (10_000, 200, 200),
        (10_000, 250, 200),
        (1, 200, 200),
        (10_000, 1, 1),
        (101, 1, 2),
        (100, 1, 3),
        (100, 2, 3),
        (123_456, 180, 365),
    ):
        cases.append(dict(kind="prorate", amount=amount, rentalDays=rdays, totalDays=tdays))
    for raw, allowed in (
        ([100, 200, 300], 600),
        ([100, 200, 300], 1_000),
        ([100, 200, 300], 300),
        ([100, 100, 100], 100),
        ([1, 1, 1], 1),
        ([0, 250, 750], 501),
        ([100, 200, 300], 0),
    ):
        cases.append(dict(kind="capTier", raw=raw, allowed=allowed))
    return cases


def safe_harbor_calculators_sync_expected(case: dict) -> dict:
    kind = case["kind"]
    if kind == "annualCap":
        fields, _ = _annual_cap_model(IntVal(case["basis"]))
        return concrete_values(fields)
    if kind == "safeHarborAllowed":
        sh = case["sh"]
        if sh is None:
            return dict(allowedCents=0)
        fields, _ = _safe_harbor_allowed_model(
            BoolVal(sh["electSafeHarbor"]),
            IntVal(sh["unadjustedBuildingBasisCents"]),
            IntVal(sh["averageAnnualGrossReceiptsCents"]),
            IntVal(sh["qualifyingMaintenanceAndImprovementsCents"]),
            IntVal(case["other"]),
            case["mode"],
        )
        return concrete_values(fields)
    if kind == "prorate":
        fields, _ = _prorate_model(IntVal(case["amount"]), IntVal(case["rentalDays"]), IntVal(case["totalDays"]))
        return concrete_values(fields)
    if kind == "capTier":
        a, b, c = case["raw"]
        fields, _ = _cap_tier_model(IntVal(a), IntVal(b), IntVal(c), IntVal(case["allowed"]))
        vals = concrete_values(fields)
        return dict(amounts=[vals["a"], vals["b"], vals["c"]])
    raise CheckError(3, f"unknown safe_harbor_calculators case kind {kind}")


def replay_safe_harbor_calculators() -> None:
    cases = safe_harbor_calculators_sync_cases()
    runner = Path(__file__).with_name("bun_sync_safe_harbor_calculators.js")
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
        raise CheckError(3, f"safe-harbor-calculators Bun replay failed: {exc}") from exc
    if result.returncode:
        raise CheckError(3, f"safe-harbor-calculators Bun replay failed: {result.stderr or result.stdout}")
    rows = json.loads(result.stdout)
    if len(rows) != len(cases):
        raise CheckError(3, f"safe-harbor-calculators incomplete replay: {len(rows)} of {len(cases)} rows")
    for case, got in zip(cases, rows, strict=True):
        want = safe_harbor_calculators_sync_expected(case)
        if json.dumps(got, sort_keys=True) != json.dumps(want, sort_keys=True):
            raise CheckError(3, f"safe-harbor-calculators engine drift {case}: engine {got} model {want}")
    print(f"  safe-harbor-calculators replay: {len(cases)} engine cases")
