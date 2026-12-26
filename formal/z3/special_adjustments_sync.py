"""IRC 62(a)(2), 62(b), 217(g), 62(a)(20)-(21), 501(c)(18)(D) and educator adjustments with their eligibility tests."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, IntVal, Ints, Not, Or, Sum

from break_tables_sync import TABLES
from common import ROUNDING_MODES, _line_nonneg, _max0, _min2, _round_nonneg, concrete_values, expect_counterexample, prove
from special_adjustments_sync_cases import special_adjustments_sync_cases as cases

__all__ = ["cases", "expected", "proof"]
MILEAGE_TENTHS = {2022: (585, 625), 2023: (655, None), 2024: (670, None), 2025: (700, None), 2026: (725, 760)}
DEFAULT_OCCUPATIONS = {
    "reservist": "Armed Forces Reservist",
    "performing_artist": "Qualified Performing Artist",
    "impairment_related": "Impairment-Related Work Expenses",
}
UNION_PLAN_CAP = 700_000


def total(values):
    return Sum([IntVal(0), *values])


def mileage_allowance(miles, late, rates, mode, *, double_count=False):
    """Business miles at the published rate, split when the IRS raised the rate mid-year."""
    first, second = rates
    if second is None:
        return _round_nonneg(miles * first, 10, mode)
    late = _min2(late, miles)
    early = miles if double_count else miles - late
    return _round_nonneg(early * first, 10, mode) + _round_nonneg(late * second, 10, mode)


def actual_vehicle(operating, rentals, inclusion, provided, depreciation, business, miles, mode):
    """Form 2106 Section C: only operating costs are prorated, because line 28 is already business depreciation."""
    net_rentals = _max0(rentals - inclusion)
    subtotal = operating + net_rentals + provided
    portion = _round_nonneg(subtotal * business, miles, mode)
    return {"net": net_rentals, "subtotal": subtotal, "portion": portion, "total": portion + depreciation}


def unreimbursed(expenses, meals, repaid, meals_repaid, mode, *, full_meals=False):
    """Meals keep their own reimbursement column and the IRC 274(n) half."""
    net, net_meals = _max0(expenses - repaid), _max0(meals - meals_repaid)
    allowed_meals = net_meals if full_meals else _round_nonneg(net_meals, 2, mode)
    return {"net": net, "netMeals": net_meals, "meals": allowed_meals, "line10": net + allowed_meals}


def artist_qualifies(employers, least_wages, gross, expenses, agi, separate, apart, *, rounded_threshold=None):
    """IRC 62(b): expenses must exceed exactly 10 percent of performing-arts gross income."""
    over = expenses > _round_nonneg(gross, 10, rounded_threshold) if rounded_threshold else 10 * expenses > gross
    return And(employers >= 2, least_wages >= 20_000, gross > 0, over, agi <= 1_600_000, Or(Not(separate), apart))


def capped_fees(fees, award):
    return _min2(fees, award)


def union_plan_deduction(contributed, limits, excess, *, ignore_excess=False):
    """IRC 501(c)(18)(D): 25 percent of pay per employer, $7,000 per person, net of the 402(g) excess."""
    within_pay = total([_min2(paid, limit) for paid, limit in zip(contributed, limits, strict=True)])
    remaining = total(contributed) if ignore_excess else _max0(total(contributed) - excess)
    return _min2(_min2(within_pay, UNION_PLAN_CAP), remaining)


def prove_employee_expenses():
    miles, late, operating, rentals, inclusion, provided, held = Ints("sa_miles sa_late sa_operating sa_rentals sa_inclusion sa_provided sa_held")
    expenses, meals, repaid, meals_repaid = Ints("sa_expenses sa_meals sa_repaid sa_meals_repaid")
    for year, (first, second) in MILEAGE_TENTHS.items():
        top = second or first
        amount = mileage_allowance(miles, late, (first, second), "cents")
        domain = [miles >= 0, late >= 0]
        prove(f"{year} mileage allowance lies between the published rates", [
            *domain, Not(And(10 * amount >= first * miles - 10, 10 * amount <= top * miles + 10)),
        ])
        if second:
            doubled = mileage_allowance(miles, late, (first, second), "cents", double_count=True)
            expect_counterexample(f"{year} late-year miles counted at both rates", [*domain, 10 * doubled > top * miles + 10])
    for business, driven in ((0, 100), (1, 3), (500, 1_000), (7, 7)):
        costs = [operating >= 0, rentals >= 0, inclusion >= 0, provided >= 0, held >= 0]
        used = actual_vehicle(operating, rentals, inclusion, provided, held, business, driven, "cents")
        prove(f"actual vehicle costs prorate to {business} of {driven} miles without prorating depreciation", [*costs, Not(And(
            used["total"] - held >= 0, used["total"] - held <= operating + rentals + provided,
            2 * (driven * (used["total"] - held) - business * used["subtotal"]) <= driven,
            2 * (business * used["subtotal"] - driven * (used["total"] - held)) <= driven,
            Implies(inclusion >= rentals, used["subtotal"] == operating + provided),
        ))])
    amounts = [expenses >= 0, meals >= 0, repaid >= 0, meals_repaid >= 0]
    for mode in ROUNDING_MODES:
        unit = 1 if mode == "cents" else 100
        net = unreimbursed(expenses, meals, repaid, meals_repaid, mode)
        half_gap = 2 * net["meals"] - net["netMeals"]
        prove(f"Form 2106 keeps reimbursement columns separate and halves meals {mode}", [*amounts, Not(And(
            net["line10"] >= _max0(expenses - repaid), half_gap >= -unit, half_gap <= unit,
            Implies(meals <= meals_repaid, net["line10"] == net["net"]), Implies(expenses <= repaid, net["line10"] == net["meals"]),
        ))])
    full = unreimbursed(expenses, meals, repaid, meals_repaid, "cents", full_meals=True)
    expect_counterexample("meals deducted in full", [*amounts, 2 * full["meals"] > full["netMeals"] + 1])


def prove_artist_tests():
    employers, wages, gross, expenses, more, agi = Ints("pa_employers pa_wages pa_gross pa_expenses pa_more pa_agi")
    separate, apart = Bool("pa_separate"), Bool("pa_apart")
    amounts = [employers >= 0, wages >= 0, gross >= 0, expenses >= 0, more >= 0]
    qualifies = artist_qualifies(employers, wages, gross, expenses, agi, separate, apart)
    prove("a qualified performing artist meets every IRC 62(b) test", [*amounts, qualifies, Or(
        employers < 2, wages < 20_000, agi > 1_600_000, expenses == 0, And(separate, Not(apart)), gross >= 10 * expenses,
    )])
    prove("more unreimbursed expense never disqualifies a performing artist", [
        *amounts, qualifies, Not(artist_qualifies(employers, wages, gross, expenses + more, agi, separate, apart)),
    ])
    for mode in ROUNDING_MODES:
        rounded = artist_qualifies(employers, wages, gross, expenses, agi, separate, apart, rounded_threshold=mode)
        whole = [gross % 100 == 0, expenses % 100 == 0] if mode == "wholeDollar" else []
        prove(f"rounding the 10 percent threshold never adds a performing artist {mode}", [*amounts, *whole, rounded, Not(qualifies)])
        expect_counterexample(f"10 percent threshold rounded before comparing {mode}", [*amounts, *whole, qualifies, Not(rounded)])


def prove_fee_caps():
    fees, award, other_fees, other_award, excess, pay, second_pay, paid, second_paid = Ints(
        "fee_one award_one fee_two award_two up_excess up_pay up_second_pay up_paid up_second_paid"
    )
    amounts = [value >= 0 for value in (fees, award, other_fees, other_award)]
    separate = capped_fees(fees, award) + capped_fees(other_fees, other_award)
    prove("legal fees are deductible only up to the award in the same kind of case", [*amounts, Not(And(
        separate <= fees + other_fees, separate <= award + other_award, Implies(award == 0, separate <= other_fees),
        Implies(And(fees <= award, other_fees <= other_award), separate == fees + other_fees),
    ))])
    expect_counterexample("one award covering fees from the other case", [*amounts, capped_fees(fees + other_fees, award + other_award) > separate])
    pays = [pay >= 0, second_pay >= 0, paid >= 0, second_paid >= 0, excess >= 0, excess <= paid + second_paid]
    limits = [_round_nonneg(pay, 4, "cents"), _round_nonneg(second_pay, 4, "cents")]
    deducted = union_plan_deduction([paid, second_paid], limits, excess)
    prove("section 501(c)(18)(D) deduction respects pay, the $7,000 cap and the 402(g) excess", [*pays, Not(And(
        deducted >= 0, deducted <= UNION_PLAN_CAP, 4 * deducted <= pay + second_pay + 4, deducted + excess <= paid + second_paid,
    ))])
    ignored = union_plan_deduction([paid, second_paid], limits, excess, ignore_excess=True)
    expect_counterexample("402(g) excess deducted as a section 501(c)(18)(D) contribution", [*pays, ignored + excess > paid + second_paid])


def proof():
    prove_employee_expenses()
    prove_artist_tests()
    prove_fee_caps()


def is_joint(case):
    return case["status"] == "mfj" and not case["survivingSpouse"]


def warned(code, *cents):
    return {"code": code, "cents": list(cents)}


def lines(given, keys, mode):
    return [_line_nonneg(IntVal(given.get(key) or 0), mode) for key in keys]


def vehicle_expected(used, year, mode):
    business, miles = _min2(IntVal(used["businessMiles"]), IntVal(used["totalMiles"])), IntVal(used["totalMiles"])
    placed = used["datePlacedInService"].split("-")
    section_a = concrete_values({
        "businessMiles": business,
        "basisPoints": _round_nonneg(business * 10_000, miles, "cents"),
        "otherMiles": _max0(miles - business - used["commutingMiles"]),
    })
    out = {
        "sectionA": {
            **{key: used[key] for key in ("datePlacedInService", "method", "totalMiles", "averageDailyCommutingMiles", "commutingMiles")},
            "yearPlacedInService": placed[0], "monthPlacedInService": placed[1], "dayPlacedInService": placed[2],
            "businessMiles": section_a["businessMiles"], "businessUsePercent": section_a["basisPoints"] / 100, "otherMiles": section_a["otherMiles"],
        },
        "standardMileageCents": 0,
    }
    if used["method"] == "standard_mileage":
        allowance = mileage_allowance(business, IntVal(used.get("businessMilesSecondHalf2022") or 0), MILEAGE_TENTHS[year], mode)
        return {**out, **concrete_values({"standardMileageCents": allowance})}
    keys = ("gasOilRepairsInsuranceCents", "vehicleRentalsCents", "inclusionAmountCents", "employerProvidedVehicleValueCents", "depreciationCents")
    operating, rentals, inclusion, provided, held = lines(used, keys, mode)
    spent = actual_vehicle(operating, rentals, inclusion, provided, held, business, miles, mode)
    return {**out, "sectionC": concrete_values({
        "line23GasOilRepairsCents": operating, "line24aRentalsCents": rentals, "line24bInclusionCents": inclusion,
        "line24cNetRentalsCents": spent["net"], "line25EmployerVehicleValueCents": provided, "line26SubtotalCents": spent["subtotal"],
        "line27BusinessPortionCents": spent["portion"], "line28DepreciationCents": held, "line29TotalActualCents": spent["total"],
    })}


def part_two(given, year, mode):
    vehicles = [vehicle_expected(used, year, mode) for used in given["vehicles"]]
    sections = [used["sectionC"] for used in vehicles if "sectionC" in used]
    standard = total([IntVal(used["standardMileageCents"]) for used in vehicles])
    actual = total([IntVal(section["line29TotalActualCents"]) for section in sections])
    return {
        **{key: value for key, value in given.items() if key != "vehicles"},
        "vehicles": vehicles,
        **concrete_values({
            "line22StandardMileageCents": standard, "totalSectionCLine29Cents": actual, "totalVehicleExpensesCents": standard + actual,
            "hasSectionDDepreciation": Or(BoolVal(False), *[IntVal(section["line28DepreciationCents"]) > 0 for section in sections]),
        }),
    }


def form_2106_expected(case):
    given, mode = case.get("input"), case["mode"]
    if given is None:
        return None
    vehicles = part_two(given["vehicleExpenses"], case["year"], mode) if "vehicleExpenses" in given else None
    keys = ("vehicleExpensesCents", "parkingAndTollsCents", "travelExpensesCents", "otherBusinessExpensesCents", "mealsExpensesCents")
    vehicle, parking, travel, other, meals = lines(given, keys, mode)
    vehicle = IntVal(vehicles["totalVehicleExpensesCents"]) if vehicles else vehicle
    repaid, meals_repaid = lines(given, ("employerReimbursementsCents", "mealsReimbursementsCents"), mode)
    spent = vehicle + parking + travel + other
    net = unreimbursed(spent, meals, repaid, meals_repaid, mode)
    category, line10 = given["category"], net["line10"]
    least_wages, gross = lines(given, ("performingArtistMinEmployerWagesCents", "performingArtistGrossIncomeCents"), mode)
    eligible = {
        "reservist": IntVal(given.get("reservistMilesFromHome") or 0) > 100,
        "performing_artist": artist_qualifies(
            IntVal(given.get("performingArtistEmployerCount") or 0), least_wages, gross, line10, IntVal(case["agi"]),
            BoolVal(case["status"] == "mfs"), BoolVal(bool(given.get("livedApartAllYear"))),
        ),
        "impairment_related": line10 > 0,
    }[category]
    itemized = category == "impairment_related"
    v = concrete_values({
        "eligible": eligible, "line1VehicleCents": vehicle, "line2ParkingTollsCents": parking, "line3TravelCents": travel,
        "line4OtherBusinessCents": other, "line5MealsCents": meals, "line6ColACents": spent, "line6ColBCents": meals,
        "line7ColACents": repaid, "line7ColBCents": meals_repaid, "line8ColACents": net["net"], "line8ColBCents": net["netMeals"],
        "line9ColACents": net["net"], "line9ColBCents": net["meals"], "line10TotalCents": line10,
        "schedule1Line12Cents": If(And(eligible, not itemized), line10, 0), "scheduleALine16Cents": If(And(eligible, itemized), line10, 0),
    })
    if v["line6ColACents"] == 0 and v["line6ColBCents"] == 0:
        return None
    refused = not v["eligible"] and v["line10TotalCents"] > 0
    return {
        "result": {
            "category": category, "owner": given["owner"], "occupation": (given.get("occupation") or "").strip() or DEFAULT_OCCUPATIONS[category],
            **({"partII": vehicles} if vehicles else {}), **v,
        },
        "warnings": [warned("FORM_2106_INELIGIBLE")] if refused else [],
    }


def form_3903_expected(case):
    given = case.get("input")
    if given is None:
        return None
    goods, travel, repaid = lines(given, ("householdGoodsCents", "travelAndLodgingCents", "employerReimbursementsCents"), case["mode"])
    ordered = given["activeDutyMilitaryOrder"]
    deduction = If(BoolVal(ordered), _max0(goods + travel - repaid), IntVal(0))
    v = concrete_values({
        "line1HouseholdGoodsCents": goods, "line2TravelLodgingCents": travel, "line3TotalExpensesCents": goods + travel,
        "line4ReimbursementsCents": repaid, "line5DeductionCents": deduction, "schedule1Line14Cents": deduction,
    })
    if v["line3TotalExpensesCents"] == 0 and v["line4ReimbursementsCents"] == 0:
        return None
    refused = not ordered and v["line3TotalExpensesCents"] > 0
    return {
        "result": {"activeDutyMilitaryOrder": ordered, "eligible": ordered, **v},
        "warnings": [warned("FORM_3903_NON_MILITARY_INELIGIBLE")] if refused else [],
    }


def legal_fees_expected(case):
    given = case.get("input")
    if given is None:
        return None
    pairs = [lines(given, (f"{claim}LegalFeesCents", f"{claim}TaxableAwardCents"), case["mode"]) for claim in ("discrimination", "whistleblower")]
    (fees, award), (tip_fees, tip_award) = pairs
    v = concrete_values({
        "discriminationLegalFeesCents": fees, "discriminationTaxableAwardCents": award, "schedule1Line24hCents": capped_fees(fees, award),
        "whistleblowerLegalFeesCents": tip_fees, "whistleblowerTaxableAwardCents": tip_award, "schedule1Line24iCents": capped_fees(tip_fees, tip_award),
        "totalDeductionCents": capped_fees(fees, award) + capped_fees(tip_fees, tip_award),
    })
    if v["discriminationLegalFeesCents"] == 0 and v["whistleblowerLegalFeesCents"] == 0:
        return None
    shown = [(v[f"{claim}LegalFeesCents"], v[f"{claim}TaxableAwardCents"]) for claim in ("discrimination", "whistleblower")]
    return {"result": v, "warnings": [warned("LEGAL_FEES_CAPPED_AT_AWARD", paid, won) for paid, won in shown if paid > won]}


def educator_expected(case):
    given = case.get("input")
    if given is None or case["year"] < 2026:
        return {"excessCents": 0, "warnings": []}
    cap = TABLES[case["year"]][0][0] * 100
    primary, spouse = lines(given, ("primaryExpensesCents", "spouseExpensesCents"), case["mode"])
    counted = [(primary, given["primaryEligibleEducator"]), (spouse, given["spouseEligibleEducator"] and is_joint(case))]
    excess = concrete_values({"v": total([_max0(spent - cap) for spent, counts in counted if counts])})["v"]
    return {"excessCents": excess, "warnings": [warned("EDUCATOR_EXCESS_ITEMIZED_2026", cap, excess)] if excess > 0 else []}


def union_plan_expected(case):
    """Contributions and pay are grouped by employer, ignoring employers without a Code H amount."""
    contributed, pay, limits, deducted = [], [], [], []
    for owner in ("primary", "spouse") if is_joint(case) else ("primary",):
        plans: dict[str, tuple[list, list]] = {}
        for w2 in case["input"].get("w2s") or []:
            if w2["owner"] == owner:
                paid, wages = plans.setdefault(w2["employer"].strip().upper(), ([], []))
                wages.append(IntVal(w2["box1WagesCents"]))
                paid.extend(IntVal(box["amountCents"]) for box in w2["box12"] if box["code"] == "H")
        owned = [(total(paid), total(wages)) for paid, wages in plans.values() if paid]
        caps = [_round_nonneg(wages, 4, case["mode"]) for _, wages in owned]
        excess = ((case.get("deferrals") or {}).get(owner) or {}).get("section501c18dExcessCents") or 0
        deducted.append(union_plan_deduction([paid for paid, _ in owned], caps, IntVal(excess)))
        contributed += [paid for paid, _ in owned]
        pay += [wages for _, wages in owned]
        limits += caps
    deduction = _line_nonneg(total(deducted), case["mode"])
    v = concrete_values({
        "contributionsCents": total(contributed), "compensationCents": total(pay), "compensationLimitCents": total(limits),
        "preRoundingDeductionCents": total(deducted), "deductionCents": deduction, "schedule1Line24fCents": deduction,
    })
    return v if v["contributionsCents"] > 0 else None


def combined_expected(case):
    def part(evaluate, key):
        return evaluate({**{k: v for k, v in case.items() if k != "input"}, **({"input": case["input"][key]} if key in case["input"] else {})})

    forms = {
        "form2106": part(form_2106_expected, "form2106"),
        "form3903": part(form_3903_expected, "form3903"),
        "legalFeeAdjustments": part(legal_fees_expected, "legalFeeAdjustments"),
    }
    educator, union = part(educator_expected, "educatorExpenses"), union_plan_expected(case)
    found = {key: form["result"] for key, form in forms.items() if form}
    adjustments = {
        "schedule1Line12Cents": found.get("form2106", {}).get("schedule1Line12Cents", 0),
        "schedule1Line14Cents": found.get("form3903", {}).get("schedule1Line14Cents", 0),
        "schedule1Line24fCents": union["deductionCents"] if union else 0,
        "schedule1Line24hCents": found.get("legalFeeAdjustments", {}).get("schedule1Line24hCents", 0),
        "schedule1Line24iCents": found.get("legalFeeAdjustments", {}).get("schedule1Line24iCents", 0),
    }
    capped = union and union["preRoundingDeductionCents"] < union["contributionsCents"]
    union_warning = [warned("SECTION_501C18D_DEDUCTION_CAPPED", union["contributionsCents"], union["deductionCents"])] if capped else []
    return {
        **found,
        **({"section501c18d": union} if union else {}),
        **adjustments,
        **concrete_values({"totalAboveLineCents": total([IntVal(cents) for cents in adjustments.values()])}),
        "specialLine16Extras": {
            "impairmentRelatedWorkExpensesCents": found.get("form2106", {}).get("scheduleALine16Cents", 0),
            "excessEducatorExpensesCents": educator["excessCents"],
        },
        "warnings": [*[note for form in forms.values() if form for note in form["warnings"]], *union_warning, *educator["warnings"]],
    }


KINDS = {
    "form2106": form_2106_expected, "form3903": form_3903_expected, "legalFees": legal_fees_expected,
    "educator": educator_expected, "combined": combined_expected,
}


def expected(case):
    return KINDS[case["kind"]](case)
