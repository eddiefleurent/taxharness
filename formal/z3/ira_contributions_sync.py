"""IRC 219 and 408A contribution limits, spousal compensation, phase-outs and excess contributions."""

from __future__ import annotations

from z3 import And, BoolVal, If, Implies, Int, IntVal, Ints, Not, Or, Sum

from break_tables_sync import TABLES
from common import ROUNDING_MODES, _line_nonneg, _max0, _min2, concrete_values, expect_counterexample, prove, z3_apply, zmax
from ira_contributions_sync_cases import ira_contributions_sync_cases as cases
from magi_addbacks import ira_magi_overlap_model, ira_roth_phaseout_model

__all__ = ["cases", "expected", "proof"]
SEPARATE_RANGE = (0, 1_000_000)
EXCESS_ACCOUNTS = ("primaryTraditionalIraExcess", "primaryRothIraExcess", "spouseTraditionalIraExcess", "spouseRothIraExcess")
SUMMED = (
    "deductionCents",
    "nondeductibleContributionCents",
    "traditionalExcessContributionCents",
    "rothExcessContributionCents",
    "excessContributionCents",
)


def earned_compensation(wages, profit, half_tax, plan_deduction, excluded):
    """Wages plus net self-employment earnings; a business loss never reduces wages."""
    return _max0(wages + _max0(profit - half_tax - plan_deduction) - excluded)


def spousal_compensation(own, other, other_contributed, other_limit, *, reduce_by_other=True):
    """219(c): only the lower earner may use what the higher earner's own contributions leave."""
    used = _min2(_min2(other_contributed, other_limit), other) if reduce_by_other else IntVal(0)
    return If(own < other, own + other - used, own)


def phased_limit(cap, magi, bounds):
    """Partial limit from the shared phase-out model, or the full cap when no range applies."""
    if bounds is None:
        return cap
    return ira_roth_phaseout_model(cap, magi, *bounds)["rothPhaseoutLimitCents"]


def contribution_model(traditional, roth, limit, compensation, deductible_limit, roth_limit, *, share_cap=True):
    """Apply one shared cap to traditional contributions first, then to Roth contributions."""
    cap = _min2(limit, compensation)
    accepted = _min2(traditional, cap)
    room = cap - accepted if share_cap else cap
    roth_allowed = _min2(roth_limit, room)
    deducted = _min2(accepted, deductible_limit)
    traditional_excess = traditional - accepted
    roth_excess = _max0(roth - roth_allowed)
    return {
        "contributionCapCents": cap,
        "rothContributionLimitCents": roth_allowed,
        "deductionCents": deducted,
        "nondeductibleContributionCents": accepted - deducted,
        "traditionalExcessContributionCents": traditional_excess,
        "rothExcessContributionCents": roth_excess,
        "excessContributionCents": traditional_excess + roth_excess,
    }


