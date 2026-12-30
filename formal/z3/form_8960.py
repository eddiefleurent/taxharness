"""Z3 proofs and concrete evaluator for Form 8960 Net Investment Income Tax (NIIT)."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not, Or

from common import ROUNDING_MODES, SALT_LIMITS, _max0, _min2, _round_nonneg, concrete_cents, parse_tables, read, z3_apply
from schedule_a import salt_limit

FORM_8960_THRESHOLDS: dict[str, int] = {
    "mfj": 25_000_000,
    "single": 20_000_000,
    "hoh": 20_000_000,
    "mfs": 12_500_000,
}


def form_8960_model(
    taxable_interest,
    ordinary_dividends,
    allowable_cap_gain,
    schedule_e,
    agi,
    status: str,
    mode: str,
    *,
    annuities=None,
    form_4797_ordinary=None,
    raw_investment_interest_expense=None,
    qualified_dividends=None,
    preferential_cap_gain=None,
    election_cents=None,
    investment_expenses=None,
    use_itemized=False,
    raw_allocable_state_tax=None,
    state_income_tax=None,
    salt_cap=None,
    elect_sales_tax=False,
    cap_allocable_state_tax: bool = True,
    use_min_base: bool = True,
    clamp_nii: bool = True,
    enforce_mfs_threshold: bool = True,
    subtract_investment_interest: bool = True,
    include_annuities: bool = True,
    include_form_4797: bool = True,
):
    if annuities is None:
        annuities = IntVal(0)
    if form_4797_ordinary is None:
        form_4797_ordinary = IntVal(0)
    if raw_investment_interest_expense is None:
        raw_investment_interest_expense = IntVal(0)
    if qualified_dividends is None:
        qualified_dividends = IntVal(0)
    if preferential_cap_gain is None:
        preferential_cap_gain = IntVal(0)
    if election_cents is None:
        election_cents = IntVal(0)
    if investment_expenses is None:
        investment_expenses = IntVal(0)
    if raw_allocable_state_tax is None:
        raw_allocable_state_tax = IntVal(0)
    if state_income_tax is None:
        state_income_tax = IntVal(0)
    if salt_cap is None:
        salt_cap = IntVal(0)
    election = _min2(qualified_dividends + preferential_cap_gain, election_cents)
    eligible_investment_income = _max0(
        taxable_interest + ordinary_dividends - qualified_dividends + _max0(allowable_cap_gain - preferential_cap_gain) + election - investment_expenses
    )
    cond = BoolVal(use_itemized) if type(use_itemized) is bool else use_itemized
    sales = BoolVal(elect_sales_tax) if type(elect_sales_tax) is bool else elect_sales_tax
    deductible_investment_interest = If(cond, _min2(raw_investment_interest_expense, eligible_investment_income), IntVal(0))
    income_tax_ceiling = _min2(state_income_tax, salt_cap) if cap_allocable_state_tax else state_income_tax
    effective_allocable_state_tax = If(Or(Not(cond), sales), IntVal(0), _min2(raw_allocable_state_tax, income_tax_ceiling))
    deductions = deductible_investment_interest + effective_allocable_state_tax
    line3_annuities = annuities if include_annuities else IntVal(0)
    line5a_form_4797 = form_4797_ordinary if include_form_4797 else IntVal(0)
    nii_raw = taxable_interest + ordinary_dividends + line3_annuities + allowable_cap_gain + line5a_form_4797 + schedule_e
    if subtract_investment_interest:
        nii_raw = nii_raw - deductions
    nii = _max0(nii_raw) if clamp_nii else nii_raw
    thr_val = FORM_8960_THRESHOLDS["single"] if (status == "mfs" and not enforce_mfs_threshold) else FORM_8960_THRESHOLDS[status]
    thr = IntVal(thr_val)
    magi_over = _max0(agi - thr)
    base = _min2(nii, magi_over) if use_min_base else nii
    niit = _round_nonneg(base * 38, 1_000, mode) if clamp_nii else z3_apply(base, IntVal(38), IntVal(1_000), mode)
    return {
        "eligibleInvestmentIncomeCents": eligible_investment_income,
        "electionCents": election,
        "investmentInterestDeductibleCents": deductible_investment_interest,
        "allocableStateTaxCents": effective_allocable_state_tax,
        "deductionsCents": deductions,
        "netInvestmentIncomeCents": nii,
        "magiOverNiitThresholdCents": magi_over,
        "niitBaseCents": base,
        "niitCents": niit,
        "thresholdCents": thr,
    }


_STANDARD_DEDUCTIONS: dict[tuple[int, str], int] | None = None


def _standard_deduction_cents(year: int, status: str) -> int:
    global _STANDARD_DEDUCTIONS
    if _STANDARD_DEDUCTIONS is None:
        _STANDARD_DEDUCTIONS = {(t["year"], t["status"]): t["stdDed"] for t in parse_tables(read("src/tax/core/params-years.ts"))}
    return _STANDARD_DEDUCTIONS[(year, status)]


def form_8960_derived_cases(tables: list[dict]) -> list[dict]:
    std = {(t["year"], t["status"]): t["stdDed"] for t in tables}[(2025, "single")]
    cases: list[dict] = []
    for mode in ROUNDING_MODES:
        row = {"year": 2025, "status": "single", "mode": mode, "standardDeductionCents": std, "scheduleE": 0, "dividends": 0, "capGain": 0, "electItemized": False}
        cases.append({**row, "interest": 3_000_000, "wages": 20_000_000, "agi": 23_000_000, "investmentInterestCents": 2_000_000, "investmentInterestExpensesCents": 2_000_000})
        cases.append({**row, "interest": 2_000_000, "wages": 20_000_000, "agi": 22_000_000, "investmentInterestCents": 0, "investmentInterestExpensesCents": std})
    return cases


def form_8960_expected(case: dict) -> dict[str, int]:
    agi = IntVal(case["agi"])
    state_income_tax = case.get("stateTaxCents", case.get("allocableStateTaxCents", 0))
    sales_tax = case.get("salesTaxCents", 0)
    salt_paid = max(state_income_tax, sales_tax)
    salt_cap = _min2(IntVal(salt_paid), salt_limit(agi, SALT_LIMITS[case["year"]][case["status"] == "mfs"], case["mode"]))
    common_kw = {
        "annuities": IntVal(case.get("annuitiesCents", 0)),
        "form_4797_ordinary": IntVal(case.get("form4797OrdinaryCents", 0)),
        "raw_investment_interest_expense": IntVal(case.get("investmentInterestExpensesCents", case.get("rawInvestmentInterestExpenseCents", 0))),
        "qualified_dividends": IntVal(case.get("qualifiedDividendsCents", 0)),
        "preferential_cap_gain": IntVal(case.get("preferentialCapGainCents", 0)),
        "election_cents": IntVal(case.get("electionCents", case.get("investmentInterestElectionCents", 0))),
        "investment_expenses": IntVal(case.get("investmentExpensesCents", 0)),
        "raw_allocable_state_tax": IntVal(case.get("allocableStateTaxCents", case.get("niitAllocableStateTaxCents", 0))),
        "state_income_tax": IntVal(state_income_tax),
        "salt_cap": salt_cap,
        "elect_sales_tax": sales_tax > state_income_tax,
    }
    probe = concrete_cents(form_8960_model(IntVal(case["interest"]), IntVal(case["dividends"]), IntVal(case["capGain"]), IntVal(case["scheduleE"]), agi, case["status"], case["mode"], use_itemized=True, **common_kw))
    salt_deductible = min(salt_paid, concrete_cents({"saltLimit": salt_limit(agi, SALT_LIMITS[case["year"]][case["status"] == "mfs"], case["mode"])})["saltLimit"])
    itemized_total = case.get("itemizedDeductionsCents", salt_deductible + probe["investmentInterestDeductibleCents"])
    standard = case.get("standardDeductionCents", _standard_deduction_cents(case["year"], case["status"]))
    forced = bool(case.get("electItemized", False)) or (case["status"] == "mfs" and bool(case.get("spouseItemizes", False)))
    use_itemized = forced or itemized_total > standard
    model = form_8960_model(
        IntVal(case["interest"]),
        IntVal(case["dividends"]),
        IntVal(case["capGain"]),
        IntVal(case["scheduleE"]),
        agi,
        case["status"],
        case["mode"],
        use_itemized=use_itemized,
        **common_kw,
    )
    concrete = concrete_cents(model)
    return {
        "niitCents": concrete["niitCents"],
        "investmentInterestCents": concrete["investmentInterestDeductibleCents"],
        "allocableStateTaxCents": concrete["allocableStateTaxCents"],
    }


def prove_form_8960(prove, expect_counterexample) -> None:
    i1, d1, ann1, c1, f4797_1, e1, agi1, raw1, alloc1, qdiv1, pref1, elect1, invexp1 = Ints(
        "f8960Int1 f8960Div1 f8960Ann1 f8960Cap1 f8960F47971 f8960SchE1 f8960Agi1 f8960RawInv1 f8960Alloc1 f8960QualDiv1 f8960Pref1 f8960Elect1 f8960InvExp1"
    )
    i2, ann2, f4797_2, agi2, raw2, alloc2, sit1, cap1, cap2 = Ints(
        "f8960Int2 f8960Ann2 f8960F47972 f8960Agi2 f8960RawInv2 f8960Alloc2 f8960StateIncomeTax1 f8960SaltCap1 f8960SaltCap2"
    )
    u1, sales1 = Bool("f8960UseItemized1"), Bool("f8960ElectSales1")
    dom = [
        i1 >= 0, d1 >= 0, ann1 >= 0, c1 >= -300_000, raw1 >= 0, alloc1 >= 0, qdiv1 >= 0, qdiv1 <= d1, pref1 >= 0, pref1 <= _max0(c1),
        elect1 >= 0, invexp1 >= 0, raw2 >= raw1, alloc2 >= alloc1, sit1 >= 0, cap1 >= 0, cap2 >= cap1,
    ]

    for mode in ROUNDING_MODES:
        for status, thr in FORM_8960_THRESHOLDS.items():
            kw = {
                "annuities": ann1, "form_4797_ordinary": f4797_1,
                "raw_investment_interest_expense": raw1, "qualified_dividends": qdiv1, "preferential_cap_gain": pref1,
                "election_cents": elect1, "investment_expenses": invexp1, "use_itemized": u1,
                "raw_allocable_state_tax": alloc1, "state_income_tax": sit1, "salt_cap": cap1, "elect_sales_tax": sales1,
            }
            m1 = form_8960_model(i1, d1, c1, e1, agi1, status, mode, **kw)
            m_nii = form_8960_model(i2, d1, c1, e1, agi1, status, mode, **kw)
            m_ann = form_8960_model(i1, d1, c1, e1, agi1, status, mode, **{**kw, "annuities": ann2})
            m_4797 = form_8960_model(i1, d1, c1, e1, agi1, status, mode, **{**kw, "form_4797_ordinary": f4797_2})
            m_agi = form_8960_model(i1, d1, c1, e1, agi2, status, mode, **kw)
            m_inv = form_8960_model(i1, d1, c1, e1, agi1, status, mode, **{**kw, "raw_investment_interest_expense": raw2})
            m_alloc = form_8960_model(i1, d1, c1, e1, agi1, status, mode, **{**kw, "raw_allocable_state_tax": alloc2})
            m_cap = form_8960_model(i1, d1, c1, e1, agi1, status, mode, **{**kw, "salt_cap": cap2})
            alloc = m1["allocableStateTaxCents"]
            inv = m1["investmentInterestDeductibleCents"]
            gross = i1 + d1 + ann1 + c1 + f4797_1 + e1
            tax_error = 1_000 * m1["niitCents"] - 38 * m1["niitBaseCents"]
            prove(
                f"form-8960 {status} {mode} allocable SALT and investment interest stay within Schedule A bounds",
                [
                    *dom,
                    Not(And(
                        alloc >= 0, alloc <= cap1, alloc <= sit1, alloc <= alloc1,
                        Implies(Not(u1), alloc == 0), Implies(sales1, alloc == 0),
                        inv >= 0, inv <= raw1, Implies(Not(u1), inv == 0),
                    )),
                ],
            )
            expected_base = _min2(_max0(gross - inv - alloc), _max0(agi1 - thr))
            prove(
                f"form-8960 {status} {mode} NIIT base and tax equal the statutory formula",
                [
                    *dom,
                    Not(And(
                        m1["niitBaseCents"] == expected_base,
                        m1["niitCents"] == _round_nonneg(expected_base * 38, 1_000, mode),
                    )),
                ],
            )
            prove(
                f"form-8960 {status} {mode} NIIT base and 3.8% tax bounds",
                [
                    *dom,
                    Not(And(
                        m1["niitBaseCents"] >= 0,
                        m1["niitBaseCents"] <= _max0(gross),
                        m1["niitBaseCents"] <= _max0(agi1 - thr),
                        m1["niitCents"] >= 0,
                        m1["niitCents"] <= m1["niitBaseCents"],
                        tax_error <= 50_000, tax_error >= -50_000,
                        Implies(agi1 <= thr, m1["niitCents"] == 0),
                        Implies(gross <= 0, m1["niitCents"] == 0),
                    )),
                ],
            )
            prove(
                f"form-8960 {status} {mode} monotonicity in NII, annuities, Form 4797, AGI, investment interest, allocable SALT and SALT cap",
                [
                    *dom,
                    i2 >= i1,
                    ann2 >= ann1,
                    f4797_2 >= f4797_1,
                    agi2 >= agi1,
                    Not(And(
                        m1["niitBaseCents"] <= m_nii["niitBaseCents"],
                        m1["niitCents"] <= m_nii["niitCents"],
                        m1["niitBaseCents"] <= m_ann["niitBaseCents"],
                        m1["niitCents"] <= m_ann["niitCents"],
                        m1["niitBaseCents"] <= m_4797["niitBaseCents"],
                        m1["niitCents"] <= m_4797["niitCents"],
                        m1["niitBaseCents"] <= m_agi["niitBaseCents"],
                        m1["niitCents"] <= m_agi["niitCents"],
                        m_inv["niitBaseCents"] <= m1["niitBaseCents"],
                        m_inv["netInvestmentIncomeCents"] <= m1["netInvestmentIncomeCents"],
                        m_inv["niitCents"] <= m1["niitCents"],
                        m_alloc["niitCents"] <= m1["niitCents"],
                        m_cap["niitCents"] <= m1["niitCents"],
                        m_cap["allocableStateTaxCents"] >= alloc,
                    )),
                ],
            )

    no_min = form_8960_model(i1, d1, c1, e1, agi1, "single", "cents", use_min_base=False)
    expect_counterexample(
        "form-8960 omitting min with MAGI excess taxes filers below NIIT threshold",
        [*dom, agi1 <= 20_000_000, Not(no_min["niitCents"] == 0)],
    )
    uncapped = form_8960_model(
        i1, d1, c1, e1, agi1, "single", "cents", use_itemized=u1, raw_allocable_state_tax=alloc1,
        state_income_tax=sit1, salt_cap=cap1, elect_sales_tax=sales1, cap_allocable_state_tax=False,
    )
    expect_counterexample(
        "form-8960 allocable state tax ignoring the Schedule A SALT cap exceeds the capped deduction",
        [*dom, Not(uncapped["allocableStateTaxCents"] <= cap1)],
    )
    unclamped = form_8960_model(i1, d1, c1, e1, agi1, "single", "cents", clamp_nii=False)
    expect_counterexample(
        "form-8960 unclamped negative NII produces negative NIIT",
        [*dom, Not(unclamped["niitCents"] >= 0)],
    )
    bad_mfs = form_8960_model(i1, d1, c1, e1, agi1, "mfs", "cents", enforce_mfs_threshold=False)
    good_mfs = form_8960_model(i1, d1, c1, e1, agi1, "mfs", "cents")
    expect_counterexample(
        "form-8960 using $200k threshold for MFS exempts MFS above $125k",
        [*dom, agi1 > 12_500_000, Not(bad_mfs["niitCents"] == good_mfs["niitCents"])],
    )
    no_ann = form_8960_model(i1, d1, c1, e1, agi1, "single", "cents", annuities=ann1, include_annuities=False)
    with_ann = form_8960_model(i1, d1, c1, e1, agi1, "single", "cents", annuities=ann1)
    expect_counterexample(
        "form-8960 omitting Line 3 annuities understates NIIT above threshold",
        [*dom, agi1 > 20_000_000, ann1 > 0, Not(no_ann["niitCents"] == with_ann["niitCents"])],
    )
    no_4797 = form_8960_model(i1, d1, c1, e1, agi1, "single", "cents", form_4797_ordinary=f4797_1, include_form_4797=False)
    with_4797 = form_8960_model(i1, d1, c1, e1, agi1, "single", "cents", form_4797_ordinary=f4797_1)
    expect_counterexample(
        "form-8960 omitting Line 5a Form 4797 ordinary amounts misstates NIIT above threshold",
        [*dom, agi1 > 20_000_000, f4797_1 < 0, Not(no_4797["niitCents"] == with_4797["niitCents"])],
    )
