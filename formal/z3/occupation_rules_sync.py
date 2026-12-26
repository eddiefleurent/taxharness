"""Z3 model, proofs, and certified Bun-sync cases for src/tax/occupation-rules.ts."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not, Or

from common import ROUNDING_MODES, _line_nonneg, _max0, _min2, concrete_values, expect_counterexample, prove

IRC_402L_ANNUAL_CAP_CENTS = 300_000


def public_safety_402l_model(
    forms: list[tuple],
    includes_spouse_wages,
    mode: str,
    mutant: str | None = None,
) -> dict:
    """IRC 402(l): up to $3,000 per eligible officer per year, from governmental plans and never an IRA."""
    rem_p = IntVal(IRC_402L_ANNUAL_CAP_CENTS)
    rem_s = IntVal(IRC_402L_ANNUAL_CAP_CENTS)
    prim_total = IntVal(0)
    spouse_total = IntVal(0)
    per_form = []
    ineligible = IntVal(0)
    for is_spouse, retired, raw_prem, raw_base, is_ira in forms:
        owner_ok = BoolVal(True) if mutant == "ignore_spouse_gate" else Or(Not(is_spouse), includes_spouse_wages)
        prem = _line_nonneg(raw_prem, mode)
        base = _line_nonneg(raw_base, mode)
        rem = rem_p if mutant == "shared_cap" else If(is_spouse, rem_s, rem_p)
        raw_excl = _min2(rem, _min2(prem, base))
        plan = BoolVal(True) if mutant == "ira_eligible" else Not(is_ira)
        active = And(owner_ok, retired, plan, prem > 0, raw_excl > 0)
        ineligible = ineligible + If(And(owner_ok, retired, is_ira), prem, IntVal(0))
        excl = If(active, raw_excl, IntVal(0))
        per_form.append(excl)
        if mutant == "shared_cap":
            rem_p = rem_p - excl
        else:
            rem_p = If(is_spouse, rem_p, rem_p - excl)
            rem_s = If(is_spouse, rem_s - excl, rem_s)
        prim_total = If(is_spouse, prim_total, prim_total + excl)
        spouse_total = If(is_spouse, spouse_total + excl, spouse_total)
    total = prim_total + spouse_total
    return {
        "primaryExcludedCents": prim_total,
        "spouseExcludedCents": spouse_total,
        "totalExcludedCents": total,
        "hasResult": total > 0,
        "ineligibleIraPremiumsCents": ineligible,
        "perForm": per_form,
    }


def clergy_tax_model(
    is_spouse,
    includes_spouse_wages,
    raw_allowance,
    has_expenses,
    raw_expenses,
    has_fmv,
    raw_fmv,
    form4361_approved,
    mode: str,
    mutant: str | None = None,
) -> dict:
    """IRC 107 housing exclusion and IRC 1402(e) Form 4361 ministerial SE exemption."""
    allowance = _line_nonneg(raw_allowance, mode)
    present = Or(allowance != 0, form4361_approved)
    owner_spouse = And(is_spouse, includes_spouse_wages)
    actual_cap = If(has_expenses, _line_nonneg(raw_expenses, mode), allowance)
    fmv_cap = allowance if mutant == "ignore_fmv_cap" else If(has_fmv, _line_nonneg(raw_fmv, mode), allowance)
    excluded = _min2(allowance, _min2(actual_cap, fmv_cap))
    taxable_excess = _max0(allowance - excluded)
    se_included = allowance if mutant == "ignore_form4361_se" else If(form4361_approved, IntVal(0), allowance)
    return {
        "present": present,
        "ownerIsSpouse": owner_spouse,
        "housingAllowanceCents": allowance,
        "incomeTaxExcludedHousingCents": excluded,
        "taxableExcessHousingAllowanceCents": taxable_excess,
        "seHousingAllowanceIncludedCents": se_included,
        "form4361Approved": form4361_approved,
        "seExempt": form4361_approved,
        "warn4361": And(present, form4361_approved),
        "warnSeIncluded": And(present, Not(form4361_approved), allowance > 0),
    }


def prove_occupation_rules_sync() -> None:
    p1, b1, p2, b2 = Ints("occ_p1 occ_b1 occ_p2 occ_b2")
    sp1, sp2, ret1, ret2, inc_sp = Bool("occ_sp1"), Bool("occ_sp2"), Bool("occ_ret1"), Bool("occ_ret2"), Bool("occ_inc_sp")
    ira1, ira2 = Bool("occ_ira1"), Bool("occ_ira2")
    dom_402 = [p1 >= 0, b1 >= 0, p2 >= 0, b2 >= 0]

    for mode in ROUNDING_MODES:
        forms = [(sp1, ret1, p1, b1, ira1), (sp2, ret2, p2, b2, ira2)]

        def law_402(mutant, m_mode=mode, m_forms=forms):
            r = public_safety_402l_model(m_forms, inc_sp, m_mode, mutant)
            p_cap = r["primaryExcludedCents"] <= IRC_402L_ANNUAL_CAP_CENTS
            s_cap = r["spouseExcludedCents"] <= IRC_402L_ANNUAL_CAP_CENTS
            conserve = r["primaryExcludedCents"] + r["spouseExcludedCents"] == r["totalExcludedCents"]
            nonneg = And(r["primaryExcludedCents"] >= 0, r["spouseExcludedCents"] >= 0)
            sp_gate = Implies(Not(inc_sp), r["spouseExcludedCents"] == 0)
            independent = Implies(
                And(Not(sp1), sp2, ret1, ret2, Not(ira1), Not(ira2), inc_sp, p1 >= IRC_402L_ANNUAL_CAP_CENTS, b1 >= IRC_402L_ANNUAL_CAP_CENTS, p2 >= IRC_402L_ANNUAL_CAP_CENTS, b2 >= IRC_402L_ANNUAL_CAP_CENTS),
                r["totalExcludedCents"] == 2 * IRC_402L_ANNUAL_CAP_CENTS,
            )
            plans_only = Implies(And(ira1, ira2), r["totalExcludedCents"] == 0)
            return And(p_cap, s_cap, conserve, nonneg, sp_gate, independent, plans_only)

        prove(f"occupation_rules 402l {mode}", [*dom_402, Not(law_402(None))])
        for mut in ("shared_cap", "ignore_spouse_gate", "ira_eligible"):
            expect_counterexample(f"occupation_rules 402l {mode} {mut}", [*dom_402, Not(law_402(mut))])

    allow, exp, fmv = Ints("clergy_allow clergy_exp clergy_fmv")
    is_sp, has_exp, has_fmv, f4361 = Bool("clergy_sp"), Bool("clergy_has_exp"), Bool("clergy_has_fmv"), Bool("clergy_4361")
    dom_clergy = [allow >= 0, exp >= 0, fmv >= 0]

    for mode in ROUNDING_MODES:
        def law_clergy(mutant, m_mode=mode):
            r = clergy_tax_model(is_sp, inc_sp, allow, has_exp, exp, has_fmv, fmv, f4361, m_mode, mutant)
            conserve = r["incomeTaxExcludedHousingCents"] + r["taxableExcessHousingAllowanceCents"] == r["housingAllowanceCents"]
            fmv_bound = Implies(has_fmv, r["incomeTaxExcludedHousingCents"] <= _line_nonneg(fmv, m_mode))
            exp_bound = Implies(has_exp, r["incomeTaxExcludedHousingCents"] <= _line_nonneg(exp, m_mode))
            se_rule = And(
                Implies(f4361, r["seHousingAllowanceIncludedCents"] == 0),
                Implies(Not(f4361), r["seHousingAllowanceIncludedCents"] == r["housingAllowanceCents"]),
            )
            return And(conserve, fmv_bound, exp_bound, se_rule)

        prove(f"occupation_rules clergy {mode}", [*dom_clergy, Not(law_clergy(None))])
        for mut in ("ignore_fmv_cap", "ignore_form4361_se"):
            expect_counterexample(f"occupation_rules clergy {mode} {mut}", [*dom_clergy, Not(law_clergy(mut))])


def occupation_rules_sync_cases() -> list[dict]:
    cases: list[dict] = []
    for mode in ROUNDING_MODES:
        cases.extend([
            {"kind": "402l", "mode": mode, "includesSpouseWages": False, "forms": []},
            {"kind": "402l", "mode": mode, "includesSpouseWages": False, "forms": [
                {"id": "p0", "owner": "primary", "retired": False, "premiums": 100_000, "base": 200_000},
                {"id": "p1", "owner": "primary", "retired": True, "premiums": None, "base": 200_000},
                {"id": "p2", "owner": "primary", "retired": True, "premiums": 0, "base": 200_000},
                {"id": "p3", "owner": "primary", "retired": True, "premiums": 50_000, "base": 0},
                {"id": "s1", "owner": "spouse", "retired": True, "premiums": 150_000, "base": 250_000},
            ]},
            {"kind": "402l", "mode": mode, "includesSpouseWages": True, "forms": [
                {"id": "p1", "owner": "primary", "retired": True, "premiums": 200_050, "base": 500_000},
                {"id": "p2", "owner": "primary", "retired": True, "premiums": 250_000, "base": 500_000},
                {"id": "p3", "owner": "primary", "retired": True, "premiums": 10_000, "base": 500_000},
                {"id": "s1", "owner": "spouse", "retired": True, "premiums": 180_050, "base": 120_050},
                {"id": "s2", "owner": "spouse", "retired": True, "premiums": 250_000, "base": 400_000},
            ]},
            {"kind": "402l", "mode": mode, "includesSpouseWages": True, "forms": [
                {"id": "p-cap", "owner": "primary", "retired": True, "premiums": 300_001, "base": 300_001},
                {"id": "s-sub", "owner": "spouse", "retired": True, "premiums": 299_999, "base": 300_000},
            ]},
            {"kind": "402l", "mode": mode, "includesSpouseWages": True, "forms": [
                {"id": "p-1", "owner": "primary", "retired": True, "premiums": 1, "base": 1},
            ]},
            {"kind": "402l", "mode": mode, "includesSpouseWages": False, "forms": [
                {"id": "s-only", "owner": "spouse", "retired": True, "premiums": 100_000, "base": 100_000},
            ]},
            *[{"kind": "402l", "mode": mode, "includesSpouseWages": joint, "forms": [
                {"id": "same", "owner": "primary", "retired": True, "premiums": 100_050, "base": 500_000, "ira": ira},
                {"id": "same", "owner": "primary", "retired": True, "premiums": 1, "base": 500_000, "code": code},
                {"id": "same", "owner": "spouse", "retired": True, "premiums": 90_050, "base": 500_000, "conversion": ira},
                {"id": "none", "owner": "primary", "retired": True, "premiums": 0, "base": 500_000, "ira": True},
                {"id": "none", "owner": "primary", "retired": False, "premiums": 70_000, "base": 500_000, "ira": True},
            ]} for joint in (True, False) for ira in (True, False) for code in ("7", "S")],
            {"kind": "clergy", "mode": mode, "includesSpouseWages": True, "input": None},
            {"kind": "clergy", "mode": mode, "includesSpouseWages": True, "input": {"owner": "primary", "housingAllowanceCents": 0, "form4361Approved": False}},
            {"kind": "clergy", "mode": mode, "includesSpouseWages": True, "input": {"owner": "primary", "housingAllowanceCents": 0, "form4361Approved": True}},
            {"kind": "clergy", "mode": mode, "includesSpouseWages": False, "input": {"owner": "spouse", "housingAllowanceCents": 1_200_050, "form4361Approved": False}},
            {"kind": "clergy", "mode": mode, "includesSpouseWages": True, "input": {"owner": "spouse", "housingAllowanceCents": 1_200_050, "housingExpensesCents": 900_050, "fairRentalValueCents": 1_500_000, "form4361Approved": False}},
            {"kind": "clergy", "mode": mode, "includesSpouseWages": True, "input": {"owner": "primary", "housingAllowanceCents": 1_200_050, "housingExpensesCents": 1_400_000, "fairRentalValueCents": 800_050, "form4361Approved": True}},
            {"kind": "clergy", "mode": mode, "includesSpouseWages": True, "input": {"owner": "primary", "housingAllowanceCents": 1, "housingExpensesCents": 0, "fairRentalValueCents": 1, "form4361Approved": False}},
        ])
    return cases


def is_ira_row(form: dict) -> bool:
    return form.get("ira", False) or form.get("conversion", False) or form.get("code") == "S"


def occupation_rules_sync_expected(case: dict) -> dict:
    mode = case["mode"]
    inc_sp = BoolVal(case["includesSpouseWages"])
    if case["kind"] == "402l":
        forms = [
            (BoolVal(f["owner"] == "spouse"), BoolVal(f["retired"]), IntVal(f["premiums"] or 0), IntVal(f["base"]), BoolVal(is_ira_row(f)))
            for f in case["forms"]
        ]
        m = public_safety_402l_model(forms, inc_sp, mode)
        vals = concrete_values({k: v for k, v in m.items() if k != "perForm"})
        per_form = [concrete_values({"v": expr})["v"] for expr in m["perForm"]]
        excluded_by_id: dict[str, int] = {}
        for form, excluded in zip(case["forms"], per_form, strict=True):
            if excluded > 0:
                excluded_by_id[form["id"]] = excluded_by_id.get(form["id"], 0) + excluded
        ineligible = vals["ineligibleIraPremiumsCents"] or -1
        if not vals["hasResult"]:
            return {"result": None, "warningCents": -1, "ineligibleCents": ineligible}
        return {
            "result": {
                "primaryExcludedCents": vals["primaryExcludedCents"],
                "spouseExcludedCents": vals["spouseExcludedCents"],
                "totalExcludedCents": vals["totalExcludedCents"],
                "excludedByFormId": excluded_by_id,
            },
            "warningCents": vals["totalExcludedCents"],
            "ineligibleCents": ineligible,
        }
    inp = case["input"]
    if inp is None:
        return {"result": None, "warningCode": None, "warningCents": -1}
    m = clergy_tax_model(
        BoolVal(inp.get("owner") == "spouse"),
        inc_sp,
        IntVal(inp["housingAllowanceCents"]),
        BoolVal(inp.get("housingExpensesCents") is not None),
        IntVal(inp.get("housingExpensesCents") or 0),
        BoolVal(inp.get("fairRentalValueCents") is not None),
        IntVal(inp.get("fairRentalValueCents") or 0),
        BoolVal(inp.get("form4361Approved", False)),
        mode,
    )
    vals = concrete_values(m)
    if not vals["present"]:
        return {"result": None, "warningCode": None, "warningCents": -1}
    code = "CLERGY_FORM_4361_SE_EXEMPT" if vals["warn4361"] else ("CLERGY_HOUSING_ALLOWANCE_SE_INCLUDED" if vals["warnSeIncluded"] else None)
    return {
        "result": {
            "owner": "spouse" if vals["ownerIsSpouse"] else "primary",
            "housingAllowanceCents": vals["housingAllowanceCents"],
            "incomeTaxExcludedHousingCents": vals["incomeTaxExcludedHousingCents"],
            "taxableExcessHousingAllowanceCents": vals["taxableExcessHousingAllowanceCents"],
            "seHousingAllowanceIncludedCents": vals["seHousingAllowanceIncludedCents"],
            "form4361Approved": vals["form4361Approved"],
            "seExempt": vals["seExempt"],
        },
        "warningCode": code,
        "warningCents": vals["housingAllowanceCents"] if vals["warnSeIncluded"] else -1,
    }
