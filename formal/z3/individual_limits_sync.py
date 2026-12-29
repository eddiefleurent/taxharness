"""IRC 86 benefits, IRC 221 interest, MAGI add-backs, educator expenses, saver credits and adoption credits."""

from __future__ import annotations

from z3 import And, BoolVal, If, Implies, IntVal, Ints, Not, Or, Sum

from break_tables_sync import TABLES
from common import ROUNDING_MODES, _line_nonneg, _line_signed, _max0, _min2, _round_nonneg, concrete_values, expect_counterexample, prove, zmax
from form_8839 import ADOPTION_CARRYFORWARD_YEARS, ADOPTION_PARAMS, form_8839_expected
from form_8880 import SAVERS_CONTRIBUTION_CAP, SAVERS_LIMITS
from individual_limits_sync_cases import individual_limits_sync_cases as cases
from social_security import social_security_model

__all__ = ["cases", "expected", "proof"]
INTEREST_CAP = 250_000
# IRC 2503(b) amounts and the one-person HHS poverty lines used by IRC 529A(b)(2)(B) for the year.
ABLE_CAPS = {2024: 1_800_000, 2025: 1_900_000}
POVERTY_LINES = {
    2024: {"contiguous": 1_458_000, "alaska": 1_821_000, "hawaii": 1_677_000},
    2025: {"contiguous": 1_506_000, "alaska": 1_881_000, "hawaii": 1_731_000},
}
BONDS, ADOPTION, TERRITORY = "excludedSavingsBondInterestCents", "excludedEmployerAdoptionBenefitsCents", "possessionIncomeExclusionCents"
FORM_8815_LINES = ("totalProceedsCents", "interestRedeemedCents", "qualifiedHigherEducationExpensesCents")


def total(values):
    return Sum([IntVal(0), *values])


def phased_out(amount, magi, start, end, mode, *, whole_range=False):
    """Reduce an amount by the share of the phase-out range that MAGI has used."""
    used = _max0(magi - start)
    if not whole_range:
        used = _min2(used, end - start)
    return amount - _round_nonneg(amount * used, end - start, mode)


def bond_add_back(entered, activity, applied, *, both=False):
    """Interest excluded on Form 8815 is counted once, from the form when it is used and from the entry otherwise."""
    return entered + applied if both else If(activity, applied, entered)


def able_excess(paid, cap, beneficiary, *, ignore_status=False):
    """IRC 25B(d)(1)(D): only the designated beneficiary's contributions within the IRC 529A limit count."""
    return _max0(paid - cap) if ignore_status else If(beneficiary, _max0(paid - cap), paid)


def able_limit(base, earned, poverty, in_plan, *, uncapped=False):
    """ABLE to Work adds earned income up to the poverty line for a beneficiary outside an employer plan."""
    return base + If(in_plan, 0, earned if uncapped else _min2(earned, poverty))


def prove_phase_outs():
    amount, magi, more = Ints("il_amount il_magi il_more")
    for start, end, largest in ((8_500_000, 10_000_000, INTEREST_CAP), (17_000_000, 20_000_000, INTEREST_CAP), (25_919_000, 29_919_000, 1_728_000)):
        domain = [amount >= 0, amount <= largest, more >= 0]
        for mode in ROUNDING_MODES:
            whole = [amount % 100 == 0] if mode == "wholeDollar" else []
            left, later = phased_out(amount, magi, start, end, mode), phased_out(amount, magi + more, start, end, mode)
            prove(f"amounts phase out from {start} to {end} and never return {mode}", [*domain, *whole, Not(And(
                left >= 0, left <= amount, later <= left, Implies(magi <= start, left == amount), Implies(magi >= end, left == 0),
            ))])
        past = phased_out(amount, magi, start, end, "cents", whole_range=True)
        expect_counterexample(f"phase-out from {start} running past {end}", [*domain, past < 0])


def prove_add_backs():
    entered, applied, paid, cap = Ints("il_entered il_applied il_paid il_cap")
    domain = [entered >= 0, applied >= 0, applied <= entered, paid >= 0, cap >= 0]
    for used in (True, False):
        once = bond_add_back(entered, used, applied)
        prove(f"savings bond interest is added back at most once form={used}", [*domain, Not(And(once >= 0, once <= entered))])
    expect_counterexample("savings bond interest added back twice", [*domain, bond_add_back(entered, True, applied, both=True) > entered])
    for owner in (True, False):
        excess = able_excess(paid, cap, owner)
        prove(f"credited ABLE contributions stay within the limit beneficiary={owner}", [*domain, Not(And(
            excess >= 0, excess <= paid, paid - excess <= cap, Implies(Not(owner), paid == excess),
        ))])
    expect_counterexample("someone else's ABLE contribution counted for the credit", [*domain, able_excess(paid, cap, False, ignore_status=True) < paid])


