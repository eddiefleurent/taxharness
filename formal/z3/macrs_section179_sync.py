"""IRC 168 recovery allowances and the IRC 179(b) limits composed into the full Form 4562 result."""

from __future__ import annotations

from z3 import And, BoolVal, If, Implies, IntVal, Ints, Not, Or, Sum, simplify

from break_tables_sync import TABLES
from business_property_sync_common import line
from capital_assets_sync_common import scalar
from common import (
    ROUNDING_MODES, _alloc_prop_z3, _line_nonneg, _max0, _min2, _round_nonneg, concrete_values, expect_counterexample, prove, z3_round_half_up_nonneg,
)
from macrs_section179_sync_cases import macrs_section179_sync_cases as cases
from vehicle_cost_segregation_sync import vehicle_cost_segregation_sync_expected as vehicle

__all__ = ["cases", "expected", "proof"]
REAL_PROPERTY = (27.5, 39)
DOUBLED_DECLINING_FACTOR = {"200DB": 4, "150DB": 3, "SL": 0}
QUARTER_UNITS = (21, 15, 9, 3)
PUBLISHED_HALF_YEAR = {
    (3, "200DB"): (3333, 4445, 1481, 741),
    (5, "200DB"): (2000, 3200, 1920, 1152, 1152, 576),
    (7, "200DB"): (1429, 2449, 1749, 1249, 893, 892, 893, 446),
    (10, "200DB"): (1000, 1800, 1440, 1152, 922, 737, 655, 655, 656, 655, 328),
    (15, "150DB"): (500, 950, 855, 770, 693, 623, 590, 590, 591, 590, 591, 590, 591, 590, 591, 295),
}
PUBLISHED_FIRST_QUARTER = {(5, 1): 3500, (5, 2): 2500, (5, 3): 1500, (5, 4): 500, (7, 1): 2500, (7, 2): 1785, (7, 3): 1071, (7, 4): 357}
# Pub. 946 Tables A-6 and A-7a. Table A-7a multiplies a monthly rate already rounded to 0.214 percent, so it can differ by 0.004 percent.
PUBLISHED_REAL_PROPERTY = {
    27.5: (1, (3485, 3182, 2879, 2576, 2273, 1970, 1667, 1364, 1061, 758, 455, 152)),
    39: (4, (2461, 2247, 2033, 1819, 1605, 1391, 1177, 963, 749, 535, 321, 107)),
}
RESULT_ECHO = ("activity", "businessUsePercent", "recoveryPeriodYears")


def first_units(convention, month):
    """Twenty-fourths of a year allowed in the placed-in-service year under IRC 168(d)."""
    quarter = [IntVal(units) for units in QUARTER_UNITS]
    by_quarter = If(month <= 3, quarter[0], If(month <= 6, quarter[1], If(month <= 9, quarter[2], quarter[3])))
    return {"HY": IntVal(12), "MM": 2 * (12 - month) + 1, "MQ": by_quarter}[convention]


def allowance(book, left, units, life_units, method, mode, *, switches=True):
    """One year of recovery: declining balance until straight line over the remaining life is larger."""
    factor = DOUBLED_DECLINING_FACTOR[method]
    level = simplify(Or(factor == 0, And(switches, 2 * life_units > factor * left)))
    numerator = simplify(If(level, units, factor * units))
    denominator = simplify(If(level, left, 2 * life_units))
    return If(book > 0, _min2(book, _round_nonneg(book * numerator, denominator, mode)), IntVal(0))


def schedule(basis, life, convention, month, method, years, mode, **options):
    """Allowances for the first ``years`` tax years of one asset."""
    life_units = IntVal(int(life * 24))
    left, book, amounts = life_units, basis, []
    for index in range(years):
        if scalar(left) == 0:
            amounts.append(IntVal(0))
            continue
        units = simplify(_min2(first_units(convention, IntVal(month)) if index == 0 else IntVal(24), left))
        amounts.append(allowance(book, left, units, life_units, method, mode, **options))
        left, book = simplify(left - units), simplify(book - amounts[-1])
    return amounts


