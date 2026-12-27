"""Statutory dollar limits by filing status, yearly dependent and child amounts, and who owns each document."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Int, IntVal, Not, Or

from common import concrete_values, expect_counterexample, prove
from statutory_params_sync_cases import statutory_params_sync_cases as cases
from year_table_builders_sync import CARE_STAGES_2026, CARE_STAGES_2026_JOINT, CARE_STAGES_PRE_2026, _care, _schedule_1a

__all__ = ["cases", "expected", "proof"]
STATUSES = ("single", "mfj", "mfs", "hoh")
YEARS = (2022, 2023, 2024, 2025, 2026)
# Rev. Proc. 2021-45, 2022-38, 2023-34, 2024-40 with P.L. 119-21, and 2025-32, in whole dollars.
DEPENDENT_FLOOR = {2022: 1_150, 2023: 1_250, 2024: 1_300, 2025: 1_350, 2026: 1_350}
DEPENDENT_ADDON = {2022: 400, 2023: 400, 2024: 450, 2025: 450, 2026: 450}
REFUNDABLE_CHILD = {2022: 1_500, 2023: 1_600, 2024: 1_700, 2025: 1_700, 2026: 1_700}
KIDDIE_THRESHOLD = {2022: 2_300, 2023: 2_500, 2024: 2_600, 2025: 2_700, 2026: 2_700}
OTHER_BUSINESS_LOSS = {2022: 270_000, 2023: 289_000, 2024: 305_000, 2025: 313_000, 2026: 256_000}
JOINT_BUSINESS_LOSS = {2022: 540_000, 2023: 578_000, 2024: 610_000, 2025: 626_000, 2026: 512_000}
QBI_JOINT = {2022: 340_100, 2023: 364_200, 2024: 383_900, 2025: 394_600, 2026: 403_500}
QBI_OTHER = {2022: 170_050, 2023: 182_100, 2024: 191_950, 2025: 197_300, 2026: 201_750}
QBI_SEPARATE_2026 = 201_775


def dollars(amount):
    return IntVal(100 * amount) if isinstance(amount, int) else 100 * amount


def filing(status: str, surviving: bool = False) -> dict:
    """A surviving spouse uses joint rates but does not file a joint return."""
    return {
        "joint": BoolVal(status == "mfj" and not surviving),
        "surviving": BoolVal(status == "mfj" and surviving),
        "separate": BoolVal(status == "mfs"),
    }


def by_return(who, shared: int, separate: int, *, ignore_separate: bool = False):
    """A printed limit and the printed amount for a married individual filing separately."""
    return dollars(shared) if ignore_separate else If(who["separate"], dollars(separate), dollars(shared))


def surtax_threshold(who, *, surviving_as_joint: bool):
    """IRC 1411(b) puts a surviving spouse at the joint $250,000. IRC 3101(b)(2) does not."""
    joint = Or(who["joint"], And(who["surviving"], surviving_as_joint))
    return If(joint, dollars(250_000), by_return(who, 200_000, 125_000))


def rental_allowance(who):
    """IRC 469(i): 50 cents per dollar of MAGI over $100,000, or over $50,000 on a separate return living apart."""
    most, start = by_return(who, 25_000, 12_500), by_return(who, 100_000, 50_000)
    return {"maximumCents": most, "zeroAtMagiCents": start + 2 * most, "requiresLivingApart": who["separate"]}


def elderly_credit(who):
    """IRC 22(c)(2) initial amounts and IRC 22(d) adjusted gross income limits."""
    return {
        "initialCents": by_return(who, 5_000, 3_750),
        "bothInitialCents": If(who["joint"], dollars(7_500), by_return(who, 5_000, 3_750)),
        "agiLimitCents": If(who["joint"], dollars(10_000), by_return(who, 7_500, 5_000)),
        "requiresLivingApart": who["separate"],
    }


def status_limits(who) -> dict:
    """Limits that depend only on filing status, each from its own Code section."""
    individual_home, joint_home = dollars(250_000), dollars(500_000)
    return {
        "capitalLossDeductionLimitCents": by_return(who, 3_000, 1_500),
        "niitThresholdCents": surtax_threshold(who, surviving_as_joint=True),
        "additionalMedicareThresholdCents": surtax_threshold(who, surviving_as_joint=False),
        "directForeignTaxCreditCapCents": If(who["joint"], dollars(600), dollars(300)),
        "dependentCreditsPhaseoutThresholdCents": If(who["joint"], dollars(400_000), dollars(200_000)),
        "form2210HighIncomeAgiThresholdCents": by_return(who, 150_000, 75_000),
        "mortgageDebtLimitCents": by_return(who, 750_000, 375_000),
        "mortgageGrandfatheredDebtLimitCents": by_return(who, 1_000_000, 500_000),
        "homeSaleExclusionMaxCents": If(who["joint"], joint_home, individual_home),
        "homeSaleExclusionSingleCapCents": individual_home,
        "homeSaleExclusionJointCapCents": joint_home,
        "homeSaleExclusionSurvivingSpouseEligible": Not(who["separate"]),
        "form8396HighRateCapCents": dollars(2_000),
        "passiveRentalAllowance": rental_allowance(who),
        "scheduleR": elderly_credit(who),
    }


def status_flags(who) -> dict:
    """Rules switched on only for one kind of return; the engine leaves the others unset."""
    return {
        "spouseItemizingForcesItemized": who["separate"],
        "spouseClaimableLimitsStandard": who["joint"],
        "amtSeparateReturnAdjustment": who["separate"],
    }


def year_amounts(year: int, who) -> dict:
    """Each column as printed in that year's revenue procedure or in IRC 199A(b)(3)(B) and (d)(3)."""
    joint_band, other_band = (150_000, 75_000) if year >= 2026 else (100_000, 50_000)
    other = by_return(who, QBI_OTHER[year], QBI_SEPARATE_2026 if year == 2026 else QBI_OTHER[year])
    return {
        "excessBusinessLossThresholdCents": If(who["joint"], dollars(JOINT_BUSINESS_LOSS[year]), dollars(OTHER_BUSINESS_LOSS[year])),
        "qbiThresholdCents": If(who["joint"], dollars(QBI_JOINT[year]), other),
        "qbiPhaseInRangeCents": If(who["joint"], dollars(joint_band), dollars(other_band)),
    }


