"""IRC 25(e), 24(b)(1), 163(d)(4), 172(d), 1402(a) line flows between forms, with their ordering and netting laws."""

from __future__ import annotations

from z3 import And, BoolVal, If, Implies, IntVal, Ints, Not, Or, Sum

from common import ROUNDING_MODES, _abs, _line_nonneg, _max0, _min2, _round_nonneg, concrete_values, expect_counterexample, prove, zmax
from continuity_credits import _mortgage_ladder
from individual_return_sync_common import STANDARD_DEDUCTION, schedule_tax
from nol_carryforward import nol_carryforward_model
from obbb import obbb_model
from z3_rounding import _alloc_hamilton_z3

CERTIFICATE_CREDIT_CAP = 200_000
CAPPED_CERTIFICATE_RATE = 20


def certificate_credit(interest, rate, share, mode):
    """IRC 25(a)(1) and (2): the $2,000 cap applies only above a 20 percent rate and is split by ownership share."""
    raw = _round_nonneg(interest * rate, 100, mode)
    cap = _round_nonneg(IntVal(CERTIFICATE_CREDIT_CAP) * share, 100, mode)
    return raw, cap, If(rate > CAPPED_CERTIFICATE_RATE, _min2(raw, cap), raw)


def excluded_income(puerto_rico, form2555, form4563, section911, territory, *, double_count=False):
    """IRC 24(b)(1) adds back amounts excluded under 911, 931 and 933 once each, whichever form reports them."""
    foreign = form2555 + section911 if double_count else zmax(form2555, section911)
    return foreign, foreign + zmax(puerto_rico + form4563, territory)


def investment_gains(
    combined,
    long_term,
    home_short,
    home_long,
    residence,
    residence_long,
    section1231_4797=IntVal(0),
    section1231_short=IntVal(0),
    section1231_long=IntVal(0),
    *,
    add_home_sale=False,
    include_section1231=False,
):
    """IRC 163(d)(4)(B) and 163(d)(5)(A): personal residence and section 1231 business gains are not investment income."""
    home = home_short + home_long + residence
    business_short = _max0(section1231_short)
    business_long = _max0(section1231_4797) + _max0(section1231_long)
    excluded_combined = home if include_section1231 else home + business_short + business_long
    excluded_long = home_long + residence_long if include_section1231 else home_long + residence_long + business_long
    return (combined + home if add_home_sale else combined - excluded_combined), long_term - excluded_long


def partner_earnings(partnership, limited, reported, guaranteed, services, capital, section179, *, ignore_section179=False):
    """IRC 1402(a): a general partner's box 14A net of section 179, or a limited partner's payments for services only."""
    split = Or(services > 0, capital > 0)
    paid = If(split, services, guaranteed)
    passive = If(split, services, _min2(_max0(reported), paid))
    derived = And(partnership, Not(limited), reported == 0, guaranteed > 0)
    active = If(reported != 0, reported - (0 if ignore_section179 else section179), If(guaranteed > 0, guaranteed, 0))
    return {
        "scheduleSeCents": If(Not(partnership), 0, If(limited, passive, active)),
        "derivedFromBoxes": derived,
        "excludedLimitedPartnerCents": If(And(partnership, limited), _max0(reported - passive), 0),
        "ignoredNonPartnershipCents": If(partnership, IntVal(0), _abs(reported)),
    }


def pre_nol_income(wages, tips, overtime, status, mode, *, skip_schedule_one_a=False):
    zero = IntVal(0)
    deducted = obbb_model(tips, overtime, BoolVal(False), BoolVal(False), zero, zero, wages, BoolVal(True), 2025, status, mode)
    schedule_one_a = zero if skip_schedule_one_a else deducted["tipsDeductionCents"] + deducted["overtimeDeductionCents"]
    return _max0(wages - STANDARD_DEDUCTION[(2025, status)] - schedule_one_a)


def tax_after_foreign_credit(income_tax, credit, *, added=False):
    """IRC 27 and 901(a): the foreign tax credit reduces income tax and is never refunded."""
    return income_tax + credit if added else _max0(income_tax - credit)