def proof():
    trad, roth, limit, earned, deductible, roth_limit = Ints("ic_trad ic_roth ic_limit ic_earned ic_deductible ic_roth_limit")
    domain = [value >= 0 for value in (trad, roth, limit, earned, deductible, roth_limit)]
    own = contribution_model(trad, roth, limit, earned, deductible, roth_limit)
    kept = trad + roth - own["excessContributionCents"]
    prove(
        "every IRA dollar is deducted, tracked as basis, kept as Roth, or reported as excess",
        [*domain, Not(And(
            own["deductionCents"] + own["nondeductibleContributionCents"] + own["traditionalExcessContributionCents"] == trad,
            own["nondeductibleContributionCents"] >= 0, own["deductionCents"] <= deductible,
            own["rothExcessContributionCents"] >= 0, own["rothExcessContributionCents"] <= roth,
            kept <= limit, kept <= earned,
            roth - own["rothExcessContributionCents"] <= roth_limit,
        ))],
    )
    split = contribution_model(trad, roth, limit, earned, deductible, roth_limit, share_cap=False)
    expect_counterexample("traditional and Roth IRAs given separate caps", [*domain, trad + roth - split["excessContributionCents"] > limit])
    first, second, first_pay, second_pay, second_limit = Ints("ic_first ic_second ic_first_pay ic_second_pay ic_second_limit")
    couple = [value >= 0 for value in (first, second, first_pay, second_pay, limit, second_limit)]

    def joint_total(**mutant):
        first_cap = spousal_compensation(first_pay, second_pay, second, second_limit, **mutant)
        second_cap = spousal_compensation(second_pay, first_pay, first, limit, **mutant)
        return _min2(first, _min2(limit, first_cap)) + _min2(second, _min2(second_limit, second_cap)), first_cap, second_cap

    total, first_cap, second_cap = joint_total()
    prove(
        "joint contributions never exceed combined compensation and each spouse keeps their own pay",
        [*couple, Not(And(total <= first_pay + second_pay, first_cap >= first_pay, second_cap >= second_pay))],
    )
    expect_counterexample("spousal limit ignores the higher earner's contribution", [*couple, joint_total(reduce_by_other=False)[0] > first_pay + second_pay])
    wages, profit, half_tax, plan, excluded = Ints("ic_wages ic_profit ic_half ic_plan ic_excluded")
    pay = [value >= 0 for value in (wages, half_tax, plan, excluded)]
    prove(
        "a business loss leaves wage compensation unchanged",
        [*pay, profit <= half_tax + plan, earned_compensation(wages, profit, half_tax, plan, excluded) != _max0(wages - excluded)],
    )
    magi = Int("ic_magi")
    for year in TABLES:
        for name, status in (("single", "single"), ("joint", "mfj"), ("separate", "mfs")):
            rules = status_rules(year, status)
            full = IntVal(TABLES[year][6][0] * 100)
            for kind in ("covered", "roth"):
                low, high = rules[kind]
                partial = phased_limit(full, magi, rules[kind])
                prove(
                    f"{year} {name} {kind} phase-out rounds up to $10 with a $200 floor",
                    [Not(And(
                        Implies(magi <= low, partial == full),
                        Implies(magi >= high, partial == 0),
                        Implies(And(magi > low, magi < high), And(
                            partial >= 20_000, partial % 1_000 == 0, partial <= full,
                            Or(partial == 20_000, (partial - 1_000) * (high - low) < full * (high - magi)),
                            partial * (high - low) >= full * (high - magi),
                        )),
                    ))],
                )
    amount = Int("ic_excess")
    for mode in ROUNDING_MODES:
        unit = 1 if mode == "cents" else 100
        tax = z3_apply(amount, 3, 50, mode)
        prove(f"six percent excise is rounded to the nearest {mode} unit", [amount >= 0, Or(tax % unit != 0, 100 * tax - 6 * amount > 50 * unit, 6 * amount - 100 * tax > 50 * unit)])


def covered_by(flag, *plan_deductions):
    return Or(flag, *[deduction > 0 for deduction in plan_deductions])


def status_rules(year, status):
    """Published phase-out ranges in cents; separate filers use the statutory $0 to $10,000 range."""
    figures = [value * 100 for value in TABLES[year][6]]
    if status == "mfs":
        return {"covered": SEPARATE_RANGE, "spouseCovered": SEPARATE_RANGE, "roth": SEPARATE_RANGE}
    if status == "mfj":
        return {"covered": tuple(figures[4:6]), "spouseCovered": tuple(figures[6:8]), "roth": tuple(figures[10:12])}
    return {"covered": tuple(figures[2:4]), "spouseCovered": None, "roth": tuple(figures[8:10])}


def cents_of(record, key, mode):
    return _line_nonneg(IntVal((record or {}).get(key) or 0), mode)


def limit_of(year, entry, return_age):
    base, extra = (IntVal(value * 100) for value in TABLES[year][6][:2])
    entry = entry or {}
    age = entry.get("age", return_age)
    older = BoolVal(entry["age50OrOlder"]) if "age50OrOlder" in entry else BoolVal(False) if age is None else IntVal(age) > 49
    return older, base + If(older, extra, 0)


