"""The self-employed health deduction and the premium tax credit, solved as one agreement (Rev. Proc. 2014-41, Pub. 974)."""

from __future__ import annotations

from z3 import And, BoolVal, Implies, Ints, IntVal, Not

from capital_assets_sync_common import scalar
from common import OASDI_BASES, ROUNDING_MODES, CheckError, _round_nonneg, concrete_values, expect_counterexample, prove, rate_nonnegative
from form_8962 import FORM_8962_REPAYMENT_CAPS, form_8962_model
from individual_return_sync_common import line
from premium_deduction_sync_cases import premium_deduction_cases
from se import se_model
from se_benefits_sync import ltc_cap_for_age, se_health_model

__all__ = ["cases", "expected", "proof"]
DOLLAR, PASSES = 100, 24
PERCENT_CEILINGS = (200, 300, 400)
HEALTH_LINES = ("premiumsPaidCents", "eligiblePremiumsCents", "earnedIncomeLimitCents", "deductionCents", "nonLtcDeductionCents", "ltcDeductionCents", "excessPremiumsForScheduleACents")


def proof() -> None:
    first, second, first_credit, second_credit, agreed, agreed_credit, premiums = Ints("pd_first pd_second pd_first_credit pd_second_credit pd_agreed pd_agreed_credit pd_premiums")
    amounts = (first, second, first_credit, second_credit, agreed, agreed_credit, premiums)
    dom = [And(amount >= 0, amount <= 10_000_000_000) for amount in amounts]

    def rises(one, one_credit, other, other_credit):
        """A larger deduction lowers household income, so the credit cannot fall."""
        return And(Implies(one <= other, one_credit <= other_credit), Implies(other <= one, other_credit <= one_credit))

    agrees = [agreed + agreed_credit == premiums]
    prove("a credit that never falls agrees with at most one deduction", [
        *dom, *agrees, rises(first, first_credit, agreed, agreed_credit), first + first_credit == premiums, first != agreed,
    ])
    expect_counterexample("a credit lost below the poverty line agrees with two deductions", [*dom, *agrees, first + first_credit == premiums, first != agreed])
    step = [second == premiums - first_credit, second - first < DOLLAR, first - second < DOLLAR]
    near = And(agreed - second < DOLLAR, second - agreed < DOLLAR)
    order = [rises(first, first_credit, agreed, agreed_credit), rises(second, second_credit, agreed, agreed_credit), rises(first, first_credit, second, second_credit)]
    prove("a step under one dollar ends within one dollar of the agreeing deduction", [*dom, *agrees, *order, *step, Not(near)])
    expect_counterexample("a step under one dollar proves nothing when the credit can fall", [*dom, *agrees, *step, Not(near)])
    expect_counterexample("a step of more than one dollar can end further away", [*dom, *agrees, *order, second == premiums - first_credit, Not(near)])
    room = Ints("pd_room")[0]
    prove("a limit the premiums can cover is the largest deduction allowed", [
        *dom, rises(first, first_credit, room, second_credit), room + second_credit <= premiums, first <= room, Not(first + first_credit <= premiums),
    ])


def _pass_shapes(case: dict) -> dict:
    """Credits simple enough that the whole sequence of trial deductions is known in advance."""
    premiums, limit, shape = case["premiums"], case["limit"], case["shape"]
    start = max(0, min(limit, premiums))
    if shape == "steady":
        end = min(limit, max(0, premiums - case["credit"]))
        return {"converged": True, "iterations": 1 if end == start else 2, "deductionCents": end}
    if shape == "swing":
        above, below = case["above"], case["below"]
        other = premiums - above
        if not (0 <= other <= case["at"] < start and min(limit, max(0, premiums - below)) == start):
            raise CheckError(5, f"credit does not swing between two deductions: {case}")
        settled = start - other < DOLLAR and above - below < DOLLAR
        return {"converged": settled, "iterations": 2, "deductionCents": start if settled else other if other + below <= premiums else 0}
    if shape == "shrink":
        gap = abs(start - case["agreed"])
        passes = len(str(gap)) + 1
        if gap != 10 ** (passes - 2) or case["agreed"] % 10 or premiums != case["agreed"] + case["base"] + case["agreed"] // 10:
            raise CheckError(5, f"gap does not shrink tenfold to agreement: {case}")
        return {"converged": True, "iterations": passes, "deductionCents": case["agreed"]}
    settled = case["step"] < DOLLAR and abs(case["step"] + case["jump"]) < DOLLAR
    return {"converged": settled, "iterations": PASSES, "deductionCents": start - PASSES * case["step"] if settled else 0}


