"""Second homes, noncash gifts, mortgage insurance and surtax deductions at the edges of Schedule A."""

from __future__ import annotations

from z3 import And, Bools, If, Implies, IntVal, Ints, Not

from common import (
    SALT_LIMITS, _alloc_prop_exact_z3, _line_nonneg, _max0, _min2, concrete_values, expect_counterexample, prove,
)
from itemized_limits_sync_cases import itemized_limits_sync_cases as cases
from schedule_a import boat_or_rv_qualified_z3, schedule_a_model

__all__ = ["cases", "expected", "proof"]
SECTION_68_YEAR = 2026
# Rev. Proc. 2025-32: start of the 37 percent bracket.
TOP_BRACKET = {"single": 64_060_000, "mfj": 76_870_000, "mfs": 38_435_000}
FACILITIES = ("hasSleepingSpace", "hasCookingFacilities", "hasToiletFacilities")
RETURN_LINES = (
    "charitableCashDeductibleCents", "charitableNonCashDeductibleCents", "charitableCashCarryoverOutCents", "charitableNonCashCarryoverOutCents",
    "mortgageInterestCents", "secondHomeBoatOrRvQualified", "secondHomeBoatOrRvDisallowedInterestCents", "mortgageInsurancePremiumsEnteredCents",
    "mortgageInsurancePremiumsCents", "mortgageInsurancePremiumsDisallowedCents", "gamblingLossesCents", "gamblingLossesDisallowedCents",
    "investmentInterestCents", "itemizedBeforeSection68Cents", "section68ReductionCents", "itemizedDeductionsCents",
)


def surtax_deductions(interest, state_tax, itemized, mode, *, interest_first=False):
    """Net investment income deductions shrink in proportion when IRC 68 leaves less than their sum."""
    interest, state_tax = _max0(interest), _max0(state_tax)
    entered, left = interest + state_tax, _max0(itemized)
    shares, _ = _alloc_prop_exact_z3(_min2(entered, left), [interest, state_tax], mode)
    if interest_first:
        shares = [_min2(interest, left), _min2(state_tax, _max0(left - interest))]
    return tuple(If(left >= entered, whole, share) for whole, share in zip((interest, state_tax), shares, strict=True))


def prove_second_home():
    present, sleeping, cooking, toilet, rented = Bools("lim_present lim_sleeping lim_cooking lim_toilet lim_rented")
    rental, personal, more = Ints("lim_rental lim_personal lim_more")
    facts = (present, sleeping, cooking, toilet, rented)
    domain = [rental >= 0, personal >= 0, more >= 0]
    home = boat_or_rv_qualified_z3(*facts, rental, personal)
    prove("a rented boat or RV is a residence only above 14 days and 10 percent of rental days", [*domain, home, Not(And(
        sleeping, cooking, toilet, Implies(rental > 0, And(personal > 14, 10 * personal > rental)), boat_or_rv_qualified_z3(*facts, rental, personal + more),
    ))])
    lenient = boat_or_rv_qualified_z3(*facts, rental, personal, require_10pct_rule=False)
    expect_counterexample("a boat rented most of the year treated as a residence", [*domain, lenient, Not(home)])


def prove_surtax_deductions():
    interest, state_tax, itemized = Ints("lim_interest lim_state_tax lim_itemized")
    for allowed in (0, 100, 150_000, 2_500_000):
        kept = surtax_deductions(interest, state_tax, IntVal(allowed), "cents")
        prove(f"deductions against net investment income never exceed {allowed} cents still itemized", [
            interest >= 0, state_tax >= 0, interest <= 50_000_000, state_tax <= 50_000_000, Not(And(
                kept[0] >= 0, kept[1] >= 0, kept[0] <= interest, kept[0] + kept[1] <= allowed, Implies(interest + state_tax >= allowed, kept[0] + kept[1] == allowed),
            )),
        ])
    first = surtax_deductions(interest, state_tax, itemized, "cents", interest_first=True)
    kept = surtax_deductions(interest, state_tax, IntVal(150_000), "cents")
    expect_counterexample("investment interest deducted ahead of state tax", [
        interest == 100_000, state_tax == 200_000, itemized == 150_000, first[0] > kept[0],
    ])


def proof():
    prove_second_home()
    prove_surtax_deductions()


def surtax_expected(case):
    interest, state_tax = IntVal(case["interest"]), IntVal(case["stateTax"])
    if case["year"] < SECTION_68_YEAR:
        kept = _max0(interest), _max0(state_tax)
    else:
        kept = surtax_deductions(interest, state_tax, IntVal(case["itemized"]), case["mode"])
    return concrete_values(dict(zip(("investmentInterestCents", "niitAllocableStateTaxCents"), kept, strict=True)))


def return_expected(case):
    given, year, status, mode = case["input"], case["year"], case["status"], case["mode"]
    home, policy = given.get("secondHomeBoatOrRv"), given.get("lifeInsuranceGift")
    gift = _min2(*[_line_nonneg(IntVal(policy[key]), mode) for key in ("fairMarketValueCents", "costBasisCents")]) if policy else IntVal(0)
    boat = {} if home is None else {
        "second_home_qualified": concrete_values({"v": boat_or_rv_qualified_z3(
            True, *[home[key] for key in FACILITIES], home["rentedDuringYear"], IntVal(home["rentalDays"]), IntVal(home["personalUseDays"]),
        )})["v"],
        "second_home_interest": IntVal(home["interestCents"]), "second_home_balance": IntVal(home["averageBalanceCents"]),
    }
    expenses = [IntVal(given[key]) for key in (
        "stateAndLocalTaxesCents", "medicalExpensesCents", "charitableCashCents", "charitableNonCashCents", "mortgageInterestCents", "otherItemizedCents",
    )]
    model = schedule_a_model(
        IntVal(case["agi"]), expenses, SALT_LIMITS[year][status == "mfs"], year, mode, TOP_BRACKET[status], is_mfs=status == "mfs",
        additional_noncash50=gift, gambling_losses=IntVal(given.get("gamblingLossesCents", 0)), pmi_premiums=IntVal(given.get("mortgageInsurancePremiumsCents", 0)),
        investment_interest=IntVal(0), **boat,
    )
    return concrete_values({key: model[key] for key in RETURN_LINES})


def expected(case):
    return surtax_expected(case) if case["kind"] == "surtax" else return_expected(case)
