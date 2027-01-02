"""Forms computed from the filer's own entries: Schedule 1-A, Schedule R (IRC 22), Form 4952 (IRC 163(d)), rental MAGI, and K-1 gifts."""

from __future__ import annotations

from z3 import And, BoolVal, If, Implies, IntVal, Ints, Not, Or

from common import _line_nonneg, _max0, _min2, _round_nonneg, concrete_values, expect_counterexample, prove, zmax
from credit_waterfall import SCHEDULE_R_RULES
from obbb import obbb_model

SENIOR_AGE = 65


def disability_cap(age, disabled, pension, initial, *, ignore_pension: bool = False):
    """IRC 22(c)(2)(B): a member under 65 counts only for permanent disability, up to that year's disability income."""
    elderly = age >= SENIOR_AGE
    return Or(elderly, disabled), If(elderly, initial, If(disabled, initial if ignore_pension else pension, 0))


def elderly_credit(members, rules, benefits, agi, limit, mode: str, **mutant):
    initial_one, initial_both, agi_limit, _ = rules
    pairs = [disability_cap(*member, IntVal(initial_one), **mutant) for member in members]
    filers = sum(If(qualifies, 1, 0) for qualifies, _ in pairs)
    cap = sum(amount for _, amount in pairs)
    statutory = If(filers == 2, IntVal(initial_both), IntVal(initial_one))
    initial = _min2(statutory, cap)
    reduction = benefits + _round_nonneg(_max0(agi - agi_limit), 2, mode)
    base = _max0(initial - reduction)
    tentative = _round_nonneg(base * 15, 100, mode)
    return {
        "qualifyingFilers": filers, "initialAmountCents": initial, "reductionCents": reduction, "creditBaseCents": base,
        "tentativeCreditCents": tentative, "creditCents": _min2(tentative, _max0(limit)), "statutoryInitialCents": statutory,
        "disabilityCapCents": cap, "taxLimitCents": _max0(limit),
    }


def investment_interest(
    expense, carry, election, costs, interest, dividends, qualified, gains, long_term, royalties=0, royalty_expenses=0, *, tax_twice: bool = False,
):
    """Net gain at preferential rates is investment income only to the extent that the filer elects it."""
    preferential = If(And(long_term > 0, gains > 0), _min2(long_term, gains), 0)
    ordinary = interest + dividends - qualified + royalties + _max0(gains - preferential)
    elected = _min2(qualified + preferential, election)
    total = expense + carry
    total_costs = costs + royalty_expenses
    net = _max0(ordinary + (qualified + preferential if tax_twice else elected) - total_costs)
    deductible = _min2(total, net)
    return {
        "currentYearExpenseCents": expense, "priorYearCarryforwardCents": carry, "totalInvestmentInterestCents": total,
        "portfolioRoyaltiesGrossCents": royalties, "portfolioRoyaltyExpensesCents": royalty_expenses,
        "grossInvestmentIncomeCents": _max0(ordinary), "electedQualifiedDividendsAndLtcgCents": elected, "investmentExpensesCents": total_costs,
        "netInvestmentIncomeCents": net, "deductibleCents": deductible, "carryforwardOutCents": total - deductible,
    }, _min2(elected, preferential)


def rental_magi(income, royalties, schedule_e, adjustments, half_se, add_back, year: int):
    return _max0(income + royalties + schedule_e - adjustments + (half_se if year <= 2025 else 0) + add_back)


def rental_add_back(bond_ira, bond_rental, adoption, other, form_8815):
    """The same exclusion entered on two worksheets is added back once, and Form 8815 replaces the manual interest amount."""
    return zmax(zmax(adoption[0], adoption[1]), adoption[2]) + If(form_8815, 0, zmax(bond_ira, bond_rental)) + other


def k1_gift(entered, lump_sum, own_gift, k1_total):
    merged = And(k1_total > 0, Or(entered, lump_sum == 0))
    return merged, own_gift + If(merged, k1_total, 0), If(merged, 0, k1_total)