class Household:
    """One return: its income before the health deduction, and its credit at any deduction."""

    def __init__(self, case: dict):
        self.case, self.mode, self.year = case, case["mode"], case["taxYear"]
        profit = IntVal(case["profit"])
        half_se = scalar(se_model(profit, IntVal(0), IntVal(OASDI_BASES[self.year]), self.mode)["deductibleHalfSeTaxCents"])
        earned = case["profit"] - half_se
        retirement = min(line(case["sep"], self.mode), scalar(rate_nonnegative(IntVal(max(0, earned)), 1, 5, self.mode)))
        self.income = earned - retirement + case["interest"]
        entered = case.get("health") or {}
        months = entered.get("eligibleMonths")
        ltc = se_health_model(
            profit, IntVal(half_se), IntVal(retirement), IntVal(entered.get("premiumsPaidCents", 0)), IntVal(entered.get("ltcPremiumsPaidCents", 0)),
            IntVal(ltc_cap_for_age(self.year, None)), BoolVal(entered.get("employerSubsidizedPlanEligible", False)), BoolVal(months is not None), IntVal(12 if months is None else months), self.mode,
        )
        self.health = concrete_values(ltc)
        self.entered, self.months = entered, 12 if months is None else months

    def agi(self, deduction: int) -> int:
        """Income after an old loss carryover, which stops at income less itemized deductions; deducted premiums are not also medical expenses."""
        income, carryover = self.income - deduction, self.case.get("carryover")
        if not carryover:
            return income
        medical = carryover["medical"] and max(0, carryover["medical"] - deduction - scalar(rate_nonnegative(IntVal(income), 75, 1_000, self.mode)))
        return income - min(carryover["loss"], max(0, income - carryover["itemized"] - medical))

    def policy(self, mode: str) -> tuple[tuple | None, list | None]:
        form, share = self.case["form8962"], self.case.get("sharedBps", 10_000)
        keys = ("enrollmentPremiumsCents", "slcspCents", "aptcCents")
        if form.get("months"):
            return None, [tuple(rate_nonnegative(IntVal(line(month[key], mode)), share, 10_000, mode) for key in keys) for month in form["months"]]
        return tuple(IntVal(form["annual"][key]) for key in keys), None

    def form_8962(self, deduction: int, mode: str) -> dict:
        annual, months = self.policy(mode)
        model = form_8962_model(
            self.year, self.case["status"], "contiguous", IntVal(self.case["form8962"]["familySize"]), IntVal(self.agi(deduction)), IntVal(0), IntVal(0), BoolVal(False), mode,
            annual=annual, months=months,
        )
        return concrete_values(model)

    def share_of_year(self, cents: int, mode: str) -> int:
        """The part of a yearly amount that belongs to the months of self-employed coverage."""
        return cents if self.months == 12 else scalar(_round_nonneg(IntVal(cents * self.months), IntVal(12), mode))


def _same_all_year(case: dict) -> bool:
    form = case["form8962"]
    if case.get("sharedBps") or case.get("newlyMarried"):
        return False
    months = form.get("months")
    return bool(form.get("annual")) if not months else len(months) == 12 and len({(month["enrollmentPremiumsCents"], month["slcspCents"]) for month in months}) == 1


def _specified(home: Household, exact: dict, shown: dict) -> dict | None:
    """Pub. 974 Worksheet W: premiums for the Marketplace plan, apart from premiums that no credit can cover."""
    paid, billed = home.entered["premiumsPaidCents"], exact["totalEnrollmentPremiumsCents"]
    net_entry = exact["totalAptcCents"] > 0 and paid == billed - exact["totalAptcCents"]
    unmatched = billed == 0 or (not net_entry and (paid < billed or (bool(home.case.get("sharedBps")) and paid != billed)))
    if unmatched or (home.months < 12 and (shown["totalAptcCents"] > 0 or not _same_all_year(home.case))):
        return None
    regular = home.share_of_year(line(paid, home.mode), home.mode)
    covered = home.share_of_year(shown["totalEnrollmentPremiumsCents"], home.mode)
    specified = covered if net_entry else min(covered, regular)
    other_regular = 0 if net_entry or paid == billed else regular - specified
    other = home.health["eligiblePremiumsCents"] - regular + other_regular
    return {"specified": specified, "other": other, "otherRegular": other_regular, "otherDeduction": min(other, home.health["earnedIncomeLimitCents"]), "netEntry": net_entry}


def _repayment_limit(home: Household, base: int, paid: int, room: int) -> int | None:
    """Pub. 974 Worksheet X: the first Table 5 amount whose own deduction leaves income under that amount's ceiling."""
    caps = FORM_8962_REPAYMENT_CAPS[home.year]
    for cap, ceiling in zip(caps["single" if home.case["status"] == "single" else "other"] if caps else (), PERCENT_CEILINGS, strict=False):
        if home.form_8962(base + min(room, paid + cap), "cents")["fplPercent"] < ceiling:
            return cap
    return None


