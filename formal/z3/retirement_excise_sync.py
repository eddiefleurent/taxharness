"""IRC 72(t), 4973 and 4974 taxes on retirement accounts, and the income they are measured against."""

from __future__ import annotations

from z3 import And, If, Implies, IntVal, Ints, Not, Or, Sum

from common import ROUNDING_MODES, _line_nonneg, _max0, _min2, _round_nonneg, concrete_values, expect_counterexample, prove, z3_apply
from form_5329 import _eval_part9_concrete
from form_5329_part1 import evaluate_owner_part1_concrete
from retirement_distributions_sync import _covered, _is_ira, _taxable, retirement_distributions_sync_expected
from retirement_excise_sync_cases import retirement_excise_sync_cases as cases

__all__ = ["cases", "expected", "proof"]
OWNERS = ("primary", "spouse")
EARLY_WARNING = "FORM_1099R_EARLY_DISTRIBUTION_PENALTY"
NOT_JOINT_WARNING = "SPOUSE_FORM_5329_ON_NON_JOINT_RETURN"
PART_ONE_LINES = (
    "line1EarlyDistributionsCents", "line2ExcludedAmountCents", "line2ExceptionCode", "line3SubjectToTaxCents", "line4AdditionalTaxCents",
    "tenPercentBaseCents", "twentyFivePercentBaseCents", "hasActivity", "disasterDeferredIncomeCents", "disasterDeferredIraIncomeCents",
    "disasterDistributionCents", "disasterLines",
)
TRADITIONAL_LINES = {
    "prior": "line9PriorYearExcessCents", "reductions": ("line10UnusedLimitCents", "line11TaxableDistributionsCents", "line12PriorExcessDistributionsCents"),
    "reduced": "line13TotalReductionsCents", "carried": "line14RemainingPriorExcessCents", "current": "line15CurrentYearExcessCents",
    "total": "line16TotalExcessCents", "value": "yearEndTraditionalIraValueCents", "tax": "line17AdditionalTaxCents",
}
ROTH_LINES = {
    "prior": "line18PriorYearExcessCents", "reductions": ("line19UnusedLimitCents", "line20RothDistributionsCents"),
    "reduced": "line21TotalReductionsCents", "carried": "line22RemainingPriorExcessCents", "current": "line23CurrentYearExcessCents",
    "total": "line24TotalExcessCents", "value": "yearEndRothIraValueCents", "tax": "line25AdditionalTaxCents",
}


def unused_room(limit, *contributed):
    """IRC 4973(b)(2)(C) and (f)(2)(B): this year's limit not used by this year's contributions."""
    return _max0(limit - Sum([IntVal(0), *contributed]))


def excess_model(prior, reductions, reported, withdrawn, value, mode, *, spill_over=False, ignore_value=False):
    """IRC 4973: reductions only absorb excess carried from earlier years, and the tax base stops at the account value."""
    applied = [If(prior > 0, amount, 0) for amount in reductions]
    reduced = Sum(applied)
    current = _max0(reported - withdrawn)
    carried = _max0(prior - reduced)
    total = _max0(prior + current - reduced) if spill_over else carried + current
    base = total if value is None or ignore_value else _min2(total, value)
    return {
        "prior": prior, "applied": applied, "reduced": reduced, "carried": carried, "current": current, "total": total,
        "base": base, "tax": z3_apply(base, 3, 50, mode), "active": Or(prior > 0, current > 0),
    }


def disaster_spread(taxable, excluded, limit, mode, *, before_exclusion=False):
    """IRC 72(t)(11): only income that must be included is spread over three years."""
    included = _max0(taxable - excluded)
    eligible = _min2(taxable if before_exclusion else included, limit)
    deferred = eligible - _round_nonneg(eligible, 3, mode)
    return {"eligible": eligible, "deferred": deferred, "income": included - deferred}


