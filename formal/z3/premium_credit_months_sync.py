"""Form 8962 by month: Part III coverage, Part IV policy shares (IRC 36B), and the Part V year-of-marriage computation (Reg. 1.36B-4(b)(2))."""

from __future__ import annotations

from z3 import And, BoolVal, If, Implies, IntVal, Ints, Not, Or, Sum

from common import ROUNDING_MODES, _line_nonneg, _line_signed, _max0, _min2, _round_nonneg, concrete_values, expect_counterexample, prove
from form_8962 import FORM_8962_FPL, _form_8962_applicable_bps_z3, _form_8962_period_ptc_z3, form_8962_model

TOTALS = ("totalEnrollmentPremiumsCents", "totalSlcspCents", "totalPtcCents", "totalAptcCents")
FULL_SHARE_BPS = 10_000


def fpl_percent(income, family_size, year: int, region: str):
    base, increment = FORM_8962_FPL[year][region]
    line = IntVal(base) + (family_size - 1) * increment
    return If(_max0(income) > 4 * line, IntVal(401), _max0(income) * 100 / line)


def alternative_contribution(household_income, family_size, year: int, region: str, mode: str):
    """One spouse's monthly contribution for the pre-marriage months: half of the couple's actual household income, that spouse's own family size."""
    income = _round_nonneg(_max0(household_income), 2, mode)
    bps = _form_8962_applicable_bps_z3(year, fpl_percent(income, family_size, year, region))
    annual = If(bps >= 0, _round_nonneg(income * bps, FULL_SHARE_BPS, mode), IntVal(0))
    return _round_nonneg(annual, 12, mode), bps >= 0


def pre_marriage(number, marriage_month, *, full_months_only: bool = False):
    """Reg. 1.36B-4(b)(2)(ii)(B): every full or partial unmarried month, so the month of the wedding counts."""
    return number < marriage_month if full_months_only else number <= marriage_month


def month_shares(month, share_bps, mode: str):
    lined = [_line_nonneg(amount, mode) for amount in month]
    return lined if share_bps is None else [_round_nonneg(amount * share_bps, FULL_SHARE_BPS, mode) for amount in lined]


def split_month_credit(enrollment, slcsp, taxpayer, spouse, mode: str, *, double_count: bool = False):
    """Before the marriage each spouse claims half of the month's premiums against their own contribution."""
    halves = [_round_nonneg(amount, 2, mode) for amount in (enrollment, slcsp)]
    others = halves if double_count else [enrollment - halves[0], slcsp - halves[1]]
    return _form_8962_period_ptc_z3(*halves, *taxpayer) + _form_8962_period_ptc_z3(*others, *spouse)


def marriage_election(standard, alternative, aptc, *, uncapped: bool = False):
    """The alternative computation may only shrink a repayment; it can never create a refund."""
    used = And(standard < aptc, alternative > standard)
    return used, If(used, alternative if uncapped else _min2(alternative, aptc), standard)


def month_line(enrollment, slcsp, credit, contribution, used):
    limited = And(used, credit < enrollment)
    assistance = If(limited, credit, _max0(slcsp - contribution))
    return If(limited, _max0(slcsp - assistance), contribution), assistance


def settle(credit, aptc, cap):
    excess = _max0(aptc - credit)
    return {
        "netPremiumTaxCreditCents": _max0(credit - aptc), "excessAptcCents": excess, "repaymentCapCents": cap,
        "excessAptcRepaymentCents": If(And(cap >= 0, excess > cap), cap, excess),
    }


def prove_premium_credit_months():
    credit, alternative, aptc, cap = Ints("pcCredit pcAlternative pcAptc pcCap")
    held = [credit >= 0, alternative >= 0, aptc >= 0, cap >= 0]
    used, chosen = marriage_election(credit, alternative, aptc)
    before, after = settle(credit, aptc, cap), settle(chosen, aptc, cap)
    prove("Form 8962 Part V only lowers a repayment and never adds a refund", [*held, Not(And(
        after["excessAptcRepaymentCents"] <= before["excessAptcRepaymentCents"], after["netPremiumTaxCreditCents"] == before["netPremiumTaxCreditCents"],
        chosen >= credit, Implies(Not(used), chosen == credit), Implies(credit >= aptc, Not(used)),
    ))])
    refund = settle(marriage_election(credit, alternative, aptc, uncapped=True)[1], aptc, cap)["netPremiumTaxCreditCents"]
    expect_counterexample("Form 8962 Part V credit above the advance payments", [*held, refund > before["netPremiumTaxCreditCents"]])
    enrollment, slcsp, one, two = Ints("pcEnrollment pcSlcsp pcOne pcTwo")
    premiums = [enrollment >= 0, slcsp >= 0, one >= 0, two >= 0]
    for mode in ROUNDING_MODES:
        pair = (enrollment, slcsp, (one, BoolVal(True)), (two, BoolVal(True)), mode)
        prove(f"Form 8962 Part V halves never credit more than the month's premium {mode}", [*premiums, Not(And(
            split_month_credit(*pair) >= 0, split_month_credit(*pair) <= enrollment,
        ))] if mode == "cents" else [*premiums, enrollment % 100 == 0, slcsp % 100 == 0, split_month_credit(*pair) > enrollment])
    doubled = split_month_credit(enrollment, slcsp, (one, BoolVal(True)), (two, BoolVal(True)), "cents", double_count=True)
    expect_counterexample("Form 8962 Part V rounding both halves up", [*premiums, doubled > enrollment])
    number, wedding = Ints("pcNumber pcWedding")
    calendar = [number >= 1, number <= 12, wedding >= 1, wedding <= 12]
    prove("Form 8962 Part V covers the wedding month and always at least one month", [*calendar, Not(And(
        Implies(number == wedding, pre_marriage(number, wedding)), Implies(number == 1, pre_marriage(number, wedding)), Implies(number > wedding, Not(pre_marriage(number, wedding))),
    ))])
    expect_counterexample("Form 8962 Part V dropping the partial month of the wedding", [*calendar, number == wedding, Not(pre_marriage(number, wedding, full_months_only=True))])
    share = Ints("pcShare")[0]
    allocated = month_shares((enrollment, slcsp, aptc), share, "cents")
    prove("Form 8962 Part IV share never exceeds the policy", [*premiums, *held, share >= 0, share <= FULL_SHARE_BPS, Or(allocated[0] > enrollment, allocated[2] > aptc)])


