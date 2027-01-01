"""Itemized-versus-standard selection model, proofs, and certified cases for src/tax/deduction-selection.ts."""

from __future__ import annotations

from functools import partial

from z3 import And, BoolVal, If, Implies, Ints, IntVal, Not

from capital_assets_sync_common import bounded, scalar
from common import SALT_LIMITS, _max0, _min2, concrete_values, expect_counterexample, prove
from health_exclusions_sync import health_exclusions_sync_expected
from individual_return_sync_common import ORDINARY_EDGES, STANDARD_DEDUCTION, line, rated
from itemize_or_standard_sync_cases import itemize_or_standard_sync_cases as itemize_or_standard_sync_cases
from obbb import obbb_deductions_expected
from schedule_a import schedule_a_model
from z3_rounding import _alloc_prop_exact_z3

AGED_ADDITION = {2024: (155_000, 195_000), 2025: (160_000, 200_000), 2026: (165_000, 205_000)}
DEPENDENT_FLOOR = {2024: 130_000, 2025: 135_000, 2026: 135_000}
DEPENDENT_ADDON = 45_000
VOLUNTEER_CENTS_PER_MILE = 14
MORTGAGE_LIMITS = {False: (75_000_000, 100_000_000), True: (37_500_000, 50_000_000)}
EXTRAS = ("impairmentRelatedWorkExpensesCents", "irc1341DeductionCents", "excessEducatorExpensesCents")
LINE_3A = ("medicalDeductibleCents", "gamblingLossesCents", "otherTaxesCents", "otherItemizedCents")
AMT_EXCLUDED = (
    "charitableCashDeductibleCents", "charitableNonCashDeductibleCents", "charitableConservationDeductibleCents", "mortgageInterestCents", "mortgageInsurancePremiumsCents",
    "investmentInterestCents",
)
MUTANTS = ("prefer_standard", "ignore_election")


def choose_z3(itemized, standard, elected, spouse_itemizes, mutant: str | None = None):
    """IRC 63(b)-(e) and 63(c)(6)(A): itemize when larger, when elected, or when a separately filing spouse itemizes."""
    larger = itemized < standard if mutant == "prefer_standard" else itemized > standard
    return If(And(Not(larger), Not(spouse_itemizes), BoolVal(mutant == "ignore_election") if mutant else Not(elected)), standard, itemized)


def section_68_z3(itemized, income, top_start, mode: str):
    """IRC 68 (2026 on): 2/37 of the smaller of itemized deductions and income above the start of the 37% bracket."""
    base = _min2(itemized, _max0(income - top_start))
    return (4 * base + 37) / 74 if mode == "cents" else ((2 * base + 1_850) / 3_700) * 100


def prove_itemize_or_standard_sync() -> None:
    itemized, standard, income, top, elect, spouse = Ints("is_itemized is_standard is_income is_top is_elect is_spouse")
    dom = [bounded(0, 1_000_000_000, itemized, standard, income, top), bounded(0, 1, elect, spouse)]

    def law(mutant: str | None):
        chosen = choose_z3(itemized, standard, elect == 1, spouse == 1, mutant)
        return And(Implies(And(elect == 0, spouse == 0), And(chosen >= itemized, chosen >= standard)), Implies(elect + spouse > 0, chosen == itemized))

    prove("deduction choice is the larger amount unless itemizing is elected or required", [*dom, Not(law(None))])
    for mutant in MUTANTS:
        expect_counterexample(f"deduction choice {mutant}", [*dom, Not(law(mutant))])
    for mode in ("cents", "wholeDollar"):
        reduction = section_68_z3(itemized, income, top, mode)
        prove(f"section 68 reduction stays within 2/37 of itemized deductions {mode}", [*dom, Not(And(reduction >= 0, 37 * reduction <= 2 * itemized + 1_850, Implies(income <= top, reduction == 0)))])


