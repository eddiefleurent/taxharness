"""Full Z3 model, proofs, and certified Bun-sync cases for src/tax/state-tax-refund.ts."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not, Or

from common import _max0, _min2, concrete_values, expect_counterexample, prove


def state_tax_refund_full_model(
    has_year,
    year,
    is_mfs,
    item_state,  # 0=undefined, 1=false, 2=true
    has_salt_paid,
    salt_paid,
    has_salt_cap,
    salt_cap,
    has_item_excess,
    item_excess,
    box2_total,
    form_sum,
    mutant: str | None = None,
):
    floor_cap = If(is_mfs, IntVal(500_000), IntVal(1_000_000))
    has_default_cap = And(has_year, year <= 2025)
    is_2026_plus = And(has_year, year >= 2026)

    has_eff_cap = Or(
        has_salt_cap,
        And(
            has_salt_paid,
            If(
                is_2026_plus,
                salt_paid < floor_cap if mutant == "strict_2026_floor" else salt_paid <= floor_cap,
                has_default_cap,
            ),
        ),
    )
    eff_cap = If(has_salt_cap, salt_cap, floor_cap)

    missing_2026 = (
        BoolVal(False)
        if mutant == "never_missing_2026"
        else And(
            is_2026_plus,
            item_state == 2,
            has_salt_paid,
            has_item_excess,
            Not(has_salt_cap),
            salt_paid > floor_cap,
        )
    )
    confirmed = Or(
        item_state == 1,
        And(item_state == 2, has_item_excess, has_salt_paid, has_eff_cap),
    )

    def _taxable_for(total_box2):
        salt_exc = IntVal(0) if mutant == "drop_salt_excess" else _max0(If(has_salt_paid, salt_paid, IntVal(0)) - If(has_eff_cap, eff_cap, IntVal(0)))
        after_salt = _max0(total_box2 - salt_exc)
        exc_cap = If(has_item_excess, item_excess, after_salt)
        raw = _min2(_min2(after_salt, exc_cap), total_box2)
        return If(And(total_box2 > 0, confirmed, item_state != 1), raw, IntVal(0))

    tax_total = _taxable_for(box2_total)
    tax_forms = _taxable_for(form_sum)

    fields = dict(
        missingSaltCapFor2026=missing_2026,
        hasConfirmedWorksheet=confirmed,
        taxableForTotalCents=tax_total,
        taxableFromFormsCents=tax_forms,
    )
    law = And(
        tax_total >= 0,
        tax_total <= _max0(box2_total),
        Implies(box2_total <= 0, tax_total == 0),
        Implies(item_state == 1, And(confirmed, Not(missing_2026), tax_total == 0)),
        Implies(item_state == 0, And(Not(confirmed), Not(missing_2026), tax_total == 0)),
        Implies(Not(confirmed), tax_total == 0),
        Implies(And(is_2026_plus, item_state == 2, has_salt_paid, has_item_excess, Not(has_salt_cap), salt_paid > floor_cap), And(missing_2026, Not(confirmed), tax_total == 0)),
        Implies(And(is_2026_plus, item_state == 2, has_salt_paid, has_item_excess, Not(has_salt_cap), salt_paid <= floor_cap), And(Not(missing_2026), confirmed)),
        Implies(And(confirmed, item_state == 2, box2_total > 0), And(tax_total <= item_excess, tax_total <= _max0(box2_total - _max0(salt_paid - eff_cap)))),
    )
    return fields, law


def prove_state_tax_refund_sync() -> None:
    hy, imfs, hsp, hsc, hie = [Bool(f"sr_b{k}") for k in range(5)]
    yr, ist, sp, sc, ie, b2, fs = Ints("sr_yr sr_ist sr_sp sr_sc sr_ie sr_b2 sr_fs")
    dom = [
        yr >= 2022, yr <= 2027, ist >= 0, ist <= 2,
        *[And(v >= 0, v <= 20_000_000) for v in (sp, sc, ie, b2, fs)],
    ]
    _, law = state_tax_refund_full_model(hy, yr, imfs, ist, hsp, sp, hsc, sc, hie, ie, b2, fs)
    prove("state-tax-refund full model", [*dom, Not(law)])
    for mut in ("strict_2026_floor", "never_missing_2026", "drop_salt_excess"):
        _, bad = state_tax_refund_full_model(hy, yr, imfs, ist, hsp, sp, hsc, sc, hie, ie, b2, fs, mutant=mut)
        expect_counterexample(f"state-tax-refund full model {mut}", [*dom, Not(bad)])


def _resolve_worksheet_fields(case: dict) -> tuple[int, bool, int, bool, int, bool, int]:
    nested = case.get("nested") or {}
    item = nested.get("itemizedDeductions", nested.get("priorYearItemizedDeductions", case.get("priorYearItemizedDeductions")))
    item_state = 0 if item is None else (2 if item else 1)
    sp = nested.get("saltPaidCents", nested.get("priorYearSaltPaidCents", case.get("priorYearSaltPaidCents")))
    sc = nested.get("saltCapCents", nested.get("priorYearSaltCapCents", case.get("priorYearSaltCapCents")))
    ie = nested.get("itemizedExcessOverStandardCents", nested.get("priorYearItemizedExcessOverStandardCents", case.get("priorYearItemizedExcessOverStandardCents")))
    return (
        item_state,
        sp is not None,
        0 if sp is None else sp,
        sc is not None,
        0 if sc is None else sc,
        ie is not None,
        0 if ie is None else ie,
    )


def state_tax_refund_sync_cases() -> list[dict]:
    return [
        # Missing / undefined year, itemized=undefined/false/true
        {"filingStatus": "single", "priorYearItemizedDeductions": True, "priorYearSaltPaidCents": 800_000, "priorYearItemizedExcessOverStandardCents": 500_000, "totalBox2": 200_000},
        {"filingStatus": "single", "priorYearItemizedDeductions": True, "priorYearSaltPaidCents": 800_000, "priorYearSaltCapCents": 1_000_000, "priorYearItemizedExcessOverStandardCents": 500_000, "totalBox2": 200_000},
        {"taxYear": 2025, "filingStatus": "single", "totalBox2": 200_000},
        {"taxYear": 2025, "filingStatus": "single", "priorYearItemizedDeductions": False, "totalBox2": 200_000},
        {"taxYear": 2025, "filingStatus": "single", "priorYearItemizedDeductions": True, "priorYearItemizedExcessOverStandardCents": 500_000, "totalBox2": 200_000},
        {"taxYear": 2025, "filingStatus": "single", "priorYearItemizedDeductions": True, "priorYearSaltPaidCents": 800_000, "totalBox2": 200_000},
        # Box2 boundary: 0, 1, positive, forms with undefined box2
        {"taxYear": 2025, "filingStatus": "single", "priorYearItemizedDeductions": True, "priorYearSaltPaidCents": 800_000, "priorYearItemizedExcessOverStandardCents": 500_000, "totalBox2": 0, "forms": [0]},
        {"taxYear": 2025, "filingStatus": "single", "priorYearItemizedDeductions": True, "priorYearSaltPaidCents": 800_000, "priorYearItemizedExcessOverStandardCents": 500_000, "totalBox2": 1, "forms": [None, 1]},
        # Pre-2026 default SALT cap boundaries (single=1_000_000, mfs=500_000) & year 2024 vs 2025
        {"taxYear": 2024, "filingStatus": "single", "priorYearItemizedDeductions": True, "priorYearSaltPaidCents": 1_050_000, "priorYearItemizedExcessOverStandardCents": 500_000, "totalBox2": 200_000, "forms": [120_000, 80_000]},
        {"taxYear": 2025, "filingStatus": "single", "priorYearItemizedDeductions": True, "priorYearSaltPaidCents": 1_000_000, "priorYearItemizedExcessOverStandardCents": 500_000, "totalBox2": 200_000},
        {"taxYear": 2025, "filingStatus": "single", "priorYearItemizedDeductions": True, "priorYearSaltPaidCents": 1_000_001, "priorYearItemizedExcessOverStandardCents": 500_000, "totalBox2": 200_000},
        {"taxYear": 2025, "filingStatus": "single", "priorYearItemizedDeductions": True, "priorYearSaltPaidCents": 1_300_000, "priorYearItemizedExcessOverStandardCents": 500_000, "totalBox2": 200_000},
        {"taxYear": 2025, "filingStatus": "single", "priorYearItemizedDeductions": True, "priorYearSaltPaidCents": 800_000, "priorYearItemizedExcessOverStandardCents": 50_000, "totalBox2": 200_000},
        {"taxYear": 2025, "filingStatus": "mfs", "priorYearItemizedDeductions": True, "priorYearSaltPaidCents": 499_999, "priorYearItemizedExcessOverStandardCents": 500_000, "totalBox2": 200_000},
        {"taxYear": 2025, "filingStatus": "mfs", "priorYearItemizedDeductions": True, "priorYearSaltPaidCents": 500_000, "priorYearItemizedExcessOverStandardCents": 500_000, "totalBox2": 200_000},
        {"taxYear": 2025, "filingStatus": "mfs", "priorYearItemizedDeductions": True, "priorYearSaltPaidCents": 500_001, "priorYearItemizedExcessOverStandardCents": 500_000, "totalBox2": 200_000},
        # 2026+ floor & missing cap boundaries (single & mfs, 2026 & 2027)
        {"taxYear": 2026, "filingStatus": "single", "priorYearItemizedDeductions": False, "priorYearSaltPaidCents": 1_500_000, "priorYearItemizedExcessOverStandardCents": 500_000, "totalBox2": 200_000},
        {"taxYear": 2026, "filingStatus": "single", "priorYearItemizedDeductions": True, "priorYearItemizedExcessOverStandardCents": 500_000, "totalBox2": 200_000},
        {"taxYear": 2026, "filingStatus": "single", "priorYearItemizedDeductions": True, "priorYearSaltPaidCents": 1_500_000, "totalBox2": 200_000},
        {"taxYear": 2026, "filingStatus": "single", "priorYearItemizedDeductions": True, "priorYearSaltPaidCents": 999_999, "priorYearItemizedExcessOverStandardCents": 500_000, "totalBox2": 200_000},
        {"taxYear": 2026, "filingStatus": "single", "priorYearItemizedDeductions": True, "priorYearSaltPaidCents": 1_000_000, "priorYearItemizedExcessOverStandardCents": 500_000, "totalBox2": 200_000},
        {"taxYear": 2026, "filingStatus": "single", "priorYearItemizedDeductions": True, "priorYearSaltPaidCents": 1_000_001, "priorYearItemizedExcessOverStandardCents": 500_000, "totalBox2": 200_000},
        {"taxYear": 2026, "filingStatus": "single", "priorYearItemizedDeductions": True, "priorYearSaltPaidCents": 1_500_000, "priorYearSaltCapCents": 4_000_000, "priorYearItemizedExcessOverStandardCents": 500_000, "totalBox2": 200_000},
        {"taxYear": 2026, "filingStatus": "single", "priorYearItemizedDeductions": True, "priorYearSaltPaidCents": 4_100_000, "priorYearSaltCapCents": 4_000_000, "priorYearItemizedExcessOverStandardCents": 500_000, "totalBox2": 200_000},
        {"taxYear": 2026, "filingStatus": "mfs", "priorYearItemizedDeductions": True, "priorYearSaltPaidCents": 500_000, "priorYearItemizedExcessOverStandardCents": 500_000, "totalBox2": 200_000},
        {"taxYear": 2026, "filingStatus": "mfs", "priorYearItemizedDeductions": True, "priorYearSaltPaidCents": 500_001, "priorYearItemizedExcessOverStandardCents": 500_000, "totalBox2": 200_000},
        {"taxYear": 2027, "filingStatus": "single", "priorYearItemizedDeductions": True, "priorYearSaltPaidCents": 1_000_001, "priorYearItemizedExcessOverStandardCents": 500_000, "totalBox2": 200_000},
        {"taxYear": 2027, "filingStatus": "single", "priorYearItemizedDeductions": True, "priorYearSaltPaidCents": 1_000_000, "priorYearItemizedExcessOverStandardCents": 500_000, "totalBox2": 200_000},
        # Nested worksheet field precedence (canonical nested keys & priorYear-prefixed nested keys)
        {
            "taxYear": 2026,
            "filingStatus": "single",
            "priorYearItemizedDeductions": False,
            "priorYearSaltPaidCents": 9_000_000,
            "priorYearSaltCapCents": 1_000_000,
            "priorYearItemizedExcessOverStandardCents": 10_000,
            "nested": {
                "itemizedDeductions": True,
                "saltPaidCents": 1_200_000,
                "saltCapCents": 1_100_000,
                "itemizedExcessOverStandardCents": 300_000,
            },
            "totalBox2": 250_000,
        },
        {
            "taxYear": 2026,
            "filingStatus": "single",
            "priorYearItemizedDeductions": False,
            "priorYearSaltPaidCents": 9_000_000,
            "priorYearSaltCapCents": 1_000_000,
            "priorYearItemizedExcessOverStandardCents": 10_000,
            "nested": {
                "priorYearItemizedDeductions": True,
                "priorYearSaltPaidCents": 1_200_000,
                "priorYearSaltCapCents": 1_150_000,
                "priorYearItemizedExcessOverStandardCents": 300_000,
            },
            "totalBox2": 250_000,
        },
    ]


def state_tax_refund_sync_expected(case: dict) -> dict:
    has_year = "taxYear" in case and case["taxYear"] is not None
    year = case.get("taxYear") or 2025
    is_mfs = case["filingStatus"] == "mfs"
    ist, hsp, sp, hsc, sc, hie, ie = _resolve_worksheet_fields(case)
    box2 = case["totalBox2"]
    forms = case.get("forms", [box2])
    form_sum = sum(0 if v is None else v for v in forms)
    fields, _ = state_tax_refund_full_model(
        BoolVal(has_year),
        IntVal(year),
        BoolVal(is_mfs),
        IntVal(ist),
        BoolVal(hsp),
        IntVal(sp),
        BoolVal(hsc),
        IntVal(sc),
        BoolVal(hie),
        IntVal(ie),
        IntVal(box2),
        IntVal(form_sum),
    )
    v = concrete_values(fields)
    v["missingSaltCapFor2026"] = bool(v["missingSaltCapFor2026"])
    v["hasConfirmedWorksheet"] = bool(v["hasConfirmedWorksheet"])
    return v