def prove_able_limit():
    earned, base, poverty = Ints("il_earned il_base il_poverty")
    domain = [earned >= 0, base >= 0, poverty >= 0]
    working = able_limit(base, earned, poverty, BoolVal(False))
    prove("ABLE to Work raises the limit by earned income up to the poverty line", [*domain, Not(And(
        working >= base, working <= base + poverty, working <= base + earned, Or(working == base + poverty, working == base + earned),
        able_limit(base, earned, poverty, BoolVal(True)) == base,
    ))])
    expect_counterexample("ABLE to Work limit above the poverty line", [*domain, able_limit(base, earned, poverty, BoolVal(False), uncapped=True) > base + poverty])


def proof():
    prove_phase_outs()
    prove_add_backs()
    prove_able_limit()


def benefits_expected(case):
    mode, status = case["mode"], "single" if case["survivingSpouse"] else case["status"]
    joint = case["status"] == "mfj" and not case["survivingSpouse"]
    forms = [form for form in case["forms"] if joint or form["recipient"] != "spouse"]
    gross = _line_signed(total([IntVal(form["box5NetBenefitsCents"]) for form in forms]), mode)
    withheld = _line_signed(total([IntVal(form["box6FederalTaxWithheldCents"]) for form in forms]), mode)
    apart = case.get("livedApart")
    taxed = social_security_model(status, _max0(gross), IntVal(case["income"]), IntVal(case["exemptInterest"]), IntVal(int(apart is True)) == 1, mode)
    v = concrete_values({"grossCents": gross, "taxableCents": taxed["taxableCents"], "withholdingCents": withheld})
    received, separate = v["grossCents"] > 0, status == "mfs"
    notes = ["SSA_1099_NEGATIVE_NET_BENEFITS_REVIEW"] if v["grossCents"] < 0 else []
    sheet = {key: taxed[key] for key in ("provisionalIncomeCents", "baseCents", "adjustedBaseCents")}
    return {
        **v, **({"worksheet": concrete_values(sheet)} if received else {}), "mfsLivedApart": received and separate and apart is True,
        "warnings": notes + (["MFS_SOCIAL_SECURITY_LIVED_APART_CHECK"] if received and separate and apart is None else []),
    }


def loan_limits(case):
    if case["status"] == "mfs":
        return None
    column = 4 if case["status"] == "mfj" and not case["survivingSpouse"] else 0
    return [amount * 100 for amount in TABLES[case["year"]][1][column : column + 2]]


def interest_expected(case):
    given, mode, limits = case.get("input"), case["mode"], loan_limits(case)
    if given is None:
        return None
    paid, magi = _line_nonneg(IntVal(given["interestPaidCents"]), mode), IntVal(case["magi"])
    capped = _min2(paid, IntVal(INTEREST_CAP))
    refused = "married_filing_separately" if limits is None else "disqualified" if given.get("disqualified") else None
    left = IntVal(0) if refused else phased_out(capped, magi, *limits, mode)
    start, end = limits or (0, 0)
    return {
        **concrete_values({
            "interestPaidCents": paid, "interestLimitCents": INTEREST_CAP, "magiCents": magi, "phaseoutStartCents": start, "phaseoutEndCents": end,
            "phaseoutReductionCents": IntVal(0) if refused else capped - left, "deductionCents": left,
        }),
        **({"disallowedReason": refused} if refused else {}),
    }


def add_backs_expected(case):
    given, mode = case["input"], case["mode"]

    def largest(field, sources):
        found = IntVal(0)
        for source in sources:
            found = zmax(found, _line_nonneg(IntVal(given.get(source, {}).get(field, 0)), mode))
        return found

    form_8815 = given.get("form8815", {})
    activity = Or(*[_line_nonneg(IntVal(form_8815.get(line, 0)), mode) > 0 for line in FORM_8815_LINES])
    entered = largest(BONDS, ("iraDeduction", "form8582MagiAdjustments"))
    adoption = largest(ADOPTION, ("iraDeduction", "form8815", "form8582MagiAdjustments"))
    territory = largest(TERRITORY, ("scheduleA", "form8582MagiAdjustments"))
    before = bond_add_back(entered, activity, IntVal(0))
    return concrete_values({
        "adoption": adoption, "beforeForm8815": before, "benefits": before + adoption + territory,
        "loan": bond_add_back(entered, activity, IntVal(case["applied"])) + adoption,
    })


def educator_expected(case):
    given, mode, joint = case.get("input"), case["mode"], case["status"] == "mfj" and not case["survivingSpouse"]
    if given is None:
        return None
    cap = IntVal(TABLES[case["year"]][0][0] * 100)
    primary, spouse = (
        _min2(_line_nonneg(IntVal(given[f"{who}ExpensesCents"]), mode), cap) if allowed else IntVal(0)
        for who, allowed in (("primary", given["primaryEligibleEducator"]), ("spouse", joint and given["spouseEligibleEducator"]))
    )
    return concrete_values({"capPerEducatorCents": cap, "primaryDeductionCents": primary, "spouseDeductionCents": spouse, "deductionCents": primary + spouse})