def _reduction(itemized: int, income: int, case: dict) -> int:
    if case["taxYear"] < 2026:
        return 0
    return scalar(section_68_z3(IntVal(itemized), IntVal(income), IntVal(ORDINARY_EDGES[(2026, case["status"])][-1]), case["mode"]))


def _charity_only(cash: int, case: dict) -> int:
    return _schedule_a({"charitableCashCents": cash}, {**case, "mcc": 0, "investmentInterest": 0, "extras": {}, "input": {}, "ltc": {}})["charitableCashDeductibleCents"]


def _entered(a: dict, mode: str, key: str) -> int:
    return line(a.get(key, 0), mode)


def _basis_limited(gift: dict, mode: str) -> int:
    return min(_entered(gift, mode, key) for key in ("fairMarketValueCents", "costBasisCents"))


def _schedule_a(a: dict, case: dict) -> dict:
    """Schedule A lines 1-16 before the section 68 limit, with the Form 1116 line 3a and NIIT portions."""
    year, mode, entry, separate = case["taxYear"], case["mode"], case["input"], case["status"] == "mfs"
    amount = partial(_entered, a, mode)
    medical = health_exclusions_sync_expected({
        "kind": "med", "year": year, "mode": mode, "ctx": {**{key: entry[key] for key in ("primaryAge", "spouseAge") if key in entry}, **case["ltc"]},
        "ltc": [{"owner": item["owner"], "paid": item["premiumsPaidCents"], "qual": item["qualifiedContract"]} for item in a.get("longTermCarePremiums", [])],
        "hi": [{"cost": item["costCents"], "val": item["homeValueIncreaseCents"], "access": False} for item in a.get("medicalHomeImprovements", [])],
    })
    home, art, life = (a.get(key, {}) for key in ("secondHomeBoatOrRv", "museumArtGift", "lifeInsuranceGift"))
    easement = a.get("conservationEasement", {})
    income_tax, sales_tax = amount("stateAndLocalTaxesCents"), amount("stateAndLocalGeneralSalesTaxCents")
    qualified = bool(home) and home["hasSleepingSpace"] and home["hasCookingFacilities"] and home["hasToiletFacilities"]
    post_2017, grandfathered = MORTGAGE_LIMITS[separate]
    winnings = entry.get("gamblingWinningsCents", 0) + sum(form["box1GrossWinningsCents"] for form in entry.get("formW2Gs", []))
    miles = line(a.get("charitableVolunteerMiles", 0) * VOLUNTEER_CENTS_PER_MILE, mode)
    model = schedule_a_model(
        IntVal(case["agi"]),
        (IntVal(max(income_tax, sales_tax)), *(IntVal(a.get(key, 0)) for key in ("medicalExpensesCents", "charitableCashCents", "charitableNonCashCents", "mortgageInterestCents", "otherItemizedCents"))),
        SALT_LIMITS[year][separate], year, mode, IntVal(0), real_estate=IntVal(a.get("realEstateTaxesCents", 0)), personal_property=IntVal(a.get("personalPropertyTaxesCents", 0)),
        gambling_losses=IntVal(a.get("gamblingLossesCents", 0)), gambling_winnings=IntVal(winnings), investment_interest=IntVal(case["investmentInterest"]), other_taxes=IntVal(a.get("otherTaxesCents", 0)),
        pmi_premiums=IntVal(a.get("mortgageInsurancePremiumsCents", 0)), is_mfs=separate, additional_medical=IntVal(medical["totalAdditionalMedicalCents"]), additional_cash60=IntVal(miles),
        additional_noncash30=IntVal(line(art.get("fairMarketValueCents", 0), mode)), additional_noncash50=IntVal(_basis_limited(life, mode)),
        conservation_current=IntVal(line(easement.get("fairMarketValueCents", 0), mode)),
        conservation_carryforward=IntVal(line(easement.get("priorYearCarryforwardCents", 0), mode)),
        conservation_is_100=bool(easement.get("qualifiedFarmerOrRancher", False)),
        post2017_limit=IntVal(post_2017), grandfathered_limit=IntVal(grandfathered), mortgage_debt_limit=IntVal(post_2017),
        second_home_qualified=qualified, second_home_interest=IntVal(home.get("interestCents", 0)), second_home_balance=IntVal(home.get("averageBalanceCents", 0)),
    )
    keys = ("itemizedBeforeSection68Cents", "saltCappedCents", *LINE_3A, *AMT_EXCLUDED)
    r = concrete_values({key: model[key] for key in keys})
    credit_cut = min(r["mortgageInterestCents"], max(0, line(case["mcc"], mode)))
    extras = sum(line(case["extras"].get(key, 0), mode) for key in EXTRAS)
    other_salt = amount("realEstateTaxesCents") + amount("personalPropertyTaxesCents")
    paid = max(income_tax, sales_tax) + other_salt
    salt_3a = rated(r["saltCappedCents"] * (paid if sales_tax > income_tax else other_salt), 1, paid, mode) if paid else 0
    r["mortgageInterestCents"] -= credit_cut
    r["itemizedBeforeSection68Cents"] += extras - credit_cut
    return {
        **r, "line3a": salt_3a + sum(r[key] for key in LINE_3A) + extras, "creditCut": credit_cut, "ltcAllowedCents": medical["ltcAllowedCents"],
        "niitTax": min(amount("niitAllocableStateTaxCents"), 0 if sales_tax > income_tax else min(income_tax, r["saltCappedCents"])),
        "homeImprovementsAllowedCents": medical["homeImprovementsAllowedCents"], "additionalMedical": medical["totalAdditionalMedicalCents"], "miles": miles,
        "qualified": qualified, "winnings": line(winnings, mode), "nonCash": _entered(art, mode, "fairMarketValueCents") + _basis_limited(life, mode),
    }