def prove_filer_facts():
    age, spouse_age, pension, spouse_pension, benefits, agi, limit = Ints("ffAge ffSpouseAge ffPension ffSpousePension ffBenefits ffAgi ffLimit")
    held = [age >= 0, spouse_age >= 0, pension >= 0, spouse_pension >= 0, benefits >= 0]
    for status in ("single", "mfj", "mfs"):
        joint = [(spouse_age, BoolVal(True), spouse_pension)] if status == "mfj" else []
        members = [(age, BoolVal(True), pension), *joint]
        rules = SCHEDULE_R_RULES[status]
        credit = elderly_credit(members, rules, benefits, agi, limit, "cents")
        prove(f"Schedule R credit stays within the statutory base, disability income, and tax {status}", [*held, Not(And(
            credit["creditCents"] >= 0, credit["creditCents"] <= _max0(limit), credit["initialAmountCents"] <= rules[1],
            Implies(And(age < SENIOR_AGE, spouse_age < SENIOR_AGE), credit["creditBaseCents"] <= pension + (spouse_pension if joint else 0)),
            Implies(benefits >= rules[1], credit["creditCents"] == 0),
        ))])
        ignored = elderly_credit(members, rules, benefits, agi, limit, "cents", ignore_pension=True)["creditCents"]
        expect_counterexample(f"Schedule R for a disabled filer without disability income {status}", [*held, ignored > credit["creditCents"]])
    amounts = expense, carry, election, costs, interest, dividends, qualified = Ints("ffExpense ffCarry ffElection ffCosts ffInterest ffDividends ffQualified")
    gains, long_term, royalties, royalty_expenses = Ints("ffGains ffLongTerm ffRoyalties ffRoyaltyExpenses")
    sources = [*(value >= 0 for value in amounts), qualified <= dividends, royalties >= 0, royalty_expenses >= 0]
    lines, elected_gain = investment_interest(*amounts, gains, long_term, royalties, royalty_expenses)
    prove("Form 4952 deducts at most net investment income and carries the rest forward", [*sources, Not(And(
        lines["deductibleCents"] + lines["carryforwardOutCents"] == expense + carry, lines["deductibleCents"] <= lines["netInvestmentIncomeCents"],
        elected_gain <= lines["electedQualifiedDividendsAndLtcgCents"], elected_gain >= 0, elected_gain <= _max0(gains),
        lines["netInvestmentIncomeCents"] <= _max0(lines["grossInvestmentIncomeCents"] + lines["electedQualifiedDividendsAndLtcgCents"] - royalty_expenses),
    ))])
    unelected = investment_interest(*amounts, gains, long_term, royalties, royalty_expenses, tax_twice=True)[0]["deductibleCents"]
    expect_counterexample("Form 4952 counting preferential income without the election", [*sources, unelected > lines["deductibleCents"]])
    own, gift, lump = Ints("ffOwn ffGift ffLump")
    for entered in (True, False):
        _, scheduled, unmerged = k1_gift(BoolVal(entered), lump, own, gift)
        prove(f"K-1 gifts reach the return exactly once with Schedule A {'entered' if entered else 'absent'}", [own >= 0, gift >= 0, lump >= 0, scheduled + unmerged != own + gift])


def unmarried(status: str) -> str:
    """A surviving spouse files no joint return, so these limits follow the unmarried amounts."""
    return "single" if status == "qss" else status


def schedule_one_a_expected(case):
    mode, year, status = case["mode"], case["year"], case["status"]
    entries = case.get("entries")
    e = entries or {}
    joint = status == "mfj"
    primary, spouse = (IntVal(case.get(key, 0)) >= SENIOR_AGE for key in ("primaryAge", "spouseAge"))
    split = IntVal(e.get("primaryOvertime", 0)) + (IntVal(e.get("spouseOvertime", 0)) if joint else 0)
    overtime = If(IntVal(e.get("overtime", 0)) > 0, IntVal(e.get("overtime", 0)), split)
    fallback = IntVal(case.get("scheduleACharity", 0)) + IntVal(case.get("k1Charity", 0))
    gifts = If(IntVal(e.get("charity", 0)) > 0, IntVal(e.get("charity", 0)), fallback)
    tips, auto = IntVal(e.get("tips", 0)), IntVal(e.get("autoLoan", 0))
    model = obbb_model(
        tips, overtime, primary, spouse, auto, gifts, IntVal(case["agi"]), BoolVal(not case.get("itemized")), year, unmarried(status), mode,
    )
    senior = Or(primary, And(BoolVal(joint), spouse))
    keys = ("tips", "overtime", "senior", "autoLoanInterest", "nonItemizerCharitable", "total")
    v = concrete_values({
        **{key: model[f"{key}DeductionCents"] for key in keys},
        "applies": Or(BoolVal(entries is not None), And(BoolVal(year >= 2025), senior), And(BoolVal(year >= 2026), fallback > 0)),
        "barred": And(BoolVal(status == "mfs" and year >= 2025), Or(_line_nonneg(tips, mode) > 0, _line_nonneg(overtime, mode) > 0, primary)),
    })
    if not v["applies"]:
        return {"lines": None, "warnings": []}
    return {"lines": [v[key] for key in keys], "warnings": ["OBBB_MFS_INELIGIBLE"] if v["barred"] else []}


