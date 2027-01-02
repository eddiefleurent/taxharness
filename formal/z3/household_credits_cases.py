"""Replay case fixtures for src/tax/household-credits.ts."""

from __future__ import annotations


def _base_ctx(**overrides) -> dict:
    ctx = dict(
        agiCents=2_500_000,
        wagesCents=2_000_000,
        taxableInterestCents=10_000,
        taxExemptInterestCents=5_000,
        ordinaryDividendsCents=15_000,
        scheduleD=dict(allowableCapitalGainLossCents=50_000, form4797Section1231GainLossCents=20_000),
        scheduleCNetProfitCents=300_000,
        scheduleFNetProfitCents=40_000,
        deductibleHalfSeTaxCents=20_000,
        disabilityPensionEarnedIncomeCents=10_000,
        scheduleEInvestmentIncomeCents=30_000,
    )
    ctx.update(overrides)
    return ctx


def _w2(owner: str, code: str, cents: int) -> dict:
    return dict(
        id=f"w2-{owner}-{code}",
        employer="Emp",
        owner=owner,
        box1WagesCents=0,
        box2FedWithheldCents=0,
        box12=[dict(code=code, amountCents=cents)],
    )


def household_credits_sync_cases() -> list[dict]:
    cases: list[dict] = []
    ann = dict(enrollmentPremiumsCents=600_000, slcspCents=700_000, aptcCents=400_000)
    ann0 = dict(enrollmentPremiumsCents=600_000, slcspCents=700_000, aptcCents=0)
    f8962 = dict(familySize=1, region="contiguous", annual=ann)
    adj_base = dict(agiCents=3_000_000, socialSecurityGrossCents=200_000, socialSecurityTaxableCents=100_000)

    cases.append(dict(kind="ptc", year=2025, status="single", mode="cents", input={}, adj=adj_base, taxExemptInterestCents=0))
    cases.append(dict(kind="ptc", year=2025, status="single", mode="cents", input=dict(primaryClaimable=True, form8962=f8962), adj=adj_base, taxExemptInterestCents=0))
    cases.append(dict(kind="ptc", year=2025, status="single", mode="cents", input=dict(primaryClaimable=True, form8962=dict(familySize=1, region="contiguous", annual=ann0)), adj=adj_base, taxExemptInterestCents=0))
    cases.append(dict(kind="ptc", year=2025, status="single", mode="cents", input=dict(primaryClaimable=True, form8962=dict(familySize=1, region="contiguous", months=[dict(enrollmentPremiumsCents=50_000, slcspCents=60_000, aptcCents=25_000)])), adj=adj_base, taxExemptInterestCents=0))
    cases.append(dict(kind="ptc", year=2025, status="single", mode="cents", input=dict(primaryClaimable=True, form8962=dict(familySize=1, region="contiguous", months=[dict(enrollmentPremiumsCents=50_000, slcspCents=60_000, aptcCents=0)])), adj=adj_base, taxExemptInterestCents=0))
    cases.append(dict(kind="ptc", year=2025, status="single", mode="cents", input=dict(primaryClaimable=True, form8962=dict(familySize=1, region="contiguous")), adj=adj_base, taxExemptInterestCents=0))
    cases.append(dict(kind="ptc", year=2025, status="single", mode="cents", input=dict(primaryClaimable=False, form8962=f8962), adj=adj_base, taxExemptInterestCents=50_000))
    cases.append(dict(kind="ptc", year=2025, status="single", mode="cents", input=dict(form8962=f8962), adj=dict(agiCents=3_000_000, socialSecurityGrossCents=100_000, socialSecurityTaxableCents=150_000), taxExemptInterestCents=0))
    cases.append(dict(
        kind="ptc",
        year=2025,
        status="single",
        mode="cents",
        input=dict(form8962=f8962, form2555=dict(foreignEarnedIncomeExclusionCents=500_000)),
        adj=adj_base,
        taxExemptInterestCents=0,
    ))
    cases.append(dict(
        kind="ptc",
        year=2025,
        status="single",
        mode="cents",
        input=dict(form8962=dict(familySize=1, region="contiguous", annual=dict(enrollmentPremiumsCents=600_000, slcspCents=700_000, aptcCents=600_000))),
        adj=dict(
            agiCents=4_000_000,
            socialSecurityGrossCents=0,
            socialSecurityTaxableCents=0,
            seHealthInsurance=dict(
                eligiblePremiumsCents=600_000,
                earnedIncomeLimitCents=600_000,
                deductionCents=200_000,
                ptcCoordination=dict(applied=True, repaymentLimitationCents=150_000, method="simplified"),
            ),
        ),
        taxExemptInterestCents=0,
    ))

    student = dict(id="s1", name="Stu", creditType="aotc", qualifiedExpensesCents=400_000, meetsAotcEligibility=True)
    f8863 = dict(students=[student])
    eic_base = dict(qualifyingChildrenCount=0, meetsAgeAndResidencyRules=True, allRequiredSsnsValidForEmployment=True)
    eic_1kid = dict(qualifyingChildrenCount=1, meetsAgeAndResidencyRules=True, allRequiredSsnsValidForEmployment=True)

    cases.append(dict(kind="edAndEic", year=2025, status="single", mode="cents", input={}, taxAfterCareCreditCents=500_000, ctx=_base_ctx()))
    cases.append(dict(kind="edAndEic", year=2025, status="single", mode="cents", input=dict(primaryClaimable=True, form8863=f8863), taxAfterCareCreditCents=500_000, ctx=_base_ctx()))
    cases.append(dict(kind="edAndEic", year=2025, status="mfj", mode="cents", input=dict(spouseClaimable=True, form8863=f8863), taxAfterCareCreditCents=500_000, ctx=_base_ctx()))
    cases.append(dict(kind="edAndEic", year=2025, status="single", mode="cents", input=dict(spouseClaimable=True, form8863=f8863), taxAfterCareCreditCents=500_000, ctx=_base_ctx()))
    cases.append(dict(
        kind="edAndEic",
        year=2025,
        status="single",
        mode="cents",
        input=dict(
            form8863=f8863,
            form2555=dict(foreignEarnedIncomeExclusionCents=500_000),
            federalDependentCredits=dict(puertoRicoExcludedIncomeCents=100_000),
            earnedIncomeCredit=eic_1kid,
        ),
        taxAfterCareCreditCents=500_000,
        ctx=_base_ctx(agiCents=8_000_000),
    ))
    cases.append(dict(
        kind="edAndEic",
        year=2025,
        status="mfj",
        mode="wholeDollar",
        input=dict(
            form8863=f8863,
            earnedIncomeCredit={**eic_1kid, "electNontaxableCombatPay": True},
            includeMedicaidWaiverInEarnedIncome=True,
            w2s=[_w2("primary", "Q", 100_050), _w2("spouse", "Q", 50_000), _w2("primary", "II", 20_050), _w2("spouse", "II", 10_000)],
        ),
        taxAfterCareCreditCents=500_000,
        ctx=_base_ctx(agiCents=2_500_000),
    ))
    cases.append(dict(
        kind="edAndEic",
        year=2025,
        status="single",
        mode="cents",
        input=dict(
            earnedIncomeCredit=eic_1kid,
            scheduleCOwner="spouse",
            includeMedicaidWaiverInEarnedIncome=True,
            w2s=[_w2("primary", "Q", 50_000), _w2("spouse", "Q", 90_000), _w2("primary", "II", 15_000), _w2("spouse", "II", 80_000)],
        ),
        taxAfterCareCreditCents=0,
        ctx=_base_ctx(agiCents=2_000_000, scheduleD=dict(allowableCapitalGainLossCents=10_000, form4797Section1231GainLossCents=-5_000), scheduleEInvestmentIncomeCents=-10_000),
    ))
    cases.append(dict(
        kind="edAndEic",
        year=2025,
        status="single",
        mode="cents",
        input=dict(earnedIncomeCredit=eic_1kid, scheduleCOwner="primary", includeMedicaidWaiverInEarnedIncome=False),
        taxAfterCareCreditCents=0,
        ctx=dict(
            agiCents=2_000_000,
            wagesCents=1_500_000,
            taxableInterestCents=0,
            taxExemptInterestCents=0,
            ordinaryDividendsCents=0,
            scheduleD=dict(allowableCapitalGainLossCents=10_000, form4797Section1231GainLossCents=50_000),
            scheduleCNetProfitCents=100_000,
            deductibleHalfSeTaxCents=10_000,
        ),
    ))
    for status, p_age, s_age in (
        ("single", 24, None),
        ("single", 25, None),
        ("single", 64, None),
        ("single", 65, None),
        ("single", None, None),
        ("mfj", 24, 24),
        ("mfj", 24, 25),
        ("mfj", 64, 65),
        ("mfj", 65, 65),
        ("mfj", 24, None),
        ("mfj", None, 24),
    ):
        inp: dict = dict(earnedIncomeCredit=eic_base)
        if p_age is not None:
            inp["primaryAge"] = p_age
        if s_age is not None:
            inp["spouseAge"] = s_age
        cases.append(dict(kind="edAndEic", year=2025, status=status, mode="cents", input=inp, taxAfterCareCreditCents=0, ctx=_base_ctx(agiCents=1_000_000, wagesCents=1_000_000, scheduleCNetProfitCents=0, scheduleFNetProfitCents=0, deductibleHalfSeTaxCents=0, disabilityPensionEarnedIncomeCents=0, scheduleEInvestmentIncomeCents=0)))
    cases.append(dict(kind="edAndEic", year=2025, status="single", mode="cents", input=dict(primaryClaimable=True, earnedIncomeCredit=eic_base), taxAfterCareCreditCents=0, ctx=_base_ctx(agiCents=1_000_000, wagesCents=1_000_000, scheduleCNetProfitCents=0, scheduleFNetProfitCents=0, deductibleHalfSeTaxCents=0, disabilityPensionEarnedIncomeCents=0, scheduleEInvestmentIncomeCents=0)))
    cases.append(dict(kind="edAndEic", year=2025, status="single", mode="cents", input=dict(earnedIncomeCredit={**eic_base, "canBeClaimedAsDependent": True}), taxAfterCareCreditCents=0, ctx=_base_ctx(agiCents=1_000_000, wagesCents=1_000_000, scheduleCNetProfitCents=0, scheduleFNetProfitCents=0, deductibleHalfSeTaxCents=0, disabilityPensionEarnedIncomeCents=0, scheduleEInvestmentIncomeCents=0)))
    cases.append(dict(kind="edAndEic", year=2025, status="single", mode="cents", input=dict(earnedIncomeCredit={**eic_base, "meetsAgeAndResidencyRules": False}, primaryAge=30), taxAfterCareCreditCents=0, ctx=_base_ctx(agiCents=1_000_000, wagesCents=1_000_000, scheduleCNetProfitCents=0, scheduleFNetProfitCents=0, deductibleHalfSeTaxCents=0, disabilityPensionEarnedIncomeCents=0, scheduleEInvestmentIncomeCents=0)))
    cases.append(dict(kind="ptc", year=2025, status="single", mode="cents", input=dict(primaryClaimable=True, form8962=dict(familySize=1, annual=dict(enrollmentPremiumsCents=100, slcspCents=100, aptcCents=1))), adj=dict(agiCents=3_000_000, socialSecurityGrossCents=0, socialSecurityTaxableCents=0), taxExemptInterestCents=0))
    cases.append(dict(kind="edAndEic", year=2025, status="single", mode="cents", input=dict(earnedIncomeCredit={**eic_1kid, "electNontaxableCombatPay": True}, w2s=[_w2("primary", "Q", 10_000), _w2("spouse", "Q", 50_000)]), taxAfterCareCreditCents=0, ctx=_base_ctx(agiCents=1_500_000, wagesCents=1_500_000, scheduleCNetProfitCents=0, scheduleFNetProfitCents=0, deductibleHalfSeTaxCents=0, disabilityPensionEarnedIncomeCents=0, scheduleEInvestmentIncomeCents=0)))
    cases.append(dict(kind="edAndEic", year=2025, status="single", mode="cents", input=dict(earnedIncomeCredit=eic_1kid), taxAfterCareCreditCents=0, ctx=_base_ctx(agiCents=1_500_000, wagesCents=1_500_000, taxableInterestCents=1_195_000, taxExemptInterestCents=0, ordinaryDividendsCents=0, scheduleD=dict(allowableCapitalGainLossCents=-100, form4797Section1231GainLossCents=0), scheduleEInvestmentIncomeCents=0, scheduleCNetProfitCents=0, scheduleFNetProfitCents=0, deductibleHalfSeTaxCents=0, disabilityPensionEarnedIncomeCents=0)))
    cases.append(dict(kind="edAndEic", year=2025, status="single", mode="cents", input=dict(earnedIncomeCredit=eic_1kid), taxAfterCareCreditCents=0, ctx=_base_ctx(agiCents=1_500_000, wagesCents=1_500_000, taxableInterestCents=1_195_000, taxExemptInterestCents=0, ordinaryDividendsCents=0, scheduleD=dict(allowableCapitalGainLossCents=0, form4797Section1231GainLossCents=0), scheduleEInvestmentIncomeCents=-100, scheduleCNetProfitCents=0, scheduleFNetProfitCents=0, deductibleHalfSeTaxCents=0, disabilityPensionEarnedIncomeCents=0)))
    cases.append(dict(kind="edAndEic", year=2025, status="single", mode="cents", input=dict(earnedIncomeCredit=eic_1kid), taxAfterCareCreditCents=0, ctx=_base_ctx(agiCents=1_500_000, wagesCents=1_500_000, taxableInterestCents=1_195_000, taxExemptInterestCents=0, ordinaryDividendsCents=0, scheduleD=dict(allowableCapitalGainLossCents=0, form4797Section1231GainLossCents=0), scheduleCNetProfitCents=0, scheduleFNetProfitCents=0, deductibleHalfSeTaxCents=0, disabilityPensionEarnedIncomeCents=0)))
    cases.append(dict(kind="edAndEic", year=2025, status="single", mode="cents", input=dict(earnedIncomeCredit=eic_1kid), taxAfterCareCreditCents=0, ctx=_base_ctx(agiCents=1_500_000, wagesCents=1_500_000, taxableInterestCents=1_194_999, taxExemptInterestCents=0, ordinaryDividendsCents=0, scheduleD=dict(allowableCapitalGainLossCents=1, form4797Section1231GainLossCents=0), scheduleEInvestmentIncomeCents=1, scheduleCNetProfitCents=0, scheduleFNetProfitCents=0, deductibleHalfSeTaxCents=0, disabilityPensionEarnedIncomeCents=0)))
    cases.append(dict(kind="edAndEic", year=2025, status="single", mode="cents", input=dict(earnedIncomeCredit=eic_1kid), taxAfterCareCreditCents=0, ctx=dict(agiCents=1_500_000, wagesCents=1_500_000, taxableInterestCents=1_195_000, taxExemptInterestCents=0, ordinaryDividendsCents=0, scheduleD=dict(allowableCapitalGainLossCents=0, form4797Section1231GainLossCents=0), scheduleCNetProfitCents=0, deductibleHalfSeTaxCents=0)))
    cases.append(dict(kind="edAndEic", year=2025, status="single", mode="cents", input=dict(earnedIncomeCredit=eic_1kid), taxAfterCareCreditCents=0, ctx=_base_ctx(agiCents=1_500_000, wagesCents=1_500_000, taxableInterestCents=1_195_000, taxExemptInterestCents=0, ordinaryDividendsCents=0, scheduleD=dict(allowableCapitalGainLossCents=100, form4797Section1231GainLossCents=100), scheduleEInvestmentIncomeCents=0, scheduleCNetProfitCents=0, scheduleFNetProfitCents=0, deductibleHalfSeTaxCents=0, disabilityPensionEarnedIncomeCents=0)))
    cases.append(dict(kind="edAndEic", year=2025, status="single", mode="cents", input=dict(earnedIncomeCredit=eic_1kid), taxAfterCareCreditCents=0, ctx=_base_ctx(agiCents=1_500_000, wagesCents=1_500_000, taxableInterestCents=1_195_000, taxExemptInterestCents=0, ordinaryDividendsCents=0, scheduleD=dict(allowableCapitalGainLossCents=0, form4797Section1231GainLossCents=-100), scheduleEInvestmentIncomeCents=0, scheduleCNetProfitCents=0, scheduleFNetProfitCents=0, deductibleHalfSeTaxCents=0, disabilityPensionEarnedIncomeCents=0)))
    return cases
