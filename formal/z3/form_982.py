"""Z3 proofs and concrete evaluator for Form 982 (IRC 108 canceled debt exclusions)."""

from __future__ import annotations

from z3 import And, BoolVal, If, Implies, Ints, IntVal, Not

from common import ROUNDING_MODES, _line_nonneg, _max0, _min2, concrete_cents

PRINCIPAL_RESIDENCE_CAPS: dict[int, dict[str, int]] = {
    2022: {"single": 75_000_000, "hoh": 75_000_000, "mfj": 75_000_000, "mfs": 37_500_000},
    2023: {"single": 75_000_000, "hoh": 75_000_000, "mfj": 75_000_000, "mfs": 37_500_000},
    2024: {"single": 75_000_000, "hoh": 75_000_000, "mfj": 75_000_000, "mfs": 37_500_000},
    2025: {"single": 75_000_000, "hoh": 75_000_000, "mfj": 75_000_000, "mfs": 37_500_000},
    2026: {"single": 0, "hoh": 0, "mfj": 0, "mfs": 0},
}


def form_982_model(
    canceled_debt,
    liabilities,
    assets_fmv,
    title11: bool,
    insolvency: bool,
    principal_residence: bool,
    year: int,
    status: str,
    mode: str,
    *,
    apply_pr_cap: bool = True,
    precedence_pr_over_insolvency: bool = True,
    student_loan_death_disability: bool = False,
):
    debt = _line_nonneg(canceled_debt, mode)
    liab = _line_nonneg(liabilities, mode)
    assets = _line_nonneg(assets_fmv, mode)
    insolvency_amt = _max0(liab - assets)
    pr_eligible = year <= 2025
    pr_cap = IntVal(PRINCIPAL_RESIDENCE_CAPS[year][status])

    if student_loan_death_disability:
        excluded = debt
        applied = "student_loan_death_disability"
    elif title11:
        excluded = debt
        applied = "title11"
    elif precedence_pr_over_insolvency and principal_residence and pr_eligible:
        excluded = _min2(debt, pr_cap) if apply_pr_cap else debt
        applied = "principal_residence"
    elif insolvency:
        excluded = If(insolvency_amt > 0, _min2(debt, insolvency_amt), IntVal(0))
        applied = "insolvency"
    elif not precedence_pr_over_insolvency and principal_residence and pr_eligible:
        excluded = _min2(debt, pr_cap) if apply_pr_cap else debt
        applied = "principal_residence"
    else:
        excluded = IntVal(0)
        applied = "none"

    taxable = debt - excluded
    return {
        "canceledDebtCents": debt,
        "liabilitiesBeforeDischargeCents": liab,
        "assetsFmvBeforeDischargeCents": assets,
        "insolvencyAmountCents": insolvency_amt,
        "principalResidenceCapCents": pr_cap,
        "excludedCanceledDebtCents": excluded,
        "taxableCanceledDebtCents": taxable,
        "requiredAttributeReductionCents": IntVal(0) if applied == "student_loan_death_disability" else excluded,
        "appliedExclusion": applied,
    }