def prove_credit_flows():
    income_tax, foreign_tax = Ints("lf_income_tax lf_foreign_tax")
    owed = [income_tax >= 0, foreign_tax >= 0]
    remaining = tax_after_foreign_credit(income_tax, foreign_tax)
    prove("foreign tax credit never raises or refunds income tax", [*owed, Not(And(remaining >= 0, remaining <= income_tax))])
    expect_counterexample("foreign tax credit added to income tax", [*owed, tax_after_foreign_credit(income_tax, foreign_tax, added=True) > income_tax])
    interest, rate, share = Ints("lf_interest lf_rate lf_share")
    domain = [interest >= 0, rate >= 0, rate <= 50, share >= 0, share <= 100]
    for mode in ROUNDING_MODES:
        raw, cap, credit = certificate_credit(interest, rate, share, mode)
        prove(f"Form 8396 credit above a 20 percent certificate never exceeds the owner's share of $2,000 {mode}", [*domain, Not(And(
            cap <= CERTIFICATE_CREDIT_CAP, Implies(share == 100, cap == CERTIFICATE_CREDIT_CAP), credit <= raw,
            Implies(rate > 20, credit <= cap), Implies(rate <= 20, credit == raw),
        ))])
    amounts = puerto_rico, form2555, form4563, section911, territory = Ints("lf_pr lf_2555 lf_4563 lf_911 lf_territory")
    held = [value >= 0 for value in amounts]
    foreign, total = excluded_income(*amounts)
    prove("Schedule 8812 adds each exclusion back once", [*held, Not(And(
        foreign <= form2555 + section911, foreign >= form2555, foreign >= section911, total >= foreign + puerto_rico + form4563, total >= foreign + territory,
        Implies(And(section911 == 0, territory == 0), total == puerto_rico + form2555 + form4563),
    ))])
    counted_twice = excluded_income(*amounts, double_count=True)[1]
    expect_counterexample("foreign earned income exclusion added back from two forms", [*held, form2555 == section911, counted_twice > total])


def prove_income_flows():
    combined, long_term, short, long, residence, residence_long = Ints("lf_combined lf_long_term lf_short lf_long lf_res lf_res_long")
    sec1231_4797, sec1231_short, sec1231_long = Ints("lf_1231_4797 lf_1231_short lf_1231_long")
    sale = [short >= 0, long >= 0, residence_long >= 0, residence >= residence_long]
    net, net_long = investment_gains(combined, long_term, short, long, residence, residence_long, sec1231_4797, sec1231_short, sec1231_long)
    prove("home sale and section 1231 business gains never enter Form 4952 investment income", [*sale, Not(And(
        net + short + long + residence + _max0(sec1231_4797) + _max0(sec1231_short) + _max0(sec1231_long) == combined,
        net_long + long + residence_long + _max0(sec1231_4797) + _max0(sec1231_long) == long_term,
        net <= combined, net_long <= long_term,
    ))])
    added = investment_gains(combined, long_term, short, long, residence, residence_long, sec1231_4797, sec1231_short, sec1231_long, add_home_sale=True)[0]
    expect_counterexample("home sale gain added to investment income", [*sale, added > combined])
    included_net, included_long = investment_gains(
        combined, long_term, short, long, residence, residence_long, sec1231_4797, sec1231_short, sec1231_long, include_section1231=True,
    )
    expect_counterexample("section 1231 business gain left in investment income", [*sale, Or(included_net > net, included_long > net_long)])
    wages, tips, overtime = Ints("lf_wages lf_tips lf_overtime")
    earned = [wages >= 0, tips >= 0, overtime >= 0, tips + overtime <= wages]
    for status in ("single", "mfj"):
        income = pre_nol_income(wages, tips, overtime, status, "cents")
        skipped = pre_nol_income(wages, tips, overtime, status, "cents", skip_schedule_one_a=True)
        prove(f"Schedule 1-A deductions only lower pre-NOL taxable income {status}", [*earned, Not(And(income >= 0, income <= skipped))])
        expect_counterexample(f"pre-NOL income that ignores Schedule 1-A {status}", [*earned, skipped > income])