def _policy_months(case, mode):
    shares = {}
    for entry in case.get("shares", []):
        shares.setdefault(entry["month"], IntVal(entry["bps"]))
    months = [month_shares([IntVal(amount) for amount in month], shares.get(number), mode) for number, month in enumerate(case["months"], 1)]
    return months, any(number in shares for number in range(1, len(months) + 1))


def _year_of_marriage(case, months, standard, joint, household_income):
    marriage = case.get("marriage")
    if not marriage or not joint:
        return None
    mode = case["mode"]
    spouses = [
        alternative_contribution(household_income, IntVal(size), case["year"], case["region"], mode)
        for size in (marriage["taxpayer"], marriage["spouse"])
    ]
    return [
        split_month_credit(enrollment, slcsp, *spouses, mode) if pre_marriage(number, marriage["month"]) else standard[number - 1]
        for number, (enrollment, slcsp, _) in enumerate(months, 1)
    ]


def premium_credit_expected(case: dict) -> dict:
    mode, status = case["mode"], case["status"]
    annual, given = case.get("annual"), case.get("months")
    advance = [tuple(IntVal(amount) for amount in month) for month in given] if given else None
    base = form_8962_model(
        case["year"], "mfj" if status == "qss" else status, case["region"], IntVal(case["familySize"]), IntVal(case["agi"]), IntVal(case.get("taxExemptInt", 0)),
        IntVal(case.get("depMagi", 0)), BoolVal(case.get("mfsException", False)), mode,
        nontaxable_ss=_line_signed(IntVal(case.get("nontaxableSs", 0)), mode) + _line_signed(IntVal(case.get("section911", 0)), mode),
        annual=tuple(IntVal(amount) for amount in annual) if annual else None, months=advance,
    )
    if "repaymentLimit" in case:
        base["repaymentCapCents"] = IntVal(-1 if case["repaymentLimit"] is None else case["repaymentLimit"])
    contribution, eligible = base["monthlyContributionCents"], base["eligible"]
    out: dict = {}
    rows = []
    shared = False
    if given:
        months, shared = _policy_months(case, mode)
        credits = [_form_8962_period_ptc_z3(month[0], month[1], contribution, eligible) for month in months]
        alternative = _year_of_marriage(case, months, credits, status == "mfj", base["householdIncomeCents"])
        total, aptc = Sum(credits), Sum([month[2] for month in months])
        used = BoolVal(False)
        if alternative is not None:
            used, total = marriage_election(total, Sum(alternative), aptc)
            out["alternativeMarriageYearPtcCents"], out["alternativeMarriageYearUsed"] = Sum(alternative), used
        base |= dict(zip(TOTALS, (Sum([month[0] for month in months]), Sum([month[1] for month in months]), total, aptc), strict=True))
        for index, (enrollment, slcsp, paid) in enumerate(months):
            credit = credits[index] if alternative is None else If(used, alternative[index], credits[index])
            rows.append((enrollment, slcsp, *month_line(enrollment, slcsp, credit, contribution, used), credit, paid))
    elif annual:
        enrollment, slcsp, credit, paid = (base[key] for key in TOTALS)
        rows.append((enrollment, slcsp, base["annualContributionCents"], _max0(slcsp - base["annualContributionCents"]), credit, paid))
    base |= settle(base["totalPtcCents"], base["totalAptcCents"], base["repaymentCapCents"])
    v = concrete_values({**base, **out})
    result = {
        **v, "applicableFigureBps": None if v["applicableFigureBps"] < 0 else v["applicableFigureBps"],
        "repaymentCapCents": None if v["repaymentCapCents"] < 0 else v["repaymentCapCents"],
    }
    columns = [list(concrete_values({str(index): value for index, value in enumerate(row)}).values()) for row in rows]
    numbers = [entry["month"] for entry in case.get("shares", [])]
    capped = "FORM_8962_MFS_INELIGIBLE capped" if result["repaymentCapCents"] is not None else "FORM_8962_MFS_INELIGIBLE in full"
    return {
        "result": {**result, **({"sharedPolicyAllocationApplied": True} if shared else {})}, "months": columns,
        "warnings": ([capped] if v["mfsIneligible"] else [])
        + (["FORM_8962_SHARED_ALLOCATION_DUPLICATE_MONTH"] if len(set(numbers)) < len(numbers) else []),
    }