def form_982_expected(case: dict) -> dict | None:
    mode = case["mode"]
    year = case["year"]
    status = case["status"]
    debt_val = concrete_cents({"d": _line_nonneg(IntVal(case["canceledDebtCents"]), mode)})["d"]
    if debt_val <= 0:
        return None
    m = form_982_model(
        IntVal(case["canceledDebtCents"]),
        IntVal(case["liabilitiesBeforeDischargeCents"]),
        IntVal(case["assetsFmvBeforeDischargeCents"]),
        case["title11Bankruptcy"],
        case["insolvency"],
        case["qualifiedPrincipalResidence"],
        year,
        status,
        mode,
        student_loan_death_disability=case.get("studentLoanDeathOrDisability", False),
    )
    vals = concrete_cents({k: v for k, v in m.items() if k != "appliedExclusion"})
    applied = m["appliedExclusion"]
    if applied == "insolvency" and vals["insolvencyAmountCents"] <= 0:
        applied = "none"
    reds = [
        case.get("nolReductionCents", 0),
        case.get("generalBusinessCreditReductionCents", 0),
        case.get("minimumTaxCreditReductionCents", 0),
        case.get("capitalLossCarryoverReductionCents", 0),
        case.get("basisReductionCents", 0),
        case.get("principalResidenceBasisReductionCents", 0),
        case.get("passiveActivityLossReductionCents", 0),
        case.get("foreignTaxCreditReductionCents", 0),
    ]
    lined_reds = [concrete_cents({"r": _line_nonneg(IntVal(r), mode)})["r"] for r in reds]
    total_red = sum(lined_reds)
    pr_basis_red = lined_reds[5]
    def _usd(cents: int) -> str:
        return f"${cents / 100:,.2f}"

    warnings: list[str] = []
    messages: list[str] = []
    if case["qualifiedPrincipalResidence"] and year > 2025:
        warnings.append("FORM_982_PRINCIPAL_RESIDENCE_EXPIRED_2026")
        messages.append(
            f"Qualified principal residence indebtedness exclusion (IRC 108(a)(1)(E)) expired after 2025 and does not apply for tax year {year}; Form 982 box 1e is not applied."
        )
    if case.get("qualifiedFarmIndebtedness", False) or case.get("qualifiedRealPropertyBusiness", False):
        warnings.append("FORM_982_UNSUPPORTED_EXCLUSION")
        unsupported: list[str] = []
        if case.get("qualifiedFarmIndebtedness", False):
            unsupported.append("qualified farm indebtedness (IRC 108(g), box 1c)")
        if case.get("qualifiedRealPropertyBusiness", False):
            unsupported.append("qualified real property business indebtedness (IRC 108(c), box 1d)")
        messages.append(
            f"Form 982 {' and '.join(unsupported)} is not modeled; the exclusion is not applied and must be prepared outside TaxHarness."
        )
    if applied == "student_loan_death_disability":
        warnings.append("FORM_982_STUDENT_LOAN_DEATH_DISABILITY_EXCLUDED")
        messages.append(
            f"Excluded {_usd(vals['excludedCanceledDebtCents'])} of student loan debt discharged due to death or total and permanent disability under IRC 108(f)(5) with no tax attribute reduction required."
        )
    missing_red = pr_basis_red == 0 if applied == "principal_residence" else total_red == 0
    if vals["requiredAttributeReductionCents"] > 0 and missing_red:
        warnings.append("FORM_982_ATTRIBUTE_REDUCTION_REVIEW")
        if applied == "principal_residence":
            messages.append(
                f"Form 982 excludes {_usd(vals['excludedCanceledDebtCents'])} of qualified principal residence debt under IRC 108(a)(1)(E); enter the required principal residence basis reduction on Form 982 Line 10b under IRC 108(h)(1)."
            )
        else:
            messages.append(
                f"Form 982 excludes {_usd(vals['excludedCanceledDebtCents'])} of canceled debt under IRC 108; reduce tax attributes (NOLs, credits, capital losses, or property basis) in Part II under IRC 108(b)."
            )
    if vals["taxableCanceledDebtCents"] > 0:
        warnings.append("FORM_982_TAXABLE_CANCELED_DEBT")
        if applied == "principal_residence":
            reason = f"Canceled principal residence debt exceeding the {_usd(vals['principalResidenceCapCents'])} IRC 108(h)(2) cap"
        elif applied == "insolvency":
            reason = "Canceled debt exceeding insolvency"
        else:
            reason = "Canceled debt not excluded on Form 982"
        messages.append(f"{reason} ({_usd(vals['taxableCanceledDebtCents'])}) is included in taxable other income on Schedule 1.")
    return {
        "canceledDebtCents": vals["canceledDebtCents"],
        "insolvencyAmountCents": vals["insolvencyAmountCents"],
        "appliedExclusion": applied,
        "principalResidenceCapCents": vals["principalResidenceCapCents"],
        "excludedCanceledDebtCents": vals["excludedCanceledDebtCents"],
        "taxableCanceledDebtCents": vals["taxableCanceledDebtCents"],
        "requiredAttributeReductionCents": vals["requiredAttributeReductionCents"],
        "totalReportedReductionCents": total_red,
        "warningCodes": warnings,
        "warningMessages": messages,
    }


def prove_form_982(prove, expect_counterexample) -> None:
    debt, liab, assets = Ints("f982Debt f982Liab f982Assets")
    dom = [debt > 0, liab >= 0, assets >= 0]
    for mode in ROUNDING_MODES:
        for year in (2025, 2026):
            for status in ("single", "mfs"):
                for title11, insolv, pr in (
                    (True, False, False),
                    (False, False, True),
                    (False, True, False),
                    (False, True, True),
                    (False, False, False),
                ):
                    m = form_982_model(debt, liab, assets, title11, insolv, pr, year, status, mode)
                    cap = PRINCIPAL_RESIDENCE_CAPS[year][status]
                    prove(
                        f"form-982 {year} {status} {mode} t11={title11} ins={insolv} pr={pr} conservation and caps",
                        [
                            *dom,
                            Not(And(
                                m["excludedCanceledDebtCents"] >= 0,
                                m["taxableCanceledDebtCents"] >= 0,
                                m["excludedCanceledDebtCents"] + m["taxableCanceledDebtCents"] == m["canceledDebtCents"],
                                m["requiredAttributeReductionCents"] == m["excludedCanceledDebtCents"],
                                Implies(BoolVal(title11), m["taxableCanceledDebtCents"] == 0),
                                Implies(BoolVal(not title11 and pr and year <= 2025),
                                        m["excludedCanceledDebtCents"] <= cap),
                                Implies(BoolVal(not title11 and pr and year > 2025 and not insolv),
                                        m["excludedCanceledDebtCents"] == 0),
                                Implies(BoolVal(not title11 and not (pr and year <= 2025) and insolv),
                                        m["excludedCanceledDebtCents"] <= m["insolvencyAmountCents"]),
                            )),
                        ],
                    )
        # Mutant 1: omitting principal residence cap violates $750k/$375k statutory ceiling
        bad_cap = form_982_model(debt, liab, assets, False, False, True, 2025, "mfs", mode, apply_pr_cap=False)
        expect_counterexample(
            f"form-982 mutant uncapped principal residence {mode}",
            [*dom, Not(bad_cap["excludedCanceledDebtCents"] <= 37_500_000)],
        )
        # Mutant 2: inverting IRC 108(a)(2)(C) precedence (insolvency over principal residence)
        good_prec = form_982_model(debt, liab, assets, False, True, True, 2025, "single", mode, precedence_pr_over_insolvency=True)
        bad_prec = form_982_model(debt, liab, assets, False, True, True, 2025, "single", mode, precedence_pr_over_insolvency=False)
        expect_counterexample(
            f"form-982 mutant inverted 108(a)(2)(C) precedence {mode}",
            [*dom, Not(good_prec["excludedCanceledDebtCents"] == bad_prec["excludedCanceledDebtCents"])],
        )