def dollar_limit(ceiling, threshold, share, placed, mode, *, phaseout=True):
    """IRC 179(b)(1), (b)(2) and the separate-return share in (b)(4)."""
    reduction = _max0(placed - threshold) if phaseout else IntVal(0)
    whole = _max0(ceiling - reduction)
    return {"reduction": reduction, "limit": If(share == 100, whole, _round_nonneg(whole * share, 100, mode))}


def elect_in_order(elections, cap):
    """Assets use the annual dollar limit in the order they are listed."""
    allowed, room = [], cap
    for election in elections:
        allowed.append(_min2(election, room))
        room = room - allowed[-1]
    return allowed


def income_limit(own, k1_requested, carried, cap, income, *, k1_excess_carries=False):
    """IRC 179(b)(3): K-1 amounts over the dollar limit lapse; amounts over business income carry forward."""
    k1 = k1_requested if k1_excess_carries else _min2(k1_requested, _max0(cap - own))
    tentative = own + k1 + carried
    allowed = _min2(_min2(tentative, cap), income)
    return {"k1": k1, "lapsed": k1_requested - k1, "tentative": tentative, "allowed": allowed, "carry": tentative - allowed}


def recovery_bases(basis, prior, expensed, sec179, percent, mode, *, bonus_after_179=True):
    """Section 179 reduces basis before the IRC 168(k) allowance, and both reduce the MACRS basis."""
    unrecovered = _max0(basis - prior - sec179)
    bonus = _round_nonneg((unrecovered if bonus_after_179 else basis - prior) * percent, 100, mode)
    return {
        "bonus": bonus,
        "macrsBasis": _max0(basis - _min2(expensed, prior) - sec179 - bonus),
        "room": _max0(unrecovered - bonus),
    }


def prove_recovery_tables():
    basis, left, later, units, life_units, factor = Ints("dep_basis dep_left dep_later dep_units dep_life dep_factor")
    large = And(basis >= 0, basis <= 1_000_000_000)

    def matches(amount, rate, scale=10_000, slack=1):
        gap = scale * amount - rate * basis
        return And(gap <= slack * basis + 3 * scale, -gap <= slack * basis + 3 * scale)

    for (life, method), rates in PUBLISHED_HALF_YEAR.items():
        amounts = schedule(basis, life, "HY", 6, method, len(rates), "cents")
        for year, rate in enumerate(rates[:6], 1):
            prove(f"Rev. Proc. 87-57 Table 1 {life}-year half-year rate, year {year}", [large, Not(matches(amounts[year - 1], rate))])
    for (life, quarter), rate in PUBLISHED_FIRST_QUARTER.items():
        for month in range(3 * quarter - 2, 3 * quarter + 1):
            first = schedule(basis, life, "MQ", month, "200DB", 1, "cents")[0]
            prove(f"Rev. Proc. 87-57 {life}-year mid-quarter first-year rate, month {month}", [large, Not(matches(first, rate))])
    for life, (slack, rates) in PUBLISHED_REAL_PROPERTY.items():
        for month, rate in enumerate(rates, 1):
            first = schedule(basis, life, "MM", month, "SL", 1, "cents")[0]
            prove(f"Pub. 946 {life}-year mid-month first-year rate, month {month}", [large, Not(matches(first, rate, 100_000, slack))])
    prove(
        "straight line stays the larger allowance after the first year it exceeds declining balance",
        [0 < later, later < left, left <= life_units, factor > 0, 2 * life_units > factor * left, Not(2 * life_units > factor * later)],
    )
    for method in DOUBLED_DECLINING_FACTOR:
        for mode in ROUNDING_MODES:
            held = _line_nonneg(basis, mode)
            final = allowance(held, IntVal(12), IntVal(12), IntVal(120), method, mode)
            prove(f"the last {method} recovery year takes all remaining {mode} basis", [large, final != held])
    stuck = allowance(basis, IntVal(12), IntVal(12), IntVal(120), "200DB", "cents", switches=False)
    expect_counterexample("declining balance never switching to straight line", [large, stuck != basis])