def compensation_of(owner, entry, comp, mode):
    if entry and "taxableCompensationOverrideCents" in entry:
        return cents_of(entry, "taxableCompensationOverrideCents", mode)
    raw = {key: IntVal(comp.get(f"{owner}{key}", 0)) for key in ("WagesCents", "SeProfitCents", "DeductibleHalfSeTaxCents")}
    plan = zmax(cents_of(comp, f"{owner}SeRetirementDeductionCents", mode), cents_of(entry, "seRetirementDeductionCents", mode))
    excluded = cents_of(comp, f"{owner}ExcludedForeignEarnedIncomeCents", mode)
    return earned_compensation(raw["WagesCents"], raw["SeProfitCents"], raw["DeductibleHalfSeTaxCents"], plan, excluded)


def magi_model(source, ira, mode, magi, conversion):
    """MAGI for the deduction phase-out, and Roth MAGI after removing taxable conversions."""
    bond = source.get("form8815")
    foreign = sum((cents_of(ira, key, mode) for key in ("foreignEarnedIncomeExclusionCents", "foreignHousingExclusionOrDeductionCents")), IntVal(0))
    adoption = "excludedEmployerAdoptionBenefitsCents"
    raw = [IntVal((record or {}).get(key, 0)) for record, key in (
        (ira, "excludedSavingsBondInterestCents"), (bond, "interestRedeemedCents"), (bond, "totalProceedsCents"),
        (ira, adoption), (bond, adoption), (source.get("form8582MagiAdjustments"), adoption),
    )]
    total = ira_magi_overlap_model(IntVal(magi) + foreign, *raw, mode, has_form_8815=bond is not None)["magiCents"]
    return total, total - conversion


def owner_expected(entry, older, limit, compensation, bounds, roth_bounds, magi, roth_magi, covered, mode):
    traditional, roth = (cents_of(entry, key, mode) for key in ("traditionalContributionCents", "rothContributionCents"))
    cap = _min2(limit, compensation)
    deductible = phased_limit(limit, magi, bounds)
    roth_limit = phased_limit(cap, roth_magi, roth_bounds)
    return concrete_values({
        "traditionalContributionCents": traditional,
        "rothContributionCents": roth,
        "coveredByWorkplacePlan": covered,
        "age50OrOlder": older,
        "statutoryLimitCents": limit,
        "compensationCapCents": compensation,
        "phaseoutDeductionLimitCents": deductible,
        "rothPhaseoutStartCents": roth_bounds[0],
        "rothPhaseoutEndCents": roth_bounds[1],
        "rothPhaseoutLimitCents": roth_limit,
        **contribution_model(traditional, roth, limit, compensation, deductible, roth_limit),
    }) | {"phaseoutStartCents": bounds and bounds[0], "phaseoutEndCents": bounds and bounds[1]}


def coverage_model(ira, w2s, comp, mode, joint, surviving):
    def marked(owner):
        return any(w2["owner"] == owner and (w2.get("box13") or {}).get("retirementPlan") for w2 in w2s)

    def plans(owner):
        return cents_of(comp, f"{owner}SeRetirementDeductionCents", mode), cents_of(ira.get(owner), "seRetirementDeductionCents", mode)

    primary, spouse = ira.get("primary") or {}, ira.get("spouse") or {}
    general = ira.get("spouseCoveredByWorkplacePlan")
    box = {"primary": marked("primary"), "spouse": joint and marked("spouse")}
    reported = {"primary": primary.get("coveredByWorkplacePlan"), "spouse": spouse.get("coveredByWorkplacePlan", general)}
    denied = {"primary": reported["primary"] is False, "spouse": reported["spouse"] is False and general is not True}
    covered = {
        "primary": covered_by(BoolVal(bool(reported["primary"] or box["primary"])), *plans("primary")),
        "spouse": And(Not(BoolVal(surviving)), covered_by(BoolVal(bool(spouse.get("coveredByWorkplacePlan") or general or box["spouse"])), *plans("spouse"))),
    }
    return concrete_values(covered), [owner for owner in ("primary", "spouse") if box[owner] and denied[owner]]


