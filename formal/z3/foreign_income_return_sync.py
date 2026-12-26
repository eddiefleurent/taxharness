"""IRC 911 on the whole return: household Form 2555 totals, Form 1116 general income, AGI items and the stacked regular tax."""

from __future__ import annotations

from z3 import And, BoolVal, If, Implies, Int, IntVal, Ints, Not, Sum

from common import ROUNDING_MODES, _line_nonneg, _max0, _min2, _round_nonneg, concrete_values, expect_counterexample, prove
from foreign_income_return_sync_cases import foreign_income_return_sync_cases as cases
from form_2555 import form_2555_person_model, stacked_tax_expected

__all__ = ["cases", "expected", "proof"]
PERSON_KEYS = ("qualifies", "days", "limit", "fei", "base", "cap", "housing", "hx", "feie", "total", "allocable", "net", "deduction", "carry", "disallowed")


def general_income_model(entered, expenses, exclusion, allocable, housing_deduction, *, count_allocable_twice: bool = False) -> dict:
    """Form 1116 lines 1a and 2: excluded income leaves line 1a, and expenses already netted against it are not deducted again."""
    netted = IntVal(0) if count_allocable_twice else _max0(allocable - expenses)
    return {
        "foreignIncomeCents": _max0(entered + netted - exclusion),
        "relatedExpensesCents": _max0(expenses - allocable) + housing_deduction,
        "grossForeignIncomeCents": entered,
    }


def creditable_tax(paid, disallowed, *, floored: bool = True):
    """IRC 911(d)(6): foreign tax on excluded income is not creditable."""
    return _max0(paid - disallowed) if floored else paid - disallowed


def household_totals(people: list[dict]) -> dict:
    def total(key):
        return Sum([IntVal(0), *[person[key] for person in people]])

    return {
        "foreignEarnedIncomeExclusionCents": total("feie"), "housingExclusionCents": total("hx"), "deductionsAllocableCents": total("allocable"),
        "netExclusionCents": total("net"), "housingDeductionCents": total("deduction"), "housingDeductionCarryforwardOutCents": total("carry"),
        "disallowedForeignTaxCents": total("disallowed"), "stackingCents": total("net") + total("deduction"),
    }


def _prove_general_income() -> None:
    entered, expenses, exclusion, allocable, housing = Ints("fir_entered fir_expenses fir_exclusion fir_allocable fir_housing")
    domain = [value >= 0 for value in (entered, expenses, exclusion, allocable, housing)] + [allocable <= exclusion]
    row = general_income_model(entered, expenses, exclusion, allocable, housing)
    net_before = entered - expenses
    prove("Form 1116 general income falls by exactly the net exclusion and housing deduction", [
        *domain, exclusion <= entered,
        row["foreignIncomeCents"] - row["relatedExpensesCents"] != net_before - (exclusion - allocable) - housing,
    ])
    prove("Form 1116 lines 1a and 2 stay nonnegative and line 3d keeps gross income", [*domain, Not(And(
        row["foreignIncomeCents"] >= 0, row["relatedExpensesCents"] >= housing, row["grossForeignIncomeCents"] == entered,
    ))])
    doubled = general_income_model(entered, expenses, exclusion, allocable, housing, count_allocable_twice=True)
    expect_counterexample("expenses allocable to excluded income deducted twice", [
        *domain, exclusion <= entered,
        doubled["foreignIncomeCents"] - doubled["relatedExpensesCents"] < net_before - (exclusion - allocable) - housing,
    ])


def _prove_creditable_tax() -> None:
    paid, disallowed = Ints("fir_paid fir_disallowed")
    domain = [paid >= 0, disallowed >= 0]
    kept = creditable_tax(paid, disallowed)
    prove("IRC 911(d)(6) scale-down never creates or refunds foreign tax", [*domain, Not(And(
        kept >= 0, kept <= paid, Implies(disallowed <= paid, kept + disallowed == paid),
    ))])
    expect_counterexample("negative creditable foreign tax", [*domain, creditable_tax(paid, disallowed, floored=False) < 0])


def _prove_household() -> None:
    """Two people keep separate limits, so one spouse's unused exclusion never shelters the other's income."""
    first, second, limit = Ints("fir_first fir_second fir_limit")
    domain = [first >= 0, second >= 0, limit > 0]
    separate = _min2(first, limit) + _min2(second, limit)
    prove("spouses' foreign earned income exclusions are limited one person at a time", [*domain, Not(And(
        separate <= first + second, separate <= 2 * limit, Implies(first == 0, separate <= limit),
    ))])
    expect_counterexample("one spouse using the other's unused exclusion", [*domain, _min2(first + second, 2 * limit) > separate])
    days = Int("fir_days")
    for mode in ROUNDING_MODES:
        leap, common = (_round_nonneg(IntVal(12_650_000) * days, length, mode) for length in (366, 365))
        prove(f"a 366-day year never prorates to more than a 365-day year {mode}", [days >= 0, days <= 365, leap > common])
        expect_counterexample(f"2024 exclusion prorated over 365 days {mode}", [days > 0, days <= 365, leap != common])


def proof() -> None:
    _prove_general_income()
    _prove_creditable_tax()
    _prove_household()