def saver_person(person, case):
    """Contributions that earn the credit, less recent distributions, with the ABLE limit when one was paid in."""
    mode, year = case["mode"], case["year"]
    if person is None or person["ineligible"]:
        return IntVal(0), {}, IntVal(0)
    paid, beneficiary = _line_nonneg(IntVal(person.get("ableContributionsCents", 0)), mode), bool(person.get("ableDesignatedBeneficiary"))
    earned, place = _line_nonneg(IntVal(person.get("ableToWorkEarnedIncomeCents", 0)), mode), person.get("ableJurisdiction", "contiguous")
    limit = able_limit(IntVal(ABLE_CAPS[year]), earned, IntVal(POVERTY_LINES[year][place]), BoolVal(bool(person.get("ableEmployerPlanParticipant"))))
    excess = able_excess(paid, limit, beneficiary)
    kept = _line_nonneg(IntVal(person["contributionsCents"]), mode) + paid - excess - _line_nonneg(IntVal(person["distributionsCents"]), mode)
    able = concrete_values({"Eligible": paid - excess, "Cap": limit if beneficiary else IntVal(0), "Excess": excess, "paid": paid})
    return _min2(_max0(kept), IntVal(SAVERS_CONTRIBUTION_CAP)), able if able.pop("paid") > 0 else {}, excess


def saver_expected(case):
    given, mode = case.get("input"), case["mode"]
    if given is None:
        return {"credit": None, "warnings": []}
    joint = case["status"] == "mfj" and not case["survivingSpouse"]
    fifty, twenty, ten = SAVERS_LIMITS[case["year"], "single" if case["survivingSpouse"] else case["status"]]
    agi, limit = IntVal(case["agi"]), _max0(IntVal(case["taxLimit"]))
    (primary, primary_able, over), (spouse, spouse_able, spouse_over) = (saver_person(given.get(who) if who == "primary" or joint else None, case) for who in ("primary", "spouse"))
    rate = If(agi <= fifty, 50, If(agi <= twenty, 20, If(agi <= ten, 10, 0)))
    tentative = _round_nonneg((primary + spouse) * rate, 100, mode)
    found = concrete_values({
        "agiCents": agi, "ratePercent": rate, "primaryContributionBaseCents": primary, "spouseContributionBaseCents": spouse, "contributionBaseCents": primary + spouse,
        "tentativeCreditCents": tentative, "taxLimitCents": limit, "creditCents": _min2(tentative, limit), "left_out": over + spouse_over,
    })
    left_out = found.pop("left_out")
    able = {f"{who}Able{key}Cents": cents for who, amounts in (("primary", primary_able), ("spouse", spouse_able)) for key, cents in amounts.items()}
    return {"credit": {**found, **able}, "warnings": [{"code": "SAVERS_ABLE_EXCESS_CONTRIBUTION", "cents": [left_out]}] if left_out > 0 else []}


def adoption_children(case):
    largest, start, end, refundable = ADOPTION_PARAMS[case["year"]]
    mode, found = case["mode"], []
    for child in case["children"]:
        cap = _min2(_line_nonneg(IntVal(child.get("maxCreditShareCents", largest)), mode), IntVal(largest))
        room = _max0(cap - _line_nonneg(IntVal(child["priorYearExpensesCents"]), mode))
        tentative = room if child["specialNeedsFinalized"] else _min2(room, _line_nonneg(IntVal(child["qualifiedExpensesCents"]), mode))
        left = phased_out(tentative, IntVal(case["magi"]), start, end, mode)
        refund = _min2(left, IntVal(refundable))
        found.append({"id": child["id"], **concrete_values({
            "maxCreditCents": cap, "tentativeCreditCents": tentative, "phaseoutReductionCents": tentative - left,
            "creditAfterPhaseoutCents": left, "refundableCreditCents": refund, "nonrefundableCreditCents": left - refund,
        })})
    return found


def adoption_expected(case):
    """IRC 23(c) and (f): carryforwards last five years, and a separate return needs the lived-apart exception."""
    mode, year = case["mode"], case["year"]
    barred = case["status"] == "mfs" and not case["mfsLivedApartException"]
    ledger = [{**bucket, "amountCents": concrete_values({"v": _line_nonneg(IntVal(bucket["amountCents"]), mode)})["v"]} for bucket in case["carryforwards"]]
    ledger = [bucket for bucket in ledger if bucket["amountCents"] > 0]
    spent = concrete_values({"v": Or(*[Or(child["specialNeedsFinalized"], _line_nonneg(IntVal(child["qualifiedExpensesCents"]), mode) > 0) for child in case["children"]])})["v"]
    return {
        **form_8839_expected(case), "children": [] if barred else adoption_children(case),
        "invalidCarryforwards": [bucket for bucket in ledger if bucket["originYear"] >= year],
        "expiredCarryforwards": [bucket for bucket in ledger if year - bucket["originYear"] > ADOPTION_CARRYFORWARD_YEARS],
        **({"disallowedReason": "married_filing_separately"} if barred and spent else {}),
    }


KINDS = {
    "benefits": benefits_expected, "interest": interest_expected, "addBacks": add_backs_expected, "educator": educator_expected, "saver": saver_expected,
    "adoption": adoption_expected,
}


def expected(case):
    return KINDS[case["kind"]](case)