def _state_context(a: dict, r: dict, case: dict) -> dict:
    mode = case["mode"]
    amount = partial(_entered, a, mode)
    used = sum(max(0, line(case["ltc"].get(key, 0), mode)) for key in ("seHealthLtcUsedPrimaryCents", "seHealthLtcUsedSpouseCents"))
    premiums = sum(line(item["premiumsPaidCents"], mode) for item in a.get("longTermCarePremiums", []) if item["qualifiedContract"])
    home = a.get("secondHomeBoatOrRv", {}) if r["qualified"] else {}
    return {
        "grossMedicalCents": amount("medicalExpensesCents") + r["additionalMedical"], "ltcAllowedCents": r["ltcAllowedCents"], "ltcQualifiedEnteredCents": max(0, premiums - used),
        "homeImprovementsAllowedCents": r["homeImprovementsAllowedCents"], "medicalDeductibleCents": r["medicalDeductibleCents"], "mortgageInterestCents": r["mortgageInterestCents"],
        "mortgageInterestBeforeMccCents": r["mortgageInterestCents"] + r["creditCut"], "mortgageInterestCreditReductionCents": r["creditCut"], "secondHomeBoatOrRvQualified": r["qualified"],
        "secondHomeBoatOrRvQualifiedInterestCents": line(home.get("interestCents", 0), mode), "secondHomeBoatOrRvAverageBalanceCents": line(home.get("averageBalanceCents", 0), mode),
        "investmentInterestCents": r["investmentInterestCents"], "charitableCashCents": amount("charitableCashCents") + r["miles"],
        "charitableNonCashCents": amount("charitableNonCashCents") + r["nonCash"], "charitableVolunteerMileageCents": r["miles"], "charitableDeductibleCents": sum(r[key] for key in AMT_EXCLUDED[:3]),
        "otherTaxesCents": r["otherTaxesCents"], "gamblingLossesCents": r["gamblingLossesCents"], "gamblingLossesUncappedBy90PctCents": min(amount("gamblingLossesCents"), r["winnings"]),
        "otherItemizedCents": r["otherItemizedCents"],
    }