def prove_partner_earnings():
    amounts = reported, guaranteed, services, capital, section179 = Ints("lf_reported lf_guaranteed lf_services lf_capital lf_179")
    paid = [value >= 0 for value in amounts[1:]] + [services + capital <= guaranteed]
    yes, no = BoolVal(True), BoolVal(False)
    general = partner_earnings(yes, no, reported, guaranteed, services, capital, section179)
    limited = partner_earnings(yes, yes, reported, guaranteed, services, capital, section179)
    prove("a limited partner is taxed only on guaranteed payments for services", [*paid, Not(And(
        limited["scheduleSeCents"] >= 0, limited["scheduleSeCents"] <= guaranteed, Implies(services > 0, limited["scheduleSeCents"] == services),
    ))])
    prove("a general partner's section 179 deduction lowers reported earnings", [*paid, reported != 0, general["scheduleSeCents"] + section179 != reported])
    ignored = partner_earnings(yes, no, reported, guaranteed, services, capital, section179, ignore_section179=True)
    expect_counterexample("section 179 left in partner earnings", [*paid, ignored["scheduleSeCents"] > general["scheduleSeCents"]])


def prove_line_item_flows():
    prove_credit_flows()
    prove_income_flows()
    prove_partner_earnings()


def mortgage_expected(case):
    if "missing" in case:
        return {"creditCents": None}
    mode = case["mode"]
    interest, three, two, one = (_line_nonneg(IntVal(case[key]), mode) for key in ("interest", "three", "two", "one"))
    raw, cap, current = certificate_credit(interest, IntVal(case["rate"]), IntVal(case.get("share", 100)), mode)
    tentative = current + three + two + one
    limit = _max0(IntVal(case["limit"]))
    credit = _min2(tentative, limit)
    ladder = _mortgage_ladder(current, three, two, one, credit)
    carried = ladder["next_three"] + ladder["next_two"] + ladder["next_one"]
    v = concrete_values({
        "mortgageInterestPaidCents": interest, "rawCurrentYearCreditCents": raw, "highRateCapApplied": BoolVal(case["rate"] > CAPPED_CERTIFICATE_RATE),
        "highRateCapCents": cap, "currentYearCreditCents": current, "scheduleAMortgageInterestReductionCents": current,
        "carryforwardFromThreeYearsAgoCents": three, "carryforwardFromTwoYearsAgoCents": two, "carryforwardFromOneYearAgoCents": one,
        "carryforwardInCents": three + two + one, "tentativeCreditCents": tentative, "taxLimitCents": limit, "creditCents": credit,
        "expiredCarryforwardCents": ladder["expired"], "carryforwardOutFromTwoYearsAgoCents": ladder["next_three"],
        "carryforwardOutFromOneYearAgoCents": ladder["next_two"], "carryforwardOutFromCurrentYearCents": ladder["next_one"], "carryforwardOutCents": carried,
    })
    warnings = [("FORM_8396_CREDIT_CARRYFORWARD", v["carryforwardOutCents"]), ("FORM_8396_CARRYFORWARD_EXPIRED", v["expiredCarryforwardCents"])]
    return {**v, "certificateCreditRatePercent": case["rate"], "warnings": [code for code, cents in warnings if cents > 0]}


def child_credit_expected(case):
    forms = [_line_nonneg(IntVal(case.get(key, 0)), case["mode"]) for key in ("puertoRico", "form2555", "form4563")]
    section911, territory = (IntVal(case.get(key, 0)) for key in ("section911", "territory"))
    foreign, total = excluded_income(*forms, section911, territory)
    entered = BoolVal(any(key in case for key in ("puertoRico", "form2555", "form4563")))
    return concrete_values({
        "line2aCents": forms[0], "line2bCents": foreign, "line2cCents": forms[2], "line2dCents": total,
        "hasStructuredInputs": Or(entered, section911 > 0, territory > 0),
    })


def schedule_one_a_expected(case):
    parts = case.get("parts")
    lines = [IntVal(parts[key]) for key in ("tips", "overtime", "auto", "senior")] if parts else [IntVal(case["total"])]
    return concrete_values({"charitableCents": IntVal(parts["charity"] if parts else 0), "scheduleOneACents": Sum(lines)})