def _agreement(case: dict, premiums: int, limit: int, credit) -> tuple[bool, int | None, int]:
    """Where deduction plus credit equals the premiums, found from the credit alone and not by repeated trial."""
    at_limit = credit(limit)
    if limit + at_limit <= premiums:
        return True, 1, limit
    other = max(0, premiums - at_limit)
    at_other = credit(other)
    if at_other == at_limit:
        return True, 2, other
    if min(limit, premiums - at_other) == limit:
        settled = limit - other < DOLLAR and at_limit - at_other < DOLLAR
        return settled, 2, limit if settled else other
    low, high = 0, limit
    while low < high:
        middle = (low + high + 1) // 2
        low, high = (middle, high) if middle + credit(middle) <= premiums else (low, middle - 1)
    if low + credit(low) != premiums:
        raise CheckError(5, f"no deduction agrees exactly for {case}")
    return True, None, low


def _uncoordinated(home: Household, coordination: dict | None) -> dict:
    if not home.entered:
        return {"agiCents": home.agi(0), "health": None}
    health = {key: home.health[key] for key in HEALTH_LINES if not key.endswith("tcDeductionCents") or (home.entered.get("ltcPremiumsPaidCents") and home.health["deductionCents"] > 0)}
    return {"agiCents": home.agi(home.health["deductionCents"]), "health": {**health, "ptcCoordination": coordination}}


def _household_expected(case: dict) -> dict:
    home = Household(case)
    if not home.entered or not case.get("form8962") or case.get("claimedByOther"):
        return _uncoordinated(home, None)
    whole = home.health["deductionCents"]
    exact, shown = home.form_8962(whole, "cents"), home.form_8962(whole, home.mode)
    fully_advanced = 0 < exact["totalAptcCents"] == exact["totalEnrollmentPremiumsCents"]
    if any(home.health[key] for key in ("disallowedSub", "disallowedMonths", "disallowedNoSe")) or (whole == 0 and not fully_advanced):
        return _uncoordinated(home, None)
    plan = _specified(home, exact, shown)
    if not plan:
        return _uncoordinated(home, {"status": "unresolved"})

    base, premiums, advanced = plan["otherDeduction"], plan["specified"], shown["totalAptcCents"]
    room, paid = home.health["earnedIncomeLimitCents"] - base, max(0, premiums - advanced)
    cap = _repayment_limit(home, base, paid, room) if advanced else None
    limit = min(premiums, room, paid + (advanced if cap is None else cap))

    def credit(mode: str):
        return lambda deduction: home.share_of_year(home.form_8962(base + deduction, mode)["totalPtcCents"], mode)

    settled, passes, deduction = _agreement(case, premiums, limit, credit("cents"))
    deduction = min(limit, line(deduction, home.mode))
    if deduction + credit(home.mode)(deduction) > premiums:
        deduction = max(0, premiums - credit(home.mode)(deduction))
        if deduction and deduction + credit(home.mode)(deduction) > premiums:
            raise CheckError(5, f"rounded deduction does not settle for {case}")
    final = home.form_8962(base + deduction, home.mode)
    excess = max(0, final["totalAptcCents"] - final["totalPtcCents"])
    repaid = excess if cap is None else min(excess, cap)
    covered = (0 if plan["netEntry"] else advanced) + max(0, final["totalPtcCents"] - advanced) - repaid
    forfeited = final["fplPercent"] < 100 and not final["eligible"] and credit(home.mode)(0) > 0
    if (passes is None) != bool(case.get("sloped")):
        raise CheckError(5, f"pass count is {passes} for {case}")
    total = base + deduction
    ltc = max(0, base - plan["otherRegular"])
    return {
        "agiCents": home.agi(total),
        "health": {
            **{key: home.health[key] for key in ("premiumsPaidCents", "eligiblePremiumsCents", "earnedIncomeLimitCents")}, "deductionCents": total,
            **({"ltcDeductionCents": ltc, "nonLtcDeductionCents": total - ltc} if home.entered.get("ltcPremiumsPaidCents") else {}),
            "excessPremiumsForScheduleACents": max(0, home.health["premiumsPaidCents"] - total - covered),
            "ptcCoordination": {
                "status": "not_converged" if not settled else "below_poverty_line" if forfeited else "converged", **({} if case.get("sloped") else {"iterations": passes}),
                "specifiedPremiumsCents": premiums, "specifiedDeductionCents": deduction, "nonspecifiedPremiumsCents": plan["other"], "nonspecifiedDeductionCents": base,
                "ptcCoveredPremiumsCents": covered, **({"repaymentLimitationCents": cap} if advanced else {}),
            },
        },
    }


def expected(case: dict) -> dict:
    return _pass_shapes(case) if "shape" in case else _household_expected(case)


def cases() -> list[dict]:
    return premium_deduction_cases(ROUNDING_MODES)