def range_for(rules, own, other):
    return rules["covered"] if own else rules["spouseCovered"] if other else None


def notice(code, cents=(), owner=None):
    return {"code": code, "cents": list(cents), "owner": owner}


def expected(row):
    source, year, mode, comp = row["input"], row["year"], row["mode"], row.get("comp", {})
    carry = [name for name in EXCESS_ACCOUNTS if ((source.get("form5329") or {}).get(name) or {}).get("priorYearExcessCents")]
    if "iraDeduction" not in source and not carry:
        return None
    ira = source.get("iraDeduction") or {}
    surviving = row.get("survivingSpouse", False)
    joint = row["status"] == "mfj" and not surviving
    apart = row["status"] == "mfs" and source.get("mfsLivedApartAllYear") is True
    rules = status_rules(year, "single" if apart else row["status"])
    entries = {owner: ira.get(owner) for owner in ("primary", "spouse")}
    limits = {owner: limit_of(year, entries[owner], source.get(f"{owner}Age")) for owner in entries}
    pay = {owner: compensation_of(owner, entries[owner], comp, mode) for owner in entries}
    given = {
        owner: cents_of(entry, "traditionalContributionCents", mode) + cents_of(entry, "rothContributionCents", mode) for owner, entry in entries.items()
    }
    covered, conflicts = coverage_model(ira, source.get("w2s") or [], comp, mode, joint, surviving)
    magi, roth_magi = magi_model(source, ira, mode, row["magi"], cents_of(comp, "taxableRothConversionCents", mode))
    results = {}
    spouse_shown = joint and (entries["spouse"] is not None or any(name.startswith("spouse") for name in carry))
    for owner, other in (("primary", "spouse"), ("spouse", "primary")):
        if owner == "spouse" and not spouse_shown:
            continue
        cap = spousal_compensation(pay[owner], pay[other], given[other], limits[other][1]) if joint else pay[owner]
        bounds = range_for(rules, covered[owner], covered[other])
        results[owner] = owner_expected(entries[owner], *limits[owner], cap, bounds, rules["roth"], magi, roth_magi, covered[owner], mode)
    totals = concrete_values({key: Sum([IntVal(result[key]) for result in results.values()]) for key in SUMMED})
    excise = Sum([
        z3_apply(IntVal(result[key]), 3, 50, mode)
        for result in results.values()
        for key in ("traditionalExcessContributionCents", "rothExcessContributionCents")
    ])
    summary = concrete_values({"magi": magi, "rothMagi": roth_magi, "pay": pay["primary"] + (pay["spouse"] if joint else 0), "excise": excise})
    warnings = [notice("IRA_WORKPLACE_PLAN_CONFLICT", owner=owner) for owner in conflicts]
    ignored = not joint and any((entries["spouse"] or {}).get(key) for key in ("traditionalContributionCents", "rothContributionCents"))
    if ignored:
        warnings.append(notice("IRA_SPOUSE_IGNORED_NON_JOINT"))
    if totals["excessContributionCents"] > 0:
        warnings.append(notice("IRA_EXCESS_CONTRIBUTION", (totals["excessContributionCents"], summary["excise"])))
    if totals["nondeductibleContributionCents"] > 0:
        warnings.append(notice("IRA_NONDEDUCTIBLE_FORM_8606_REQUIRED", (totals["nondeductibleContributionCents"],)))
    return {
        "result": {
            "magiCents": summary["magi"],
            "rothMagiCents": summary["rothMagi"],
            "combinedCompensationCents": summary["pay"],
            "mfsLivedApartApplied": apart,
            **results,
            **totals,
        },
        "warnings": warnings,
    }