def schedule_r_expected(case):
    status = case["status"]
    rules = SCHEDULE_R_RULES[unmarried(status)]
    if case.get("noForm") or (rules[3] and not case.get("apart")):
        return None
    owners = ("primary", "spouse") if status == "mfj" else ("primary",)
    members = [
        (IntVal(case.get(f"{owner}Age", 0)), BoolVal(bool(case.get(f"{owner}Disabled"))), _line_nonneg(IntVal(case.get(f"{owner}Pension", 0)), case["mode"]))
        for owner in owners
    ]
    social_security = case.get("nontaxableSs", 0)
    benefits = IntVal(social_security) + _line_nonneg(IntVal(case.get("nontaxablePension", 0)), case["mode"])
    v = concrete_values(elderly_credit(members, rules, benefits, IntVal(case["agi"]), IntVal(case["limit"]), case["mode"]))
    return {**v, "nontaxableSocialSecurityCents": social_security, "agiLimitCents": rules[2]} if v["qualifyingFilers"] > 0 else None


def investment_interest_expected(case):
    schedule = case.get("scheduleA")
    top = {key: case.get(key, 0) for key in ("expense", "carry", "election")}
    if schedule is None and not any(top.values()):
        return {"electedPreferentialCents": 0, "electedCapitalGainCents": 0, "deductibleCents": 0, "hasInput": False, "warnings": []}
    s = schedule or {}
    entered = [_line_nonneg(IntVal(top.get(key, 0)) + IntVal(s.get(key, 0)), case["mode"]) for key in ("expense", "carry", "election", "costs")]
    income = [IntVal(case.get(key, 0)) for key in ("interest", "dividends", "qualified", "gains", "longTerm", "royalties", "royaltyExpenses")]
    lines, elected_gain = investment_interest(*entered, *income)
    form_4952_active = Or(lines["totalInvestmentInterestCents"] > 0, lines["electedQualifiedDividendsAndLtcgCents"] > 0)
    v = concrete_values({**lines, "electedGain": elected_gain, "warn": And(form_4952_active, entered[3] > 0, income[6] > 0)})
    gain = v.pop("electedGain")
    warn = v.pop("warn")
    return {
        "result": v, "electedPreferentialCents": v["electedQualifiedDividendsAndLtcgCents"], "electedCapitalGainCents": gain,
        "deductibleCents": v["deductibleCents"], "hasInput": True,
        "warnings": ["FORM_4952_ROYALTY_EXPENSES_COMBINED"] if warn else [],
    }


def rental_magi_expected(case):
    mode = case["mode"]
    ira, rental, form_8815 = (case.get(key, {}) for key in ("ira", "rental", "form8815"))

    def lined(entry, key):
        return _line_nonneg(IntVal(entry.get(key, 0)), mode)

    add_back = rental_add_back(
        lined(ira, "interest"), lined(rental, "interest"), [lined(entry, "adoption") for entry in (ira, form_8815, rental)], lined(rental, "other"),
        BoolVal("bond8815" in case),
    )
    amounts = [IntVal(case.get(key, 0)) for key in ("income", "royalties", "scheduleE", "adjustments", "halfSe")]
    return concrete_values({"addBackCents": add_back, "magiCents": rental_magi(*amounts, add_back, case["year"])})


def k1_charity_expected(case):
    entered = "scheduleACharity" in case
    merged, scheduled, unmerged = k1_gift(
        BoolVal(entered), IntVal(case.get("lumpSum", 0)), IntVal(case.get("scheduleACharity", 0)), IntVal(case.get("gift", 0)),
    )
    v = concrete_values({"present": Or(BoolVal(entered), merged), "scheduled": scheduled, "unmerged": unmerged})
    return [v["scheduled"] if v["present"] else None, v["unmerged"]]


KINDS = {
    "scheduleOneA": schedule_one_a_expected, "scheduleR": schedule_r_expected, "investmentInterest": investment_interest_expected,
    "rentalMagi": rental_magi_expected, "k1Charity": k1_charity_expected,
}


def filer_facts_expected(case):
    return KINDS[case["kind"]](case)