def _standard(case: dict) -> int:
    entry, year, status, joint = case["input"], case["taxYear"], case["status"], case["status"] == "mfj"
    base = STANDARD_DEDUCTION[(year, status)]
    if entry.get("primaryClaimable") or (joint and entry.get("spouseClaimable")):
        wages = case.get("w2Wages", line(sum(w2["box1WagesCents"] for w2 in entry.get("w2s", [])), case["mode"]))
        earned = max(0, wages + case.get("scheduleC", 0) + case.get("scheduleF", 0) - case.get("halfSeTax", 0))
        base = min(base, max(DEPENDENT_FLOOR[year], earned + DEPENDENT_ADDON))
    boxes = (entry.get("primaryAge", 0) >= 65) + entry.get("primaryBlind", False) + (joint and entry.get("spouseAge", 0) >= 65)
    return base + boxes * AGED_ADDITION[year][status in ("single", "hoh")]


def _schedule_1a(case: dict) -> tuple[dict | None, bool]:
    entry, year, status, agi = case["input"], case["taxYear"], case["status"], case["agi"]
    entered, fallback = entry.get("obbbDeductions"), entry.get("scheduleA", {}).get("charitableCashCents", 0) + case["partnershipCharity"]
    senior = entry.get("primaryAge", 0) >= 65 or (status == "mfj" and entry.get("spouseAge", 0) >= 65)
    if not entered and not (senior and year >= 2025) and not (year >= 2026 and fallback):
        return None, False
    entered = entered or {}
    gift = min(line(entered.get("nonItemizerCharitableCashCents", 0) or fallback, case["mode"]), rated(max(0, agi), 3, 5, case["mode"]))
    result = obbb_deductions_expected({
        "tips": entered.get("qualifiedTipsCents", 0), "overtime": entered.get("qualifiedOvertimeCents", 0), "primaryAge65": entry.get("primaryAge", 0) >= 65, "spouseAge65": entry.get("spouseAge", 0) >= 65,
        "autoLoan": entered.get("qualifiedAutoLoanInterestCents", 0), "charity": gift, "agi": agi, "deductionUsed": "standard", "year": year, "status": status, "mode": case["mode"],
    })
    return result, year >= 2025 and status == "mfs" and bool(entered.get("qualifiedTipsCents") or entered.get("qualifiedOvertimeCents") or entry.get("primaryAge", 0) >= 65)


def _has_entries(a: dict) -> bool:
    amounts = [value for key, value in a.items() if isinstance(value, int)]
    nested = [value for item in a.values() if isinstance(item, (dict, list)) for part in (item if isinstance(item, list) else [item]) for value in part.values() if type(value) is int]
    return any(value > 0 for value in amounts + nested)


def _schedule_a_input(case: dict) -> dict | None:
    entry = case["input"]
    a = entry.get("scheduleA")
    if a is None and not entry.get("itemizedDeductionsCents", 0) and (case["investmentInterest"] > 0 or any(case["extras"].get(key, 0) > 0 for key in EXTRAS)):
        a = {}
    if a is not None and case["selfEmployedHealth"] > 0:
        a = {**a, "medicalExpensesCents": max(0, a.get("medicalExpensesCents", 0) - case["selfEmployedHealth"])}
    return a


def _casualty(case: dict) -> tuple[dict | None, int, int, int]:
    """Form 4684 totals: qualified disaster loss, other personal loss above 10% of AGI, and Section B theft loss."""
    form, legacy = case.get("form4684"), line(case["input"].get("qualifiedDisasterLossCents", 0), case["mode"])
    if form is None:
        return None, legacy, 0, 0
    remaining = form["line16RemainingPersonalLossCents"]
    floor = rated(max(0, case["agi"]), 1, 10, case["mode"]) if remaining > 0 else 0
    final = {**form, "line17AgiFloorCents": floor, "scheduleALine15CasualtyLossCents": max(0, remaining - floor)}
    disaster = form["netQualifiedDisasterLossCents"] if form["sectionAEvents"] or form["sectionBEvents"] else legacy
    return final, disaster, final["scheduleALine15CasualtyLossCents"], form["sectionBScheduleALine16LossCents"]