def prove_section179_limits():
    placed, one, two, k1, carried, income, cap = Ints("s179_placed s179_one s179_two s179_k1 s179_carried s179_income s179_cap")
    amounts = [placed >= 0, one >= 0, two >= 0, k1 >= 0, carried >= 0, income >= 0, cap >= 0]
    for year, table in TABLES.items():
        ceiling, threshold = (IntVal(value * 100) for value in table[7])
        joint = dollar_limit(ceiling, threshold, 100, placed, "cents")["limit"]
        separate = dollar_limit(ceiling, threshold, 50, placed, "cents")["limit"]
        prove(f"{year} section 179 limit phases out dollar for dollar and is split evenly on separate returns", [*amounts, Not(And(
            Implies(placed <= threshold, joint == ceiling),
            Implies(And(placed >= threshold, placed <= threshold + ceiling), joint + placed == ceiling + threshold),
            Implies(placed >= threshold + ceiling, joint == 0),
            2 * separate - joint >= 0, 2 * separate - joint <= 1,
        ))])
        flat = dollar_limit(ceiling, threshold, 100, placed, "cents", phaseout=False)["limit"]
        expect_counterexample(f"{year} section 179 investment phase-out ignored", [*amounts, flat > joint])
    taken = elect_in_order((one, two), cap)
    limited = income_limit(Sum(taken), k1, carried, cap, income)
    prove("section 179 amounts stay inside the election, dollar and income limits", [*amounts, Not(And(
        taken[0] <= one, taken[1] <= two, taken[0] + taken[1] + limited["k1"] <= cap, Implies(taken[1] > 0, taken[0] == one),
        limited["allowed"] <= cap, limited["allowed"] <= income, limited["allowed"] + limited["carry"] == limited["tentative"],
        limited["carry"] >= 0, limited["lapsed"] >= 0, limited["tentative"] + limited["lapsed"] == taken[0] + taken[1] + k1 + carried,
    ))])
    loose = income_limit(Sum(taken), k1, carried, cap, income, k1_excess_carries=True)
    expect_counterexample("K-1 section 179 over the dollar limit carried forward", [*amounts, loose["carry"] > limited["carry"]])


def prove_basis_ordering():
    basis, prior, expensed, sec179 = Ints("order_basis order_prior order_expensed order_179")
    domain = [basis >= prior, prior >= 0, expensed >= 0, sec179 >= 0, sec179 <= basis - prior, basis <= 1_000_000_000]
    for percent in (20, 40, 60, 80, 100):
        for mode in ROUNDING_MODES:
            whole = [value % 100 == 0 for value in (basis, prior, sec179)] if mode == "wholeDollar" else []
            split = recovery_bases(basis, prior, expensed, sec179, percent, mode)
            macrs = _min2(split["room"], schedule(split["macrsBasis"], 5, "HY", 6, "200DB", 1, mode)[0])
            prove(f"section 179, {percent}% bonus and MACRS never exceed unrecovered basis {mode}", [
                *domain, *whole, Not(And(split["bonus"] >= 0, macrs >= 0, prior + sec179 + split["bonus"] + macrs <= basis)),
            ])
    early = recovery_bases(basis, prior, expensed, sec179, 100, "cents", bonus_after_179=False)
    expect_counterexample("bonus computed before section 179", [*domain, prior + sec179 + early["bonus"] > basis])


def proof():
    prove_recovery_tables()
    prove_section179_limits()
    prove_basis_ordering()


def allocate(total, weights, mode):
    shares, _ = _alloc_prop_z3(IntVal(total), [IntVal(weight) for weight in weights], mode)
    return [scalar(share) for share in shares]