def child_credits(year: int) -> dict:
    """IRC 24 as amended by P.L. 119-21 for years after 2024."""
    amended = year >= 2025
    return {
        "childCreditCents": 220_000 if amended else 200_000, "otherDependentCreditCents": 50_000,
        "maxRefundablePerChildCents": 100 * REFUNDABLE_CHILD[year], "phaseoutStepCents": 100_000, "phaseoutReductionCents": 5_000,
        "earnedIncomeFloorCents": 250_000, "earnedIncomeRate": 0.15, "payrollAlternativeMinimumChildren": 3, "filerWorkSsnRequired": amended,
    }


def shared_amounts(year: int) -> dict:
    """Payroll and investment tax rates and dependent amounts that do not vary by status."""
    return {
        "niitRate": 0.038, "employeeOasdiRate": 0.062, "employeeMedicareRate": 0.0145, "additionalMedicareRate": 0.009,
        "additionalMedicareWithholdingThresholdCents": 20_000_000,
        "dependentStandardDeduction": {"minimumCents": 100 * DEPENDENT_FLOOR[year], "earnedAddonCents": 100 * DEPENDENT_ADDON[year]},
        "dependentCredits": child_credits(year),
    }


def by_status_tables(year: int, surviving: bool) -> dict:
    """Tables keyed by status, where a surviving spouse reads the unmarried column under the joint key."""
    def care(status):
        limits = (375_000 if status == "mfs" else 750_000, 50) if year >= 2026 else (250_000 if status == "mfs" else 500_000, 35)
        stages = CARE_STAGES_PRE_2026 if year < 2026 else CARE_STAGES_2026_JOINT if status == "mfj" else CARE_STAGES_2026
        return _care(*limits, status == "mfs", stages)

    def schedule_1a(status):
        return _schedule_1a(status, 0 if year < 2026 else 200_000 if status == "mfj" else 100_000)

    def column(status):
        return "single" if surviving and status == "mfj" else status

    return {
        "form2441": {status: care(column(status)) for status in STATUSES},
        "obbbDeductions": {status: schedule_1a(column(status)) for status in STATUSES} if year >= 2025 else None,
    }


def misc_owner(named, spouse_named, self_employed, business_is_spouses):
    """Whether the spouse owns a Form 1099-MISC: a named owner wins, then the Schedule C owner if it is self-employment."""
    return If(named, spouse_named, And(self_employed, business_is_spouses))