def _section1231_gain(source, key):
    return IntVal(source.get(key, 0)) if source.get("propertyType") == "section1231" else IntVal(0)


def _unclassified_like_kind_gain(source):
    gain = Or(IntVal(source.get("short", 0)) > 0, IntVal(source.get("long", 0)) > 0)
    return And(BoolVal(bool(source) and "propertyType" not in source), gain)


def investment_expected(case):
    sale = case.get("scheduleD", case.get("homeSale", {}))
    conversion = case.get("conversion", {})
    residence = conversion if conversion.get("type") == "principal_residence" else {}
    form6252 = case.get("form6252", {})
    form8824 = case.get("form8824", {})
    sec1231_4797 = IntVal(case.get("scheduleD", {}).get("section1231", 0))
    sec1231_short = _section1231_gain(form6252, "short") + _section1231_gain(form8824, "short")
    sec1231_long = _section1231_gain(form6252, "long") + _section1231_gain(form8824, "long")
    combined, long_term = investment_gains(
        IntVal(case["combined"]), IntVal(case["longTerm"]), IntVal(sale.get("short", 0)), IntVal(sale.get("long", 0)),
        IntVal(residence.get("recognized", 0)), IntVal(residence.get("recognizedLong", 0)),
        sec1231_4797, sec1231_short, sec1231_long,
    )
    return concrete_values({
        "investmentCombinedCents": combined, "investmentNetLongTermCents": long_term,
        "unspecifiedPropertyTypeWarning": _unclassified_like_kind_gain(form8824),
    })


def pre_nol_expected(case):
    income = pre_nol_income(*(IntVal(case[key]) for key in ("wages", "tips", "overtime")), case["status"], case["mode"])
    model = nol_carryforward_model(IntVal(case["pre2018"]), IntVal(case["post2017"]), income, case["mode"])
    if concrete_values(model)["totalCarryforwardInCents"] == 0:
        return None
    keys = ("taxableIncomeBeforeNolCents", "pre2018AllowedCents", "post2017AllowedCents", "schedule1Line8aCents", "carryforwardOutCents")
    return concrete_values({key: model[key] for key in keys})


def small_foreign_tax_expected(case):
    income_tax = schedule_tax(case["wages"] + case["dividends"] - STANDARD_DEDUCTION[(2025, case["status"])], 2025, case["status"], case["mode"])
    credit = _line_nonneg(IntVal(case["foreignTax"]), case["mode"])
    v = concrete_values({"foreignTaxCreditCents": credit, "totalTaxCents": tax_after_foreign_credit(IntVal(income_tax), credit)})
    return {"incomeTaxCents": income_tax, **v}


def unit_shares_expected(case):
    mode = "wholeDollar" if case.get("unit") == 100 else "cents"
    keys = case.get("keys", "")
    padded = [*keys, *[""] * (len(case["weights"]) - len(keys))] if keys else []
    order = sorted(range(len(padded)), key=lambda index: (padded[index], index))
    ranks = [order.index(index) for index in range(len(padded))] or None
    shares, _ = _alloc_hamilton_z3(IntVal(case["total"]), [IntVal(weight) for weight in case["weights"]], mode, tie_ranks=ranks)
    return list(concrete_values({str(index): share for index, share in enumerate(shares)}).values())


def partner_expected(case):
    amounts = (IntVal(case[key]) for key in ("reported", "guaranteed", "services", "capital", "section179"))
    return concrete_values(partner_earnings(BoolVal(case["form"] == "1065"), BoolVal(case["limited"]), *amounts))


KINDS = {
    "mortgageCredit": mortgage_expected, "childCreditExclusions": child_credit_expected, "scheduleOneALines": schedule_one_a_expected,
    "investmentGains": investment_expected, "preNolIncome": pre_nol_expected, "unitShares": unit_shares_expected, "partnerEarnings": partner_expected,
    "smallForeignTax": small_foreign_tax_expected,
}


def line_item_flows_expected(case):
    return KINDS[case["kind"]](case)