def qualified_income(paid, cost, limit, *, limit_income=False):
    """Form 8915-F lines 2 through 10: the limit caps what was paid out, then the plan cost comes off."""
    taxable = paid - cost
    income = _min2(taxable, limit) if limit_income else _max0(_min2(paid, limit) - cost)
    return {"income": income, "excess": taxable - income}


def prove_payment_limit():
    paid, cost, limit = Ints("re_paid re_cost re_paid_limit")
    amounts = [cost >= 0, cost <= paid, limit >= 0]
    split = qualified_income(paid, cost, limit)
    prove("disaster relief never covers more income than the payments within the limit carry", [*amounts, Not(And(
        split["income"] >= 0, split["excess"] >= 0, split["income"] + split["excess"] == paid - cost,
        Implies(cost <= limit, split["income"] + cost <= limit), Implies(paid <= limit, split["excess"] == 0),
    ))])
    by_income = qualified_income(paid, cost, limit, limit_income=True)
    expect_counterexample("disaster limit applied to income lets more than the limit through", [*amounts, cost <= limit, by_income["income"] + cost > limit])


def prove_excess_tax():
    prior, room, taken, returned, reported, withdrawn, value, more = Ints("re_prior re_room re_taken re_returned re_reported re_withdrawn re_value re_more")
    amounts = [cents >= 0 for cents in (prior, room, taken, returned, reported, withdrawn, value, more)]
    limit, traditional, roth = Ints("re_limit re_traditional re_roth")
    paid = [limit >= 0, traditional >= 0, roth >= 0]
    for mode in ROUNDING_MODES:
        unit = 1 if mode == "cents" else 100
        tax = excess_model(prior, (room, taken, returned), reported, withdrawn, value, mode)
        prove(f"IRA excess tax is 6 percent of the lesser of the excess and the account value {mode}", [*amounts, Not(And(
            tax["base"] <= value, tax["base"] <= tax["total"], Or(tax["base"] == value, tax["base"] == tax["total"]),
            100 * tax["tax"] - 6 * tax["base"] <= 50 * unit, 6 * tax["base"] - 100 * tax["tax"] <= 50 * unit,
        ))])
        prove(f"reductions absorb carried excess exactly once and never this year's excess {mode}", [*amounts, Not(And(
            prior - tax["carried"] == _min2(prior, room + taken + returned), tax["total"] >= tax["current"], tax["current"] <= reported,
            Implies(prior == 0, And(tax["reduced"] == 0, tax["total"] == tax["current"])), Implies(Or(tax["total"] > 0, tax["tax"] > 0), tax["active"]),
        ))])
        larger = excess_model(prior, (room, taken + more, returned), reported, withdrawn, value, mode)
        prove(f"a larger corrective distribution never raises the excess tax {mode}", [*amounts, larger["tax"] > tax["tax"]])
        spilled = excess_model(prior, (room, taken, returned), reported, withdrawn, value, mode, spill_over=True)
        expect_counterexample(f"reductions for earlier years erase this year's excess {mode}", [*amounts, spilled["total"] < spilled["current"]])
        uncapped = excess_model(prior, (room, taken, returned), reported, withdrawn, value, mode, ignore_value=True)
        expect_counterexample(f"excess tax ignores the year-end account value {mode}", [*amounts, 100 * uncapped["tax"] - 6 * value > 50 * unit])
    prove("unused room plus every IRA contribution stays within the limit", [
        *paid, traditional + roth <= limit, unused_room(limit, traditional, roth) + traditional + roth != limit,
    ])
    expect_counterexample("unused traditional room ignores Roth contributions", [*paid, traditional + roth <= limit, unused_room(limit, traditional) + traditional + roth > limit])