def total(values):
    return scalar(Sum([IntVal(0), *[IntVal(value) for value in values]]))


def expand(asset, mode):
    """Cost-segregation components keep every parent field the study does not reassign."""
    split = vehicle({"kind": "expand", "mode": mode, "assets": [{**asset, "priorYearSection179CarryforwardCents": 0}]})
    rows = [({**asset, **row["asset"]}, row["exactDepreciableBasisCents"], row["costSegComponent"]) for row in split["expanded"]]
    return rows, split["warnings"]


def default_terms(asset):
    real = asset["recoveryPeriodYears"] in REAL_PROPERTY
    slower = asset["recoveryPeriodYears"] in (15, 20)
    method = "SL" if real else "150DB" if slower else "200DB"
    return real, asset.get("convention") or ("MM" if real else "HY"), asset.get("method") or method


def prepare(asset, exact_basis, component, case, warnings):
    year, mode = case["year"], case["mode"]
    placed = vehicle({"kind": "placed", "asset": asset, "fallbackYear": year})
    real, convention, method = default_terms(asset)
    cost, requested = line(asset["costBasisCents"], mode), line(asset["section179ElectedCents"], mode)
    percent_units = z3_round_half_up_nonneg(IntVal(round(asset["businessUsePercent"] * 1_000_000)), IntVal(100))
    basis = exact_basis if exact_basis is not None else scalar(_round_nonneg(cost * percent_units, 1_000_000, mode))
    prior = scalar(_min2(IntVal(basis), IntVal(line(asset["priorDepreciationCents"], mode))))
    current = placed["year"] == year
    qualifies = current and not real
    if requested > 0 and not qualifies:
        warnings.append({"code": "FORM_4562_SECTION_179_INELIGIBLE_ASSET", "cents": [requested]})
    eligible = scalar(If(BoolVal(qualifies), _min2(IntVal(requested), _max0(IntVal(basis - prior))), IntVal(0)))
    category = vehicle({"kind": "classify", "asset": asset})
    rules = vehicle({"kind": "preRules", "asset": asset, "category": category, "eligible": eligible, "method": method, "taxYear": year})
    warnings.extend(rules["warnings"])
    return {
        "asset": asset, "placed": placed, "real": real, "current": current, "convention": convention, "method": rules["method"],
        "owner": asset.get("owner") or case["context"]["defaultScheduleCOwner"], "component": component, "category": category,
        "cost": cost, "basis": basis, "prior": prior, "requested": requested, "eligible": rules["eligible179Cents"],
        "bonusNow": qualifies and asset["bonusEligible"] and rules["allowBonus"],
    }


def recover(row, sec179, case, joint, claims, warnings):
    """Bonus and MACRS for one asset, then the IRC 280F annual cap."""
    asset, year, mode = row["asset"], case["year"], case["mode"]
    claim = vehicle({"kind": "bonus", "asset": asset, "taxYear": year}) if row["bonusNow"] else {"bonusRatePercent": 0}
    percent = claim["bonusRatePercent"]
    split = concrete_values(recovery_bases(
        *(IntVal(value) for value in (row["basis"], row["prior"], line(asset.get("priorExpensingCents") or 0, mode), sec179)), percent, mode,
    ))
    if split["bonus"] > 0:
        claims.append({**claim, "owner": "spouse" if row["owner"] == "spouse" and joint else "primary"})
        if claim["acquisitionDateUnconfirmed"]:
            warnings.append({"code": "FORM_4562_BONUS_ACQUISITION_DATE_UNCONFIRMED", "cents": []})
    placed = row["placed"]
    years = max(0, year - placed["year"] + 1)
    amounts = schedule(IntVal(split["macrsBasis"]), asset["recoveryPeriodYears"], row["convention"], placed["month"], row["method"], years, mode)
    macrs = scalar(_min2(IntVal(split["room"]), amounts[-1])) if amounts else 0
    capped = vehicle({
        "kind": "autoCap", "category": row["category"], "placedYear": placed["year"], "taxYear": year, "paramsYear": year, "mode": mode,
        "businessUsePercent": asset["businessUsePercent"], "bonusNow": row["bonusNow"], "section179": sec179, "bonus": split["bonus"], "macrs": macrs,
    })
    warnings.extend(capped["warnings"])
    return {**capped, "percent": percent, "macrsBasis": split["macrsBasis"]}