def self_employment_misc(subject, fishing, medical, medical_excluded):
    return Or(subject, fishing > 0, And(medical > 0, Not(medical_excluded)))


def prove_status_limits() -> None:
    who = {key: Bool(f"sp_{key}") for key in ("joint", "surviving", "separate")}
    one_status = [Not(And(who["joint"], who["surviving"])), Not(And(who["separate"], Or(who["joint"], who["surviving"])))]
    limits = status_limits(who)
    rental, elderly = limits["passiveRentalAllowance"], limits["scheduleR"]
    prove("printed separate-return limits are exactly half of the joint limits the Code tells them to halve", [*one_status, who["separate"], Not(And(
        2 * limits["capitalLossDeductionLimitCents"] == dollars(3_000), 2 * limits["mortgageDebtLimitCents"] == dollars(750_000),
        2 * limits["mortgageGrandfatheredDebtLimitCents"] == dollars(1_000_000), 2 * rental["maximumCents"] == dollars(25_000),
        2 * rental["zeroAtMagiCents"] == dollars(150_000), 2 * limits["niitThresholdCents"] == dollars(250_000),
        2 * elderly["bothInitialCents"] == dollars(7_500), 2 * elderly["agiLimitCents"] == dollars(10_000),
    ))])
    prove("a surviving spouse keeps only the joint net investment income threshold", [*one_status, who["surviving"], Not(And(
        limits["niitThresholdCents"] == dollars(250_000), limits["additionalMedicareThresholdCents"] == dollars(200_000),
        limits["directForeignTaxCreditCapCents"] == dollars(300), limits["dependentCreditsPhaseoutThresholdCents"] == dollars(200_000),
        limits["homeSaleExclusionMaxCents"] == dollars(250_000), elderly["agiLimitCents"] == dollars(7_500),
    ))])
    magi = Int("sp_magi")
    remaining = rental["maximumCents"] - (magi - (rental["zeroAtMagiCents"] - 2 * rental["maximumCents"])) / 2
    prove("the rental allowance is gone exactly at its MAGI ceiling", [*one_status, magi == rental["zeroAtMagiCents"], remaining != 0])
    expect_counterexample("a separate return given the full shared limit", [
        *one_status, by_return(who, 3_000, 1_500, ignore_separate=True) != limits["capitalLossDeductionLimitCents"],
    ])
    expect_counterexample("a surviving spouse treated as a joint filer for Additional Medicare Tax", [
        *one_status, surtax_threshold(who, surviving_as_joint=True) != limits["additionalMedicareThresholdCents"],
    ])


def prove_document_owners() -> None:
    retained, skipped = Int("w2_retained"), Int("w2_skipped")
    expect_counterexample("filtered W-2 position misses excluded spouse forms", [retained >= 0, skipped > 0, retained != retained + skipped])
    named, spouse_named, subject, excluded, business = (Bool(f"sp_{key}") for key in ("named", "spouse_named", "subject", "excluded", "business"))
    fishing, medical = Int("sp_fishing"), Int("sp_medical")
    working = self_employment_misc(subject, fishing, medical, excluded)
    owned = misc_owner(named, spouse_named, working, business)
    prove("a named owner always decides who reports a Form 1099-MISC", [named, owned != spouse_named])
    prove("other income without a named owner stays with the primary taxpayer", [Not(named), Not(working), owned])
    prove("excluded medical payments alone are not self-employment", [Not(subject), fishing <= 0, excluded, working])
    expect_counterexample("medical payments counted despite the exclusion", [working != Or(subject, fishing > 0, medical > 0)])


def prove_year_amounts() -> None:
    who = {key: Bool(f"sp_{key}") for key in ("joint", "surviving", "separate")}
    for year in YEARS:
        amounts = year_amounts(year, who)
        prove(f"{year} printed joint business loss and QBI amounts are twice an unmarried return's", [
            Not(who["separate"]), Not(And(
                Implies(who["joint"], amounts["excessBusinessLossThresholdCents"] == dollars(JOINT_BUSINESS_LOSS[year])),
                Implies(Not(who["joint"]), 2 * amounts["excessBusinessLossThresholdCents"] == dollars(JOINT_BUSINESS_LOSS[year])),
                Implies(Not(who["joint"]), 2 * amounts["qbiThresholdCents"] == dollars(QBI_JOINT[year])),
            )),
        ])
    for year in YEARS:
        prove(f"{year} printed child tax threshold is twice the IRC 1(g)(4) base", [dollars(KIDDIE_THRESHOLD[year]) != 2 * dollars(DEPENDENT_FLOOR[year])])


