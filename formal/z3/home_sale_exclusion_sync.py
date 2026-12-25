"""Full Z3 model, proofs, and certified Bun-sync cases for src/tax/home-sale-exclusion.ts (IRC 121)."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Int, IntVal, Not, Or

from capital_assets_sync_common import bounded
from common import ROUNDING_MODES, _line_nonneg, _max0, _min2, _round_nonneg, concrete_values, expect_counterexample, prove, zmax

SINGLE_CAP, JOINT_CAP = 25_000_000, 50_000_000
TERM_UNITS = 24 * 730
NONE, PARTIAL, FULL = 0, 1, 2
TYPE_NAMES = ("none", "partial", "full")
STATUSES = ("single", "mfj", "mfs", "hoh", "qss")
MUTANTS = ("no_prior_sale_bar", "no_reason_needed", "recapture_excluded", "nonqualified_ignored", "uncapped", "one_spouse_use")

INTS = {
    "salePriceCents": 0, "sellingExpensesCents": 0, "adjustedBasisCents": 0, "unrecapturedSection1250GainCents": 0, "ownershipMonths": 0,
    "useMonths": 0, "careFacilityMonths": 0, "spouseCareFacilityMonths": 0, "militaryExtendedDutySuspensionMonths": 0, "nonqualifiedUseDays": 0,
}
OPTIONALS = (
    "qualifyingDays", "monthsSincePriorExclusion", "spouseOwnershipMonths", "spouseUseMonths", "spouseQualifyingDays",
    "spouseMonthsSincePriorExclusion", "holdingPeriodMonths", "totalOwnershipDays",
)
BOOLS = (
    "priorExclusionWithinTwoYears", "spousePriorExclusionWithinTwoYears", "soldWithinTwoYearsOfSpouseDeath",
    "survivingSpouseMetJointRequirementsBeforeDeath", "bothSpousesMeetUseTest", "incapableOfSelfCareInLicensedFacility",
    "spouseIncapableOfSelfCareInLicensedFacility",
)
LIMITS = {
    "ownershipMonths": 180, "useMonths": 180, "careFacilityMonths": 60, "spouseCareFacilityMonths": 60, "nonqualifiedUseDays": 4_000,
    "militaryExtendedDutySuspensionMonths": 120, "qualifyingDays": 1826, "spouseQualifyingDays": 1826, "monthsSincePriorExclusion": 24,
    "spouseMonthsSincePriorExclusion": 24, "spouseOwnershipMonths": 180, "spouseUseMonths": 180, "holdingPeriodMonths": 1200, "totalOwnershipDays": 4_000,
}


def _person_cap(owned, used, prior_sale, since_prior, has_days, days, has_reason, base_cap, mode, mutant=None):
    """IRC 121(a)/(b)(3)/(c): full cap, or the shortest qualifying fraction of the two-year period."""
    clear = BoolVal(True) if mutant == "no_prior_sale_bar" else Not(prior_sale)
    full = And(owned >= 24, used >= 24, clear)
    residence_units = If(has_days, days * 24, _min2(owned, used) * 730)
    units = _min2(_min2(If(prior_sale, since_prior * 730, TERM_UNITS), residence_units), TERM_UNITS)
    allowed = BoolVal(True) if mutant == "no_reason_needed" else has_reason
    kind = If(full, FULL, If(And(allowed, units > 0), PARTIAL, NONE))
    return kind, If(full, base_cap, If(allowed, _round_nonneg(base_cap * units, TERM_UNITS, mode), 0))


def home_sale_z3(f: dict, joint, surviving_eligible, mode: str, mutant: str | None = None) -> dict:
    def opt(key: str, default):
        return If(f[f"has_{key}"], f[key], default)

    price, expenses, basis, recapture = (_line_nonneg(f[key], mode) for key in list(INTS)[:4])
    realized = price - expenses - basis
    longest = zmax(f["ownershipMonths"], opt("spouseOwnershipMonths", IntVal(0)))
    under_year = And(
        longest <= 12,
        Implies(f["has_qualifyingDays"], f["qualifyingDays"] <= 365),
        Implies(f["has_totalOwnershipDays"], f["totalOwnershipDays"] <= 365),
    )
    short = If(f["has_isShortTerm"], f["isShortTerm"], If(f["has_holdingPeriodMonths"], f["holdingPeriodMonths"] <= 12, under_year))
    widowed = And(
        Not(joint), surviving_eligible, f["soldWithinTwoYearsOfSpouseDeath"], f["survivingSpouseMetJointRequirementsBeforeDeath"],
    )
    mirrored = And(joint, f["bothSpousesMeetUseTest"])
    spouse_owned = opt("spouseOwnershipMonths", If(mirrored, f["ownershipMonths"], 0))
    spouse_used = opt("spouseUseMonths", If(mirrored, f["useMonths"], 0))
    care = And(f["incapableOfSelfCareInLicensedFacility"], f["useMonths"] >= 12, f["careFacilityMonths"] > 0)
    spouse_care = And(f["spouseIncapableOfSelfCareInLicensedFacility"], spouse_used >= 12, f["spouseCareFacilityMonths"] > 0)
    used = f["useMonths"] + If(care, f["careFacilityMonths"], 0)
    spouse_effective = spouse_used + If(spouse_care, f["spouseCareFacilityMonths"], 0)
    suspension = _min2(f["militaryExtendedDutySuspensionMonths"], 120)

    owned = If(joint, zmax(f["ownershipMonths"], spouse_owned), f["ownershipMonths"])
    use_test = used >= 24 if mutant == "one_spouse_use" else And(used >= 24, spouse_effective >= 24)
    couple_full = And(owned >= 24, use_test, Not(f["priorExclusionWithinTwoYears"]), Not(f["spousePriorExclusionWithinTwoYears"]))
    own_base = If(joint, SINGLE_CAP, If(widowed, JOINT_CAP, SINGLE_CAP))
    own_kind, own_cap = _person_cap(
        owned, used, f["priorExclusionWithinTwoYears"], opt("monthsSincePriorExclusion", IntVal(0)),
        f["has_qualifyingDays"], f["qualifyingDays"], f["has_reason"], own_base, mode, mutant,
    )
    spouse_kind, spouse_cap = _person_cap(
        owned, spouse_effective, f["spousePriorExclusionWithinTwoYears"], opt("spouseMonthsSincePriorExclusion", IntVal(0)),
        f["has_spouseQualifyingDays"], f["spouseQualifyingDays"], f["has_reason"], IntVal(SINGLE_CAP), mode, mutant,
    )
    split_cap = _min2(own_cap + spouse_cap, JOINT_CAP)
    split_kind = If(split_cap == 0, NONE, If(Or(own_kind == PARTIAL, spouse_kind == PARTIAL), PARTIAL, FULL))
    cap = If(joint, If(couple_full, JOINT_CAP, split_cap), own_cap)
    kind = If(joint, If(couple_full, FULL, split_kind), own_kind)

    gain = realized > 0
    taxed_recapture = IntVal(0) if mutant == "recapture_excluded" else If(gain, _min2(realized, recapture), 0)
    remaining = _max0(realized) - taxed_recapture
    days = opt("totalOwnershipDays", IntVal(0))
    prorated = _round_nonneg(remaining * _min2(f["nonqualifiedUseDays"], days), If(days > 0, days, 1), mode)
    nonqualified = If(f["nonqualifiedUseDays"] > 0, If(days > 0, prorated, remaining), 0)
    eligible = remaining if mutant == "nonqualified_ignored" else remaining - nonqualified
    excluded = eligible if mutant == "uncapped" else _min2(eligible, cap)
    above = remaining - excluded
    taxable = above + taxed_recapture
    return dict(
        salePriceCents=price, sellingExpensesCents=expenses, amountRealizedCents=price - expenses, adjustedBasisCents=basis,
        realizedGainOrLossCents=realized, nondeductibleLossCents=_max0(-realized), isShortTerm=short, unrecapturedSection1250GainCents=recapture,
        nonqualifiedUseGainCents=nonqualified, excludableEligibleGainCents=eligible,
        baseCapCents=If(Or(joint, widowed), JOINT_CAP, SINGLE_CAP), applicableCapCents=If(gain, cap, 0), exclusionType=If(gain, kind, NONE),
        survivingSpouseCapApplied=widowed, careFacilityRuleApplied=Or(care, And(joint, spouse_care)), militarySuspensionApplied=suspension > 0,
        lookbackWindowMonths=60 + suspension, effectiveUseMonths=used, excludedGainCents=excluded, taxableCapitalGainAboveExclusionCents=above,
        taxableSection1250GainCents=taxed_recapture, taxableShortTermGainCents=If(short, taxable, 0),
        taxableLongTermGainCents=If(short, 0, taxable), taxableCapitalGainCents=taxable,
    )


def _laws(f: dict, joint, r: dict):
    gain, prior = _max0(r["realizedGainOrLossCents"]), f["priorExclusionWithinTwoYears"]
    return And(
        r["excludedGainCents"] >= 0,
        r["excludedGainCents"] <= If(Or(joint, r["survivingSpouseCapApplied"]), JOINT_CAP, SINGLE_CAP),
        r["excludedGainCents"] + r["taxableCapitalGainCents"] == gain,
        r["taxableCapitalGainCents"] >= _min2(gain, r["unrecapturedSection1250GainCents"]),
        r["taxableShortTermGainCents"] + r["taxableLongTermGainCents"] == r["taxableCapitalGainCents"],
        Implies(And(Not(joint), prior, Not(f["has_reason"])), r["excludedGainCents"] == 0),
        Implies(And(Not(joint), f["ownershipMonths"] < 24, Not(f["has_reason"])), r["excludedGainCents"] == 0),
        Implies(And(f["nonqualifiedUseDays"] > 0, Not(f["has_totalOwnershipDays"])), r["excludedGainCents"] == 0),
        Implies(
            And(joint, Not(f["has_reason"]), f["has_spouseUseMonths"], f["spouseUseMonths"] == 0),
            r["excludedGainCents"] <= SINGLE_CAP,
        ),
    )


def prove_home_sale_exclusion_sync() -> None:
    f: dict = {key: Int(f"hssync_{key}") for key in (*INTS, *OPTIONALS)}
    f |= {key: Bool(f"hssync_{key}") for key in (*BOOLS, "has_reason", "isShortTerm", "has_isShortTerm", *(f"has_{key}" for key in OPTIONALS))}
    f |= {"nonqualifiedUseDays": If(Bool("hssync_nq"), IntVal(400), IntVal(0)), "totalOwnershipDays": IntVal(1600)}
    f |= {"qualifyingDays": IntVal(365), "spouseQualifyingDays": IntVal(500), "monthsSincePriorExclusion": IntVal(9), "spouseMonthsSincePriorExclusion": IntVal(7)}
    f |= {"ownershipMonths": If(Bool("hssync_own"), IntVal(30), IntVal(10)), "useMonths": If(Bool("hssync_use"), IntVal(24), IntVal(13))}
    f |= {"spouseOwnershipMonths": IntVal(24), "spouseUseMonths": If(Bool("hssync_suse"), IntVal(26), IntVal(0))}
    money = [f[key] for key in list(INTS)[:4]]
    dom = [bounded(0, 200_000_000, *money), *[bounded(0, LIMITS[key], f[key]) for key in ("careFacilityMonths", "spouseCareFacilityMonths", "militaryExtendedDutySuspensionMonths")]]
    for mode in ROUNDING_MODES:
        for joint in (False, True):
            args = (f, BoolVal(joint), Bool("hssync_eligible"), mode)
            label = f"home-sale exclusion {mode} joint={joint}"
            prove(f"{label} conservation, caps, and eligibility", [*dom, Not(_laws(f, BoolVal(joint), home_sale_z3(*args)))])
            for mutant in MUTANTS:
                if joint == (mutant in ("no_prior_sale_bar", "no_reason_needed")) or (mutant == "one_spouse_use" and not joint):
                    continue
                expect_counterexample(f"{label} {mutant}", [*dom, Not(_laws(f, BoolVal(joint), home_sale_z3(*args, mutant)))])


def _sale(**fields) -> dict:
    return {"salePriceCents": 90_000_050, "sellingExpensesCents": 4_000_049, "adjustedBasisCents": 30_000_000, "ownershipMonths": 60, "useMonths": 60, **fields}


def _single_cases() -> list[dict]:
    job = {"partialExclusionReason": "job_change"}
    prior = {"priorExclusionWithinTwoYears": True}
    care = {"incapableOfSelfCareInLicensedFacility": True}
    widow = {"soldWithinTwoYearsOfSpouseDeath": True, "survivingSpouseMetJointRequirementsBeforeDeath": True}
    return [
        _sale(), _sale(adjustedBasisCents=70_000_000), _sale(ownershipMonths=24, useMonths=24), _sale(ownershipMonths=23), _sale(useMonths=23),
        _sale(**prior), _sale(**prior, **job), _sale(**prior, **job, monthsSincePriorExclusion=11), _sale(**prior, **job, monthsSincePriorExclusion=24),
        _sale(ownershipMonths=11, useMonths=9, **job), _sale(ownershipMonths=9, useMonths=11, **job), _sale(ownershipMonths=0, useMonths=0, **job),
        _sale(ownershipMonths=30, useMonths=1, **job), _sale(ownershipMonths=11, useMonths=11, qualifyingDays=333, **job),
        _sale(ownershipMonths=11, useMonths=11, qualifyingDays=0, **job), _sale(ownershipMonths=11, useMonths=11, qualifyingDays=1, **job),
        _sale(ownershipMonths=23, useMonths=23, qualifyingDays=800, **job), _sale(ownershipMonths=11, useMonths=11, qualifyingDays=300),
        _sale(ownershipMonths=30, useMonths=23, **job, monthsSincePriorExclusion=5),
        *[_sale(useMonths=use, careFacilityMonths=months, **care) for use, months in ((12, 12), (11, 13), (12, 0), (12, 1), (12, 11), (23, 1), (13, 11))],
        _sale(useMonths=12, careFacilityMonths=12), _sale(**widow), _sale(soldWithinTwoYearsOfSpouseDeath=True),
        _sale(survivingSpouseMetJointRequirementsBeforeDeath=True), _sale(**widow, ownershipMonths=10, useMonths=10, **job),
        *[_sale(militaryExtendedDutySuspensionMonths=months) for months in (1, 60, 119, 120, 121, None)],
        *[_sale(unrecapturedSection1250GainCents=cents) for cents in (1, 2, 3_000_049, 3_000_050, 99_000_000)],
        *[_sale(nonqualifiedUseDays=days, totalOwnershipDays=total) for days, total in ((1, 1826), (400, 1826), (1826, 1826), (2000, 1826), (400, 0), (1, 1), (0, 1826))],
        _sale(nonqualifiedUseDays=400), _sale(nonqualifiedUseDays=1), _sale(nonqualifiedUseDays=1, unrecapturedSection1250GainCents=5_000_000),
        *[_sale(adjustedBasisCents=cents) for cents in (86_000_000, 86_000_001, 86_000_002, 86_000_100, 95_000_000, 85_999_900)],
        _sale(salePriceCents=0, sellingExpensesCents=0, adjustedBasisCents=0), _sale(adjustedBasisCents=95_000_000, nonqualifiedUseDays=5, isShortTerm=True),
    ]


def _term_cases() -> list[dict]:
    brief = {"ownershipMonths": 12, "useMonths": 12}
    return [
        *[_sale(isShortTerm=flag, **months) for flag in (True, False) for months in ({}, brief)],
        *[_sale(holdingPeriodMonths=months, **kwargs) for months in (11, 12, 13, 40) for kwargs in ({}, brief)],
        *[_sale(ownershipMonths=months, useMonths=0) for months in (0, 11, 12, 13)],
        *[_sale(**brief, qualifyingDays=days) for days in (364, 365, 366, 700)], *[_sale(**brief, totalOwnershipDays=days) for days in (364, 365, 366, 700)],
        _sale(**brief, qualifyingDays=365, totalOwnershipDays=366), _sale(**brief, qualifyingDays=366, totalOwnershipDays=365),
        _sale(qualifyingDays=300), _sale(totalOwnershipDays=300), _sale(**brief, spouseOwnershipMonths=13), _sale(ownershipMonths=13, useMonths=3, spouseOwnershipMonths=2),
    ]


def _joint_cases() -> list[dict]:
    job = {"partialExclusionReason": "health"}
    both = {"bothSpousesMeetUseTest": True}
    care = {"spouseIncapableOfSelfCareInLicensedFacility": True}
    return [
        _sale(), _sale(**both), _sale(bothSpousesMeetUseTest=False), _sale(**both, **job), _sale(**both, adjustedBasisCents=0),
        *[_sale(spouseOwnershipMonths=owned, spouseUseMonths=used, **extra) for owned, used in ((24, 24), (23, 24), (24, 23), (0, 24), (0, 0), (60, 13))
          for extra in ({}, {"ownershipMonths": 10, "adjustedBasisCents": 0}, {"useMonths": 23, **job}, {"ownershipMonths": 24, "useMonths": 24, "adjustedBasisCents": 0})],
        _sale(**both, priorExclusionWithinTwoYears=True), _sale(**both, spousePriorExclusionWithinTwoYears=True), _sale(**both, adjustedBasisCents=0, spouseOwnershipMonths=2),
        _sale(**both, **job, priorExclusionWithinTwoYears=True, monthsSincePriorExclusion=7, spousePriorExclusionWithinTwoYears=True, spouseMonthsSincePriorExclusion=9),
        _sale(**both, **job, spousePriorExclusionWithinTwoYears=True, spouseMonthsSincePriorExclusion=0, adjustedBasisCents=0),
        _sale(**both, **job, priorExclusionWithinTwoYears=True, adjustedBasisCents=0),
        _sale(ownershipMonths=6, useMonths=6, **both, **job, qualifyingDays=180, spouseQualifyingDays=90), _sale(ownershipMonths=6, useMonths=6, **both),
        _sale(ownershipMonths=0, useMonths=0, **both, **job), _sale(ownershipMonths=23, useMonths=23, **both, **job, adjustedBasisCents=0),
        *[_sale(spouseUseMonths=used, spouseCareFacilityMonths=months, **care) for used, months in ((12, 12), (11, 13), (12, 0), (12, 1), (23, 1), (13, 11))],
        _sale(ownershipMonths=0, useMonths=24, spouseUseMonths=24, **job), _sale(ownershipMonths=0, useMonths=24, spouseUseMonths=24, adjustedBasisCents=0, **job),
        _sale(useMonths=23, adjustedBasisCents=0, **job), _sale(ownershipMonths=23, useMonths=24, spouseUseMonths=24), _sale(ownershipMonths=1, spouseOwnershipMonths=23, spouseUseMonths=24),
        _sale(spouseUseMonths=12, spouseCareFacilityMonths=12), _sale(**both, soldWithinTwoYearsOfSpouseDeath=True, survivingSpouseMetJointRequirementsBeforeDeath=True),
    ]


def home_sale_exclusion_sync_cases() -> list[dict]:
    widow = _sale(soldWithinTwoYearsOfSpouseDeath=True, survivingSpouseMetJointRequirementsBeforeDeath=True, bothSpousesMeetUseTest=True)
    care = _sale(spouseUseMonths=12, spouseCareFacilityMonths=12, spouseIncapableOfSelfCareInLicensedFacility=True)
    rows = [
        *(("single", sale) for sale in (*_single_cases(), *_term_cases())), *(("mfj", sale) for sale in _joint_cases()),
        *((status, sale) for status in STATUSES for sale in (widow, care)), ("single", None),
    ]
    return [{"mode": mode, "status": status, "sale": sale} for status, sale in rows for mode in ROUNDING_MODES]


def _terms(sale: dict) -> dict:
    f: dict = {key: IntVal(sale.get(key) or 0) for key in INTS}
    for key in OPTIONALS:
        f[key], f[f"has_{key}"] = IntVal(sale.get(key) or 0), BoolVal(key in sale)
    f |= {key: BoolVal(sale.get(key, False)) for key in (*BOOLS, "isShortTerm")}
    return f | {"has_isShortTerm": BoolVal("isShortTerm" in sale), "has_reason": BoolVal("partialExclusionReason" in sale)}


def home_sale_exclusion_sync_expected(case: dict) -> dict:
    sale, status = case["sale"], case["status"]
    if sale is None:
        return {"result": None, "warnings": []}
    row = concrete_values(home_sale_z3(_terms(sale), BoolVal(status == "mfj"), BoolVal(status != "mfs"), case["mode"]))
    row |= {"exclusionType": TYPE_NAMES[row["exclusionType"]], "partialExclusionReason": sale.get("partialExclusionReason", "none")}
    codes = (("HOME_SALE_PERSONAL_LOSS_NONDEDUCTIBLE", "nondeductibleLossCents"), ("HOME_SALE_SECTION_1250_GAIN_TAXABLE", "taxableSection1250GainCents"))
    return {"result": row, "warnings": [{"code": code, "cents": row[key]} for code, key in codes if row[key] > 0]}