def asset_result(row, amounts, allowed):
    asset = row["asset"]
    optional = {
        "description": asset.get("description"), "activityIndex": asset.get("activityIndex"), "costSegComponent": row["component"],
        "vehicleCategory": None if row["category"] == "none" else row["category"], "irc280fCapAppliedCents": amounts["capAppliedCents"],
    }
    sec179, bonus, macrs = (amounts[key] for key in ("section179TentativeAssetCents", "bonusCents", "macrsCents"))
    return {
        **{key: value for key, value in optional.items() if value is not None},
        **{key: asset[key] for key in RESULT_ECHO},
        "owner": row["owner"],
        "costBasisCents": row["cost"],
        "depreciableBasisCents": row["basis"],
        "placedInServiceYear": row["placed"]["year"],
        "convention": row["convention"],
        "method": row["method"],
        "section179ElectedCents": row["requested"],
        "section179TentativeCents": sec179,
        "section179AllowedCents": allowed,
        "bonusRatePercent": amounts["percent"],
        "bonusDepreciationCents": bonus,
        "macrsBasisCents": amounts["macrsBasis"],
        "macrsDepreciationCents": macrs,
        "totalDepreciationCents": total([allowed, bonus, macrs]),
        "priorDepreciationCents": row["prior"],
        "remainingBasisCents": scalar(_max0(IntVal(row["basis"]) - row["prior"] - sec179 - bonus - macrs)),
    }


def activity_totals(assets, context, joint, carry_allowed):
    """Prior carryforwards follow the default Schedule C owner; a spouse has a Schedule C only on a joint return."""
    default = context["defaultScheduleCOwner"]
    schedule_c = [(asset["owner"], asset["totalDepreciationCents"]) for asset in assets if asset["activity"] == "scheduleC"]
    rentals = [(str(asset.get("activityIndex", 0)), asset["totalDepreciationCents"]) for asset in assets if asset["activity"] == "scheduleE"]
    spouse = total([cents for owner, cents in [(default, carry_allowed), *schedule_c] if owner == "spouse" and joint])
    primary = total([
        *[cents for owner, cents in schedule_c if owner == "primary" or not joint],
        *([carry_allowed] if default == "primary" else []),
    ])
    return {
        "scheduleCDepreciationCents": total([primary, spouse]),
        "primaryScheduleCDepreciationCents": primary,
        "spouseScheduleCDepreciationCents": spouse,
        "scheduleEDepreciationCents": total([cents for _, cents in rentals]),
        "scheduleEDepreciationByActivityCents": {key: total([cents for index, cents in rentals if index == key]) for key in {index for index, _ in rentals}},
    }