def itemize_or_standard_sync_expected(case: dict, qbi_worksheet=None) -> dict:
    case = {"extras": {}, "ltc": {}, "investmentInterest": 0, "mcc": 0, "selfEmployedHealth": 0, "partnershipCharity": 0, **case}
    entry, mode, agi, status, interest = case["input"], case["mode"], case["agi"], case["status"], case["investmentInterest"]
    raw_a, form_8396 = entry.get("scheduleA"), entry.get("form8396", {})
    one_a, ineligible = _schedule_1a(case)
    gift = one_a["nonItemizerCharitableDeductionCents"] if one_a else 0
    common = one_a["totalDeductionCents"] - gift if one_a else 0
    adjusted = _schedule_a_input(case)
    sched = _schedule_a(adjusted, case) if adjusted is not None else None
    entered = line(entry.get("itemizedDeductionsCents", 0), mode)
    subtotal_cut = min(entered, line(case["mcc"], mode)) if not sched and case["mcc"] > 0 and not form_8396.get("itemizedSubtotalIncludesMccReduction") else 0
    form_4684, disaster, casualty, theft = _casualty(case)
    losses, k1_gift = disaster + casualty + theft, _charity_only(case["partnershipCharity"], case) if case["partnershipCharity"] > 0 else 0
    before = losses + (sched["itemizedBeforeSection68Cents"] if sched else entered - subtotal_cut + interest + k1_gift)
    before_3a = losses + (sched["line3a"] if sched else entered - subtotal_cut)
    probes: list[int] = []

    def qbi_at(income: int) -> dict:
        probes.append(income)
        if qbi_worksheet:
            return qbi_worksheet(income)
        return {"probe": income, "qbiDeductionCents": max(0, income) // 10}

    limited = qbi_at(agi - common - before) if _reduction(before, agi - common, case) > 0 else None
    cut = _reduction(before, agi - common - limited["qbiDeductionCents"], case) if limited else 0
    itemized = before - cut
    line_3a = before_3a - (min(before_3a, rated(cut * before_3a, 1, before, mode)) if cut and before_3a else 0)
    loss_only = _schedule_a({}, {**case, "mcc": 0, "extras": {}}) if not sched and losses > 0 else None
    base = sched or (loss_only if entered == 0 else None)
    standard, forced = _standard(case) + disaster, status == "mfs" and entry.get("spouseItemizes", False)
    use = bool(entry.get("electItemized") or forced or itemized > standard + gift)
    if scalar(choose_z3(IntVal(itemized), IntVal(standard + gift), BoolVal(bool(entry.get("electItemized"))), BoolVal(forced))) != (itemized if use else standard + gift):
        raise AssertionError("deduction choice model disagrees with its concrete reading")
    schedule = None
    if base:
        weights = [base["investmentInterestCents"], base["niitTax"]]
        allowed = min(sum(weights), max(0, itemized if use else 0))
        shares = weights if case["taxYear"] < 2026 or allowed >= sum(weights) else [scalar(share) for share in _alloc_prop_exact_z3(IntVal(allowed), [IntVal(w) for w in weights], mode)[0]]
        schedule = {
            **{key: base[key] for key in ("mortgageInterestCents", "investmentInterestCents", "medicalDeductibleCents", "charitableCashDeductibleCents")},
            "itemizedBeforeSection68Cents": before, "section68ReductionCents": cut, "itemizedDeductionsCents": itemized, "form1116Line3aBeforeSection68Cents": before_3a,
            "form1116Line3aDeductionCents": line_3a, "niitAllowedInvestmentInterestCents": shares[0], "niitAllowedStateLocalForeignTaxCents": shares[1],
        }
    nothing_entered = not entry.get("electItemized") and not _has_entries(raw_a or {}) and (not sched or sched["itemizedBeforeSection68Cents"] <= 0) and entered + losses + max(0, interest) + k1_gift == 0
    if use and one_a and not (forced and nothing_entered):
        one_a = {**one_a, "nonItemizerCharitableDeductionCents": 0, "totalDeductionCents": common}
    deduction, extra_total = itemized if use else standard, one_a["totalDeductionCents"] if one_a else 0
    qbi = qbi_at(agi - deduction - extra_total)
    paid, reduction = line(form_8396.get("mortgageInterestPaidCents", 0), mode), max(0, line(case["mcc"], mode))
    missing = raw_a is not None and paid > 0 and line(raw_a.get("mortgageInterestCents", 0), mode) == 0 and _has_entries(raw_a)
    california = entry.get("state") == "CA" or any(part["state"] == "CA" for part in entry.get("partYearStates", []))
    warnings = [
        ("FORM_8396_SCHEDULE_A_MORTGAGE_INTEREST_MISSING", [paid, max(0, paid - reduction), reduction], california, missing), ("FORM_8396_ITEMIZED_SUBTOTAL_REDUCED", [subtotal_cut], False, subtotal_cut > 0),
        ("QUALIFIED_DISASTER_LOSS_REVIEW", [], False, disaster > 0 and not (form_4684 and (form_4684["sectionAEvents"] or form_4684["sectionBEvents"]))),
        ("INVESTMENT_INTEREST_REVIEW", [], False, bool((raw_a or {}).get("investmentInterest") is not None or entry.get("investmentInterestExpenseCents") or entry.get("priorYearInvestmentInterestCarryforwardCents"))),
        ("OBBB_MFS_INELIGIBLE", [], False, ineligible),
    ]
    source = {**base, **schedule} if schedule else loss_only
    state = _state_context(adjusted or {}, source, case) if source else None
    before_floor = form_4684["line16RemainingPersonalLossCents"] if form_4684 else 0
    if state:
        state.update(qualifiedDisasterLossCents=disaster, casualtyLossBeforeFloorCents=before_floor, casualtyAndTheftLossCents=losses)
    raw_mort = base["mortgageInterestCents"] + base["mortgageInsurancePremiumsCents"] if base else 0
    form_1116_itemized = (
        {
            "mortgageInterestCents": raw_mort,
            "investmentInterestCents": interest,
            **(
                {
                    "regularMortgageInterestCents": raw_mort - (min(raw_mort, rated(cut * raw_mort, 1, before, mode)) if before > 0 and raw_mort > 0 else 0),
                    "regularInvestmentInterestCents": interest - (min(interest, rated(cut * interest, 1, before, mode)) if before > 0 and interest > 0 else 0),
                }
                if cut > 0
                else {}
            ),
        }
        if use
        else None
    )
    return {
        "form4684": form_4684, "effectiveQualifiedDisasterLossCents": disaster, "casualtyAndDisasterLossCents": disaster + casualty, "scheduleA": schedule,
        "stateScheduleA": state, "itemizedBeforeSection68Cents": before, "section68ReductionCents": cut, "useItemized": use,
        "deductionUsed": "itemized" if use else "standard", "deductionCents": deduction, "form1116Line3aDeductionCents": line_3a if use else standard,
        "form1116Itemized": form_1116_itemized,
        "amtForm1116ExcludedDeductionsCents": (sum(sched[key] for key in AMT_EXCLUDED) if sched else interest + k1_gift) if use else 0,
        "obbbDeductions": one_a, "obbbDeductionsCents": extra_total, "qbi": qbi, "probes": probes,
        "warnings": [{"code": code, "cents": cents, "california": flag} for code, cents, flag, shown in warnings if shown],
    }