def _people(case: dict) -> list[tuple[str, dict]]:
    joint = case["status"] == "mfj" and not case["survivingSpouse"]
    out = []
    for given in case["input"].get("foreignEarnedIncome") or []:
        if given["owner"] == "spouse" and not joint:
            continue
        facts = {
            "year": case["year"], "days": given["qualifyingDays"], "test": given["qualifyingTest"], "ppDays": given.get("physicalPresenceFullDays", 0),
            "highCost": given.get("highCostLocalityLimitCents"), "wages": given.get("foreignEarnedWagesCents", 0),
            "se": given.get("foreignSelfEmploymentIncomeCents", 0), "expenses": given.get("housingExpensesCents", 0),
            "ded44": given.get("deductionsAllocableToExcludedIncomeCents", 0), "prior": given.get("priorHousingDeductionCarryforwardCents", 0),
            "ftax": given.get("foreignTaxOnEarnedIncomeCents", 0), "electFeie": given.get("electForeignEarnedIncomeExclusion", True),
            "electHousing": given.get("electHousingExclusion", True),
        }
        out.append((given["owner"], form_2555_person_model(facts, case["mode"])))
    return out


def _general(case: dict, totals: dict | None) -> dict | None:
    given = case["input"]
    if "foreignGeneralIncomeCents" not in given:
        return None
    entered = _line_nonneg(IntVal(given["foreignGeneralIncomeCents"]), case["mode"])
    expenses = _line_nonneg(IntVal(given.get("foreignGeneralExpensesCents", 0)), case["mode"])
    if totals is None:
        row = general_income_model(entered, expenses, IntVal(0), IntVal(0), IntVal(0))
        return concrete_values({**row, "grossForeignIncomeCents": entered + case["manualExclusion"]})
    exclusion = totals["foreignEarnedIncomeExclusionCents"] + totals["housingExclusionCents"]
    return concrete_values(general_income_model(entered, expenses, exclusion, totals["deductionsAllocableCents"], totals["housingDeductionCents"]))


def household_expected(case: dict) -> dict:
    people, given = _people(case), case["input"]
    totals = household_totals([row for _, row in people]) if people else None
    paid, credits = IntVal(given.get("foreignGeneralTaxPaidCents", 0)), given.get("federalDependentCredits")
    entered_exclusion = (credits or {}).get("form2555ExclusionCents")
    expanded = {"form2555": None, "foreignGeneralTaxPaidCents": given.get("foreignGeneralTaxPaidCents", 0), "dependentExclusionCents": entered_exclusion}
    rows = []
    for owner, person in people:
        values = concrete_values({key: person[key] for key in PERSON_KEYS})
        rows.append([owner, values["qualifies"] == 1, *[values[key] for key in PERSON_KEYS[1:]]])
    if totals:
        expanded = {
            "form2555": concrete_values({
                "foreignEarnedIncomeExclusionCents": totals["foreignEarnedIncomeExclusionCents"],
                "foreignHousingExclusionCents": totals["housingExclusionCents"],
                "foreignHousingDeductionCents": totals["housingDeductionCents"], "disallowedDeductionsCents": totals["deductionsAllocableCents"],
            }),
            **concrete_values({"foreignGeneralTaxPaidCents": creditable_tax(paid, totals["disallowedForeignTaxCents"])}),
            "dependentExclusionCents": None if credits is None else entered_exclusion
            if entered_exclusion is not None else concrete_values(totals)["stackingCents"],
        }
    return {
        "people": rows or None, "totals": concrete_values(totals) if totals else None,
        "expanded": {**expanded, "hasDependentCredits": credits is not None}, "general": _general(case, totals),
    }


def agi_expected(case: dict) -> dict:
    people = _people(case)
    totals = household_totals([row for _, row in people])
    territory = case["input"].get("federalDependentCredits") or {}
    possession = [_line_nonneg(IntVal(territory.get(key, 0)), case["mode"]) for key in ("puertoRicoExcludedIncomeCents", "form4563ExclusionCents")]
    owned = {who: Sum([IntVal(0), *[If(BoolVal(owner == who), row["total"], 0) for owner, row in people]]) for who in ("primary", "spouse")}
    excluded = concrete_values({f"{who}ExcludedForeignEarnedIncomeCents": owned[who] for who in owned})
    items = concrete_values({
        "schedule1Line8dCents": -totals["netExclusionCents"], "schedule1Line24jCents": totals["housingDeductionCents"],
        "totalSection911AddBackCents": totals["stackingCents"], "totalTerritoryAddBackCents": Sum(possession),
        "foreignAndTerritoryAddBackCents": totals["stackingCents"] + Sum(possession),
    })
    return {"items": {**items, **excluded}, "excluded": excluded}


def tax_expected(case: dict) -> dict:
    totals = household_totals([row for _, row in _people(case)])
    tax, preferential, ordinary = stacked_tax_expected(concrete_values(totals)["stackingCents"], case)
    return {"ordinaryTaxCents": ordinary, "preferentialTaxCents": preferential, "incomeTaxCents": tax}


KINDS = {"household": household_expected, "agi": agi_expected, "tax": tax_expected}


def expected(case: dict) -> dict:
    return KINDS[case["kind"]](case)