def proof():
    prove_status_limits()
    prove_document_owners()
    prove_year_amounts()


def concrete(row: dict) -> dict:
    return {key: concrete(value) if isinstance(value, dict) else concrete_values({"v": value})["v"] for key, value in row.items()}


def return_params(case) -> dict:
    surviving = bool(case.get("surviving")) and case["status"] == "mfj"
    who = filing(case["status"], surviving)
    couple = concrete({"v": who["joint"]})["v"]
    known = {
        **shared_amounts(case["year"]), **by_status_tables(case["year"], surviving),
        **concrete({**status_limits(who), **year_amounts(case["year"], who)}),
        **{key: value or None for key, value in concrete(status_flags(who)).items()},
    }
    head = {
        "taxYear": case["year"], "filingStatus": case["status"], "isQualifyingSurvivingSpouse": surviving,
        "includesSpouseWages": couple, "allowsSpouseHsaCoverage": couple or case["status"] == "mfs",
    }
    return {**{key: head[key] for key in case["returnKeys"]}, **{key: known[key] for key in case["federalKeys"]}}


def misc_owner_expected(form: dict, schedule_c_owner: str) -> str:
    working = self_employment_misc(
        BoolVal(form.get("subjectToSeTax") is True), IntVal(form.get("box5FishingBoatProceedsCents") or 0),
        IntVal(form.get("box6MedicalHealthCarePaymentsCents") or 0), BoolVal(form.get("box6SubjectToSeTax") is False),
    )
    owner = form.get("owner")
    spouses = misc_owner(BoolVal(owner is not None), BoolVal(owner == "spouse"), working, BoolVal(schedule_c_owner == "spouse"))
    return "spouse" if concrete({"v": spouses})["v"] else "primary"


def primary_only(given: dict) -> dict:
    """A dependent or unmarried return drops the spouse's documents and any interest the spouse paid."""
    kept = {
        key: [
            form for form in value
            if (misc_owner_expected(form, given["scheduleCOwner"]) if key == "form1099Miscs" else form.get("owner")) != "spouse"
        ] if isinstance(value, list) else value
        for key, value in given.items()
    }
    loan = given.get("studentLoanInterest")
    if loan is not None:
        paid = 0 if loan.get("owner") == "spouse" else loan["interestPaidCents"]
        kept["studentLoanInterest"] = {**loan, "interestPaidCents": paid, "spouseInterestPaidCents": 0}
    return kept


def expected(case):
    kind = case["kind"]
    if kind == "w2Warning":
        owners = case["owners"]
        before = owners[:case["offender"]]
        kept = sum((If(BoolVal(owner == "primary"), 1, 0) for owner in before), IntVal(0))
        skipped = sum((If(BoolVal(owner == "spouse"), 1, 0) for owner in before), IntVal(0))
        count = sum(If(BoolVal(owner == "primary"), 1, 0) for owner in owners)
        return concrete_values({"index": kept + skipped, "source": IntVal(case["offender"]), "count": count})
    if kind == "returnParams":
        return return_params(case)
    if kind == "statusTable":
        limits = status_limits(filing(case["status"]))
        return concrete({key: limits[key] for key in case["keys"]})
    if kind == "yearTable":
        thresholds = [concrete(status_limits(filing(status)))["niitThresholdCents"] for status in case["statuses"]]
        shared = shared_amounts(case["year"])
        return {"taxYear": case["year"], **{key: shared[key] for key in case["keys"]}, "thresholds": thresholds}
    if kind == "childTax":
        return concrete({"baseAmountCents": dollars(DEPENDENT_FLOOR[case["year"]]), "secondThresholdCents": dollars(KIDDIE_THRESHOLD[case["year"]])})
    if kind == "years":
        return {str(year): year * case["scale"] for year in YEARS}
    if kind == "nonJoint":
        return "single" if case["surviving"] else case["status"]
    if kind == "miscOwner":
        return misc_owner_expected(case["form"], case["scheduleCOwner"])
    return primary_only(case["input"])