def prove_income_measure():
    taxable, excluded, limit = Ints("re_taxable re_excluded re_cap")
    amounts = [taxable >= 0, excluded >= 0, excluded <= taxable, limit >= 0]
    for mode in ROUNDING_MODES:
        unit = 1 if mode == "cents" else 100
        whole = [cents % unit == 0 for cents in (taxable, excluded, limit)]
        spread = disaster_spread(taxable, excluded, limit, mode)
        prove(f"disaster spread leaves one third of the eligible income taxable this year {mode}", [*amounts, *whole, Not(And(
            spread["income"] >= 0, spread["deferred"] >= 0, spread["income"] + spread["deferred"] == taxable - excluded,
            2 * (3 * spread["deferred"] - 2 * spread["eligible"]) <= 3 * unit, 2 * (2 * spread["eligible"] - 3 * spread["deferred"]) <= 3 * unit,
        ))])
        early = disaster_spread(taxable, excluded, limit, mode, before_exclusion=True)
        expect_counterexample(f"disaster spread of excluded income makes income negative {mode}", [*amounts, *whole, early["income"] < 0])
        expect_counterexample(f"early distribution tax on excluded income {mode}", [
            *amounts, *whole, excluded == taxable, _round_nonneg(taxable, 10, mode) > _round_nonneg(taxable - excluded, 10, mode),
        ])


def proof():
    prove_excess_tax()
    prove_income_measure()
    prove_payment_limit()


def cents_of(record, key, mode):
    return _line_nonneg(IntVal((record or {}).get(key) or 0), mode)


def account_expected(account, excess, mode, lines, room, reductions, reported_key):
    given = excess or {}
    override = "currentYearExcessOverrideCents" in given
    reported = cents_of(given, "currentYearExcessOverrideCents", mode) if override else IntVal((account or {}).get(reported_key, 0))
    value = cents_of(given, lines["value"], mode) if lines["value"] in given else None
    taken = [room, *(cents_of(given, key, mode) for key in reductions)]
    tax = excess_model(cents_of(given, "priorYearExcessCents", mode), taken, reported, cents_of(given, "timelyWithdrawnExcessCents", mode), value, mode)
    return concrete_values({
        **{lines[key]: tax[key] for key in ("prior", "reduced", "carried", "current", "total", "tax")},
        **dict(zip(lines["reductions"], tax["applied"], strict=True)),
        **({} if value is None else {lines["value"]: value}),
        "taxableBaseCents": tax["base"], "hasActivity": tax["active"],
    })


def traditional_expected(account, excess, mode):
    limits = [IntVal(account[key]) for key in ("contributionCapCents", "traditionalContributionCents", "rothContributionCents")] if account else [IntVal(0)]
    return account_expected(
        account, excess, mode, TRADITIONAL_LINES, unused_room(*limits),
        ("taxableDistributionsCents", "priorYearExcessDistributionsCents"), "traditionalExcessContributionCents",
    )


def roth_expected(account, excess, mode):
    limits = [IntVal(account[key]) for key in ("rothContributionLimitCents", "rothContributionCents")] if account else [IntVal(0)]
    return account_expected(account, excess, mode, ROTH_LINES, unused_room(*limits), ("rothDistributionsCents",), "rothExcessContributionCents")


def conversion_expected(case):
    total = IntVal(0)
    for owner, key in zip(OWNERS, ("form8606", "spouseForm8606"), strict=True):
        if owner == "spouse" and not case["joint"]:
            continue
        converted = [IntVal(_taxable(form)) for form in case["forms"] if form["isRothConversion"] and form.get("owner", "primary") == owner]
        total = total + (IntVal(case[key]["taxableConversionCents"]) if key in case else _line_nonneg(Sum([IntVal(0), *converted]), case["mode"]))
    return concrete_values({"cents": total})


def officer_exclusions(forms, mode):
    """IRC 402(l): each officer's premiums come out of plan income, never IRA income, in the order received, up to $3,000 a year."""
    left, excluded = IntVal(300_000), []
    for form in forms:
        premiums = cents_of(form, "publicSafetyHealthInsurancePremiumsCents", mode) if form.get("retiredPublicSafetyOfficer") and not _is_ira(form) else IntVal(0)
        excluded.append(_min2(_min2(premiums, _line_nonneg(IntVal(_taxable(form)), mode)), left))
        left = left - excluded[-1]
    return excluded