def expected(case):
    year, mode, context, given = case["year"], case["mode"], case["context"], case.get("input") or {}
    joint = case["status"] == "mfj" and not case.get("survivingSpouse")
    k1_lines = [scalar(_max0(IntVal(line(cents, mode)))) for cents in context.get("k1Section179Cents") or []]
    listed, carried_total = given.get("assets") or [], given.get("priorYearSection179CarryforwardCents") or 0
    requested_k1 = total(k1_lines)
    if not listed and carried_total <= 0 and requested_k1 == 0:
        return None
    warnings, expanded = [], []
    for asset in listed:
        rows, notes = expand(asset, mode)
        expanded += rows
        warnings += notes
    rows = [prepare(asset, basis, component, case, warnings) for asset, basis, component in expanded]
    ceiling, threshold = (value * 100 for value in TABLES[year][7])
    placed_cost = total([row["basis"] for row in rows if row["current"] and not row["real"]])
    share = 50 if case["status"] == "mfs" else 100
    cap = concrete_values(dollar_limit(IntVal(ceiling), IntVal(threshold), share, IntVal(placed_cost), mode))
    elected = [scalar(value) for value in elect_in_order([IntVal(row["eligible"]) for row in rows], IntVal(cap["limit"]))]
    carried = total([line(cents, mode) for cents in (carried_total, *[asset["priorYearSection179CarryforwardCents"] for asset in listed])])
    if share < 100 and (requested_k1 > 0 or carried > 0 or any(row["requested"] > 0 for row in rows)):
        warnings.append({"code": "FORM_4562_SECTION_179_MFS_DEFAULT_SPLIT", "cents": []})
    claims: list[dict] = []
    amounts = [recover(row, sec179, case, joint, claims, warnings) for row, sec179 in zip(rows, elected, strict=True)]
    warnings += [{"code": code, "cents": []} for code in vehicle({"kind": "election", "claims": claims})]
    own = [entry["section179TentativeAssetCents"] for entry in amounts]
    business = total([entry["bonusCents"] + entry["macrsCents"] for row, entry in zip(rows, amounts, strict=True) if row["asset"]["activity"] == "scheduleC"])
    wages = context["w2WagesCents"] if given.get("includeW2WagesInSection179Limit", True) else 0
    income = scalar(_max0(Sum([IntVal(value) for value in (
        context["scheduleCNetProfitBefore179Cents"], -business, wages,
        context.get("scheduleFNetProfitCents") or 0, context.get("activeK1BusinessIncomeCents") or 0,
    )])))
    limited = concrete_values(income_limit(*(IntVal(value) for value in (total(own), requested_k1, carried, cap["limit"], income))))
    if limited["lapsed"] > 0:
        warnings.append({"code": "FORM_4562_SECTION_179_DOLLAR_LIMIT_EXCEEDED", "cents": [cap["limit"], limited["lapsed"]]})
    if limited["carry"] > 0:
        warnings.append({"code": "FORM_4562_SECTION_179_CARRYFORWARD", "cents": [limited["carry"]]})
    carry_allowed, *shares = allocate(limited["allowed"], [carried, *own, *allocate(limited["k1"], k1_lines, mode)], mode)
    assets = [asset_result(row, entry, allowed) for row, entry, allowed in zip(rows, amounts, shares, strict=False)]
    bonus, macrs = (total([asset[key] for asset in assets]) for key in ("bonusDepreciationCents", "macrsDepreciationCents"))
    k1_allowed = shares[len(rows):]
    k1_fields = {
        "k1Section179RequestedCents": requested_k1, "k1Section179TentativeCents": limited["k1"], "k1Section179AllowedCents": total(k1_allowed),
        "k1Section179DollarCapDisallowedCents": limited["lapsed"], "k1Section179AllowedByIndexCents": k1_allowed,
    }
    return {"warnings": [{"code": note["code"], "cents": note["cents"]} for note in warnings], "result": {
        "section179DollarLimitCents": ceiling, "section179PhaseoutThresholdCents": threshold, "section179TotalPropertyCostCents": placed_cost,
        "section179PhaseoutReductionCents": cap["reduction"], "section179ReducedDollarLimitCents": cap["limit"],
        "section179PriorCarryforwardInCents": carried, "section179TentativeCents": limited["tentative"],
        "section179BusinessIncomeLimitCents": income, "section179AllowedCents": limited["allowed"], "section179CarryforwardOutCents": limited["carry"],
        "bonusDepreciationCents": bonus, "macrsDepreciationCents": macrs, "totalDepreciationCents": total([limited["allowed"], bonus, macrs]),
        **activity_totals(assets, context, joint, carry_allowed),
        **(k1_fields if requested_k1 > 0 else {}),
        "assets": assets,
    }}