def included_forms(forms, ira_income, mode):
    """Restate each distribution at the income it adds, giving charitable distributions the non-disaster IRA money first."""
    restated, left = [], ira_income
    for form, excluded in zip(forms, officer_exclusions(forms, mode), strict=True):
        included = _line_nonneg(IntVal(_taxable(form)), mode) - excluded
        if left is not None and _is_ira(form) and form.get("qualifiedDisasterRecoveryDistribution") and not form["isRothConversion"]:
            included = _min2(included, left)
            left = left - included
        outside = _line_nonneg(IntVal(_taxable(form)), mode) - included
        restated.append({**form, **concrete_values({"box2aTaxableAmountCents": included, "outsideIncomeCents": outside})})
    return restated


def distributions_expected(case):
    """The Form 8606 and Form 1099-R result, then each owner's Part I and Part IX, before any IRA excess tax."""
    year, mode, joint, options = case["year"], case["mode"], case["joint"], case.get("options", {})
    base = retirement_distributions_sync_expected({**case, "kind": "return", "options": {**options, "includesSpouseWages": joint}})
    missed, notes, owners = case.get("missed", {}), [], {}
    for owner, key in zip(OWNERS, ("form8606", "spouseForm8606"), strict=True):
        if owner == "spouse" and not joint:
            continue
        held = [form for form in case["forms"] if form.get("owner", "primary") == owner]
        entry = base.get(key)
        ira_income = IntVal(base[f"{owner}TaxableIraDistributionCents"]) if options.get(f"{owner}QcdExcludedCents") else None
        if entry is None or not any(map(_covered, held)):
            held = included_forms(held, ira_income, mode)
        age = options.get(f"{owner}Age")
        part_one = evaluate_owner_part1_concrete(held, year, mode, age, entry)
        part_nine, reviews = _eval_part9_concrete(missed.get(f"{owner}Rmd"), year, mode, age)
        notes += [*part_one["warningCodes"], *reviews]
        owners[owner] = {"partOne": {line: part_one[line] for line in PART_ONE_LINES}, "partNine": part_nine}
    if not joint and missed.get("spouseRmd", {}).get("requiredMinimumDistributionCents"):
        notes.append(NOT_JOINT_WARNING)
    return base, owners, [{"code": code, "cents": []} for code in notes]


def form_expected(owners, mode, *, excess=None):
    """Assemble the return's Form 5329 from the parts each owner has to file; None when nobody files one."""
    shown = {}
    for owner, parts in owners.items():
        account, given = ((excess or {}).get(source, {}) for source in ("accounts", "given"))
        three = traditional_expected(account.get(owner), given.get(f"{owner}TraditionalIraExcess"), mode)
        four = roth_expected(account.get(owner), given.get(f"{owner}RothIraExcess"), mode)
        one, nine = parts["partOne"], parts["partNine"]
        taxes = (one["line4AdditionalTaxCents"], three["line17AdditionalTaxCents"], four["line25AdditionalTaxCents"], nine["line55AdditionalTaxCents"])
        shown[owner] = {
            "owner": owner, "partOne": one, "partThree": three, "partFour": four, "partNine": nine,
            **concrete_values({"totalTaxCents": Sum([IntVal(tax) for tax in taxes])}),
            "hasActivity": any(part["hasActivity"] for part in (one, three, four, nine)),
        }
    files = {owner: form["hasActivity"] or form["partOne"]["disasterDistributionCents"] > 0 for owner, form in shown.items()}
    if not any(files.values()):
        return None
    if not files.get("spouse"):
        shown.pop("spouse", None)

    def total(part, key):
        return Sum([IntVal(0), *(IntVal(form[part][key]) for form in shown.values())])

    totals = {
        "totalPartOneTaxCents": total("partOne", "line4AdditionalTaxCents"), "totalPartThreeTaxCents": total("partThree", "line17AdditionalTaxCents"),
        "totalPartFourTaxCents": total("partFour", "line25AdditionalTaxCents"), "totalPartNineTaxCents": total("partNine", "line55AdditionalTaxCents"),
    }
    return {**concrete_values({
        **totals, "totalAdditionalTaxCents": Sum(list(totals.values())),
        "totalDisasterDeferredIncomeCents": total("partOne", "disasterDeferredIncomeCents"), "totalDisasterDistributionCents": total("partOne", "disasterDistributionCents"),
        **{f"{owner}DisasterDeferredIraCents": IntVal(shown[owner]["partOne"]["disasterDeferredIraIncomeCents"] if owner in shown else 0) for owner in OWNERS},
    }), **shown}


def retirement_expected(case):
    base, owners, notes = distributions_expected(case)
    form = form_expected(owners, case["mode"])
    lines = {key: Sum([IntVal(parts["partOne"][key]) for parts in owners.values()]) for key in (
        "line4AdditionalTaxCents", "tenPercentBaseCents", "twentyFivePercentBaseCents", "disasterDeferredIncomeCents",
    )}
    ira_later = {owner: owners[owner]["partOne"]["disasterDeferredIraIncomeCents"] if owner in owners else 0 for owner in OWNERS}
    result = concrete_values({
        **{f"{owner}TaxableIraDistributionCents": IntVal(base[f"{owner}TaxableIraDistributionCents"]) - later for owner, later in ira_later.items()},
        "taxableIraAndPensionCents": base["taxableIraAndPensionCents"] - lines["disasterDeferredIncomeCents"],
        "earlyDistributionTaxableCents": lines["tenPercentBaseCents"] + lines["twentyFivePercentBaseCents"], "earlyDistributionPenaltyCents": lines["line4AdditionalTaxCents"],
        "earlyDistribution10PctBaseCents": lines["tenPercentBaseCents"], "earlyDistribution25PctBaseCents": lines["twentyFivePercentBaseCents"],
    })
    kept = [note for note in base["warnings"] if note["code"] != EARLY_WARNING]
    penalty = result["earlyDistributionPenaltyCents"]
    return {"form5329": form, **result, "warnings": [*kept, *([{"code": EARLY_WARNING, "cents": [penalty]}] if penalty else []), *notes]}


def settlement_expected(case):
    given, accounts = case.get("excess", {}), case.get("ira", {})
    _, owners, _ = distributions_expected(case)
    form = form_expected(owners, case["mode"], excess={"accounts": accounts, "given": given})
    excise = concrete_values({"v": Sum([IntVal(form[key] if form else 0) for key in ("totalPartThreeTaxCents", "totalPartFourTaxCents")])})["v"]
    warnings = [
        {"code": note["code"], "cents": [accounts["excessContributionCents"], excise]} if note["code"] == "IRA_EXCESS_CONTRIBUTION" and accounts else {"code": note["code"], "cents": []}
        for note in case.get("iraWarnings", [])
    ]
    spouse_given = [given.get(f"spouse{kind}IraExcess", {}) for kind in ("Traditional", "Roth")]
    if not case["joint"] and any(entry.get(key) for entry in spouse_given for key in ("priorYearExcessCents", "currentYearExcessOverrideCents")):
        warnings.append({"code": NOT_JOINT_WARNING, "cents": []})
    return {"form5329": form, "warnings": warnings}


KINDS = {
    "traditional": lambda case: traditional_expected(case.get("account"), case.get("excess"), case["mode"]),
    "roth": lambda case: roth_expected(case.get("account"), case.get("excess"), case["mode"]),
    "conversion": conversion_expected, "retirement": retirement_expected, "settlement": settlement_expected,
}


def expected(case):
    return KINDS[case["kind"]](case)
